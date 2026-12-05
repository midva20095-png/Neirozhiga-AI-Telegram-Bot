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
    assert.equal(jobs.isLongModel({ kind: 'audio', key: 'qwen3-tts' }), false);
    assert.equal(jobs.isLongModel({ kind: 'audio', key: 'qwen3-tts-flash' }), false);
    assert.equal(jobs.isLongModel({ kind: 'text', key: 'flash' }), false);
    assert.equal(jobs.isLongModel({ kind: 'image', key: 'nano-banana' }), false);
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

test('после рестарта работа находится по времени, без разбора истории', () => {
    const since = T0 - 60 * 1000;
    const unknown = jobs.statusFor('u', 'missing', jobs.resolveLost(null, [], T0), T0);
    assert.equal(unknown.http, 404);
    assert.equal(unknown.body.error, jobs.RESTART_MISSED);

    const old = jobs.resolveLost(T0 - 31 * 60 * 1000, [
        { id: 8, kind: 'video', created_at: new Date(T0 - 1000) }
    ], T0);
    assert.equal(old.error, jobs.RESTART_MISSED);

    const saved = jobs.resolveLost(since, [
        { id: 4, kind: 'video', created_at: new Date(since - 1000) },
        { id: 8, kind: 'video', model: 'Wan', prompt: 'море', created_at: new Date(since + 1000) },
        { id: 9, kind: 'video', created_at: new Date(since + 2000) }
    ], T0);
    assert.equal(saved.status, 'done');
    assert.equal(saved.workId, 8);
    const done = jobs.statusFor('u', 'missing', saved, T0);
    assert.equal(done.http, 200);
    assert.equal(done.body.restarted, true);
    assert.equal(done.body.workId, 8);
    assert.equal(done.body.modelName, 'Wan');

    const empty = jobs.resolveLost(since, [], T0);
    assert.equal(empty.error, jobs.RESTART_MISSED);
    assert.equal(empty.error.includes('не списаны'), false);
    assert.equal(empty.error.includes('на месте'), false);
});

test('маршруты генерации требуют пользователя и отдают 202', () => {
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const activeAt = server.indexOf("app.get('/api/generate/active', requireUser");
    const jobAt = server.indexOf("app.get('/api/generate/:jobId', requireUser");
    assert.ok(activeAt > 0);
    assert.ok(jobAt > activeAt);
    assert.match(server, /app\.post\('\/api\/client-log', requireUser/);
    assert.match(server, /allowClientLog/);
    assert.match(server, /status\(429\)/);
    assert.match(server, /\.slice\(0, 300\)/);
    assert.match(server, /status\(202\)/);
    assert.match(server, /genJobs\.isLongModel/);
    assert.match(server, /genJobs\.statusFor/);
    assert.match(server, /await gen\.run\(/);
    assert.equal(server.includes('listWorks(req.userId, 10)'), false);
    const generate = fs.readFileSync(path.join(__dirname, 'generate.js'), 'utf8');
    assert.match(generate, /workId = await db\.saveWork/);
    assert.match(generate, /creditsSafe = true/);
    const db = fs.readFileSync(path.join(__dirname, 'db.js'), 'utf8');
    assert.match(db, /CREATE TABLE IF NOT EXISTS gen_durations/);
    assert.match(db, /gen_durations_model_idx/);
    const jobsSrc = fs.readFileSync(path.join(__dirname, 'gen-jobs.js'), 'utf8');
    assert.match(jobsSrc, /\.catch\(error =>/);
});

test('опрос прогресса один и не живёт внутри экранов', () => {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    assert.match(page, /if \(genPollOn\) return/);
    assert.match(page, /if \(genPollFlight\) return/);
    assert.match(page, /localStorage/);
    assert.match(page, /ny_gen_job_/);
    assert.match(page, /AbortController/);
    assert.match(page, /10000/);
    assert.match(page, /Нет связи, пробую снова…/);
    assert.match(page, /15000/);
    assert.match(page, /4000/);
    assert.match(page, /Генерация идёт/);
    assert.match(page, /Можно свернуть приложение, результат появится в «Мои работы»/);
    const viewGen = page.slice(page.indexOf('function viewGen()'), page.indexOf('function viewModels()'));
    const viewWorks = page.slice(page.indexOf('function viewWorks()'), page.indexOf('function viewHist()'));
    assert.equal(viewGen.includes('setInterval'), false);
    assert.equal(viewWorks.includes('setInterval'), false);
    assert.equal(page.includes('genPollTimer = setInterval'), false);
    assert.match(page, /genPollTimer = setTimeout/);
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
    assert.equal(quiet.creditsSafe, true);
    assert.equal(quiet.text.includes('Кредиты не списаны. Кредиты'), false);
    const refunded = jobs.taskError({ creditsSafe: true, code: 'image' }, 'Фото не подошло');
    assert.match(refunded.text, /Кредиты не списаны\.$/);
    const early = jobs.taskError({ code: 'no_credits' }, 'Не хватает кредитов');
    assert.match(early.text, /Кредиты не списаны\.$/);
    const unsure = jobs.taskError({ code: 'user' }, 'Сервис занят');
    assert.equal(unsure.creditsSafe, false);
    assert.equal(unsure.text.includes('не списаны'), false);
});

test('журнал клиента не чаще пяти раз в минуту', () => {
    for (let i = 0; i < 5; i++) assert.equal(jobs.allowClientLog('u', T0 + i), true);
    assert.equal(jobs.allowClientLog('u', T0 + 5), false);
    assert.equal(jobs.allowClientLog('other', T0 + 5), true);
    assert.equal(jobs.allowClientLog('u', T0 + 60000), true);
});

test('кнопки результата есть только при workId', () => {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const card = page.slice(page.indexOf('function workCard('), page.indexOf('function viewWorks()'));
    const render = page.slice(page.indexOf('function renderResult('), page.indexOf('async function subscribeMail('));
    const works = page.slice(page.indexOf('function viewWorks()'), page.indexOf('function viewHist()'));
    assert.match(card, /data-save=/);
    assert.match(card, /data-send=/);
    assert.match(card, /data-open=/);
    assert.match(card, /data-dl=/);
    assert.match(render, /if \(file && r\.workId\)/);
    assert.match(render, /workCard\(/);
    assert.match(render, /Открыть в «Мои работы»/);
    assert.match(render, /Файл не сохранился в «Мои работы»\. Скачайте его сразу или сгенерируйте заново/);
    assert.match(works, /works\.map\(workCard\)/);
    assert.equal(works.includes('data-save'), false);
    assert.equal(render.includes('function saveWorkFile'), false);
});
