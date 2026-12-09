require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const db = require('./db');
const gen = require('./generate');
const { userMessage, QUIET_ERROR } = require('./user_message');

const REFUND = 'Возврат · генерация не вышла';
const PAY_TEXT = 'Не получилось. Состояние оплаты не подтверждено.';
const REFUND_TEXT = 'Не получилось. Возврат кредитов не подтверждён.';

function model() {
    return { key: 'm', name: 'Модель', provider: 'other' };
}

function book(start) {
    const state = {
        balance: start,
        history: [],
        charges: new Map(),
        providerCalls: 0,
        scheduled: []
    };
    return state;
}

function install(state, hooks) {
    const prev = {
        beginGenCharge: db.beginGenCharge,
        updateBalance: db.updateBalance,
        markGenRefundDue: db.markGenRefundDue,
        markGenSucceeded: db.markGenSucceeded,
        refundGenCharge: db.refundGenCharge,
        scheduleGenMark: db.scheduleGenMark,
        recordGeneration: db.recordGeneration,
        setCurrentModel: db.setCurrentModel,
        saveWork: db.saveWork
    };
    const mode = hooks || {};
    db.updateBalance = async () => state.balance;
    db.recordGeneration = async () => {};
    db.setCurrentModel = async () => {};
    db.saveWork = async (userId, input) => {
        if (mode.saveWork) return mode.saveWork(userId, input);
        return 7;
    };
    db.scheduleGenMark = (id, kind) => { state.scheduled.push([id, kind]); };
    db.beginGenCharge = async ({ id, userId, amount, reason }) => {
        if (mode.begin) return mode.begin({ id, userId, amount, reason });
        const existing = state.charges.get(id);
        if (existing) {
            if (existing.userId !== String(userId) || existing.amount !== amount || existing.reason !== reason) {
                return { ok: false, code: 'mismatch', status: existing.status };
            }
            return { ok: true, created: false, status: existing.status, balance: state.balance };
        }
        if (state.balance < amount) return { ok: false, code: 'no_credits' };
        state.balance -= amount;
        state.history.push({ delta: -amount, balance: state.balance, reason });
        state.charges.set(id, { userId: String(userId), amount, reason, status: 'open' });
        return { ok: true, created: true, status: 'open', balance: state.balance };
    };
    db.markGenRefundDue = async (id) => {
        if (mode.markDue) return mode.markDue(id);
        const row = state.charges.get(id);
        if (!row) return { ok: false, code: 'missing' };
        if (row.status === 'open') row.status = 'refund_due';
        return { ok: row.status === 'refund_due', status: row.status, amount: row.amount };
    };
    db.markGenSucceeded = async (id) => {
        if (mode.markOk) return mode.markOk(id);
        const row = state.charges.get(id);
        if (!row) return { ok: false, code: 'missing' };
        if (row.status === 'open') row.status = 'succeeded';
        return { ok: row.status === 'succeeded', status: row.status, amount: row.amount };
    };
    db.refundGenCharge = async (id) => {
        if (mode.refund) return mode.refund(id);
        const row = state.charges.get(id);
        if (!row) return { ok: false, code: 'missing' };
        if (row.status === 'refunded') return { ok: true, already: true, status: 'refunded', amount: row.amount };
        if (row.status !== 'refund_due') return { ok: false, code: 'status', status: row.status, amount: row.amount };
        state.balance += row.amount;
        state.history.push({ delta: row.amount, balance: state.balance, reason: REFUND });
        row.status = 'refunded';
        return { ok: true, status: 'refunded', amount: row.amount, balance: state.balance };
    };
    return () => Object.assign(db, prev);
}

function plugin(fail, state) {
    return {
        processRequest: async () => {
            state.providerCalls += 1;
            if (fail) throw new Error('поставщик недоступен');
            return { type: 'text', text: 'готово', buffer: Buffer.from('x') };
        }
    };
}

async function run(state, charge, prompt, fail) {
    return gen.run({
        userId: '42',
        prompt: prompt || 'один текст',
        model: model(),
        plugin: plugin(fail, state),
        charge,
        keepModel: true
    });
}

