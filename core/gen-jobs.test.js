require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jobs = require('./gen-jobs');

const T0 = 1_700_000_000_000;

test.beforeEach(() => {
    jobs.resetJobs();
});

test('задача проходит очередь, работу и ошибку', async () => {
    const opened = jobs.openJob('u', { modelKey: 'wan-3-0-720', kind: 'video', expectedMs: 360000 }, T0);
    assert.equal(opened.created, true);
    assert.equal(opened.job.status, 'queued');
    jobs.markProcessing(opened.job);
    assert.equal(opened.job.status, 'processing');
    jobs.finishJob(opened.job, { workId: 9, balance: 40, cost: 75, type: 'video', text: 'Видео готово' }, T0 + 5000);
    assert.equal(opened.job.status, 'done');
    assert.equal(opened.job.workId, 9);
    assert.equal(jobs.activeJob('u'), null);
    const view = jobs.viewJob(opened.job, T0 + 5000);
    assert.equal(view.percent, undefined);
    assert.equal(view.workId, 9);

    const failed = jobs.openJob('e', { modelKey: 'suno', kind: 'audio', expectedMs: 120000 }, T0);
    let seen = '';
    await new Promise(resolve => {
        jobs.launchJob(failed.job, async () => { throw new Error('сеть'); }, {
            message: () => 'Нейросеть не ответила',
            onError: () => resolve()
        });
    });
    assert.equal(failed.job.status, 'error');
    assert.equal(failed.job.error, 'Нейросеть не ответила');
    seen = failed.job.error;
    assert.match(seen, /Нейросеть/);
});

test('у пользователя одна активная задача, чужая недоступна', () => {
    const first = jobs.acceptLong('u', { key: 'suno', kind: 'audio' }, 120000, T0);
    const second = jobs.acceptLong('u', { key: 'wan-3-0-720', kind: 'video' }, 360000, T0 + 10);
    assert.equal(first.http, 202);
    assert.equal(second.http, 202);
    assert.equal(second.created, false);
    assert.equal(second.body.jobId, first.body.jobId);
    assert.equal(jobs.jobForUser('other', first.job.id), null);
    assert.match(first.job.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const lost = jobs.resolveLost(null, [], T0);
    const foreign = jobs.statusFor('other', first.job.id, lost, T0);
    const missing = jobs.statusFor('other', 'no-such-job', lost, T0);
    assert.equal(foreign.http, 404);
    assert.deepEqual(foreign.body, missing.body);
    const image = jobs.acceptLong('pic', { key: 'nano-banana', kind: 'image' }, 0, T0);
    assert.equal(image.sync, true);
    assert.equal(jobs.isLongModel({ kind: 'video', key: 'wan' }), true);
    assert.equal(jobs.isLongModel({ kind: 'audio', key: 'suno' }), true);
    assert.equal(jobs.isLongModel({ kind: 'audio', key: 'qwen3-tts' }), true);
    assert.equal(jobs.isLongModel({ kind: 'audio', key: 'qwen3-tts-flash' }), false);
    assert.equal(jobs.isLongModel({ kind: 'text', key: 'flash' }), false);
    assert.equal(jobs.isLongModel({ kind: 'image', key: 'nano-banana' }), false);
    const catalog = require('./catalog');
    catalog.BASE_MODELS.forEach(model => {
        const long = model.kind === 'video' || model.key === 'suno' || model.key === 'qwen3-tts';
        assert.equal(jobs.isLongModel(model), long, model.key);
    });
});

test('готовые и ошибочные задачи стираются через 30 минут, живая остаётся', () => {
    const done = jobs.openJob('u', { modelKey: 'wan', kind: 'video', expectedMs: 1000 }, T0);
    jobs.finishJob(done.job, { workId: 1 }, T0 + 1000);
    jobs.sweepJobs(T0 + 1000 + jobs.KEEP_MS - 1);
    assert.ok(jobs.jobForUser('u', done.job.id));
    jobs.sweepJobs(T0 + 1000 + jobs.KEEP_MS);
    assert.equal(jobs.jobForUser('u', done.job.id), null);

    const live = jobs.openJob('v', { modelKey: 'wan', kind: 'video', expectedMs: 1000 }, T0);
    jobs.sweepJobs(T0 + 24 * 60 * 60 * 1000);
    assert.equal(jobs.activeJob('v').id, live.job.id);
});

test('процент растёт и не доходит до 100, мало данных берёт запас', () => {
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
        const value = jobs.percent(i * 30000, jobs.DEFAULT_VIDEO_MS);
        assert.ok(value >= prev);
        assert.ok(value <= 95);
        prev = value;
    }
    assert.equal(jobs.percent(jobs.DEFAULT_VIDEO_MS * 5, jobs.DEFAULT_VIDEO_MS), 95);
    assert.ok(jobs.percent(0, jobs.DEFAULT_VIDEO_MS) < 95);
    assert.equal(jobs.expectedMs('video', []), jobs.DEFAULT_VIDEO_MS);
    assert.equal(jobs.expectedMs('video', [10, 20]), jobs.DEFAULT_VIDEO_MS);
    assert.equal(jobs.expectedMs('mystery', []), jobs.DEFAULT_LONG_MS);
    assert.equal(jobs.expectedMs('suno', [5]), jobs.DEFAULT_LONG_MS);
    assert.equal(jobs.expectedMs('video', [100, 200, 300]), 200000);
    assert.equal(jobs.expectedMs('video', [10, 30, 50, 70]), 40000);
    assert.equal(jobs.remainLabel(0, 120000), 'примерно осталось 2 мин');
    assert.equal(jobs.remainLabel(90000, 120000), 'примерно осталось меньше минуты');
    const line = jobs.chatProgressLine({ kind: 'video', modelName: 'Wan 3.0', elapsedMs: 60000, expectedMs: 100000 });
    assert.match(line, /🎬 Генерирую видео/);
    assert.match(line, /Модель: Wan 3\.0/);
    assert.match(line, /██████░░░░ Около 60%/);
    assert.match(line, /Осталось примерно 40%/);
    assert.equal(line.includes('100%'), false);
    const late = jobs.chatProgressLine({ kind: 'audio', modelName: 'Suno', elapsedMs: 130000, expectedMs: 100000 });
    assert.match(late, /🎵 Генерирую музыку/);
    assert.match(late, /Около 95%/);
    assert.match(late, /Занимает дольше обычного/);
    assert.equal(late.includes('100%'), false);
});

