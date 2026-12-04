const crypto = require('crypto');
const videoWait = require('./video-wait');

const KEEP_MS = 30 * 60 * 1000;
const WINDOW_MS = 30 * 60 * 1000;
const DEFAULT_VIDEO_MS = 6 * 60 * 1000;
const DEFAULT_LONG_MS = 2 * 60 * 1000;
const MIN_SAMPLES = 3;

const RESTART_LOST = 'Сервер перезапустился. Генерация прервалась, кредиты на месте.';
const RESTART_CHARGED = 'Сервер перезапустился во время генерации. Кредиты уже списаны, готового файла нет. Напишите в поддержку.';
const RESTART_UNKNOWN = 'Сервер перезапустился. Откройте «Мои работы». Если ролика нет, проверьте баланс и напишите в поддержку.';

const jobs = new Map();
const activeByUser = new Map();

function isLong(model) {
    if (!model) return false;
    if (model.kind === 'video') return true;
    return model.key === 'suno';
}

function expectedMs(pace, samples) {
    const list = (Array.isArray(samples) ? samples : []).map(Number).filter(n => n > 0);
    if (list.length >= MIN_SAMPLES) {
        const sorted = list.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        return Math.max(1000, Math.round(median * 1000));
    }
    return pace === 'video' ? DEFAULT_VIDEO_MS : DEFAULT_LONG_MS;
}

function percent(elapsedMs, expected) {
    const elapsed = Math.max(0, Number(elapsedMs) || 0);
    const span = Math.max(1, Number(expected) || 1);
    return Math.min(95, Math.floor((elapsed / span) * 100));
}

function remainLabel(elapsedMs, expected) {
    const left = Math.max(0, (Number(expected) || 0) - (Number(elapsedMs) || 0));
    if (left < 60000) return 'примерно осталось меньше минуты';
    return 'примерно осталось ' + Math.ceil(left / 60000) + ' мин';
}

function makeId() {
    return crypto.randomBytes(12).toString('hex');
}

function running(job) {
    return !!(job && (job.status === 'queued' || job.status === 'processing'));
}

function openJob(userId, meta, now) {
    const id = String(userId);
    const current = activeByUser.get(id);
    if (current) {
        const job = jobs.get(current);
        if (running(job)) return { job, created: false };
    }
    const t = Number(now) || Date.now();
    const job = {
        id: makeId(),
        userId: id,
        status: 'queued',
        modelKey: meta && meta.modelKey || '',
        kind: meta && meta.kind || '',
        expectedMs: Math.max(1000, Number(meta && meta.expectedMs) || DEFAULT_LONG_MS),
        startedAt: t,
        type: '',
        text: '',
        workId: null,
        balance: null,
        cost: null,
        error: null,
        finishedAt: 0
    };
    jobs.set(job.id, job);
    activeByUser.set(id, job.id);
    return { job, created: true };
}

function acceptLong(userId, model, expected, now) {
    if (!isLong(model)) return { http: 200, sync: true };
    const runningJob = activeJob(userId);
    if (runningJob) {
        return { http: 202, created: false, job: runningJob, body: Object.assign({ ok: true }, viewJob(runningJob, now)) };
    }
    const opened = openJob(userId, {
        modelKey: model.key,
        kind: model.kind,
        expectedMs: expected
    }, now);
    return { http: 202, created: opened.created, job: opened.job, body: Object.assign({ ok: true }, viewJob(opened.job, now)) };
}

function markProcessing(job) {
    if (!job || job.status !== 'queued') return;
    job.status = 'processing';
}

function clearActive(job) {
    if (activeByUser.get(job.userId) === job.id) activeByUser.delete(job.userId);
}

function finishJob(job, result, now) {
    const done = result || {};
    job.status = 'done';
    job.workId = done.workId || null;
    job.balance = done.balance == null ? null : done.balance;
    job.cost = done.cost == null ? null : done.cost;
    job.type = done.type || job.kind || '';
    job.text = done.text || '';
    job.error = null;
    job.finishedAt = Number(now) || Date.now();
    clearActive(job);
}

function failJob(job, message, now) {
    job.status = 'error';
    job.error = String(message || 'Ошибка');
    job.finishedAt = Number(now) || Date.now();
    clearActive(job);
}

function launchJob(job, run, hooks) {
    const hook = hooks || {};
    const started = job.startedAt;
    markProcessing(job);
    Promise.resolve()
        .then(() => run())
        .then(result => {
            finishJob(job, result || {});
            const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
            try { if (hook.onSeconds) hook.onSeconds(seconds, result); } catch (e) {}
            try { if (hook.onDone) hook.onDone(result, seconds); } catch (e) {}
        })
        .catch(error => {
            const message = hook.message ? hook.message(error) : ((error && error.message) || 'Ошибка');
            failJob(job, message);
            try { if (hook.onError) hook.onError(error); } catch (e) {}
        });
}