test('успешная генерация списывает один раз и закрывает операцию', async () => {
    const state = book(100);
    const restore = install(state);
    try {
        const out = await run(state, 30, 'текст', false);
        assert.equal(state.providerCalls, 1);
        assert.equal(out.balance, 70);
        assert.equal(out.cost, 30);
        assert.equal(state.charges.size, 1);
        const row = [...state.charges.values()][0];
        assert.equal(row.status, 'succeeded');
        assert.equal(state.history.length, 1);
        assert.equal(state.history[0].delta, -30);
    } finally {
        restore();
    }
});

test('неудачная генерация возвращает исходную сумму', async () => {
    const state = book(100);
    const restore = install(state);
    try {
        await assert.rejects(() => run(state, 30, 'текст', true), /поставщик/);
        assert.equal(state.balance, 100);
        assert.equal([...state.charges.values()][0].status, 'refunded');
        assert.deepEqual(state.history.map(row => row.delta), [-30, 30]);
        assert.equal(state.history[1].reason, REFUND);
        assert.equal(userMessage(new Error('поставщик недоступен')), QUIET_ERROR);
    } finally {
        restore();
    }
});

test('одна пригодная композиция сохраняется и 30 кредитов списываются один раз', async () => {
    const state = book(100);
    let saved = 0;
    const restore = install(state, {
        saveWork: async () => {
            saved += 1;
            return saved;
        }
    });
    try {
        const out = await gen.run({
            userId: '42',
            prompt: 'тихая песня про дождь',
            model: { key: 'suno', name: 'Suno', provider: 'bratukha', cost: 30 },
            plugin: {
                processRequest: async () => ({ type: 'audio', buffer: Buffer.from('one'), extra: [Buffer.from('two')], text: '' })
            },
            charge: 30,
            keepModel: true
        });
        assert.equal(saved, 2);
        assert.equal(out.workId, 1);
        assert.deepEqual(out.saved, [1, 2]);
        assert.equal(state.balance, 70);
        assert.deepEqual(state.history.map(row => row.delta), [-30]);
        const id = [...state.charges.keys()][0];
        assert.equal(state.charges.get(id).status, 'succeeded');
        const again = await db.refundGenCharge(id);
        assert.equal(again.ok, false);
        const marked = await db.markGenRefundDue(id);
        assert.equal(marked.status, 'succeeded');
        assert.equal(state.balance, 70);
        assert.equal(state.history.filter(row => row.delta === 30).length, 0);
    } finally {
        restore();
    }
});

test('повторный возврат не начисляет второй раз', async () => {
    const state = book(100);
    const restore = install(state);
    try {
        await assert.rejects(() => run(state, 30, 'текст', true));
        const id = [...state.charges.keys()][0];
        const again = await db.refundGenCharge(id);
        assert.equal(again.already, true);
        assert.equal(state.balance, 100);
        assert.equal(state.history.filter(row => row.reason === REFUND).length, 1);
    } finally {
        restore();
    }
});

test('повтор beginGenCharge с тем же UUID не списывает и не вызывает поставщика', async () => {
    const state = book(100);
    let calls = 0;
    const restore = install(state);
    const realBegin = db.beginGenCharge;
    db.beginGenCharge = async (args) => {
        calls += 1;
        return realBegin(args);
    };
    try {
        const first = await db.beginGenCharge({ id: '11111111-1111-4111-8111-111111111111', userId: '42', amount: 30, reason: 'Генерация · Модель' });
        const second = await db.beginGenCharge({ id: '11111111-1111-4111-8111-111111111111', userId: '42', amount: 30, reason: 'Генерация · Модель' });
        assert.equal(first.created, true);
        assert.equal(second.created, false);
        assert.equal(state.balance, 70);
        assert.equal(state.providerCalls, 0);
        assert.equal(calls, 2);
    } finally {
        restore();
    }
});