test('после рестарта подходит только та же модель и тот же вид, берётся последняя', () => {
    const since = T0 - 60 * 1000;
    const want = { kind: 'video', model: 'Wan' };
    const unknown = jobs.statusFor('u', 'missing', jobs.resolveLost(null, [], T0), T0);
    assert.equal(unknown.http, 404);
    assert.equal(unknown.body.error, jobs.RESTART_MISSED);

    const old = jobs.resolveLost(T0 - 31 * 60 * 1000, [
        { id: 8, kind: 'video', model: 'Wan', created_at: new Date(T0 - 1000) }
    ], want, T0);
    assert.equal(old.error, jobs.RESTART_MISSED);

    const saved = jobs.resolveLost(since, [
        { id: 4, kind: 'video', model: 'Wan', created_at: new Date(since - 1000) },
        { id: 7, kind: 'image', model: 'Wan', created_at: new Date(since + 400) },
        { id: 8, kind: 'video', model: 'Другая', created_at: new Date(since + 800) },
        { id: 10, kind: 'video', model: 'Wan', prompt: 'море', created_at: new Date(since + 1000) },
        { id: 12, kind: 'video', model: 'Wan', created_at: new Date(since + 2000) }
    ], want, T0);
    assert.equal(saved.status, 'done');
    assert.equal(saved.workId, 12);
    const done = jobs.statusFor('u', 'missing', saved, T0);
    assert.equal(done.http, 200);
    assert.equal(done.body.restarted, true);
    assert.equal(done.body.workId, 12);
    assert.equal(done.body.modelName, 'Wan');

    const otherKind = jobs.resolveLost(since, [
        { id: 3, kind: 'image', model: 'Wan', created_at: new Date(since + 1000) }
    ], want, T0);
    assert.equal(otherKind.status, 'restart');
    const otherModel = jobs.resolveLost(since, [
        { id: 3, kind: 'video', model: 'Suno', created_at: new Date(since + 1000) }
    ], want, T0);
    assert.equal(otherModel.status, 'restart');
    const unnamed = jobs.resolveLost(since, [
        { id: 3, kind: 'video', model: 'Wan', created_at: new Date(since + 1000) }
    ], { kind: 'video' }, T0);
    assert.equal(unnamed.error, jobs.RESTART_MISSED);
    assert.equal(unnamed.error.includes('не списаны'), false);
});

