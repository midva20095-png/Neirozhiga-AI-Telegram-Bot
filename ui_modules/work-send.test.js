require('../core/test-secrets');
const db = require('../core/db');
const vk = require('../core/vk');
const test = require('node:test');
const assert = require('node:assert/strict');
const works = require('./webapp_server');

function ownerLoader(ownerId) {
    return async function(userId, id) {
        if (String(userId) !== String(ownerId) || String(id) !== '5') return null;
        return { bytes: Buffer.from('file'), mime: 'image/png' };
    };
}

test('повторная доставка сохранённой композиции не вызывает поставщика и не списывает кредиты', async () => {
    const gen = require('../core/generate');
    works.clearWorkSendJobs();
    let provider = 0;
    let charges = 0;
    let refunds = 0;
    const seen = [];
    const real = {
        run: gen.run,
        begin: db.beginGenCharge,
        refund: db.refundGenCharge,
        send: vk.sendToUser
    };
    gen.run = async () => { provider += 1; throw new Error('поставщик'); };
    db.beginGenCharge = async () => { charges += 1; return { created: true }; };
    db.refundGenCharge = async () => { refunds += 1; return { ok: true }; };
    vk.sendToUser = async (userId, buffer, mime) => {
        seen.push({ userId: String(userId), mime, bytes: Buffer.from(buffer).toString() });
        return seen.length > 1;
    };
    const bytes = 'ID3-music';
    const loader = async (userId, id) => {
        if (String(userId) !== '-12' || String(id) !== '9') return null;
        return { bytes: Buffer.from(bytes), mime: 'audio/mpeg' };
    };
    const runner = (row) => works.deliverSavedWork({ userId: '-12', body: { group: '214554778' } }, row, null);
    try {
        const stranger = await works.takeWorkSend('-99', 9, loader, runner);
        assert.equal(stranger.status, 404);
        assert.equal(stranger.body.error, 'Файл не найден');
        assert.equal(seen.length, 0);
        const failed = await works.takeWorkSend('-12', 9, loader, runner);
        assert.equal(failed.status, 502);
        assert.equal(failed.body.code, 'vk_file_rejected');
        const sent = await works.takeWorkSend('-12', 9, loader, runner);
        assert.equal(sent.status, 200);
        assert.equal(sent.body.ok, true);
        const again = await works.takeWorkSend('-12', 9, loader, runner);
        assert.equal(again.status, 200);
        assert.equal(again.body.already, true);
        assert.equal(seen.length, 2);
        assert.equal(seen[0].bytes, bytes);
        assert.equal(seen[1].bytes, bytes);
        assert.equal(seen[0].mime, 'audio/mpeg');
        assert.equal(provider, 0);
        assert.equal(charges, 0);
        assert.equal(refunds, 0);
    } finally {
        gen.run = real.run;
        db.beginGenCharge = real.begin;
        db.refundGenCharge = real.refund;
        vk.sendToUser = real.send;
        works.clearWorkSendJobs();
    }
});

test('старый wav с меткой mp3 уходит документом без перекодирования', async () => {
    const wav = require('fs').readFileSync(require('path').join(__dirname, '../core/fixtures/tone.wav'));
    const calls = [];
    const bot = {
        telegram: {
            sendAudio: async (id, file) => { calls.push(['audio', id, file.filename]); },
            sendDocument: async (id, file) => { calls.push(['document', id, file.filename]); },
            sendPhoto: async () => { calls.push(['photo']); },
            sendVideo: async () => { calls.push(['video']); }
        }
    };
    const out = await works.deliverSavedWork(
        { userId: '5', body: {} },
        { bytes: wav, mime: 'audio/mpeg', kind: 'audio' },
        bot
    );
    assert.equal(out.ok, true);
    assert.deepEqual(calls, [['document', '5', 'neuroyaga.wav']]);
});

