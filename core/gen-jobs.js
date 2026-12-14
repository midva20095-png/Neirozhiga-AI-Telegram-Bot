const crypto = require('crypto');
const videoWait = require('./video-wait');

const KEEP_MS = 30 * 60 * 1000;
const WINDOW_MS = 30 * 60 * 1000;
const DEFAULT_VIDEO_MS = 6 * 60 * 1000;
const DEFAULT_LONG_MS = 2 * 60 * 1000;
const MIN_SAMPLES = 3;

const RESTART_MISSED = 'Сервер перезапустился, и результат не получен. Проверьте «Мои работы» и баланс. Если кредиты списаны, а видео нет, напишите в поддержку.';
const LONG_KINDS = ['video'];
const LONG_KEYS = ['suno', 'qwen3-tts'];

const jobs = new Map();
const activeByUser = new Map();
const clientLogs = new Map();

function isLongModel(model) {
    if (!model) return false;
    if (LONG_KINDS.indexOf(model.kind) >= 0) return true;
    return LONG_KEYS.indexOf(model.key) >= 0;
}

function expectedMs(pace, samples) {
    const list = (Array.isArray(samples) ? samples : []).map(Number).filter(n => n > 0);
    if (list.length >= MIN_SAMPLES) {
        const sorted = list.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        return Math.max(1000, Math.round(median * 1000));
    }
    if (pace === 'image') return 30000;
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

function chatProgressLine(spec) {
    const kind = spec?.kind === 'image' ? 'image' : spec?.kind === 'video' ? 'video' : (spec?.voice ? 'voice' : 'audio');
    const name = String(spec && spec.modelName || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Модель';
    const elapsed = Math.max(0, Number(spec && spec.elapsedMs) || 0);
    const expected = Math.max(1, Number(spec && spec.expectedMs) || 1);
    const value = percent(elapsed, expected);
    const filled = Math.min(9, Math.floor(value / 10));
    const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
    const title = kind === 'image' ? '🖼 Создаю изображение' : kind === 'video' ? '🎬 Генерирую видео' : kind === 'voice' ? '🎙 Озвучиваю текст' : '🎵 Генерирую музыку';
    if (spec?.stage) {
        const step = {
            upload: 'Загружаю исходные файлы',
            queued: 'Запрос в очереди',
            download: 'Получаю результат',
            sending: 'Отправляю результат'
        }[spec.stage] || title;
        const seconds = Math.floor(elapsed / 1000);
        const time = seconds < 60 ? seconds + ' с' : Math.floor(seconds / 60) + ' мин ' + (seconds % 60) + ' с';
        const note = elapsed > expected ? 'Дольше обычного' : 'Оценка по времени';
        return step + ' · ' + name + '\n' + bar + ' Около ' + value + '%\n' + note + ' · прошло ' + time;
    }
    const late = elapsed > expected;
    const tail = late
        ? 'Занимает дольше обычного.'
        : (value <= 0 ? 'Оценка по обычному времени.' : ('Осталось примерно ' + (100 - value) + '%.'));
    return title + '\n\nМодель: ' + name + '\n\n' + bar + ' Около ' + value + '%\n\n' + tail;
}

function makeId() {
    return crypto.randomUUID();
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
        modelName: meta && meta.modelName || '',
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
    if (!isLongModel(model)) return { http: 200, sync: true };
    const runningJob = activeJob(userId);
    if (runningJob) {
        return { http: 202, created: false, job: runningJob, body: Object.assign({ ok: true }, viewJob(runningJob, now)) };
    }
    const opened = openJob(userId, {
        modelKey: model.key,
        modelName: model.name || '',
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
    job.modelName = done.modelName || job.modelName || '';
    job.prompt = done.prompt || '';
    job.created_at = done.created_at || null;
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
            try {
                const message = hook.fail
                    ? hook.fail(error)
                    : (hook.message ? hook.message(error) : ((error && error.message) || 'Ошибка'));
                failJob(job, message);
                if (hook.onError) hook.onError(error);
            } catch (e) {
                try { failJob(job, 'Ошибка'); } catch (err) {}
            }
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
        modelName: job.modelName || '',
        prompt: job.prompt || '',
        created_at: job.created_at || null,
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

function resolveLost(startedAt, works, want, now) {
    let filter = want;
    let clock = now;
    if (typeof want === 'number') {
        clock = want;
        filter = null;
    }
    const t = Number(clock) || Date.now();
    const since = Number(startedAt);
    if (!Number.isFinite(since) || since <= 0 || since > t + 5000 || t - since > WINDOW_MS) {
        return { status: 'restart', error: RESTART_MISSED };
    }
    const kind = String(filter && filter.kind || '');
    const model = String(filter && filter.model || '').trim().slice(0, 80);
    if (!kind || !model) return { status: 'restart', error: RESTART_MISSED };
    const made = (works || [])
        .filter(item => {
            const at = stamp(item.created_at);
            return item.id && at >= since && t - at <= WINDOW_MS
                && String(item.kind || '') === kind
                && String(item.model || '').trim() === model;
        })
        .sort((a, b) => Number(b.id) - Number(a.id));
    if (!made.length) return { status: 'restart', error: RESTART_MISSED };
    const work = made[0];
    return {
        status: 'done',
        workId: work.id,
        kind: work.kind || '',
        model: work.model || '',
        prompt: work.prompt || '',
        created_at: work.created_at || null
    };
}

function taskError(error, userText) {
    const text = String(userText || (error && error.message) || 'Ошибка');
    return { text: text, creditsSafe: /не списаны/.test(text) };
}

function clipClientLog(message) {
    return String(message == null ? '' : message).replace(/\s+/g, ' ').trim().slice(0, 300);
}

function slowAudioNote(model, seconds) {
    if (!model || isLongModel(model) || model.kind !== 'audio') return '';
    const n = Math.round(Number(seconds) || 0);
    if (!(n > 60)) return '';
    return 'аудио ' + String(model.key || '') + ' заняло ' + n + ' с';
}

function allowClientLog(userId, now) {
    const id = String(userId || '');
    const t = Number(now) || Date.now();
    const prev = (clientLogs.get(id) || []).filter(at => t - at < 60000);
    if (prev.length >= 5) {
        clientLogs.set(id, prev);
        return false;
    }
    prev.push(t);
    clientLogs.set(id, prev);
    return true;
}

function statusFor(userId, jobId, lost, now) {
    sweepJobs(now);
    const job = jobForUser(userId, jobId);
    if (job) return { http: 200, body: Object.assign({ ok: true }, viewJob(job, now)) };
    const found = lost || { status: 'restart', error: RESTART_MISSED };
    if (found.status === 'done') {
        return {
            http: 200,
            body: {
                ok: true,
                status: 'done',
                workId: found.workId,
                kind: found.kind || '',
                type: found.kind || '',
                modelName: found.model || '',
                prompt: found.prompt || '',
                created_at: found.created_at || null,
                restarted: true
            }
        };
    }
    return { http: 404, body: { ok: false, status: 'restart', error: found.error || RESTART_MISSED } };
}

function resetJobs() {
    jobs.clear();
    activeByUser.clear();
    clientLogs.clear();
}

module.exports = {
    KEEP_MS,
    DEFAULT_VIDEO_MS,
    DEFAULT_LONG_MS,
    RESTART_MISSED,
    LONG_KINDS,
    LONG_KEYS,
    isLongModel,
    expectedMs,
    percent,
    remainLabel,
    chatProgressLine,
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
    taskError,
    allowClientLog,
    clipClientLog,
    slowAudioNote,
    resetJobs
};