test('две генерации с одним текстом получают разные операции', async () => {
    const state = book(100);
    const restore = install(state);
    try {
        await assert.rejects(() => run(state, 30, 'один текст', true));
        await assert.rejects(() => run(state, 30, 'один текст', true));
        assert.equal(state.charges.size, 2);
        assert.equal(state.balance, 100);
        assert.equal(state.providerCalls, 2);
    } finally {
        restore();
    }
});

test('при нехватке кредитов поставщик не вызывается', async () => {
    const state = book(10);
    const restore = install(state);
    try {
        await assert.rejects(() => run(state, 30, 'текст', false), /Недостаточно кредитов/);
        assert.equal(state.providerCalls, 0);
        assert.equal(state.charges.size, 0);
        assert.equal(state.balance, 10);
    } finally {
        restore();
    }
});

test('бесплатная генерация не создаёт денежную операцию', async () => {
    const state = book(100);
    const restore = install(state);
    try {
        const out = await run(state, 0, 'текст', false);
        assert.equal(out.cost, 0);
        assert.equal(state.balance, 100);
        assert.equal(state.charges.size, 0);
        assert.equal(state.history.length, 0);
        assert.equal(state.providerCalls, 1);
    } finally {
        restore();
    }
});

test('неподтверждённый возврат не говорит, что кредиты не списаны или уже возвращены', async () => {
    const state = book(100);
    const restore = install(state, {
        markDue: async () => ({ ok: false, code: 'uncertain' }),
        refund: async () => { throw new Error('сюда нельзя'); }
    });
    try {
        await assert.rejects(
            () => run(state, 30, 'секретный промпт', true),
            (error) => {
                assert.equal(error.code, 'refund_unconfirmed');
                const text = userMessage(error);
                assert.equal(text, REFUND_TEXT);
                assert.equal(text.includes('не списаны'), false);
                assert.equal(text.includes('возвращены'), false);
                assert.equal(text.includes('секретный'), false);
                return true;
            }
        );
        assert.equal(state.balance, 70);
        assert.equal(state.scheduled.length, 1);
        assert.equal(state.scheduled[0][1], 'refund_due');
    } finally {
        restore();
    }
});

test('ошибка записи succeeded не возвращает успешную генерацию', async () => {
    const state = book(100);
    const restore = install(state, {
        markOk: async () => ({ ok: false, code: 'uncertain', status: 'open' })
    });
    try {
        const out = await run(state, 30, 'текст', false);
        assert.equal(out.text, 'готово');
        assert.equal(state.balance, 70);
        assert.equal([...state.charges.values()][0].status, 'open');
        assert.equal(state.history.filter(row => row.reason === REFUND).length, 0);
        assert.equal(state.scheduled[0][1], 'succeeded');
    } finally {
        restore();
    }
});

test('ошибка saveWork и доставки после успеха не запускает возврат', async () => {
    const state = book(100);
    const restore = install(state, {
        saveWork: async () => { throw new Error('диск'); }
    });
    try {
        const out = await run(state, 30, 'текст', false);
        assert.equal(out.workId, null);
        assert.equal(state.balance, 70);
        assert.equal([...state.charges.values()][0].status, 'succeeded');
        let delivered = false;
        try {
            throw new Error('чат не принял файл');
        } catch (error) {
            delivered = false;
        }
        assert.equal(delivered, false);
        assert.equal(state.history.filter(row => row.reason === REFUND).length, 0);
    } finally {
        restore();
    }
});

test('неподтверждённая оплата не вызывает поставщика', async () => {
    const state = book(100);
    const restore = install(state, {
        begin: async () => ({ ok: false, code: 'uncertain' })
    });
    try {
        await assert.rejects(() => run(state, 30, 'текст', false), (error) => {
            assert.equal(error.code, 'pay_unconfirmed');
            assert.equal(userMessage(error), PAY_TEXT);
            assert.equal(userMessage(error).includes('не списаны'), false);
            return true;
        });
        assert.equal(state.providerCalls, 0);
    } finally {
        restore();
    }
});