function jobForUser(userId, jobId) {
    const job = jobs.get(String(jobId || ''));
    if (!job || job.userId !== String(userId)) return null;
    return job;
}

function activeJob(userId) {
    const id = activeByUser.get(String(userId));
    if (!id) return null;
    const job = jobs.get(id);
    if (!running(job)) {
        activeByUser.delete(String(userId));
        return null;
    }
    return job;
}

function viewJob(job, now) {
    const t = Number(now) || Date.now();
    const elapsedMs = Math.max(0, t - job.startedAt);
    const live = running(job);
    const out = {
        jobId: job.id,
        status: job.status,
        startedAt: job.startedAt,
        elapsedMs,
        expectedMs: job.expectedMs,
        kind: job.kind,
        type: job.type || job.kind || '',
        text: job.text || '',
        workId: job.workId || null,
        balance: job.balance == null ? null : job.balance,
        cost: job.cost == null ? null : job.cost,
        error: job.error || null,
        line: live ? videoWait.line(elapsedMs) : ''
    };
    if (live) {
        out.percent = percent(elapsedMs, job.expectedMs);
        out.remain = remainLabel(elapsedMs, job.expectedMs);
    }
    return out;
}

function sweepJobs(now) {
    const t = Number(now) || Date.now();
    for (const [id, job] of jobs) {
        if (!job.finishedAt) continue;
        if (job.status !== 'done' && job.status !== 'error') continue;
        if (t - job.finishedAt >= KEEP_MS) jobs.delete(id);
    }
}

function stamp(value) {
    if (value instanceof Date) return value.getTime();
    const n = new Date(value).getTime();
    return Number.isFinite(n) ? n : 0;
}

function isGenReason(reason) {
    const text = String(reason || '');
    return text.startsWith('Генерация ·') || text.startsWith('Шаблон ·');
}

function isRefund(row) {
    return String(row && row.reason || '') === 'Возврат · генерация не вышла' && Number(row.delta) > 0;
}

function after(row, other) {
    if (row.id != null && other.id != null) return Number(row.id) > Number(other.id);
    return stamp(row.created_at) > stamp(other.created_at);
}

function resolveLost(startedAt, works, history, now) {
    const t = Number(now) || Date.now();
    const since = Number(startedAt);
    if (!Number.isFinite(since) || since <= 0 || since > t + 5000 || t - since > WINDOW_MS) {
        return { status: 'restart', error: RESTART_UNKNOWN };
    }
    const made = (works || [])
        .filter(item => stamp(item.created_at) >= since && item.id)
        .sort((a, b) => Number(a.id) - Number(b.id));
    if (made.length) return { status: 'done', workId: made[0].id, kind: made[0].kind || '' };
    const rows = history || [];
    const debits = rows.filter(row => stamp(row.created_at) >= since && Number(row.delta) < 0 && isGenReason(row.reason));
    let open = false;
    for (const debit of debits) {
        if (!rows.some(row => isRefund(row) && after(row, debit))) open = true;
    }
    return { status: 'restart', error: open ? RESTART_CHARGED : RESTART_LOST };
}

function statusFor(userId, jobId, lost, now) {
    sweepJobs(now);
    const job = jobForUser(userId, jobId);
    if (job) return { http: 200, body: Object.assign({ ok: true }, viewJob(job, now)) };
    const found = lost || { status: 'restart', error: RESTART_UNKNOWN };
    if (found.status === 'done') {
        return {
            http: 200,
            body: {
                ok: true,
                status: 'done',
                workId: found.workId,
                kind: found.kind || '',
                type: found.kind || '',
                restarted: true
            }
        };
    }
    return { http: 404, body: { ok: false, status: 'restart', error: found.error || RESTART_UNKNOWN } };
}

function resetJobs() {
    jobs.clear();
    activeByUser.clear();
}

module.exports = {
    KEEP_MS,
    DEFAULT_VIDEO_MS,
    DEFAULT_LONG_MS,
    RESTART_LOST,
    RESTART_CHARGED,
    RESTART_UNKNOWN,
    isLong,
    expectedMs,
    percent,
    remainLabel,
    openJob,
    acceptLong,
    markProcessing,
    finishJob,
    failJob,
    launchJob,
    jobForUser,
    activeJob,
    viewJob,
    sweepJobs,
    resolveLost,
    statusFor,
    resetJobs
};
