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
    const foreign = jobs.statusFor('other', first.job.id, jobs.resolveLost(null, [], [], T0), T0);
    assert.equal(foreign.http, 404);
    const image = jobs.acceptLong('pic', { key: 'nano-banana', kind: 'image' }, 0, T0);
    assert.equal(image.sync, true);
    assert.equal(jobs.isLong({ kind: 'audio', key: 'qwen3-tts' }), false);
    assert.equal(jobs.isLong({ kind: 'audio', key: 'qwen3-tts-flash' }), false);
    assert.equal(jobs.isLong({ kind: 'text', key: 'flash' }), false);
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
});

test('после рестарта 404 говорит правду по работам и истории', () => {
    const since = T0 - 60 * 1000;
    const unknown = jobs.statusFor('u', 'missing', jobs.resolveLost(null, [], [], T0), T0);
    assert.equal(unknown.http, 404);
    assert.equal(unknown.body.error, jobs.RESTART_UNKNOWN);

    const old = jobs.statusFor('u', 'missing', jobs.resolveLost(T0 - 31 * 60 * 1000, [], [], T0), T0);
    assert.equal(old.body.error, jobs.RESTART_UNKNOWN);

    const saved = jobs.resolveLost(since, [
        { id: 4, created_at: new Date(since - 1000) },
        { id: 8, created_at: new Date(since + 1000) },
        { id: 9, created_at: new Date(since + 2000) }
    ], [], T0);
    assert.equal(saved.status, 'done');
    assert.equal(saved.workId, 8);
    const done = jobs.statusFor('u', 'missing', saved, T0);
    assert.equal(done.http, 200);
    assert.equal(done.body.restarted, true);
    assert.equal(done.body.workId, 8);

    const charged = jobs.resolveLost(since, [], [
        { id: 1, delta: -75, reason: 'Генерация · Wan 3.0 720p', created_at: new Date(since + 10) },
        { id: 2, delta: -30, reason: 'Перенос на сайт · a@b.c', created_at: new Date(since + 20) }
    ], T0);
    assert.equal(charged.error, jobs.RESTART_CHARGED);

    const returned = jobs.resolveLost(since, [], [
        { id: 1, delta: -30, reason: 'Шаблон · Клип', created_at: new Date(since + 10) },
        { id: 2, delta: 30, reason: 'Возврат · генерация не вышла', created_at: new Date(since + 20) }
    ], T0);
    assert.equal(returned.error, jobs.RESTART_LOST);

    const quiet = jobs.resolveLost(since, [], [
        { id: 3, delta: 100, reason: 'Пополнение ЮKassa', created_at: new Date(since + 10) }
    ], T0);
    assert.equal(quiet.error, jobs.RESTART_LOST);
});

test('маршруты генерации требуют пользователя и отдают 202', () => {
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const activeAt = server.indexOf("app.get('/api/generate/active', requireUser");
    const jobAt = server.indexOf("app.get('/api/generate/:jobId', requireUser");
    assert.ok(activeAt > 0);
    assert.ok(jobAt > activeAt);
    assert.match(server, /app\.post\('\/api\/client-log', requireUser/);
    assert.match(server, /status\(202\)/);
    assert.match(server, /genJobs\.statusFor/);
    assert.match(server, /listWorks\(req\.userId, 10\)/);
    const generate = fs.readFileSync(path.join(__dirname, 'generate.js'), 'utf8');
    assert.equal(generate.includes('workId'), false);
    const db = fs.readFileSync(path.join(__dirname, 'db.js'), 'utf8');
    assert.match(db, /CREATE TABLE IF NOT EXISTS gen_durations/);
    assert.match(db, /gen_durations_model_idx/);
});

test('опрос прогресса один и не живёт внутри экранов', () => {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    assert.match(page, /if \(genPollTimer\) return/);
    assert.match(page, /if \(genPollFlight\) return/);
    assert.match(page, /4000/);
    assert.match(page, /Генерация идёт/);
    assert.match(page, /Можно свернуть приложение, результат появится в «Мои работы»/);
    const viewGen = page.slice(page.indexOf('function viewGen()'), page.indexOf('function viewModels()'));
    const viewWorks = page.slice(page.indexOf('function viewWorks()'), page.indexOf('function viewHist()'));
    assert.equal(viewGen.includes('setInterval'), false);
    assert.equal(viewWorks.includes('setInterval'), false);
    assert.equal(page.split('genPollTimer = setInterval').length, 2);
});