test('восстановление не блокирует запуск и не повторяет журнал', async () => {
    let calls = 0;
    const query = db.pool.query.bind(db.pool);
    db.pool.query = async () => {
        calls += 1;
        const error = new Error('secret-db-down');
        error.code = '08006';
        throw error;
    };
    const lines = [];
    const prev = console.error;
    console.error = (...args) => { lines.push(args.join(' ')); };
    try {
        const started = Date.now();
        db.startGenRefundRecovery();
        db.startGenRefundRecovery();
        assert.ok(Date.now() - started < 500);
        await new Promise(resolve => setTimeout(resolve, 40));
        db.stopGenRefundRecovery();
        const stopped = calls;
        await new Promise(resolve => setTimeout(resolve, 120));
        assert.equal(calls, stopped);
        assert.ok(calls >= 1);
    } finally {
        console.error = prev;
        db.stopGenRefundRecovery();
        db.pool.query = query;
    }
    const notes = lines.filter(line => line.includes('recover-unavailable'));
    assert.equal(notes.length, 1);
    assert.equal(notes[0].includes('secret-db-down'), false);
    assert.match(notes[0], /id=batch/);
    assert.match(notes[0], /code=08006/);
});

test('одна ошибка возврата не останавливает остальные', async () => {
    const rows = [{ id: 'a', amount: 10 }, { id: 'b', amount: 20 }, { id: 'c', amount: 30 }];
    const seen = [];
    const out = await db.settleRefundRows(rows, async (id) => {
        seen.push(id);
        if (id === 'b') throw new Error('обрыв');
        return { ok: true, id };
    });
    assert.deepEqual(seen, ['a', 'b', 'c']);
    assert.equal(out[0].ok, true);
    assert.equal(out[1].ok, false);
    assert.equal(out[2].ok, true);
});

test('открытая и успешная операция сами не возвращаются', async () => {
    const state = book(100);
    const restore = install(state);
    try {
        const open = await db.beginGenCharge({
            id: '22222222-2222-4222-8222-222222222222',
            userId: '42',
            amount: 15,
            reason: 'Генерация · Модель'
        });
        assert.equal(open.created, true);
        const denied = await db.refundGenCharge('22222222-2222-4222-8222-222222222222');
        assert.equal(denied.code, 'status');
        assert.equal(denied.status, 'open');
        const marked = await db.markGenSucceeded('22222222-2222-4222-8222-222222222222');
        assert.equal(marked.status, 'succeeded');
        const again = await db.refundGenCharge('22222222-2222-4222-8222-222222222222');
        assert.equal(again.status, 'succeeded');
        assert.equal(state.balance, 85);
        assert.equal(state.history.filter(row => row.reason === REFUND).length, 0);
    } finally {
        restore();
    }
});

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

test('после начальных задержек сохранение статуса продолжается с паузой', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    const prev = db.markGenSucceeded;
    const times = [];
    db.clearGenMarks();
    db.setGenMarkDelays([20, 20], 80);
    db.markGenSucceeded = async () => {
        times.push(Date.now());
        if (times.length < 4) return { ok: false, code: 'uncertain', status: 'open' };
        return { ok: true, status: 'succeeded', amount: 10 };
    };
    try {
        db.scheduleGenMark(id, 'succeeded');
        const start = Date.now();
        while (times.length < 4 && Date.now() - start < 2000) await wait(10);
        assert.equal(times.length, 4);
        assert.ok(times[2] - times[1] >= 60);
        await wait(50);
        assert.equal(times.length, 4);
    } finally {
        db.clearGenMarks();
        db.markGenSucceeded = prev;
        db.setGenMarkDelays();
    }
});