test('маршруты генерации требуют пользователя и отдают 202', () => {
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const activeAt = server.indexOf("app.get('/api/generate/active', requireUser");
    const jobAt = server.indexOf("app.get('/api/generate/:jobId', requireUser");
    assert.ok(activeAt > 0);
    assert.ok(jobAt > activeAt);
    assert.match(server, /app\.post\('\/api\/client-log', requireUser/);
    assert.match(server, /allowClientLog/);
    assert.match(server, /clipClientLog/);
    assert.match(server, /status\(429\)/);
    assert.match(server, /req\.query\.kind/);
    assert.match(server, /req\.query\.model/);
    assert.match(server, /slowAudioNote/);
    assert.match(server, /status\(202\)/);
    assert.match(server, /genJobs\.isLongModel/);
    assert.match(server, /genJobs\.statusFor/);
    assert.match(server, /await gen\.run\(/);
    const branch = server.slice(server.indexOf('if (genJobs.isLongModel'), server.indexOf('const genStarted'));
    assert.equal(branch.includes('generateForWeb'), false);
    assert.match(branch, /slimGeneration\(out/);
    assert.match(server, /out\.buffer = null/);
    assert.match(server, /out\.extra = null/);
    assert.equal(server.includes('listWorks(req.userId, 10)'), false);
    const generate = fs.readFileSync(path.join(__dirname, 'generate.js'), 'utf8');
    assert.match(generate, /workId = await db\.saveWork/);
    assert.equal(generate.includes('creditsSafe'), false);
    const db = fs.readFileSync(path.join(__dirname, 'db.js'), 'utf8');
    assert.match(db, /CREATE TABLE IF NOT EXISTS gen_durations/);
    assert.match(db, /gen_durations_model_idx/);
    const jobsSrc = fs.readFileSync(path.join(__dirname, 'gen-jobs.js'), 'utf8');
    assert.match(jobsSrc, /\.catch\(error =>/);
});

test('опрос: один таймер, таймаут, три сбоя и пауза до 15 секунд', () => {
    const ny = require('../public/gen-client');
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const idle = { inFlight: false, visible: true, misses: 0, delay: ny.POLL_START_MS, waiting: true };
    const tick = ny.nextPoll(idle, 'tick');
    assert.equal(tick.request, true);
    assert.equal(tick.inFlight, true);
    const skipped = ny.nextPoll(tick, 'tick');
    assert.equal(skipped.request, false);
    assert.equal(skipped.arm, null);
    const hidden = ny.nextPoll(Object.assign({}, idle, { visible: false }), 'tick');
    assert.equal(hidden.request, false);
    assert.equal(hidden.arm, ny.POLL_START_MS);
    const shown = ny.nextPoll(hidden, 'show');
    assert.equal(shown.request, true);
    const busyShow = ny.nextPoll(tick, 'show');
    assert.equal(busyShow.request, false);
    const first = ny.nextPoll(idle, 'fail');
    assert.equal(first.note, '');
    assert.equal(first.stop, false);
    assert.equal(first.waiting, true);
    assert.equal(first.delay, 8000);
    const second = ny.nextPoll(first, 'fail');
    assert.equal(second.note, '');
    assert.equal(second.delay, ny.POLL_MAX_MS);
    const third = ny.nextPoll(second, 'fail');
    assert.equal(third.note, ny.POLL_NOTE);
    assert.equal(third.delay, ny.POLL_MAX_MS);
    assert.equal(third.stop, false);
    const back = ny.nextPoll(third, 'ok');
    assert.equal(back.misses, 0);
    assert.equal(back.delay, ny.POLL_START_MS);
    assert.equal(back.note, '');
    assert.equal(ny.nextPoll(idle, 'done').stop, true);
    assert.equal(ny.nextPoll(idle, 'error').request, false);
    assert.equal(ny.POLL_TIMEOUT_MS, 10000);
    assert.match(page, /nyGen\.nextPoll/);
    assert.match(page, /new AbortController/);
    assert.match(page, /nyGen\.POLL_TIMEOUT_MS/);
    assert.match(page, /visibilitychange/);
    assert.match(page, /localStorage/);
    assert.match(page, /ny_gen_job_/);
    assert.match(page, /kind: kind/);
    assert.match(page, /Генерация идёт/);
    const viewGen = page.slice(page.indexOf('function viewGen()'), page.indexOf('function viewModels()'));
    const viewWorks = page.slice(page.indexOf('function viewWorks()'), page.indexOf('function viewHist()'));
    const draw = page.slice(page.indexOf('function draw('), page.indexOf('function vkAdmin('));
    assert.equal(viewGen.includes('setInterval'), false);
    assert.equal(viewGen.includes('setTimeout'), false);
    assert.equal(viewWorks.includes('setInterval'), false);
    assert.equal(draw.includes('setInterval'), false);
    assert.equal(page.split('genPollTimer = setTimeout').length, 2);
});

test('реестр не хранит base64, фраза про кредиты только при подтверждении', () => {
    const opened = jobs.openJob('u', { modelKey: 'wan', kind: 'video', expectedMs: 1000 }, T0);
    jobs.finishJob(opened.job, {
        workId: 3,
        type: 'video',
        media: 'data:video/mp4;base64,AAAA',
        buffer: Buffer.from('video'),
        extra: [Buffer.from('more')]
    }, T0 + 1000);
    const packed = JSON.stringify(jobs.viewJob(opened.job, T0 + 1000));
    assert.equal(packed.includes('base64'), false);
    assert.equal(packed.includes('AAAA'), false);
    assert.equal(opened.job.media, undefined);
    assert.equal(opened.job.buffer, undefined);

    const quiet = jobs.taskError({ code: 'user' }, 'Не получилось. Кредиты не списаны. Попробуйте ещё раз.');
    assert.equal(quiet.text, 'Не получилось. Кредиты не списаны. Попробуйте ещё раз.');
    assert.equal(quiet.creditsSafe, true);
    const refunded = jobs.taskError({ creditsSafe: true, code: 'image' }, 'Фото не подошло');
    assert.equal(refunded.text, 'Фото не подошло');
    const early = jobs.taskError({ code: 'no_credits' }, 'Не хватает кредитов');
    assert.equal(early.text, 'Не хватает кредитов');
    const unsure = jobs.taskError({ code: 'user' }, 'Сервис занят');
    assert.equal(unsure.text, 'Сервис занят');
    assert.equal(unsure.creditsSafe, false);
});

test('журнал клиента не чаще пяти раз в минуту и не длиннее 300 символов', () => {
    for (let i = 0; i < 5; i++) assert.equal(jobs.allowClientLog('u', T0 + i), true);
    assert.equal(jobs.allowClientLog('u', T0 + 5), false);
    assert.equal(jobs.allowClientLog('other', T0 + 5), true);
    assert.equal(jobs.allowClientLog('u', T0 + 60000), true);
    const long = 'я'.repeat(301);
    const clipped = jobs.clipClientLog('  ' + long + '  ');
    assert.equal(clipped.length, 300);
    assert.equal(jobs.clipClientLog('коротко').length < 300, true);
});

test('кнопки результата есть только при workId', () => {
    const ny = require('../public/gen-client');
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    for (const type of ['image', 'video', 'audio']) {
        const shown = ny.resultChrome({ type, workId: 4 });
        assert.equal(shown.buttons, true);
        assert.equal(shown.warning, '');
        const hidden = ny.resultChrome({ type, media: 'data:x' });
        assert.equal(hidden.buttons, false);
        assert.equal(hidden.warning, ny.UNSAVED_FILE);
    }
    assert.equal(ny.resultChrome({ type: 'text', workId: 4 }).buttons, false);
    assert.equal(ny.resultChrome({ type: 'text', workId: 4 }).warning, '');
    const card = page.slice(page.indexOf('function workCard('), page.indexOf('function viewWorks()'));
    const render = page.slice(page.indexOf('function renderResult('), page.indexOf('async function subscribeMail('));
    const works = page.slice(page.indexOf('function viewWorks()'), page.indexOf('function viewHist()'));
    const viewGen = page.slice(page.indexOf('function viewGen()'), page.indexOf('function viewModels()'));
    const viewTpl = page.slice(page.indexOf('function viewTplRun()'), page.indexOf('function ensureWorks('));
    assert.match(card, /Сохранить/);
    assert.match(card, /Прислать в чат/);
    assert.match(card, /Открыть/);
    assert.match(card, /data-save=/);
    assert.match(card, /data-send=/);
    assert.match(card, /data-open=/);
    assert.match(card, /savehint/);
    assert.match(card, /savestate/);
    assert.match(render, /nyGen\.resultChrome/);
    assert.match(render, /chrome\.buttons/);
    assert.match(render, /workCard\(/);
    assert.match(render, /Открыть в «Мои работы»/);
    assert.match(render, /data-go="hist"/);
    assert.match(works, /works\.map\(workCard\)/);
    assert.match(viewGen, /renderResult\(/);
    assert.match(viewTpl, /renderResult\(/);
    assert.equal(works.includes('data-save'), false);
    assert.equal(render.includes('function saveWorkFile'), false);
    assert.equal(render.includes('data-save'), false);
});

test('/api/generate отвечает 202 видео и Suno и синхронно картинке и Qwen', () => {
    const video = jobs.acceptLong('va', { key: 'wan', kind: 'video', name: 'Wan' }, 360000, T0);
    const suno = jobs.acceptLong('vb', { key: 'suno', kind: 'audio', name: 'Suno' }, 120000, T0);
    const image = jobs.acceptLong('vc', { key: 'nano-banana', kind: 'image', name: 'Картинка' }, 0, T0);
    const qwen = jobs.acceptLong('vd', { key: 'qwen3-tts', kind: 'audio', name: 'Qwen' }, 0, T0);
    const flash = jobs.acceptLong('ve', { key: 'qwen3-tts-flash', kind: 'audio', name: 'Qwen Flash' }, 0, T0);
    assert.equal(video.http, 202);
    assert.equal(video.body.kind, 'video');
    assert.equal(video.body.modelName, 'Wan');
    assert.equal(suno.http, 202);
    assert.equal(suno.body.modelName, 'Suno');
    assert.equal(image.sync, true);
    assert.equal(image.http, 200);
    assert.equal(qwen.http, 202);
    assert.equal(qwen.sync, undefined);
    assert.equal(flash.sync, true);
    assert.equal(jobs.isLongModel({ kind: 'video', key: 'wan' }), true);
    assert.equal(jobs.isLongModel({ kind: 'audio', key: 'suno' }), true);
    assert.equal(jobs.slowAudioNote({ kind: 'audio', key: 'qwen3-tts' }, 61), '');
    assert.equal(jobs.slowAudioNote({ kind: 'audio', key: 'other-audio' }, 61), 'аудио other-audio заняло 61 с');
    assert.equal(jobs.slowAudioNote({ kind: 'audio', key: 'qwen3-tts-flash' }, 60), '');
    assert.equal(jobs.slowAudioNote({ kind: 'audio', key: 'suno' }, 90), '');
    assert.equal(jobs.slowAudioNote({ kind: 'video', key: 'wan' }, 90), '');
});

test('ошибка фона переводит задачу в error и не остаётся необработанной', async () => {
    const opened = jobs.openJob('bg', { modelKey: 'wan', kind: 'video', expectedMs: 1000 }, T0);
    await new Promise(resolve => {
        jobs.launchJob(opened.job, async () => { throw new Error('обрыв'); }, {
            fail: () => { throw new Error('сбой текста'); }
        });
        setTimeout(resolve, 30);
    });
    assert.equal(opened.job.status, 'error');
    assert.equal(opened.job.error, 'Ошибка');
});

test('шаблон с видео идёт тем же путём 202, опроса и workId', () => {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const route = server.slice(server.indexOf("app.post('/api/generate'"), server.indexOf("app.post('/api/transfer'"));
    const tplAt = route.indexOf('if (body.templateId)');
    const longAt = route.indexOf('if (genJobs.isLongModel(liveModel)');
    assert.ok(tplAt > 0 && longAt > tplAt);
    assert.match(route.slice(tplAt, longAt), /modelKey = tpl\.model/);
    const branch = route.slice(longAt, route.indexOf('const genStarted'));
    assert.match(branch, /status\(202\)/);
    assert.match(branch, /await gen\.run\(/);
    assert.match(branch, /slimGeneration\(out/);
    assert.match(server, /workId: out && out\.workId/);
    assert.match(server, /saved: savedWorkIds\(out\)/);
    assert.equal(jobs.isLongModel({ kind: 'video', key: 'wan' }), true);
    const tplFn = page.slice(page.indexOf('async function generateTemplate()'), page.indexOf('function payHost('));
    assert.match(tplFn, /t\.category === 'video'/);
    assert.match(tplFn, /templateId:t\.id/);
    assert.match(tplFn, /sync: !genAsyncOn\(\)/);
    assert.match(tplFn, /r\.status === 202 && takeGenPayload\(d\)/);
    const take = page.slice(page.indexOf('function takeGenPayload('), page.indexOf('async function pollGen('));
    assert.match(take, /adoptGenJob/);
    assert.match(take, /showGenDone/);
    const done = page.slice(page.indexOf('function showGenDone('), page.indexOf('function takeGenPayload('));
    assert.match(done, /workId: job\.workId/);
});

test('без nyGen генерация остаётся синхронной и не падает', () => {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const genClientAt = page.indexOf('<script src="/gen-client.js"></script>');
    const saveAt = page.indexOf('<script src="/save-work.js"></script>');
    const generateAt = page.indexOf('async function generate()');
    const templateAt = page.indexOf('async function generateTemplate()');
    assert.ok(genClientAt > 0 && saveAt > genClientAt);
    assert.ok(generateAt > saveAt && templateAt > saveAt);
    const src = page.slice(page.indexOf('function genAsyncOn()'), page.indexOf('function renderResult('));
    const genAsyncOn = new Function(src + '\nreturn genAsyncOn;')();
    const previous = global.window;
    try {
        global.window = {};
        assert.equal(genAsyncOn(), false);
        global.window = { nyGen: { nextPoll() {}, resultChrome() {} } };
        assert.equal(genAsyncOn(), true);
        global.window = { nyGen: {} };
        assert.equal(genAsyncOn(), false);
    } finally {
        global.window = previous;
    }
    assert.match(page.slice(generateAt, page.indexOf('async function sendTransfer(')), /sync: !genAsyncOn\(\)/);
    assert.match(page.slice(templateAt, page.indexOf('function payHost(')), /sync: !genAsyncOn\(\)/);
    assert.match(server, /isLongModel\(liveModel\) && !body\.sync/);
    assert.match(page, /if \(!genAsyncOn\(\)\) \{ stopGenPoll\(\); return; \}/);
    const render = page.slice(page.indexOf('function renderResult('), page.indexOf('async function subscribeMail('));
    assert.match(render, /genAsyncOn\(\) \? nyGen\.resultChrome/);
    assert.match(render, /r\.media && r\.type==='image'/);
});

test('run возвращает деньги один раз и не делает возврат до списания', async () => {
    const db = require('./db');
    const gen = require('./generate');
    const prev = {
        beginGenCharge: db.beginGenCharge,
        markGenRefundDue: db.markGenRefundDue,
        markGenSucceeded: db.markGenSucceeded,
        refundGenCharge: db.refundGenCharge,
        scheduleGenMark: db.scheduleGenMark,
        recordGeneration: db.recordGeneration,
        setCurrentModel: db.setCurrentModel,
        saveWork: db.saveWork
    };
    const calls = [];
    db.recordGeneration = async () => {};
    db.setCurrentModel = async () => {};
    db.saveWork = async () => 1;
    db.scheduleGenMark = () => {};
    db.markGenRefundDue = async (id) => {
        calls.push(['due', id]);
        return { ok: true, status: 'refund_due', amount: 30 };
    };
    db.refundGenCharge = async (id) => {
        calls.push(['refund', id, 30, 'Возврат · генерация не вышла']);
        return { ok: true, status: 'refunded', amount: 30, balance: 100 };
    };
    db.markGenSucceeded = async () => ({ ok: true, status: 'succeeded' });
    const model = { key: 'm', name: 'Модель', provider: 'other' };
    try {
        calls.length = 0;
        db.beginGenCharge = async ({ id, userId, amount, reason }) => {
            calls.push(['debit', String(userId), amount, reason, id]);
            return { ok: true, created: true, status: 'open', balance: 70 };
        };
        await assert.rejects(() => gen.run({
            userId: 'pay-after',
            prompt: 'ролик',
            model,
            plugin: { processRequest: async () => { throw new Error('сеть'); } },
            charge: 30,
            keepModel: true
        }));
        const debits = calls.filter(row => row[0] === 'debit');
        const refunds = calls.filter(row => row[0] === 'refund');
        assert.equal(debits.length, 1);
        assert.equal(debits[0][2], 30);
        assert.equal(refunds.length, 1);
        assert.equal(refunds[0][2], 30);

        calls.length = 0;
        await assert.rejects(() => gen.run({
            userId: 'pay-zero',
            prompt: 'ролик',
            model,
            plugin: { processRequest: async () => { throw new Error('сеть'); } },
            charge: 0,
            keepModel: true
        }));
        assert.equal(calls.filter(row => row[0] === 'debit').length, 0);
        assert.equal(calls.filter(row => row[0] === 'refund').length, 0);

        calls.length = 0;
        db.beginGenCharge = async ({ userId, amount, reason }) => {
            calls.push(['debit', String(userId), amount, reason]);
            return { ok: false, code: 'no_credits' };
        };
        await assert.rejects(() => gen.run({
            userId: 'pay-before',
            prompt: 'ролик',
            model,
            plugin: { processRequest: async () => { throw new Error('сюда нельзя'); } },
            charge: 30,
            keepModel: true
        }));
        assert.equal(calls.filter(row => row[0] === 'debit').length, 1);
        assert.equal(calls.filter(row => row[0] === 'refund').length, 0);
        assert.equal(calls.filter(row => row[0] === 'due').length, 0);
    } finally {
        Object.assign(db, prev);
    }
});

test('workId возвращается для всех типов, если saveWork дал id', async () => {
    const db = require('./db');
    const gen = require('./generate');
    const prev = {
        debitBalance: db.debitBalance,
        updateBalance: db.updateBalance,
        recordGeneration: db.recordGeneration,
        setCurrentModel: db.setCurrentModel,
        saveWork: db.saveWork
    };
    let seq = 100;
    db.debitBalance = async () => ({ ok: true, balance: 9 });
    db.updateBalance = async () => 9;
    db.recordGeneration = async () => {};
    db.setCurrentModel = async () => {};
    db.saveWork = async (id, input) => {
        seq += 1;
        return seq;
    };
    try {
        for (const type of ['image', 'text', 'video', 'audio']) {
            const before = seq;
            const out = await gen.run({
                userId: 'work-' + type,
                prompt: 'привет',
                model: { key: 'm', name: 'Модель', provider: 'other' },
                plugin: { processRequest: async () => ({ type, text: 'ok', buffer: Buffer.from('x') }) },
                charge: 0,
                keepModel: true
            });
            assert.equal(out.type, type);
            assert.equal(out.workId, before + 1);
        }
    } finally {
        Object.assign(db, prev);
    }
});

test('ошибка автоотправки не меняет готовую задачу', async () => {
    const opened = jobs.openJob('auto', { modelKey: 'wan', kind: 'video', expectedMs: 1000 }, T0);
    let thrown = null;
    jobs.launchJob(opened.job, async () => ({ workId: 41, type: 'video', cost: 12, balance: 30 }), {
        onDone: () => { throw new Error('ВК не принял файл'); }
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const view = jobs.viewJob(opened.job);
    assert.equal(view.status, 'done');
    assert.equal(view.workId, 41);
    assert.equal(view.cost, 12);
    assert.equal(view.balance, 30);
    assert.equal(thrown, null);
});