test('повторная отправка работы не уходит второй раз', async () => {
    works.clearWorkSendJobs();
    let calls = 0;
    let release;
    const runner = () => {
        calls += 1;
        return new Promise((resolve) => { release = resolve; });
    };
    const loader = async () => ({ bytes: Buffer.from('file'), mime: 'image/png' });
    const first = works.takeWorkSend('user', 5, loader, runner);
    const second = works.takeWorkSend('user', 5, loader, runner);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    release({ ok: true });
    const done = await Promise.all([first, second]);
    assert.deepEqual(done[0].body, { ok: true });
    assert.deepEqual(done[1].body, { ok: true });
    let now = 10000;
    let laterCalls = 0;
    const clock = () => now;
    await works.takeWorkSend('user', 8, loader, () => {
        laterCalls += 1;
        return { ok: true };
    }, clock);
    now = 10000 + 29 * 60 * 1000;
    const again = await works.takeWorkSend('user', 8, loader, () => {
        laterCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(again.body.already, true);
    assert.equal(laterCalls, 1);
    now = 10000 + 30 * 60 * 1000 + 1;
    const later = await works.takeWorkSend('user', 8, loader, () => {
        laterCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(later.body.ok, true);
    assert.equal(later.body.already, undefined);
    assert.equal(laterCalls, 2);
    works.clearWorkSendJobs();
});

test('чужая работа не отправляется', async () => {
    works.clearWorkSendJobs();
    let calls = 0;
    const hidden = await works.takeWorkSend('stranger', 5, ownerLoader('owner'), () => {
        calls += 1;
        return { ok: true };
    });
    assert.equal(hidden.status, 404);
    assert.equal(hidden.body.error, 'Файл не найден');
    assert.equal(calls, 0);
    const own = await works.takeWorkSend('owner', 5, ownerLoader('owner'), () => {
        calls += 1;
        return { ok: true };
    });
    assert.equal(own.status, 200);
    assert.equal(own.body.ok, true);
    assert.equal(calls, 1);
    works.clearWorkSendJobs();
});

test('автоотправка уходит один раз и не повторяется после кнопки', async () => {
    works.clearWorkSendJobs();
    const calls = [];
    const realGet = db.getWork;
    const realSend = vk.sendToUser;
    db.getWork = async (userId, id) => {
        if (String(userId) !== '-230706467' || String(id) !== '9') return null;
        return { bytes: Buffer.from('video'), mime: 'video/mp4' };
    };
    vk.sendToUser = async (userId, buffer, mime, caption, group, budget) => {
        calls.push({ userId: String(userId), mime, group, budget });
        return true;
    };
    try {
        const first = await works.sendWorkToChatOnce('-230706467', 9, { kind: 'video', group: '214554778', budgetMs: 600000 });
        const second = await works.sendWorkToChatOnce('-230706467', 9, { kind: 'video', group: '214554778', budgetMs: 600000 });
        assert.equal(first.ok, true);
        assert.equal(second.already, true);
        const pressed = await works.takeWorkSend('-230706467', 9, async () => ({ bytes: Buffer.from('video'), mime: 'video/mp4' }), async () => {
            calls.push({ userId: 'pressed' });
            return { ok: true };
        }, null, { platform: 'vk', community: '214554778', peer: '-230706467' });
        assert.equal(pressed.body.already, true);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].group, '214554778');
        assert.equal(calls[0].budget, 600000);
        assert.equal(calls[0].mime, 'video/mp4');
    } finally {
        db.getWork = realGet;
        vk.sendToUser = realSend;
        works.clearWorkSendJobs();
    }
});

test('автоотправка не уходит в Telegram и для картинок', async () => {
    works.clearWorkSendJobs();
    let calls = 0;
    const realGet = db.getWork;
    db.getWork = async () => { calls += 1; return { bytes: Buffer.from('x'), mime: 'image/png' }; };
    try {
        const telegram = await works.sendWorkToChatOnce('12345', 4, { kind: 'video' });
        const image = await works.sendWorkToChatOnce('-230706467', 4, { kind: 'image' });
        const text = await works.sendWorkToChatOnce('-230706467', 4, { kind: '' });
        assert.equal(telegram.skipped, true);
        assert.equal(image.skipped, true);
        assert.equal(text.skipped, true);
        assert.equal(calls, 0);
    } finally {
        db.getWork = realGet;
        works.clearWorkSendJobs();
    }
});

test('неудачная автоотправка не пишется как успех и не мешает кнопке', async () => {
    works.clearWorkSendJobs();
    let calls = 0;
    const realGet = db.getWork;
    const realSend = vk.sendToUser;
    db.getWork = async () => ({ bytes: Buffer.from('video'), mime: 'video/mp4' });
    vk.sendToUser = async () => { calls += 1; return false; };
    try {
        const failed = await works.sendWorkToChatOnce('-230706467', 11, { kind: 'video', group: '214554778' });
        assert.equal(failed.ok, false);
        assert.equal(failed.code, 'vk_file_rejected');
        assert.equal(calls, 1);
        const again = await works.sendWorkToChatOnce('-230706467', 11, { kind: 'video', group: '214554778' });
        assert.equal(again.ok, false);
        assert.equal(again.code, 'vk_file_rejected');
        assert.equal(calls, 2);
        const pressed = await works.takeWorkSend('-230706467', 11, async () => ({ bytes: Buffer.from('video'), mime: 'video/mp4' }), async () => ({ ok: false, code: 'vk_file_rejected', error: works.VK_FILE_REJECTED }));
        assert.equal(pressed.status, 502);
        assert.equal(pressed.body.code, 'vk_file_rejected');
        assert.equal(calls, 2);
        const retry = await works.takeWorkSend('-230706467', 11, async () => ({ bytes: Buffer.from('video'), mime: 'video/mp4' }), async () => { calls += 1; return { ok: true }; });
        assert.equal(retry.status, 200);
        assert.equal(retry.body.ok, true);
        assert.equal(calls, 3);
    } finally {
        db.getWork = realGet;
        vk.sendToUser = realSend;
        works.clearWorkSendJobs();
    }
});

test('переменная VK_AUTO_SEND со значением off отключает автоотправку', async () => {
    works.clearWorkSendJobs();
    let calls = 0;
    const realGet = db.getWork;
    db.getWork = async () => { calls += 1; return { bytes: Buffer.from('video'), mime: 'video/mp4' }; };
    const saved = process.env.VK_AUTO_SEND;
    process.env.VK_AUTO_SEND = 'off';
    try {
        assert.equal(works.vkAutoSendOn(), false);
        const skipped = await works.sendWorkToChatOnce('-230706467', 12, { kind: 'video' });
        assert.equal(skipped.skipped, true);
        assert.equal(calls, 0);
    } finally {
        if (saved == null) delete process.env.VK_AUTO_SEND;
        else process.env.VK_AUTO_SEND = saved;
        db.getWork = realGet;
        works.clearWorkSendJobs();
    }
});

test('реестр помнит успех 30 минут и не вытесняет его ради лимита 500', async () => {
    works.clearWorkSendJobs();
    let now = 1000;
    const clock = () => now;
    const loader = async () => ({ bytes: Buffer.from('file'), mime: 'image/png' });
    for (let i = 0; i < 500; i += 1) {
        await works.takeWorkSend('user', i, loader, () => ({ ok: true }), clock);
        now += 1;
    }
    let blockedCalls = 0;
    const blocked = await works.takeWorkSend('user', 500, loader, () => {
        blockedCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(blocked.status, 502);
    assert.equal(blocked.body.code, 'vk_send_busy');
    assert.equal(blockedCalls, 0);
    const kept = await works.takeWorkSend('user', 0, loader, () => ({ ok: true }), clock);
    assert.equal(kept.body.already, true);
    now += 30 * 60 * 1000;
    const expired = await works.takeWorkSend('user', 500, loader, () => ({ ok: true }), clock);
    assert.equal(expired.body.ok, true);
    assert.equal(expired.body.already, undefined);
    works.clearWorkSendJobs();
});

test('автоотправка из onDone не роняет задачу и не оставляет отказ', async () => {
    const jobs = require('../core/gen-jobs');
    jobs.resetJobs();
    works.clearWorkSendJobs();
    const rejections = [];
    function onReject(error) { rejections.push(error); }
    process.on('unhandledRejection', onReject);
    const realGet = db.getWork;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    try {
        db.getWork = async () => { throw new Error('сеть'); };
        const rejected = jobs.openJob('auto-reject', { modelKey: 'wan', kind: 'video', expectedMs: 1000 }, 1);
        jobs.launchJob(rejected.job, async () => ({ workId: 77, type: 'video', cost: 4, balance: 10 }), {
            onDone: (result) => {
                works.autoSendOnDone(works.sendWorkToChatOnce, '-230706467', result, { group: '214554778' });
            }
        });
        await new Promise((resolve) => setTimeout(resolve, 40));
        const rejectedView = jobs.viewJob(rejected.job);
        assert.equal(rejectedView.status, 'done');
        assert.equal(rejectedView.workId, 77);
        assert.equal(rejections.length, 0);
        assert.equal(logs.some((line) => line.includes('77') && line.includes('не ушла')), true);

        const thrown = jobs.openJob('auto-throw', { modelKey: 'wan', kind: 'video', expectedMs: 1000 }, 2);
        jobs.launchJob(thrown.job, async () => ({ workId: 78, type: 'video', cost: 4, balance: 9 }), {
            onDone: (result) => {
                works.autoSendOnDone(() => { throw new Error('сразу'); }, '-230706467', result, { group: '214554778' });
            }
        });
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(jobs.viewJob(thrown.job).status, 'done');
        assert.equal(jobs.viewJob(thrown.job).workId, 78);
        assert.equal(rejections.length, 0);

        let calls = 0;
        const pressed = await works.takeWorkSend('-230706467', 77, async () => ({ bytes: Buffer.from('video'), mime: 'video/mp4' }), async () => {
            calls += 1;
            return { ok: true };
        });
        assert.equal(pressed.status, 200);
        assert.equal(pressed.body.ok, true);
        assert.equal(pressed.body.already, undefined);
        assert.equal(calls, 1);
    } finally {
        process.removeListener('unhandledRejection', onReject);
        console.error = originalError;
        db.getWork = realGet;
        works.clearWorkSendJobs();
        jobs.resetJobs();
    }
});

test('активная отправка не вытесняется лимитом 500, неизвестный исход держится час', async () => {
    works.clearWorkSendJobs();
    let now = 5000;
    const clock = () => now;
    const loader = async () => ({ bytes: Buffer.from('file'), mime: 'image/png' });
    let release;
    let liveCalls = 0;
    const live = works.takeWorkSend('user', 'live', loader, () => {
        liveCalls += 1;
        return new Promise(resolve => { release = resolve; });
    }, clock);
    await new Promise(resolve => setImmediate(resolve));
    for (let i = 0; i < 499; i += 1) {
        await works.takeWorkSend('user', i, loader, () => ({ ok: true }), clock);
        now += 1;
    }
    let extraCalls = 0;
    const blocked = await works.takeWorkSend('user', 'extra', loader, () => {
        extraCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(blocked.body.code, 'vk_send_busy');
    assert.equal(extraCalls, 0);
    const joined = works.takeWorkSend('user', 'live', loader, () => {
        liveCalls += 1;
        return { ok: true };
    }, clock);
    release({ ok: true });
    const [first, second] = await Promise.all([live, joined]);
    assert.equal(liveCalls, 1);
    assert.equal(first.body.ok, true);
    assert.equal(second.body.ok, true);
    works.clearWorkSendJobs();

    let unknownCalls = 0;
    const unknown = await works.takeWorkSend('user', 'lost', loader, () => {
        unknownCalls += 1;
        return { ok: false, code: 'vk_send_unknown', error: works.VK_SEND_UNKNOWN };
    }, clock);
    assert.equal(unknown.status, 502);
    assert.equal(unknown.body.code, 'vk_send_unknown');
    now += 30 * 60 * 1000;
    const held = await works.takeWorkSend('user', 'lost', loader, () => {
        unknownCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(held.body.held, true);
    assert.equal(unknownCalls, 1);
    now += 30 * 60 * 1000;
    const later = await works.takeWorkSend('user', 'lost', loader, () => {
        unknownCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(later.body.ok, true);
    assert.equal(later.body.held, undefined);
    assert.equal(unknownCalls, 2);

    let refusedCalls = 0;
    await works.takeWorkSend('user', 'no', loader, () => {
        refusedCalls += 1;
        return { ok: false, code: 'vk_file_rejected', error: works.VK_FILE_REJECTED };
    }, clock);
    await works.takeWorkSend('user', 'no', loader, () => {
        refusedCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(refusedCalls, 2);
    works.clearWorkSendJobs();
});

test('пустой результат не считается доставкой и не повторяется сразу', async () => {
    works.clearWorkSendJobs();
    const loader = async () => ({ bytes: Buffer.from('a'), mime: 'image/png' });
    const first = await works.takeWorkSend('user', 7, loader, () => undefined);
    assert.equal(first.status, 502);
    assert.equal(first.body.code, 'vk_send_unknown');
    let calls = 0;
    const second = await works.takeWorkSend('user', 7, loader, () => {
        calls += 1;
        return { ok: true };
    });
    assert.equal(calls, 0);
    assert.equal(second.body.held, true);
    works.clearWorkSendJobs();
});

test('разные сообщества не делят одну запись, одно сообщество делит', async () => {
    works.clearWorkSendJobs();
    const loader = async () => ({ bytes: Buffer.from('a'), mime: 'audio/mpeg' });
    const first = await works.takeWorkSend('owner', 4, loader, () => ({ ok: true }), null, {
        platform: 'vk', community: '214554778', peer: 'owner'
    });
    const other = await works.takeWorkSend('owner', 4, loader, () => ({ ok: true }), null, {
        platform: 'vk', community: '230706467', peer: 'owner'
    });
    const same = await works.takeWorkSend('owner', 4, loader, () => ({ ok: true }), null, {
        platform: 'vk', community: '214554778', peer: 'owner'
    });
    assert.equal(first.body.ok, true);
    assert.equal(other.body.already, undefined);
    assert.equal(same.body.already, true);
    works.clearWorkSendJobs();
});

test('фоновая Suno отправляет обе сохранённые композиции, ошибка первой не отменяет вторую', async () => {
    const jobs = require('../core/gen-jobs');
    jobs.resetJobs();
    works.clearWorkSendJobs();
    const first = Buffer.from('track-one');
    const second = Buffer.from('track-two');
    const sent = [];
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    const opened = jobs.openJob('-230706467', { modelKey: 'suno', kind: 'audio', expectedMs: 1000 }, 3);
    jobs.launchJob(opened.job, async () => {
        const out = {
            workId: 31,
            saved: [31, 32, 31, null],
            type: 'audio',
            text: 'готово',
            cost: 30,
            balance: 70,
            modelName: 'Suno',
            buffer: first,
            extra: [second]
        };
        return works.slimGeneration(out, 'песня');
    }, {
        onDone: (result) => {
            assert.equal(result.buffer, undefined);
            assert.equal(result.extra, undefined);
            assert.deepEqual(result.saved, ['31', '32']);
            works.autoSendOnDone((userId, workId, opts) => {
                sent.push({ userId, workId, group: opts.group, kind: opts.kind, budgetMs: opts.budgetMs });
                if (workId === '31') return firstGate.then(() => Promise.reject(new Error('первая')));
                return Promise.resolve({ ok: true });
            }, '-230706467', result, { group: '214554778' });
        }
    });
    await new Promise((resolve) => {
        const timer = setInterval(() => {
            if (sent.length) {
                clearInterval(timer);
                resolve();
            }
        }, 5);
        setTimeout(() => {
            clearInterval(timer);
            resolve();
        }, 50);
    });
    assert.deepEqual(sent.map(item => item.workId), ['31']);
    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(sent, [
        { userId: '-230706467', workId: '31', group: '214554778', kind: 'audio', budgetMs: 300000 },
        { userId: '-230706467', workId: '32', group: '214554778', kind: 'audio', budgetMs: 300000 }
    ]);
    assert.equal(jobs.viewJob(opened.job).status, 'done');
    assert.equal(jobs.isLongModel({ key: 'qwen3-tts', kind: 'audio' }), false);
    assert.equal(jobs.isLongModel({ key: 'suno', kind: 'audio' }), true);
    jobs.resetJobs();
});

test('автоотправка при отказе даёт отдельные ссылки и не грузит файл второй раз', async () => {
    works.clearWorkSendJobs();
    const realGet = db.getWork;
    const realSend = vk.sendToUser;
    const realLink = vk.sendSavedLink;
    const sends = [];
    const links = [];
    db.getWork = async (userId, id) => ({ id: Number(id), bytes: Buffer.from('track-' + id), mime: 'audio/mpeg' });
    vk.sendToUser = async (userId, bytes, mime) => {
        sends.push({ userId, bytes: Buffer.from(bytes), mime });
        return false;
    };
    vk.sendSavedLink = async (userId, id, mime, group) => {
        links.push({ userId, id: Number(id), mime, group });
        return true;
    };
    try {
        works.autoSendOnDone(works.sendWorkToChatOnce, '-42', {
            saved: ['31', '32'],
            type: 'audio'
        }, { group: '214554778' });
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(sends.length, 2);
        assert.deepEqual(sends.map(item => item.bytes.toString()), ['track-31', 'track-32']);
        assert.deepEqual(links, [
            { userId: '-42', id: 31, mime: 'audio/mpeg', group: '214554778' },
            { userId: '-42', id: 32, mime: 'audio/mpeg', group: '214554778' }
        ]);
        sends.length = 0;
        links.length = 0;
        vk.sendToUser = async () => {
            sends.push('unknown');
            return 'unknown';
        };
        const unknown = await works.sendWorkToChatOnce('-42', '41', { kind: 'audio', group: '214554778' });
        assert.equal(unknown.code, 'vk_send_unknown');
        assert.deepEqual(sends, ['unknown']);
        assert.equal(links.length, 1);
        sends.length = 0;
        links.length = 0;
        vk.sendToUser = async () => {
            sends.push('ok');
            return true;
        };
        const done = await works.sendWorkToChatOnce('-42', '42', { kind: 'audio', group: '214554778' });
        assert.equal(done.ok, true);
        assert.deepEqual(sends, ['ok']);
        assert.equal(links.length, 0);
    } finally {
        db.getWork = realGet;
        vk.sendToUser = realSend;
        vk.sendSavedLink = realLink;
        works.clearWorkSendJobs();
    }
});