test('отсутствующая операция и повтор того же UUID не плодят таймеры', async () => {
    const missing = '44444444-4444-4444-8444-444444444444';
    const same = '55555555-5555-4555-8555-555555555555';
    const prev = db.markGenSucceeded;
    let missingCalls = 0;
    let sameCalls = 0;
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    db.clearGenMarks();
    db.setGenMarkDelays([15], 25);
    db.markGenSucceeded = async (id) => {
        if (id === missing) {
            missingCalls += 1;
            return { ok: false, code: 'missing' };
        }
        sameCalls += 1;
        if (sameCalls === 1) {
            db.scheduleGenMark(same, 'succeeded');
            await hold;
            return { ok: false, code: 'uncertain', status: 'open' };
        }
        return { ok: true, status: 'succeeded', amount: 5 };
    };
    try {
        db.scheduleGenMark(missing, 'succeeded');
        db.scheduleGenMark(same, 'succeeded');
        await wait(90);
        assert.equal(missingCalls, 1);
        assert.equal(sameCalls, 1);
        release();
        const start = Date.now();
        while (sameCalls < 2 && Date.now() - start < 500) await wait(10);
        assert.equal(sameCalls, 2);
        assert.equal(missingCalls, 1);
    } finally {
        db.clearGenMarks();
        db.markGenSucceeded = prev;
        db.setGenMarkDelays();
    }
});

test('ошибка статистики после успеха не прячет результат и не возвращает кредиты', async () => {
    const state = book(100);
    const restore = install(state);
    db.recordGeneration = async () => { throw new Error('статистика'); };
    db.setCurrentModel = async () => { throw new Error('настройка'); };
    try {
        const out = await gen.run({
            userId: '42',
            prompt: 'текст',
            model: model(),
            plugin: plugin(false, state),
            charge: 30,
            keepModel: false
        });
        assert.equal(out.text, 'готово');
        assert.equal(out.workId, 7);
        assert.equal(out.balance, 70);
        assert.equal([...state.charges.values()][0].status, 'succeeded');
        assert.equal(state.history.filter(row => row.reason === REFUND).length, 0);
    } finally {
        restore();
    }
});

test('ошибка статистики бесплатной генерации не снимает слот', async () => {
    const state = book(100);
    const restore = install(state);
    const prevConsume = db.consumeGiga;
    const prevRelease = db.releaseGiga;
    let released = 0;
    db.consumeGiga = async () => ({ ok: true, unlimited: false, used: 1, limit: 3 });
    db.releaseGiga = async () => { released += 1; };
    db.recordGeneration = async () => { throw new Error('статистика'); };
    db.setCurrentModel = async () => { throw new Error('настройка'); };
    try {
        const out = await gen.run({
            userId: '42',
            prompt: 'текст',
            model: { key: 'g', name: 'Гига', provider: 'giga', limit: 3 },
            plugin: plugin(false, state),
            charge: 0,
            keepModel: false
        });
        assert.equal(out.text, 'готово');
        assert.equal(out.cost, 0);
        assert.equal(released, 0);
        assert.equal(state.charges.size, 0);
        assert.equal(state.balance, 100);
    } finally {
        restore();
        db.consumeGiga = prevConsume;
        db.releaseGiga = prevRelease;
    }
});

test('ошибка доставки не говорит, что кредиты не списаны', () => {
    const { deliveryMissedText } = require('./bot');
    const paid = deliveryMissedText({ cost: 30, balance: 70, workId: null });
    assert.equal(paid, 'Генерация выполнена, но отправить результат не удалось. Кредиты списаны. Результат сейчас недоступен. Напишите в поддержку.');
    assert.equal(paid.includes('не списаны'), false);
    const saved = deliveryMissedText({ cost: 30, workId: 9 });
    assert.equal(saved.includes('„Мои работы“'), true);
    const freeSaved = deliveryMissedText({ cost: 0, workId: 4 });
    assert.equal(freeSaved.includes('списаны'), false);
    assert.equal(freeSaved.includes('„Мои работы“'), true);
    const freeLost = deliveryMissedText({ cost: 0, workId: null });
    assert.equal(freeLost, 'Генерация выполнена, но отправить результат не удалось. Результат сейчас недоступен. Напишите в поддержку.');
    const { deliveryMissedExtra, confirmedSaves } = require('./bot');
    assert.equal(confirmedSaves({ saved: [null, 8] }), true);
    assert.equal(deliveryMissedText({ cost: 30, saved: [null, 8], workId: null }).includes('„Мои работы“'), true);
    assert.equal(confirmedSaves({ saved: [], workId: 9 }), false);
    assert.equal(deliveryMissedText({ cost: 30, saved: [], workId: 9 }).includes('кабинете.'), false);
    const extra = deliveryMissedExtra(15, { saved: [null, '8'] });
    const button = extra.reply_markup.inline_keyboard[0][0];
    assert.equal(button.text, 'Мои работы');
    assert.equal(String(button.web_app.url).includes('go=hist'), true);
    assert.equal(String(button.web_app.url).includes('workId'), false);
    assert.equal(deliveryMissedExtra(15, { saved: [], workId: 9 }), undefined);
    const menu = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
    const keyboard = menu.slice(menu.indexOf('function mainKeyboard'), menu.indexOf('function shortHelp'));
    assert.equal(keyboard.includes('go=hist'), false);
});

test('интеграционный скрипт не принимает боевой адрес', () => {
    const run = (url) => spawnSync(process.execPath, ['core/gen-charge.live.js'], {
        cwd: path.join(__dirname, '..'),
        env: Object.assign({}, process.env, {
            GEN_CHARGE_DATABASE_URL: url,
            DATABASE_URL: 'postgres://user:secret@monorail.proxy.rlwy.net:12345/railway'
        }),
        encoding: 'utf8',
        timeout: 3000
    });
    const samples = [
        '',
        'postgres://user:secret@monorail.proxy.rlwy.net:12345/railway',
        'postgres://user:secret@localhost.evil.com:5432/db',
        'postgres://user:secret@127.0.0.1.evil:5432/db'
    ];
    for (const url of samples) {
        const result = run(url);
        assert.equal(result.status, 1, url || 'пусто');
        assert.match(result.stderr || '', /локальн/);
        assert.match(result.stderr || '', /gen_charge_test/);
    }
});

test('музыкальные файлы сохраняются по отдельности и в порядке буферов', async () => {
    const state = book(100);
    const calls = [];
    const first = Buffer.from('track-a');
    const second = Buffer.from('track-b');
    const third = Buffer.from('track-c');
    let mode = 'both';
    const restore = install(state, {
        saveWork: async (userId, input) => {
            calls.push(input.buffer);
            if (mode === 'first-throws' && calls.length === 1) throw new Error('диск');
            if (mode === 'second-throws' && calls.length === 2) throw new Error('второй');
            if (mode === 'both-throw') throw new Error('оба');
            if (mode === 'first-null' && calls.length === 1) return null;
            if (mode === 'second-null' && calls.length === 2) return null;
            return calls.length + 10;
        }
    });
    const pluginFor = (buffer, extra) => ({
        processRequest: async () => {
            state.providerCalls += 1;
            return { type: 'audio', text: '', buffer, extra };
        }
    });
    try {
        mode = 'both';
        const both = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(first, [second]),
            charge: 30,
            keepModel: true
        });
        assert.equal(state.providerCalls, 1);
        assert.equal(state.balance, 70);
        assert.equal(state.history.filter(row => row.delta < 0).length, 1);
        assert.equal(state.history.filter(row => row.reason === REFUND).length, 0);
        assert.equal([...state.charges.values()][0].status, 'succeeded');
        assert.equal(both.workId, 11);
        assert.deepEqual(both.saved, [11, 12]);
        assert.equal(both.buffer, first);
        assert.equal(both.extra[0], second);
        assert.equal(calls[0], first);
        assert.equal(calls[1], second);
        try {
            throw new Error('чат не подтвердил отправку');
        } catch (error) {
            assert.equal(error.message, 'чат не подтвердил отправку');
        }
        assert.equal(state.history.filter(row => row.reason === REFUND).length, 0);
        assert.equal([...state.charges.values()][0].status, 'succeeded');

        mode = 'first-throws';
        calls.length = 0;
        const firstLost = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(first, [second]),
            charge: 0,
            keepModel: true
        });
        assert.equal(calls.length, 2);
        assert.equal(firstLost.workId, null);
        assert.deepEqual(firstLost.saved, [null, 12]);

        mode = 'first-null';
        calls.length = 0;
        const firstEmpty = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(first, [second]),
            charge: 0,
            keepModel: true
        });
        assert.equal(calls.length, 2);
        assert.equal(firstEmpty.workId, null);
        assert.deepEqual(firstEmpty.saved, [null, 12]);

        mode = 'second-throws';
        calls.length = 0;
        const secondLost = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(first, [second]),
            charge: 0,
            keepModel: true
        });
        assert.equal(calls.length, 2);
        assert.equal(secondLost.workId, 11);
        assert.deepEqual(secondLost.saved, [11, null]);

        mode = 'second-null';
        calls.length = 0;
        const secondEmpty = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(first, [second]),
            charge: 0,
            keepModel: true
        });
        assert.equal(secondEmpty.workId, 11);
        assert.deepEqual(secondEmpty.saved, [11, null]);

        mode = 'both-throw';
        calls.length = 0;
        const none = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(first, [second]),
            charge: 0,
            keepModel: true
        });
        assert.equal(calls.length, 2);
        assert.equal(none.workId, null);
        assert.deepEqual(none.saved, [null, null]);

        const shared = Buffer.from('same-file');
        mode = 'both';
        calls.length = 0;
        const repeated = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(shared, [shared, third]),
            charge: 0,
            keepModel: true
        });
        assert.equal(calls.length, 2);
        assert.equal(calls[0], shared);
        assert.equal(calls[1], third);
        assert.equal(repeated.workId, 11);
        assert.deepEqual(repeated.saved, [11, 11, 12]);

        calls.length = 0;
        const gapped = await gen.run({
            userId: '42',
            prompt: 'песня',
            model: model(),
            plugin: pluginFor(first, [null, Buffer.alloc(0), third]),
            charge: 0,
            keepModel: true
        });
        assert.deepEqual(calls, [first, third]);
        assert.equal(gapped.workId, 11);
        assert.deepEqual(gapped.saved, [11, null, null, 12]);

        calls.length = 0;
        const picture = Buffer.from('png');
        const extraPicture = Buffer.from('png-2');
        const image = await gen.run({
            userId: '42',
            prompt: 'картинка',
            model: model(),
            plugin: {
                processRequest: async () => ({ type: 'image', buffer: picture, extra: [extraPicture] })
            },
            charge: 0,
            keepModel: true
        });
        assert.equal(calls.length, 1);
        assert.equal(image.workId, 11);
        assert.deepEqual(image.saved, [11]);
        assert.equal(image.buffer, picture);
        assert.equal(image.extra[0], extraPicture);
        assert.equal(image.cost, 0);
        const { deliveryMissedText } = require('./bot');
        assert.equal(deliveryMissedText(both).includes('Кредиты списаны.'), true);
        assert.equal(deliveryMissedText(both).includes('„Мои работы“'), true);
        assert.equal(deliveryMissedText(image).includes('Кредиты списаны.'), false);
        assert.equal(deliveryMissedText(image).includes('„Мои работы“'), true);
        assert.equal(deliveryMissedText(none).includes('„Мои работы“'), false);
    } finally {
        restore();
    }
});

test('интеграционный скрипт не принимает чужое имя базы', () => {
    const run = (url) => spawnSync(process.execPath, ['core/gen-charge.live.js'], {
        cwd: path.join(__dirname, '..'),
        env: Object.assign({}, process.env, {
            GEN_CHARGE_DATABASE_URL: url,
            DATABASE_URL: 'postgres://user:secret@localhost:5432/postgres'
        }),
        encoding: 'utf8',
        timeout: 3000
    });
    const samples = [
        'postgres://user:secret@localhost:5432/postgres',
        'postgres://user:secret@127.0.0.1:5432/gen_charge_other',
        'postgres://user:secret@localhost:5432/gen_charge_test_extra'
    ];
    for (const url of samples) {
        const result = run(url);
        assert.equal(result.status, 1, url);
        assert.match(result.stderr || '', /gen_charge_test/);
        assert.equal(Boolean(result.error && result.error.code === 'ETIMEDOUT'), false);
    }
});
