const express = require('express');
const path = require('path');
const axios = require('axios');
const db = require('../core/db');
const catalog = require('../core/catalog');
const gen = require('../core/generate');
const genJobs = require('../core/gen-jobs');
const auth = require('../core/auth');
const templatesSrc = require('../core/templates');
const templateFields = require('../core/template_fields');
const transfer = require('../core/transfer');
const channel = require('../core/channel');
const share = require('../core/share');
const vk = require('../core/vk');
const widget = require('../core/vk-widget');
const bridge = require('../core/bridge');
const activity = require('../core/activity');
const shop = require('../core/shop');
const assistant = require('../core/assistant');
const communityGoods = require('../core/community-goods');
const promo = require('../core/promo');
const maintenance = require('../core/maintenance');
const saveWork = require('../public/save-work');
const works = require('../core/works');
const supportChat = require('../core/support-chat');
const broadcastJobs = require('../core/broadcast-jobs');
const adminCore = require('../public/admin-core');
// Определяет пользователя из initData Telegram или из подписанной ссылки.
function resolveUserId(req) {
    const initData = req.headers['x-telegram-init-data'] || (req.body && req.body.initData);
    if (initData) {
        const user = auth.validateInitData(initData);
        if (user) return String(user.id);
    }
    const token = req.headers['x-user-token'] || req.query.tk || (req.body && req.body.tk);
    if (token) {
        const id = auth.verifyUserToken(token);
        if (id) return id;
    }
    return null;
}

async function requireUser(req, res, next) {
    try {
        const userId = resolveUserId(req);
        if (!userId) return res.status(401).json({ error: 'auth_required' });
        if (await maintenance.isOn()) return res.status(503).json({ maintenance: true, error: maintenance.NOTICE });
        req.userId = userId;
        next();
    } catch (error) {
        next(error);
    }
}

async function refuseUpdate(res) {
    if (!(await maintenance.isOn())) return false;
    res.status(503).json({ maintenance: true, error: maintenance.NOTICE });
    return true;
}

function requireAdmin(req, res, next) {
    const header = req.headers['authorization'] || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : header;
    const data = auth.verifyAdminToken(token);
    if (data) {
        req.admin = data;
        return next();
    }
    return res.status(401).json({ error: 'admin_auth_required' });
}

function logAdmin(req, action, target, detail) {
    db.note('admin', adminCore.adminLine(req && req.admin, action, target, detail)).catch(() => {});
}

function publicModels(audience) {
    return catalog.listModels({ audience: audience === 'vk' ? 'vk' : 'tg' }).map(m => ({
        key: m.key, name: m.name, short: m.short, desc: m.desc,
        group: m.group, kind: m.kind || '',
        cost: m.cost, from: catalog.fromPrice(m), label: catalog.priceLabel(m),
        image: m.image, ratio: !!m.ratio && !m.noAspect,
        aspects: m.aspects || null,
        qualities: (m.qualities || []).map(q => ({
            id: q.id, name: q.name, desc: q.desc || '',
            cost: q.perSec ? Number(q.cost) * catalog.priceScale(m) : catalog.applyPrice(m, q.cost),
            perSec: !!q.perSec
        })),
        quality: m.quality || null,
        durations: m.durations || null,
        durationPrices: m.durationPrices
            ? Object.fromEntries(Object.entries(m.durationPrices).map(([k, v]) => [k, catalog.applyPrice(m, v)]))
            : null,
        perSec: !!m.perSec,
        rate: m.rate == null ? null : Number(m.rate) * catalog.priceScale(m),
        unit: m.unit || null,
        audio: !!m.audio,
        limit: m.limit,
        free: !(Number(m.cost) > 0)
    }));
}

function decodeImage(input) {
    const raw = String(input || '');
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([a-zA-Z0-9+/=\s]+)$/.exec(raw);
    const mime = match ? match[1] : 'image/jpeg';
    const b64 = (match ? match[2] : raw).replace(/\s/g, '');
    if (!/^[a-zA-Z0-9+/=]+$/.test(b64)) {
        const error = new Error('Некорректное фото');
        error.code = 'image';
        throw error;
    }
    const buffer = Buffer.from(b64, 'base64');
    if (!buffer.length || buffer.length > 7 * 1024 * 1024) {
        const error = new Error('Фото слишком большое. Выберите снимок поменьше.');
        error.code = 'image';
        throw error;
    }
    return { buffer, mime };
}

function decodeAudio(input) {
    const raw = String(input || '');
    const match = /^data:(audio\/[a-zA-Z0-9.+-]+);base64,([a-zA-Z0-9+/=\s]+)$/.exec(raw);
    if (!match) {
        const error = new Error('Некорректное голосовое');
        error.code = 'audio';
        throw error;
    }
    const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (!buffer.length || buffer.length > 8 * 1024 * 1024) {
        const error = new Error('Голосовое слишком длинное. Запишите короче.');
        error.code = 'audio';
        throw error;
    }
    return { buffer, mime: match[1] };
}

function vkPageOrigin(origin) {
    return /^https:\/\/([a-z0-9-]+\.)*(vk\.com|vk\.ru|vk-apps\.com|vk-apps\.ru|vkuser\.net|userapi\.com)$/i.test(String(origin || ''));
}

const vkCorsHeaders = 'Content-Type, Authorization, X-User-Token, X-Telegram-Init-Data';

function vkRequestToken(req) {
    const body = (req && req.body) || {};
    const query = (req && req.query) || {};
    const headers = (req && req.headers) || {};
    return String(headers['x-user-token'] || query.tk || body.tk || '');
}

const workByteCache = new Map();
const WORK_CACHE_MS = 60000;
const WORK_CACHE_MAX = 3;

function cacheWork(userId, id, bytes, mime, now) {
    const key = String(userId) + ':' + String(id);
    const at = Number(now) || Date.now();
    if (workByteCache.has(key)) workByteCache.delete(key);
    workByteCache.set(key, { at, bytes, mime: mime || '' });
    while (workByteCache.size > WORK_CACHE_MAX) {
        workByteCache.delete(workByteCache.keys().next().value);
    }
    return workByteCache.get(key);
}

function cachedWork(userId, id, now) {
    const key = String(userId) + ':' + String(id);
    const hit = workByteCache.get(key);
    if (!hit) return null;
    const at = Number(now) || Date.now();
    if (at - hit.at > WORK_CACHE_MS) {
        workByteCache.delete(key);
        return null;
    }
    workByteCache.delete(key);
    workByteCache.set(key, hit);
    return hit;
}

function clearWorkCache() {
    workByteCache.clear();
}

async function loadWorkBytes(userId, id, loader, now) {
    const hit = cachedWork(userId, id, now);
    if (hit) return hit;
    const row = await loader();
    if (!row || !row.bytes) return null;
    return cacheWork(userId, id, row.bytes, row.mime, now);
}

function parseWorkRange(size, header) {
    if (!header) return { status: 200, start: 0, end: Math.max(0, size - 1) };
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
    if (!match || (match[1] === '' && match[2] === '')) return { status: 416 };
    let start;
    let end;
    if (match[1] === '') {
        const suffix = Number(match[2]);
        if (!suffix || suffix < 0) return { status: 416 };
        start = Math.max(0, size - suffix);
        end = size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] === '' ? size - 1 : Number(match[2]);
        if (end >= size) end = size - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) return { status: 416 };
    return { status: 206, start, end };
}

function fillWorkRange(res, bytes, header) {
    const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
    const size = body.length;
    res.set('Accept-Ranges', 'bytes');
    const range = parseWorkRange(size, header);
    if (range.status === 416) {
        res.set('Content-Range', 'bytes */' + size);
        res.status(416).end();
        return;
    }
    const slice = body.subarray(range.start, range.end + 1);
    res.set('Content-Length', String(slice.length));
    if (range.status === 206) res.set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
    res.status(range.status).send(slice);
}

const workSendJobs = new Map();
const WORK_SEND_KEEP_MS = 30 * 60 * 1000;
const WORK_SEND_UNKNOWN_MS = 60 * 60 * 1000;
const WORK_SEND_MAX = 500;
const VK_FILE_REJECTED = 'Не удалось отправить файл в чат. Вы можете скачать его здесь или попробовать позже.';
const VK_SEND_UNKNOWN = 'Отправку в чат подтвердить не удалось. Файл можно скачать здесь.';

function vkAutoSendOn() {
    return process.env.VK_AUTO_SEND !== 'off';
}

function workSendHeld(job, at) {
    if (!job || job.promise) return true;
    if (job.state === 'unknown') return at - job.at < WORK_SEND_UNKNOWN_MS;
    if (job.state === 'confirmed' || job.okAt) return !!(job.okAt && at - job.okAt < WORK_SEND_KEEP_MS);
    return false;
}

function workSendKey(userId, workId, scope) {
    const pack = scope || {};
    if (!pack.platform && !pack.community && !pack.group && !pack.peer) return String(userId) + ':' + String(workId);
    const community = pack.community || pack.group || '';
    const peer = pack.peer || userId;
    return [String(userId), String(pack.platform || ''), String(community), String(peer), String(workId)].join(':');
}

function clearWorkSends(now) {
    const at = Number(now) || Date.now();
    for (const [key, job] of workSendJobs) {
        if (workSendHeld(job, at)) continue;
        workSendJobs.delete(key);
    }
}

function clearWorkSendJobs() {
    workSendJobs.clear();
}

function workSendState(result) {
    if (result && result.ok === true && result.code !== 'vk_send_unknown') return 'confirmed';
    if (result && result.code === 'vk_send_unknown') return 'unknown';
    if (result && result.ok === false) return 'refused';
    return 'unknown';
}

async function sendWorkOnce(userId, workId, runner, now, scope) {
    const clock = typeof now === 'function' ? now : () => (now == null ? Date.now() : Number(now));
    const at = clock();
    clearWorkSends(at);
    const key = workSendKey(userId, workId, scope);
    const job = workSendJobs.get(key);
    if (!job && workSendJobs.size >= WORK_SEND_MAX) {
        return { ok: false, code: 'vk_send_busy', error: VK_SEND_UNKNOWN };
    }
    if (job && job.promise) return job.promise;
    if (job && job.state === 'unknown' && at - job.at < WORK_SEND_UNKNOWN_MS) {
        return { ok: false, code: 'vk_send_unknown', error: job.error || VK_SEND_UNKNOWN, held: true };
    }
    if (job && job.okAt && at - job.okAt < WORK_SEND_KEEP_MS) return { ok: true, already: true };
    let promise;
    promise = Promise.resolve().then(() => runner()).then((result) => {
        const current = workSendJobs.get(key);
        const state = workSendState(result);
        if (state === 'unknown') {
            const held = {
                ok: false,
                code: 'vk_send_unknown',
                error: result && result.error ? result.error : VK_SEND_UNKNOWN
            };
            if (current && current.promise === promise) {
                workSendJobs.set(key, { state: 'unknown', at: clock(), error: held.error });
            }
            return result && result.code === 'vk_send_unknown' ? result : held;
        }
        if (state === 'refused') {
            if (current && current.promise === promise) workSendJobs.delete(key);
            return result;
        }
        workSendJobs.set(key, { state: 'confirmed', okAt: clock() });
        return result && result.ok ? result : { ok: true };
    }).catch((error) => {
        const current = workSendJobs.get(key);
        if (current && current.promise === promise) workSendJobs.delete(key);
        throw error;
    });
    workSendJobs.set(key, { promise, state: 'running' });
    return promise;
}

async function takeWorkSend(userId, workId, loader, runner, now, scope) {
    const row = await loader(userId, workId);
    if (!row || !row.bytes) return { status: 404, body: { error: 'Файл не найден' } };
    const body = await sendWorkOnce(userId, workId, () => runner(row), now, scope);
    if (body && body.ok === false) return { status: 502, body };
    return { status: 200, body };
}

function savedWorkIds(result) {
    const done = result || {};
    const listed = Array.isArray(done.saved) ? done.saved : [done.workId];
    const ids = [];
    const seen = new Set();
    listed.forEach((id) => {
        const key = String(id == null ? '' : id);
        if (!/^[1-9]\d*$/.test(key) || seen.has(key)) return;
        seen.add(key);
        ids.push(key);
    });
    return ids;
}

function slimGeneration(out, prompt) {
    const slim = {
        workId: out && out.workId || null,
        saved: savedWorkIds(out),
        type: out && out.type,
        text: out && out.text,
        cost: out && out.cost,
        balance: out && out.balance,
        modelName: out && out.modelName,
        prompt: prompt || ''
    };
    if (out && typeof out === 'object') {
        out.buffer = null;
        out.extra = null;
    }
    return slim;
}

function autoSendOnDone(send, userId, result, extra) {
    const done = result || {};
    const pack = extra || {};
    const ids = savedWorkIds(done);
    const total = pack.budgetMs == null ? 10 * 60 * 1000 : Number(pack.budgetMs);
    const share = ids.length ? Math.max(1, Math.floor((Number.isFinite(total) ? total : 0) / ids.length)) : 0;
    let chain = Promise.resolve();
    ids.forEach((id) => {
        chain = chain.then(() => send(userId, id, {
            kind: done.type,
            group: pack.group,
            budgetMs: share
        })).catch((error) => {
            console.error('ВК автоотправка работы ' + id + ': не ушла: ' + (error && error.message ? error.message : 'ошибка'));
        });
    });
}

async function sendWorkToChatOnce(userId, workId, opts) {
    if (!vkAutoSendOn()) return { ok: false, skipped: true };
    const id = Number(userId);
    if (!Number.isInteger(id) || id >= 0) return { ok: false, skipped: true };
    const options = opts || {};
    const kind = String(options.kind || '');
    if (kind !== 'video') return { ok: false, skipped: true };
    const outcome = await takeWorkSend(
        userId,
        workId,
        (owner, target) => db.getWork(owner, target),
        (row) => deliverSavedWork({ userId, body: { group: options.group } }, row, null, options.budgetMs),
        options.now,
        { platform: 'vk', community: options.group || '', peer: String(userId) }
    );
    if (outcome.status !== 200) return { ok: false, code: outcome.body && outcome.body.code, error: outcome.body && outcome.body.error };
    return outcome.body;
}

function describeStoredWork(row) {
    const bytes = row && row.bytes;
    const audio = bytes ? works.audioFacts(bytes) : null;
    if (audio) return { mime: audio.mime, ext: audio.ext, filename: audio.filename };
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'audio/mpeg'];
    const mime = allowed.includes(row && row.mime) ? row.mime : 'application/octet-stream';
    const ext = mime === 'video/mp4' ? 'mp4' : mime === 'audio/mpeg' ? 'mp3' : mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : 'bin';
    return { mime, ext, filename: `neuroyaga.${ext}` };
}

async function deliverSavedWork(req, row, bot, budgetMs) {
    const stored = describeStoredWork(row);
    const mime = stored.mime;
    if (String(req.userId).startsWith('-') && mime.startsWith('audio/')) {
        return { ok: false, code: 'vk_audio_in_app', error: 'Прослушать и скачать аудио можно в разделе «Мои работы».' };
    }
    if (String(req.userId).startsWith('-')) {
        const sent = await vk.sendToUser(req.userId, row.bytes, mime, 'Файл из кабинета.', req.body && req.body.group, budgetMs);
        if (sent !== true && row && row.id && (mime.startsWith('audio/') || mime.startsWith('video/'))) {
            try { await vk.sendSavedLink(req.userId, row.id, mime, req.body && req.body.group); }
            catch (error) {}
        }
        if (sent === 'unknown') return { ok: false, code: 'vk_send_unknown', error: VK_SEND_UNKNOWN };
        if (!sent) return { ok: false, code: 'vk_file_rejected', error: VK_FILE_REJECTED };
        return { ok: true };
    }
    if (!bot) {
        const error = new Error('Бот сейчас недоступен');
        error.status = 503;
        throw error;
    }
    const file = { source: row.bytes, filename: stored.filename };
    if (mime.startsWith('image/') && mime !== 'image/webp' && row.bytes.length <= 9 * 1024 * 1024) {
        await bot.telegram.sendPhoto(req.userId, file);
    } else if (mime === 'video/mp4') {
        await bot.telegram.sendVideo(req.userId, file);
    } else if (mime === 'audio/mpeg' || mime === 'audio/mp4') {
        await bot.telegram.sendAudio(req.userId, file);
    } else {
        await bot.telegram.sendDocument(req.userId, file);
    }
    return { ok: true };
}

async function ensurePrizeTable(pool) {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS rating_prizes (
            group_id TEXT NOT NULL,
            period TEXT NOT NULL,
            user_id TEXT NOT NULL,
            PRIMARY KEY (group_id, period, user_id)
        )
    `);
}

async function creditPrize(pool, { group, period, userId, amount, reason }) {
    const client = await pool.connect();
    let closed = false;
    try {
        await client.query('BEGIN');
        await client.query('SET LOCAL statement_timeout = 8000');
        const ins = await client.query(
            `INSERT INTO rating_prizes (group_id, period, user_id)
             VALUES ($1, $2, $3)
             ON CONFLICT DO NOTHING
             RETURNING user_id`,
            [String(group), String(period), String(userId)]
        );
        if (!ins.rows[0]) {
            await client.query('COMMIT');
            closed = true;
            return { ok: true, fresh: false };
        }
        const credits = Math.round(Number(amount));
        await client.query(
            `INSERT INTO users (user_id, balance, current_model)
             VALUES ($1, 0, 'flash')
             ON CONFLICT (user_id) DO NOTHING`,
            [String(userId)]
        );
        const updated = await client.query(
            `UPDATE users
             SET balance = GREATEST(0, balance + $1), updated_at = NOW()
             WHERE user_id = $2
             RETURNING balance`,
            [credits, String(userId)]
        );
        if (!updated.rows[0]) throw new Error('user');
        const balance = parseInt(updated.rows[0].balance, 10);
        await client.query(
            'INSERT INTO history (user_id, delta, balance, reason) VALUES ($1,$2,$3,$4)',
            [String(userId), credits, balance, reason]
        );
        await client.query('COMMIT');
        closed = true;
        return { ok: true, fresh: true, balance };
    } catch (error) {
        if (!closed) {
            try { await client.query('ROLLBACK'); } catch (e) {}
        }
        return { ok: false };
    } finally {
        client.release();
    }
}

async function grantRatingPrizes(pool, { group, period, grants, reasonOf }) {
    await ensurePrizeTable(pool);
    let count = 0;
    let total = 0;
    let skipped = 0;
    let failed = 0;
    const winners = [];
    for (const grant of grants) {
        const result = await creditPrize(pool, {
            group,
            period,
            userId: grant.userId,
            amount: grant.amount,
            reason: reasonOf(grant)
        });
        if (!result.ok) {
            failed += 1;
            continue;
        }
        if (!result.fresh) {
            skipped += 1;
            continue;
        }
        count += 1;
        total += grant.amount;
        winners.push({ userId: grant.userId, amount: grant.amount, balance: result.balance, place: grant.place });
    }
    return { count, total, skipped, failed, winners };
}

function startWebApp(options) {
    const app = express();
    app.use((req, res, next) => {
        const origin = req.headers.origin;
        if (vkPageOrigin(origin)) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
            res.setHeader('Access-Control-Allow-Headers', vkCorsHeaders);
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        }
        if (req.method === 'OPTIONS') return res.sendStatus(204);
        next();
    });
    app.use(express.json({ limit: '12mb' }));
    app.use(express.urlencoded({ extended: true }));

    const publicPath = path.join(__dirname, '../public');
    app.use(express.static(publicPath, {
        setHeaders(res, filePath) {
            if (filePath.endsWith('.html') || filePath.endsWith(`${path.sep}admin-core.js`) || filePath.endsWith(`${path.sep}admin-desk.js`) || filePath.endsWith(`${path.sep}admin-desk.css`) || filePath.endsWith(`${path.sep}trades.js`)) res.setHeader('Cache-Control', 'no-cache');
        }
    }));
    app.get('/', (req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(publicPath, 'index.html'));
    });
    app.get('/admin', (req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(publicPath, 'admin.html'));
    });

    // ---- Публичная конфигурация витрины ----
    function vkAccount(req) {
        const body = req.body || {};
        const query = Object.assign({}, req.query || {});
        const tk = vkRequestToken(req);
        const id = tk ? auth.verifyUserToken(tk) : null;
        if (id && String(id).startsWith('-')) return String(id);
        return auth.verifyVkLaunch(query) || auth.verifyVkLaunch(body.launch || {}) || null;
    }

    app.get('/api/vk/bot', (req, res) => {
        res.json({ communities: vk.communityStatus() });
    });

    function launchGroup(source) {
        const direct = source && source.vk_group_id;
        if (direct) return String(direct).replace(/\D/g, '');
        const raw = source && typeof source.launch === 'string' ? source.launch : '';
        const match = /(?:^|&)vk_group_id=([^&]*)/.exec(raw);
        if (!match) return '';
        try { return decodeURIComponent(match[1]).replace(/\D/g, ''); }
        catch (e) { return String(match[1]).replace(/\D/g, ''); }
    }

    function claimedGroup(req) {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const query = req.query && typeof req.query === 'object' ? req.query : {};
        return String(body.group || query.group || '').replace(/\D/g, '');
    }

    function launchSources(req) {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const query = req.query && typeof req.query === 'object' ? req.query : {};
        const sources = [];
        if (body.sign) sources.push(body);
        if (body.launch && typeof body.launch === 'object') sources.push(body.launch);
        if (typeof body.launch === 'string') sources.push(body.launch);
        if (query.sign) sources.push(query);
        return sources;
    }

    // Подпись запуска решает сообщество. Чужой номер при живой подписи не берётся из памяти.
    function signedCommunity(req, account) {
        const claimed = claimedGroup(req);
        for (const source of launchSources(req)) {
            const who = auth.verifyVkLaunch(source);
            if (!who) continue;
            if (account && String(who) !== String(account)) return { group: '', signed: true };
            const signed = launchGroup(typeof source === 'string' ? { launch: source } : source);
            return { group: auth.communityClaim(signed, claimed), signed: true };
        }
        return { group: '', signed: false };
    }

    function communityGroup(req, account) {
        return signedCommunity(req, account).group;
    }

    function launchRole(source) {
        if (!source) return '';
        if (typeof source === 'string') {
            const match = /(?:^|&)vk_viewer_group_role=([^&]*)/.exec(String(source).replace(/^\?/, ''));
            if (!match) return '';
            try { return decodeURIComponent(match[1].replace(/\+/g, ' ')); }
            catch (e) { return ''; }
        }
        const raw = source.vk_viewer_group_role;
        return raw == null ? '' : String(Array.isArray(raw) ? raw[0] : raw);
    }

    // Подпись подтверждает параметры. Роль admin или editor и номер сообщества берутся только из неё.
    function widgetAdmin(req, groupId) {
        const wanted = String(groupId || '').replace(/\D/g, '');
        if (!wanted) return false;
        for (const source of launchSources(req)) {
            if (!auth.verifyVkLaunch(source)) continue;
            const role = launchRole(source);
            if (role !== 'admin' && role !== 'editor') return false;
            const signed = launchGroup(typeof source === 'string' ? { launch: source } : source);
            if (signed !== wanted) return false;
            return true;
        }
        return false;
    }

    // Без подписи в этом запросе номер берётся только если этот человек уже подтвердил именно его.
    // Последнее сообщество не подменяет другое и не выбирается, когда номер не назван.
    async function openedCommunity(req, account) {
        const found = signedCommunity(req, account);
        if (found.signed) return found.group;
        if (!account || Number(account) >= 0) return '';
        const claimed = claimedGroup(req);
        if (!claimed) return '';
        let member = false;
        try { member = await db.supportInGroup(account, claimed); } catch (e) { return ''; }
        return member ? claimed : '';
    }

    async function sendVkSession(res, source) {
        const account = auth.verifyVkLaunch(source || {});
        if (!account) {
            return res.status(401).json({ error: 'Откройте кабинет из бота или из сообщества.' });
        }
        const group = launchGroup(source);
        if (group) {
            try { await db.ensureUser(account, `vk:${String(account).replace(/^-/, '')}`); } catch (e) {}
            try { await db.rememberCommunity(account, group); } catch (e) {}
        }
        res.json({ tk: auth.signUserId(account), group });
    }

    app.get('/api/vk/session', (req, res) => sendVkSession(res, req.query));
    app.post('/api/vk/session', (req, res) => sendVkSession(res, req.body));

    app.post('/api/vk/user-token', async (req, res) => {
        const access = String((req.body && req.body.access_token) || '').trim();
        if (!/^[A-Za-z0-9._-]{20,500}$/.test(access)) {
            return res.status(400).json({ error: 'ВК не подтвердил вход.' });
        }
        try {
            const account = await auth.vkUserForAppToken(access);
            if (!account) return res.status(401).json({ error: 'ВК не подтвердил вход.' });
            res.json({ tk: auth.signUserId(account) });
        } catch (e) {
            res.status(500).json({ error: 'Вход не выполнился.' });
        }
    });

    app.post('/api/vk/widget-image', async (req, res) => {
        try {
            const name = String((req.body && req.body.name) || '');
            const token = String((req.body && req.body.token) || '');
            const image = String((req.body && req.body.image) || '');
            const groupId = String((req.body && req.body.group_id) || '').replace(/\D/g, '');
            if (!widgetAdmin(req, groupId)) {
                return res.status(403).json({ error: 'Кнопки ставит администратор этого сообщества.' });
            }
            await vk.checkCommunityToken(token, groupId);
            let buffer;
            if (image) {
                const match = image.match(/^data:image\/(?:jpeg|jpg|png|webp);base64,([a-z0-9+/=\s]+)$/i);
                if (!match) return res.status(400).json({ error: 'Нужна картинка JPEG, PNG или WebP.' });
                buffer = Buffer.from(match[1].replace(/\s/g, ''), 'base64');
                if (buffer.length < 32 || buffer.length > 6 * 1024 * 1024) {
                    return res.status(400).json({ error: 'Картинка слишком большая.' });
                }
            } else {
                buffer = await widget.defaultCover(name);
            }
            const jpeg = await widget.fitCover(buffer);
            const id = await widget.uploadCover(token, jpeg);
            res.json({ ok: true, id });
        } catch (e) {
            res.status(400).json({ error: e.message || 'Не удалось загрузить картинку.' });
        }
    });

    app.post('/api/vk/widget', async (req, res) => {
        try {
            const token = String((req.body && req.body.token) || '');
            const ids = (req.body && req.body.ids) || {};
            const groupId = String((req.body && req.body.group_id) || '').replace(/\D/g, '');
            if (!groupId) return res.status(400).json({ error: 'Откройте кабинет из сообщества.' });
            if (!widgetAdmin(req, groupId)) {
                return res.status(403).json({ error: 'Кнопки ставит администратор этого сообщества.' });
            }
            const checked = await vk.checkCommunityToken(token, groupId);
            const code = widget.coverWidgetCode(checked.id, ids, { chatOnly: vk.isBananaCommunity(checked.id) });
            const remember = async () => {
                if (vk.communityList().some(item => item.id === checked.id)) {
                    await db.setSetting(`vk_widget_${checked.id}`, { token });
                }
            };
            if (req.body && req.body.keep === true) {
                await remember();
                return res.json({ ok: true });
            }
            try {
                await widget.publishCover(token, code);
            } catch (error) {
                if (vk.isBananaCommunity(checked.id) && widget.needsInstallPreview(error)) {
                    await remember();
                    return res.status(404).json({ error: 'Подтвердите кнопки в окне ВК.' });
                }
                throw error;
            }
            await remember();
            res.json({ ok: true });
        } catch (e) {
            res.status(400).json({ error: e.message || 'ВК не поставил кнопки.' });
        }
    });

    app.get('/api/vk/me', async (req, res) => {
        try {
            if (await refuseUpdate(res)) return;
            const account = vkAccount(req);
            if (!account) return res.status(401).json({ error: 'Откройте кабинет кнопкой из чата ВК.' });
            const user = await db.getUser(account);
            const model = catalog.getModel(user.current_model) || catalog.getModel(catalog.defaultModelKey());
            res.json({
                balance: Number(user.balance) || 0,
                model: model ? model.name : '',
                packages: catalog.listPackages(),
                tk: auth.signUserId(account)
            });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось открыть баланс.' });
        }
    });

    app.post('/api/vk/pay', async (req, res) => {
        let promoId = 0;
        let account = '';
        try {
            if (await refuseUpdate(res)) return;
            account = vkAccount(req);
            if (!account) return res.status(401).json({ error: 'Откройте кабинет кнопкой из чата ВК.' });
            const pkg = catalog.getPackage(req.body && req.body.packageId);
            const email = String((req.body && req.body.email) || '').trim();
            if (!pkg || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                return res.status(400).json({ error: 'Выберите пакет и укажите почту для чека.' });
            }
            await db.ensureUser(account, `vk:${String(account).replace(/^-/, '')}`);
            const groupId = communityGroup(req, account);
            if (groupId) {
                try { await db.rememberCommunity(account, groupId); } catch (e) {}
            }
            const back = vk.appCabinetUrl(account, {
                groupId,
                paid: true
            });
            const code = promo.normalizeCode(req.body && req.body.code);
            let amount = pkg.price;
            if (code) {
                const deal = await promo.take(code, account, pkg.id);
                if (!deal.ok) return res.status(400).json({ error: deal.error });
                amount = deal.pay;
                promoId = deal.id;
            }
            const url = await vk.createPayment(
                amount,
                `Покупка ${pkg.title}`,
                email,
                { userId: String(account), credits: String(pkg.credits), vkGroup: groupId, promo: promoId ? String(promoId) : '', attemptId: String(req.body && req.body.attempt || '') },
                back
            );
            if (!url) {
                if (promoId) await promo.giveBack(promoId, account);
                promoId = 0;
                return res.status(502).json({ error: 'Оплата сейчас не открылась. Попробуйте ещё раз.' });
            }
            res.json({ url, pay: amount, price: pkg.price });
        } catch (e) {
            if (promoId) await promo.giveBack(promoId, account);
            res.status(502).json({ error: 'Оплата сейчас не открылась. Попробуйте ещё раз.' });
        }
    });

    app.post('/api/vk/topup', async (req, res) => {
        try {
            if (await refuseUpdate(res)) return;
            const account = vkAccount(req);
            if (!account) return res.status(401).json({ error: 'Откройте кабинет кнопкой из чата ВК.' });
            const url = await vk.askTopup(account, communityGroup(req, account));
            if (!url) return res.status(502).json({ error: 'Чат не открылся. Нажмите «Пополнить» в диалоге ВК.' });
            res.json({ url });
        } catch (e) {
            res.status(502).json({ error: 'Чат не открылся. Нажмите «Пополнить» в диалоге ВК.' });
        }
    });

    const SHOP_UPDATE = 'Раздел «Моё сообщество» обновляется. Зайдите позже: настройки бота снова откроются здесь.';

    function communityClosed() {
        return catalog.getGeneral().community_closed === true;
    }

    function shopGate() {
        const gate = catalog.getGeneral().shop_gate;
        return gate === 'all' || gate === 'new' ? gate : '';
    }

    function shopHeld(hasCommunity) {
        const gate = shopGate();
        if (gate === 'all') return true;
        return gate === 'new' && !hasCommunity;
    }

    function refuseCommunity(res) {
        if (!communityClosed()) return false;
        res.status(403).json({ ok: false, closed: true, error: 'Закрыто на разработку.' });
        return true;
    }

    async function donorView(userId) {
        let view = await assistant.cabinet(userId);
        if (!view.don) {
            const pack = await vk.communityDonut(vk.clubGroupId());
            if (pack.donorError) return { check: false, view };
            const found = (pack.donors || []).find(item => Number(item.id) === userId);
            if (found) {
                await assistant.applyEvent('create', userId, found.name || '');
                view = await assistant.cabinet(userId);
            }
        }
        return { check: true, view };
    }

    async function courseDonor(req, res) {
        if (communityClosed()) {
            res.status(403).json({ closed: true, error: 'Кафедра сейчас закрыта.' });
            return '';
        }
        const userId = assistant.vkId(req.userId);
        if (!userId) {
            res.status(403).json({ error: 'Кафедра открыта донам НейроЯги.', join: assistant.JOIN_URL });
            return '';
        }
        const gate = await donorView(userId);
        if (!gate.check) {
            res.status(503).json({ error: 'Не удалось сверить донат.' });
            return '';
        }
        if (!gate.view.don || !gate.view.active) {
            res.status(403).json({ error: 'Кафедра открыта донам НейроЯги.', join: gate.view.join || assistant.JOIN_URL });
            return '';
        }
        if (gate.view.course === false) {
            const join = gate.view.join || assistant.JOIN_URL;
            res.status(403).json({
                error: 'Кафедра для этого номера закрыта. Повысить уровень можно кнопкой ниже.',
                join,
                upgrade: true
            });
            return '';
        }
        return String(req.userId);
    }

    app.get('/api/vk/course', requireUser, async (req, res) => {
        try {
            const account = await courseDonor(req, res);
            if (!account) return;
            const course = await assistant.courseList();
            if (!course.ok) return res.status(502).json({ error: course.error || 'Материалы не открылись.' });
            res.json({
                shelves: course.shelves || [],
                sections: course.sections || [],
                lessons: course.lessons || [],
                door: /^https:\/\/vk\.com\/[A-Za-z0-9_.]{2,64}$/.test(course.door || '') ? course.door : '',
                community: typeof course.community === 'string' ? course.community.slice(0, 200) : ''
            });
        } catch (e) {
            res.status(500).json({ error: 'Кафедра не открылась.' });
        }
    });

    app.get('/api/vk/course/thread', requireUser, async (req, res) => {
        try {
            const account = await courseDonor(req, res);
            if (!account) return;
            res.json({ messages: await db.listCourseChat(account), marks: await db.listCourseMarks(account) });
        } catch (e) {
            res.status(500).json({ error: 'Диалог не открылся.' });
        }
    });

    app.post('/api/vk/course/thread/clear', requireUser, async (req, res) => {
        try {
            const account = await courseDonor(req, res);
            if (!account) return;
            await db.clearCourseChat(account);
            await db.setSetting(`course_focus:${account}`, { id: '' });
            res.json({ ok: true, messages: [] });
        } catch (e) {
            res.status(500).json({ error: 'Диалог не очистился.' });
        }
    });

    app.post('/api/vk/course/mark', requireUser, async (req, res) => {
        try {
            const account = await courseDonor(req, res);
            if (!account) return;
            const title = req.body && typeof req.body.title === 'string' ? req.body.title : '';
            const body = req.body && typeof req.body.body === 'string' ? req.body.body : '';
            const saved = await db.addCourseMark(account, title, body);
            if (!saved) return res.status(400).json({ error: 'Нечего сохранять.' });
            res.json({ ok: true, marks: await db.listCourseMarks(account) });
        } catch (e) {
            res.status(500).json({ error: 'Закладка не сохранилась.' });
        }
    });

    app.post('/api/vk/course/mark/remove', requireUser, async (req, res) => {
        try {
            const account = await courseDonor(req, res);
            if (!account) return;
            await db.removeCourseMark(account, req.body && req.body.id);
            res.json({ ok: true, marks: await db.listCourseMarks(account) });
        } catch (e) {
            res.status(500).json({ error: 'Закладка не удалилась.' });
        }
    });

    app.post('/api/vk/course/ask', requireUser, async (req, res) => {
        try {
            const account = await courseDonor(req, res);
            if (!account) return;
            const text = req.body && typeof req.body.text === 'string' ? req.body.text.trim() : '';
            if (!text) return res.status(400).json({ error: 'Напишите вопрос.' });
            const focusKey = `course_focus:${account}`;
            let lessonId = req.body && typeof req.body.lessonId === 'string' ? req.body.lessonId.trim().slice(0, 80) : '';
            if (lessonId) await db.setSetting(focusKey, { id: lessonId });
            else {
                const saved = await db.getSettings([focusKey]);
                const focus = saved[focusKey];
                lessonId = focus && typeof focus.id === 'string' ? focus.id.trim().slice(0, 80) : '';
            }
            const prior = (await db.listCourseChat(account)).slice(-8).map(item => ({
                role: item.role === 'user' ? 'user' : 'assistant',
                text: item.body
            }));
            const course = await assistant.courseAsk(text.slice(0, 500), prior, assistant.vkId(account), lessonId);
            if (!course.ok) return res.status(502).json({ error: course.error || 'Ответ не собрался.' });
            await db.addCourseChat(account, 'user', text.slice(0, 500));
            await db.addCourseChat(account, 'ai', course.answer || '');
            res.json({ ok: true, answer: course.answer || '', messages: await db.listCourseChat(account) });
        } catch (e) {
            res.status(500).json({ error: 'Ответ не собрался.' });
        }
    });

    app.get('/api/vk/assistant', requireUser, async (req, res) => {
        try {
            if (communityClosed()) return res.json({ closed: true, don: false, active: false, community: null });
            const userId = assistant.vkId(req.userId);
            if (!userId) return res.json({ don: false, active: false, join: assistant.JOIN_URL, community: null });
            let view = await assistant.cabinet(userId);
            if (!view.don) {
                const pack = await vk.communityDonut(vk.clubGroupId());
                if (pack.donorError) return res.json(Object.assign({ check: false }, view));
                const found = (pack.donors || []).find(item => Number(item.id) === userId);
                if (found) {
                    await assistant.applyEvent('create', userId, found.name || '');
                    view = await assistant.cabinet(userId);
                }
            }
            if (view.active && view.community) {
                await assistant.pushSaved(userId);
                view = await assistant.cabinet(userId);
                const problem = await assistant.loadListen(userId);
                if (problem) view.community.error = problem;
                view.clients = await assistant.loadClients(userId);
                view.orders = await assistant.loadOrders(userId);
                view.bookings = await assistant.loadBookings(userId);
            }
            res.json(view);
        } catch (e) {
            res.status(500).json({ error: 'Раздел сообщества не открылся.' });
        }
    });

    app.post('/api/assistant/goods', async (req, res) => {
        const cfg = assistant.assistantConfig();
        const secret = String(req.headers['x-donut-secret'] || '');
        if (!cfg.secret || secret !== cfg.secret) return res.status(401).json({ ok: false });
        const groupId = Number(req.body && req.body.groupId);
        try {
            const rows = await db.listAssistantCommunities();
            const known = rows.some(row => Number(row.group_id) === groupId);
            if (!known) return res.status(404).json({ ok: false });
            const goods = await communityGoods.communityGoods(groupId);
            return res.json({ ok: true, goods });
        } catch (error) {
            return res.status(200).json({ ok: true, goods: '' });
        }
    });

    app.post('/api/vk/assistant/community', requireUser, async (req, res) => {
        try {
            const userId = assistant.vkId(req.userId);
            const known = userId ? await assistant.cabinet(userId) : null;
            if (shopHeld(!!(known && known.community))) {
                return res.status(403).json({ ok: false, closed: true, error: SHOP_UPDATE });
            }
            const body = req.body || {};
            const checked = await vk.checkCommunityToken(body.token, body.groupId);
            const saved = await assistant.connectCommunity(userId, checked.id, body.token, checked.name, undefined, body.shop === true, body.kind, checked.description);
            res.json(saved);
        } catch (e) {
            const message = e && e.public ? e.message : 'Сообщество не подключилось.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.get('/api/vk/shop', requireUser, async (req, res) => {
        try {
            const userId = assistant.vkId(req.userId);
            if (!userId) return res.json({ don: false, active: false, join: assistant.JOIN_URL, community: null });
            const gate = await donorView(userId);
            const view = gate.view || {};
            const community = view.community;
            if (shopHeld(!!community)) {
                return res.json({
                    closed: true,
                    update: true,
                    note: SHOP_UPDATE,
                    check: gate.check,
                    don: !!view.don,
                    active: !!view.active,
                    join: view.join || assistant.JOIN_URL,
                    community: null
                });
            }
            const reply = community && community.reply ? community.reply : {};
            res.json({
                check: gate.check,
                don: !!view.don,
                active: !!view.active,
                join: view.join || assistant.JOIN_URL,
                community: community ? {
                    groupId: community.groupId,
                    title: community.title || '',
                    key: community.key || '',
                    home: reply.home === true,
                    level: reply.level === 1 ? 1 : 0,
                    catalog: reply.shopCatalog === true,
                    contactsOn: reply.shopContacts === true,
                    order: reply.shopOrder === true,
                    admin: reply.shopAdmin === true,
                    comments: reply.shopComments === true,
                    commentLinks: Array.isArray(reply.shopCommentLinks) ? reply.shopCommentLinks : [],
                    delivery: reply.shopDelivery === true,
                    pickup: reply.shopPickup === true,
                    baker: reply.shopBaker === true,
                    kind: reply.shopKind || '',
                    board: reply.shopBoard === 'inline' ? 'inline' : 'fixed',
                    sections: reply.shopSections === true,
                    chatLinks: reply.shopChatLinks === true,
                    hours: reply.shopHours === true,
                    hourStart: Number.isInteger(reply.shopHourStart) ? reply.shopHourStart : 10,
                    hourEnd: Number.isInteger(reply.shopHourEnd) ? reply.shopHourEnd : 19,
                    hourDays: reply.shopHourDaysChosen === true && Array.isArray(reply.shopHourDays)
                        ? reply.shopHourDays.map(Number).filter((day) => day >= 1 && day <= 7)
                        : [1, 2, 3, 4, 5, 6, 7],
                    hourDaysChosen: reply.shopHourDaysChosen === true,
                    hourZone: Number.isInteger(reply.shopHourZone) ? reply.shopHourZone : 3,
                    newsLink: typeof reply.shopNewsLink === 'string' ? reply.shopNewsLink : '',
                    catalogLink: typeof reply.shopCatalogLink === 'string' ? reply.shopCatalogLink : '',
                    catalogButtons: Array.isArray(reply.shopCatalogButtons) ? reply.shopCatalogButtons : [],
                    geoOn: reply.shopGeoOn === true,
                    geoMap: typeof reply.shopGeoMap === 'string' ? reply.shopGeoMap : '',
                    geoLat: reply.shopGeoLat === '' || reply.shopGeoLat == null ? '' : reply.shopGeoLat,
                    geoLong: reply.shopGeoLong === '' || reply.shopGeoLong == null ? '' : reply.shopGeoLong,
                    contacts: reply.contacts || '',
                    greeting: reply.greeting || '',
                    names: reply.shopNames || {},
                    texts: reply.shopTexts || {},
                    goods: Array.isArray(reply.goods) ? reply.goods : []
                } : null
            });
        } catch (e) {
            res.status(500).json({ error: 'Раздел сообщества не открылся.' });
        }
    });

    app.post('/api/vk/shop/place', requireUser, async (req, res) => {
        try {
            const userId = assistant.vkId(req.userId);
            const known = userId ? await assistant.cabinet(userId) : null;
            if (shopHeld(!!(known && known.community))) return res.status(403).json({ ok: false, error: SHOP_UPDATE });
            if (!userId) return res.status(400).json({ ok: false, error: 'Раздел открыт из ВК.' });
            const gate = await donorView(userId);
            const community = gate.view && gate.view.community;
            const reply = community && community.reply ? community.reply : {};
            const placed = assistant.arrangeScan(req.body || {}, reply);
            res.json({ ok: true, ...placed });
        } catch (e) {
            res.status(400).json({ ok: false, error: 'Отмеченное не разобралось.' });
        }
    });

    app.post('/api/vk/shop/scan', requireUser, async (req, res) => {
        try {
            const userId = assistant.vkId(req.userId);
            const known = userId ? await assistant.cabinet(userId) : null;
            if (shopHeld(!!(known && known.community))) return res.status(403).json({ ok: false, error: SHOP_UPDATE });
            const found = await assistant.scanShop(req.userId, req.body || {});
            res.json(found);
        } catch (e) {
            const message = e && e.public ? e.message : 'Сканирование остановилось.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/shop/clients', requireUser, async (req, res) => {
        try {
            const people = await assistant.loadClients(req.userId);
            res.json({ ok: true, ...people, muted: Array.isArray(people.muted) ? people.muted : [] });
        } catch (e) {
            const message = e && e.public ? e.message : 'Клиенты не открылись.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/shop/mail', requireUser, async (req, res) => {
        try {
            const body = req.body || {};
            const result = await assistant.shopMail(req.userId, body.text, body.links, body.offset);
            res.json(result);
        } catch (e) {
            const message = e && e.public ? e.message : 'Рассылка не ушла.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/shop/block', requireUser, async (req, res) => {
        try {
            const body = req.body || {};
            const result = await assistant.shopBlock(req.userId, body.peerId, body.drop === true);
            res.json(result);
        } catch (e) {
            const message = e && e.public ? e.message : 'Список не сохранился.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/shop/stats', requireUser, async (req, res) => {
        try {
            const result = await assistant.shopStats(req.userId);
            res.json(result);
        } catch (e) {
            const message = e && e.public ? e.message : 'Статистика не открылась.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/shop/audit', requireUser, async (req, res) => {
        try {
            const result = await assistant.shopAudit(req.userId);
            res.json(result);
        } catch (e) {
            const message = e && e.public ? e.message : 'Аудит не собрался.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/shop', requireUser, async (req, res) => {
        try {
            const userId = assistant.vkId(req.userId);
            const known = userId ? await assistant.cabinet(userId) : null;
            if (shopHeld(!!(known && known.community))) return res.status(403).json({ ok: false, error: SHOP_UPDATE });
            const saved = await assistant.saveShop(req.userId, req.body || {});
            res.json(saved);
        } catch (e) {
            const message = e && e.public ? e.message : 'Настройки бота не сохранились.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/assistant/reply', requireUser, async (req, res) => {
        try {
            if (refuseCommunity(res)) return;
            const saved = await assistant.saveDesk(req.userId, req.body || {});
            res.json(saved);
        } catch (e) {
            const message = e && e.public ? e.message : 'Ответы не сохранились.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/assistant/broadcast', requireUser, async (req, res) => {
        try {
            if (refuseCommunity(res)) return;
            const body = req.body || {};
            const result = await assistant.sendBroadcast(req.userId, body.text, body.offset);
            res.json(result);
        } catch (e) {
            const message = e && e.public ? e.message : 'Рассылка не ушла.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/assistant/setup', requireUser, async (req, res) => {
        try {
            if (refuseCommunity(res)) return;
            await assistant.askSetup(req.userId, req.body || {});
            res.json({ ok: true });
        } catch (e) {
            const message = e && e.public ? e.message : 'Заявка не отправилась.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/assistant/setup/message', requireUser, async (req, res) => {
        try {
            if (refuseCommunity(res)) return;
            await assistant.addSetupTalk(req.userId, req.body && req.body.text, 'don');
            res.json({ ok: true });
        } catch (e) {
            const message = e && e.public ? e.message : 'Сообщение не отправилось.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/vk/assistant/community/remove', requireUser, async (req, res) => {
        try {
            if (refuseCommunity(res)) return;
            const userId = assistant.vkId(req.userId);
            const result = await assistant.disconnectCommunity(userId, req.body && req.body.groupId);
            if (!result.ok) return res.status(400).json(result);
            res.json(result);
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Сообщество не отключилось.' });
        }
    });

    app.post('/api/vk/subscribe', requireUser, async (req, res) => {
        try {
            if (Number(req.userId) >= 0) return res.status(400).json({ error: 'Кнопка подписки работает во ВКонтакте.' });
            const on = !(req.body && req.body.on === false);
            await db.getUser(req.userId);
            await db.setMail(req.userId, on);
            const text = on
                ? 'Вы подписались на рассылку сообщества. Новые сообщения придут в этот чат.'
                : 'Вы отписались от рассылки сообщества.';
            try { await vk.notify(req.userId, text, communityGroup(req, req.userId)); } catch (e) {}
            res.json({ ok: true, mail: on });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось сохранить подписку.' });
        }
    });

    app.post('/api/vk/transfer', async (req, res) => {
        try {
            if (await refuseUpdate(res)) return;
            const account = vkAccount(req);
            if (!account) return res.status(401).json({ error: 'Откройте кабинет кнопкой из чата ВК.' });
            const amount = bridge.amountOf(req.body && req.body.amount);
            const raw = String((req.body && req.body.telegram) || '').trim();
            if (!amount) return res.status(400).json({ error: 'Укажите, сколько кредитов перенести.' });
            let to = /^\d{5,15}$/.test(raw) ? raw : '';
            if (!to) {
                const found = await db.findTelegramUser(raw);
                if (found && found.ambiguous) return res.status(400).json({ error: 'Таких имён несколько. Впишите номер из Telegram.' });
                if (found) to = String(found.user_id);
            }
            if (!to || Number(to) <= 0) return res.status(400).json({ error: 'Впишите номер Telegram. Он показан в боте: «Перенос».' });
            const moved = await bridge.moveCredits(db, {
                fromId: account,
                toId: to,
                amount,
                takeReason: `Перенос в Telegram ${to}`,
                giveReason: 'Перенос из ВК'
            });
            if (!moved.ok) return res.status(400).json({ error: moved.error });
            const bot = app.locals.bot;
            if (bot) {
                try { await bot.telegram.sendMessage(to, `Из ВК перенесли ${amount} кр. Они уже на балансе Telegram.`); } catch (e) {}
            }
            try { await vk.notify(account, `Перенесли ${amount} кр. в Telegram. Здесь осталось ${moved.balance} кр.`, communityGroup(req, account)); } catch (e) {}
            res.json({ ok: true, balance: moved.balance });
        } catch (e) {
            res.status(500).json({ error: 'Перенос не выполнился. Кредиты остались на месте.' });
        }
    });

    app.get('/api/config', (req, res) => {
        const g = catalog.getGeneral();
        const audience = req.query.audience === 'vk' ? 'vk' : 'tg';
        res.json({
            groups: catalog.GROUPS,
            models: publicModels(audience),
            packages: catalog.listPackages(),
            site_url: g.site_url,
            support_enabled: !!g.support_enabled,
            default_model: catalog.defaultModelKey()
        });
    });

    async function requireChannel(req, res) {
        if (String(req.userId).startsWith('-')) return true;
        const gateBot = app.locals.bot;
        if (!gateBot) return true;
        const gate = await channel.subscribed(gateBot.telegram, req.userId);
        if (gate.ok) return true;
        res.status(403).json({
            error: 'Подпишитесь на канал https://t.me/neuroyaga_AI и нажмите «Я подписался» в боте.',
            channel: channel.CHANNEL_URL
        });
        return false;
    }

    // ---- Пользовательские эндпоинты ----
    app.get('/api/rating', async (req, res) => {
        try {
            const userId = resolveUserId(req);
            const asked = String(req.query.group || '').replace(/\D/g, '');
            if (vk.isBananaCommunity(asked)) return res.status(404).json({ error: 'В бананаПапе нет рейтинга.' });
            const group = await openedCommunity(req, userId);
            if (vk.isBananaCommunity(group)) return res.status(404).json({ error: 'В бананаПапе нет рейтинга.' });
            if (!group) return res.json({ vk: false, guest: !userId, rows: [], mine: null });
            const range = activity.monthRange(new Date());
            if (userId && Number(userId) >= 0) return res.json({ vk: false, week: range.label, rows: [], mine: null });
            const pack = await vk.monthActivity(group, range, 50, { sync: true });
            const rows = await vk.attachFaces(pack.rows);
            const place = userId ? rows.findIndex(row => String(row.userId) === String(userId)) : -1;
            res.json({
                vk: true,
                guest: !userId,
                week: range.label,
                rules: activity.POINTS,
                rows: rows.slice(0, 20),
                mine: place >= 0 ? Object.assign({ place: place + 1 }, rows[place]) : null
            });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось открыть рейтинг.' });
        }
    });

    function refuseBanana(res, group) {
        if (!vk.isBananaCommunity(group)) return false;
        res.status(404).json({ ok: false, error: 'В бананаПапе нет магазина и рейтинга.' });
        return true;
    }

    app.get('/api/shop', requireUser, async (req, res) => {
        try {
            if (Number(req.userId) >= 0) return res.json({ vk: false, bonuses: 0, items: [], honor: [] });
            const group = await openedCommunity(req, req.userId);
            if (!group) return res.status(400).json({ error: 'Нет сообщества' });
            if (refuseBanana(res, group)) return;
            const current = activity.monthRange(new Date());
            const [bonuses, items, honor, promos] = await Promise.all([
                shop.bonusBalance(req.userId, group, current.start),
                shop.listItems(group, true),
                shop.listHonor(group),
                promo.shopView(req.userId, group)
            ]);
            res.json({ vk: true, bonuses, rate: activity.CREDIT_RATE, items, honor, promos });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось открыть магазин.' });
        }
    });

    app.post('/api/shop/buy', requireUser, async (req, res) => {
        try {
            if (Number(req.userId) >= 0) return res.status(400).json({ ok: false, error: 'Магазин открыт во ВКонтакте.' });
            const body = req.body || {};
            const group = await openedCommunity(req, req.userId);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBanana(res, group)) return;
            res.json(await shop.buyItem(req.userId, group, body.itemId));
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Заказ не оформился.' });
        }
    });

    app.post('/api/shop/credits', requireUser, async (req, res) => {
        try {
            if (Number(req.userId) >= 0) return res.status(400).json({ ok: false, error: 'Магазин открыт во ВКонтакте.' });
            const body = req.body || {};
            const group = await openedCommunity(req, req.userId);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBanana(res, group)) return;
            res.json(await shop.askCredits(req.userId, group, body.bonuses));
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Заявка не оформилась.' });
        }
    });

    app.post('/api/shop/promo', requireUser, async (req, res) => {
        try {
            if (Number(req.userId) >= 0) return res.status(400).json({ ok: false, error: 'Магазин открыт во ВКонтакте.' });
            const body = req.body || {};
            const group = await openedCommunity(req, req.userId);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBanana(res, group)) return;
            res.json(await promo.buyPersonal(req.userId, group, body.packageId));
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Промокод не оформился.' });
        }
    });

    app.post('/api/shop/promo-buy', requireUser, async (req, res) => {
        try {
            if (Number(req.userId) >= 0) return res.status(400).json({ ok: false, error: 'Магазин открыт во ВКонтакте.' });
            const body = req.body || {};
            const group = await openedCommunity(req, req.userId);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBanana(res, group)) return;
            res.json(await promo.buyListed(req.userId, group, body.id));
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Промокод не оформился.' });
        }
    });

    app.get('/api/me', requireUser, async (req, res) => {
        try {
            if (!(await requireChannel(req, res))) return;
            const user = await db.getUser(req.userId);
            const history = await db.listHistory(req.userId, 40);
            let current = user.current_model || catalog.defaultModelKey();
            if (!catalog.getModel(current)) current = catalog.defaultModelKey();
            res.json({
                user_id: user.user_id,
                balance: user.balance,
                current_model: current,
                blocked: !!user.blocked,
                mail: !!user.mail_ok,
                history
            });
        } catch (e) {
            console.error('API /api/me:', e.message);
            res.status(500).json({ error: 'Internal error' });
        }
    });

    app.get('/api/works', requireUser, async (req, res) => {
        try {
            const rows = await db.listWorks(req.userId, 30);
            res.json({
                works: rows.map(w => ({
                    id: w.id,
                    kind: w.kind,
                    model: w.model || '',
                    prompt: w.prompt || '',
                    template_id: w.template_id || null,
                    shared: !!w.shared_at,
                    created_at: w.created_at
                }))
            });
        } catch (e) {
            console.error('API /api/works:', e.message);
            res.status(500).json({ error: 'Internal error', works: [] });
        }
    });

    app.get('/api/works/:id', requireUser, async (req, res) => {
        try {
            const row = await loadWorkBytes(req.userId, req.params.id, () => db.getWork(req.userId, req.params.id));
            if (!row || !row.bytes) return res.status(404).end();
            const stored = describeStoredWork(row);
            const mime = stored.mime;
            const ext = stored.ext;
            res.set('Content-Type', mime);
            res.set('Cache-Control', 'private, max-age=86400');
            res.set('X-Content-Type-Options', 'nosniff');
            if (req.query.dl) res.set('Content-Disposition', `attachment; filename="${saveWork.attachmentName(req.query.name, ext)}"`);
            fillWorkRange(res, row.bytes, req.headers.range);
        } catch (e) {
            console.error('API /api/works/:id:', e.message);
            res.status(500).end();
        }
    });

    app.post('/api/works/:id/send', requireUser, async (req, res) => {
        try {
            if (req.body && typeof req.body === 'object') req.body.group = communityGroup(req, req.userId);
            const outcome = await takeWorkSend(
                req.userId,
                req.params.id,
                (userId, id) => db.getWork(userId, id),
                (row) => deliverSavedWork(req, row, app.locals.bot),
                null,
                { platform: 'vk', community: req.body && req.body.group || '', peer: String(req.userId) }
            );
            if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
            res.json(outcome.body);
        } catch (e) {
            const status = Number(e && e.status) || 500;
            if (status === 500) console.error('API /api/works/:id/send:', e.message);
            res.status(status).json({ error: (e && e.message) || 'Не удалось отправить файл в чат' });
        }
    });

    app.post('/api/works/:id/link', requireUser, async (req, res) => {
        try {
            const id = String(req.params.id || '');
            const ft = auth.signFileToken(req.userId, id);
            if (!ft) return res.status(403).json({ error: 'Не удалось подготовить ссылку' });
            const row = await loadWorkBytes(req.userId, id, () => db.getWork(req.userId, id));
            if (!row || !row.bytes) return res.status(404).json({ error: 'Файл не найден' });
            res.json({ ok: true, path: `/api/works/${id}/file?ft=${encodeURIComponent(ft)}` });
        } catch (e) {
            console.error('API /api/works/:id/link:', e.message);
            res.status(500).json({ error: 'Не удалось подготовить файл' });
        }
    });

    app.get('/api/works/:id/file', async (req, res) => {
        try {
            const userId = auth.verifyFileToken(req.query.ft, req.params.id);
            if (!userId) return res.status(401).end();
            if (await maintenance.isOn()) return res.status(503).end();
            const row = await loadWorkBytes(userId, req.params.id, () => db.getWork(userId, req.params.id));
            if (!row || !row.bytes) return res.status(404).end();
            const stored = describeStoredWork(row);
            const mime = stored.mime;
            const ext = stored.ext;
            res.set('Content-Type', mime);
            res.set('Cache-Control', 'private, max-age=600');
            res.set('X-Content-Type-Options', 'nosniff');
            res.set('Access-Control-Allow-Origin', 'https://web.telegram.org');
            if (req.query.dl) res.set('Content-Disposition', `attachment; filename="${saveWork.attachmentName(req.query.name, ext)}"`);
            fillWorkRange(res, row.bytes, req.headers.range);
        } catch (e) {
            console.error('API /api/works/:id/file:', e.message);
            res.status(500).end();
        }
    });

    function botUsername() {
        return app.locals.botUsername || 'NeyroYaga_ai_bot';
    }

    app.get('/api/templates/:id/cover.jpg', async (req, res) => {
        try {
            const tpl = await templatesSrc.getFull(req.params.id, 'vk');
            const file = tpl && await vk.templateCoverFile(tpl.image);
            if (!file) return res.status(404).end();
            res.setHeader('Content-Type', file.type || 'image/jpeg');
            res.setHeader('Cache-Control', 'public, max-age=300');
            res.send(file.buffer);
        } catch (e) {
            res.status(404).end();
        }
    });

    app.get('/api/templates/:id/card', async (req, res) => {
        try {
            const tpl = await templatesSrc.getFull(req.params.id, 'vk');
            if (!tpl || !tpl.image) return res.status(404).end();
            const base = String(process.env.WEBAPP_URL || 'https://neirozhiga-ai-telegram-bot-production-7ae5.up.railway.app').replace(/\/$/, '');
            const id = share.numericId(tpl.id);
            const cover = `${base}/api/templates/${id}/cover.jpg`;
            const open = share.vkTemplateLink(tpl.id);
            const html = share.templateCard(tpl, cover, open);
            if (String(tpl.prompt || '') && html.includes(tpl.prompt)) return res.status(404).end();
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=300');
            res.send(html);
        } catch (e) {
            res.status(404).end();
        }
    });

    app.get('/api/templates/:id/link', requireUser, async (req, res) => {
        try {
            const tpl = await templatesSrc.getFull(req.params.id);
            if (!tpl) return res.status(404).json({ error: 'Шаблон не найден' });
            const place = String(req.userId).startsWith('-') ? 'vk' : 'tg';
            const url = templatesSrc.templateShareLink(tpl, botUsername(), place);
            if (!url) return res.status(404).json({ error: 'Шаблон не найден' });
            res.json({ url, title: tpl.title });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось собрать ссылку' });
        }
    });

    app.post('/api/works/:id/channel', requireUser, async (req, res) => {
        try {
            if (!(await requireChannel(req, res))) return;
            const row = await db.getWork(req.userId, req.params.id);
            if (!row || !row.bytes) return res.status(404).json({ error: 'Файл не найден' });
            if (row.shared_at) return res.status(400).json({ error: 'Эта работа уже в канале.' });
            if (await db.recentShare(req.userId)) {
                return res.status(429).json({ error: 'Следующую работу можно отправить в канал через несколько минут.' });
            }
            const gateBot = app.locals.bot;
            if (!gateBot) return res.status(503).json({ error: 'Бот сейчас недоступен' });
            const claimed = await db.claimShare(req.userId, row.id);
            if (!claimed) return res.status(400).json({ error: 'Эта работа уже в канале.' });
            try {
                const tpl = row.template_id ? await templatesSrc.getFull(row.template_id) : null;
                const place = String(req.userId).startsWith('-') ? 'vk' : 'tg';
                const url = tpl ? templatesSrc.templateShareLink(tpl, botUsername(), place) : (place === 'vk' ? 'https://vk.com/app54901511' : `https://t.me/${botUsername()}`);
                const posted = await share.sendChannel(gateBot.telegram, {
                    bytes: row.bytes,
                    mime: row.mime,
                    caption: share.workCaption(tpl && tpl.title),
                    button: tpl ? share.BUTTON : share.OPEN_BOT,
                    url
                });
                if (!posted.ok) {
                    await db.releaseShare(req.userId, row.id);
                    return res.status(502).json({ error: posted.error });
                }
                db.note('tpl', `в канал работа ${row.id}`).catch(() => {});
                res.json({ ok: true });
            } catch (err) {
                await db.releaseShare(req.userId, row.id);
                throw err;
            }
        } catch (e) {
            console.error('API /api/works/:id/channel:', e.message);
            res.status(500).json({ error: 'Не удалось отправить в канал' });
        }
    });

    app.get('/api/templates', async (req, res) => {
        try {
            const audience = req.query.audience === 'vk' ? 'vk' : 'tg';
            const name = botUsername();
            const templates = (await templatesSrc.listPublic(audience)).map(item => templatesSrc.attachChannelLink(item, name, audience));
            res.json({ templates });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось открыть шаблоны', templates: [] });
        }
    });

    app.post('/api/set-model', requireUser, async (req, res) => {
        try {
            const { model } = req.body || {};
            const audience = String(req.userId).startsWith('-') ? 'vk' : 'tg';
            if (!model || !catalog.getModel(model, { audience })) return res.status(400).json({ error: 'model required' });
            const user = await db.getUser(req.userId);
            if (user.blocked) return res.status(403).json({ error: 'blocked' });
            await db.setCurrentModel(req.userId, model);
            res.json({ success: true, model });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.get('/api/generate/active', requireUser, (req, res) => {
        genJobs.sweepJobs();
        const job = genJobs.activeJob(req.userId);
        res.json({ ok: true, job: job ? genJobs.viewJob(job) : null });
    });

    app.get('/api/generate/:jobId', requireUser, async (req, res) => {
        try {
            const known = genJobs.jobForUser(req.userId, req.params.jobId);
            let lost = null;
            if (!known) {
                const works = await db.listWorks(req.userId, 30);
                lost = genJobs.resolveLost(Number(req.query.since), works, {
                    kind: req.query.kind,
                    model: req.query.model
                });
            }
            const out = genJobs.statusFor(req.userId, req.params.jobId, lost);
            if (out.http === 200 && out.body && out.body.restarted) {
                const user = await db.getUser(req.userId);
                out.body.balance = user ? user.balance : null;
                out.body.cost = null;
            }
            res.status(out.http).json(out.body);
        } catch (e) {
            res.status(500).json({ error: 'Не удалось проверить генерацию' });
        }
    });

    app.post('/api/client-log', requireUser, (req, res) => {
        if (!genJobs.allowClientLog(req.userId)) return res.status(429).json({ error: 'Слишком часто' });
        const body = req.body || {};
        const where = String(body.where || 'gen').replace(/[^\w.-]/g, '').slice(0, 20) || 'gen';
        const message = genJobs.clipClientLog(body.message);
        const status = body.status == null || body.status === '' ? '' : String(body.status).replace(/\D/g, '').slice(0, 3);
        const line = `кабинет ${where}${status ? ' HTTP ' + status : ''}: ${message}`.slice(0, 300);
        if (message) db.note('gen', line).catch(() => {});
        res.json({ ok: true });
    });

    app.post('/api/generate', requireUser, async (req, res) => {
        const body = req.body || {};
        let modelKey = body.model;
        try {
            if (!(await requireChannel(req, res))) return;
            let prompt = body.prompt ? String(body.prompt).trim() : '';
            let charge;
            let reason;
            let aspect = body.format || null;
            let quality = body.quality || null;
            let duration = body.duration || null;
            let keepModel = false;
            let strict = false;
            let templateTitle = '';
            let tpl = null;
            let exactPrompt = false;
            let photos = [];
            const audience = String(req.userId).startsWith('-') ? 'vk' : 'tg';
            const listedPhotos = Array.isArray(body.photos) ? body.photos.filter(Boolean).slice(0, templateFields.MAX_PHOTOS) : [];
            if (body.templateId) {
                tpl = await templatesSrc.getFull(body.templateId, audience);
                if (!tpl) return res.status(404).json({ error: 'Шаблон не найден' });
                modelKey = tpl.model;
                charge = tpl.cost;
                reason = `Шаблон · ${tpl.title}`;
                templateTitle = tpl.title || '';
                keepModel = true;
                strict = true;
                exactPrompt = true;
                const allowed = tpl.formats || [];
                aspect = allowed.includes(String(aspect || '')) ? String(aspect) : (allowed[0] || null);
                quality = tpl.quality || null;
                duration = tpl.duration || null;
                const answers = body.answers && typeof body.answers === 'object' ? body.answers : {};
                const listed = Array.isArray(body.photos) ? body.photos.filter(Boolean) : [];
                if (tpl.fields && tpl.fields.length) {
                    photos = (listed.length ? listed : (body.image ? [body.image] : [])).slice(0, templateFields.MAX_PHOTOS);
                    const gap = templateFields.missing(tpl.fields, answers, photos.length);
                    if (gap) return res.status(400).json({ error: gap });
                    prompt = templateFields.buildPrompt(tpl.prompt, tpl.fields, answers);
                } else {
                    prompt = tpl.prompt || prompt;
                    const extra = Array.isArray(body.photos) ? body.photos.filter(Boolean) : [];
                    photos = (extra.length ? extra : (body.image ? [body.image] : [])).slice(0, templateFields.MAX_PHOTOS);
                    if (tpl.photo && !photos.length) return res.status(400).json({ error: 'Прикрепите фото' });
                }
                const templateKind = (catalog.getModel(modelKey, { includeDisabled: true, audience }) || {}).kind;
                if (!prompt && templateKind !== 'audio') prompt = 'Сделай изображение по прикреплённому фото';
                if (templateKind !== 'video' && templateKind !== 'audio') prompt = templateFields.withAspect(prompt, aspect);
            } else {
                photos = listedPhotos.slice();
                if (body.image && photos.indexOf(body.image) < 0) photos.unshift(body.image);
                photos = photos.slice(0, templateFields.MAX_PHOTOS);
            }
            if (!prompt && !body.image && !photos.length && !body.audio) return res.status(400).json({ error: 'Введите промпт' });
            const liveModel = catalog.getModel(modelKey, { audience });
            if (!liveModel) return res.status(400).json({ error: 'Эта модель сейчас выключена.' });
            const pickedModel = catalog.getModel(modelKey, { includeDisabled: true, audience });
            const allowPhoto = !pickedModel || (pickedModel.image !== 'forbidden' && pickedModel.image !== 'no');
            const incoming = photos.length ? photos : (body.image ? [body.image] : []);
            const files = allowPhoto ? incoming.slice(0, templateFields.MAX_PHOTOS).filter(Boolean).map(decodeImage) : [];
            const file = files[0] || null;
            const askedGroup = communityGroup(req, req.userId);
            if (askedGroup && String(req.userId).startsWith('-')) {
                try { await db.rememberCommunity(req.userId, askedGroup); } catch (e) {}
            }
            const fields = {
                userId: req.userId,
                prompt,
                modelKey,
                fileBuffer: files.length === 1 ? file.buffer : null,
                fileBuffers: files.length > 1 ? files.map(item => item.buffer) : undefined,
                mimeType: file && file.mime,
                mimeTypes: files.map(item => item.mime),
                exactPrompt,
                aspectRatio: aspect,
                duration,
                quality,
                charge,
                reason,
                keepModel,
                strict,
                audience,
                groupId: askedGroup,
                tune: body.tune && typeof body.tune === 'object' && !Array.isArray(body.tune) ? body.tune : null
            };
            if (body.audio) {
                const audio = decodeAudio(body.audio);
                const seconds = Math.round(Number(body.audioSeconds));
                if (!(seconds > 0) || seconds > 120) return res.status(400).json({ error: 'Голосовое должно быть от 1 до 120 секунд' });
                fields.audioBuffer = audio.buffer;
                fields.audioMime = audio.mime;
                fields.audioSeconds = seconds;
            }
            const photoKb = file && file.buffer ? Math.max(1, Math.round(file.buffer.length / 1024)) : 0;
            if (templateTitle) {
                const service = pickedModel ? (catalog.PROVIDERS[pickedModel.provider] || pickedModel.provider) : 'модель не найдена';
                const remote = (pickedModel && (file ? pickedModel.kieEdit : pickedModel.kieModel)) || (pickedModel && pickedModel.tool) || modelKey;
                const mode = pickedModel && (pickedModel.qualities || []).find(item => item.id === quality);
                const modeText = [mode && mode.name, duration ? duration + ' сек' : ''].filter(Boolean).join(', ');
                fields.workLabel = templateTitle;
                fields.templateId = tpl && tpl.id;
                db.note('tpl', `старт «${templateTitle}» · ${service} · ${modelKey} · ${remote}${modeText ? ' · ' + modeText : ''} · фото ${photoKb ? photoKb + ' КБ' : 'нет'}`).catch(() => {});
            }
            if (genJobs.isLongModel(liveModel) && !body.sync) {
                const running = genJobs.activeJob(req.userId);
                if (running) return res.status(202).json(Object.assign({ ok: true }, genJobs.viewJob(running)));
                const prepared = await gen.prepare({
                    userId: fields.userId,
                    modelKey,
                    hasImage: !!((fields.fileBuffer && fields.fileBuffer.length) || (fields.fileBuffers && fields.fileBuffers.length)),
                    hasText: !!(fields.prompt && String(fields.prompt).trim()),
                    charge: fields.charge,
                    strict: fields.strict,
                    duration: fields.duration,
                    quality: fields.quality,
                    audioSeconds: fields.audioSeconds,
                    audience: fields.audience
                });
                let samples = [];
                try { samples = await db.recentGenDurations(modelKey); } catch (e) { samples = []; }
                const opened = genJobs.openJob(req.userId, {
                    modelKey,
                    modelName: liveModel.name || '',
                    kind: liveModel.kind,
                    expectedMs: genJobs.expectedMs(liveModel.kind === 'video' ? 'video' : 'suno', samples)
                });
                if (opened.created) {
                    genJobs.launchJob(opened.job, async () => {
                        const out = await gen.run({
                            userId: fields.userId,
                            prompt: fields.prompt,
                            model: prepared.model,
                            plugin: prepared.plugin,
                            fileBuffer: fields.fileBuffer,
                            fileBuffers: fields.fileBuffers,
                            mimeType: fields.mimeType,
                            mimeTypes: fields.mimeTypes,
                            aspectRatio: fields.aspectRatio,
                            duration: fields.duration,
                            quality: fields.quality,
                            audioBuffer: fields.audioBuffer,
                            audioMime: fields.audioMime,
                            audioSeconds: fields.audioSeconds,
                            charge: fields.charge,
                            reason: fields.reason,
                            keepModel: fields.keepModel,
                            workLabel: fields.workLabel,
                            templateId: fields.templateId,
                            groupId: fields.groupId,
                            exactPrompt: fields.exactPrompt,
                            tune: fields.tune
                        });
                        return slimGeneration(out, fields.workLabel || fields.prompt || '');
                    }, {
                        fail: (error) => genJobs.taskError(error, gen.userMessage(error)).text,
                        onSeconds: (seconds) => { db.recordGenDuration(modelKey, seconds).catch(() => {}); },
                        onDone: (result) => {
                            if (templateTitle) db.note('tpl', `готово «${templateTitle}» · ${modelKey}`).catch(() => {});
                            autoSendOnDone(sendWorkToChatOnce, req.userId, result, { group: fields.groupId });
                        },
                        onError: (error) => {
                            const shown = gen.userMessage(error);
                            if (body.templateId) db.note('tpl', `сбой · ${modelKey || 'модель'} · ${error.message}`).catch(() => {});
                            else if (shown === gen.QUIET_ERROR) db.note('gen', `кабинет: ${error.message}`).catch(() => {});
                        }
                    });
                }
                return res.status(202).json(Object.assign({ ok: true }, genJobs.viewJob(opened.job)));
            }
            const genStarted = Date.now();
            const result = await gen.generateForWeb(fields);
            const slow = genJobs.slowAudioNote(liveModel, (Date.now() - genStarted) / 1000);
            if (slow) db.note('gen', slow).catch(() => {});
            if (templateTitle) db.note('tpl', `готово «${templateTitle}» · ${modelKey}`).catch(() => {});
            res.json(result);
        } catch (e) {
            const shown = gen.userMessage(e);
            if (body.templateId) db.note('tpl', `сбой · ${modelKey || 'модель'} · ${e.message}`).catch(() => {});
            else if (shown === gen.QUIET_ERROR) db.note('gen', `кабинет: ${e.message}`).catch(() => {});
            const code = e.code === 'busy' ? 429 : 400;
            res.status(code).json({ error: shown });
        }
    });

    app.post('/api/transfer', requireUser, async (req, res) => {
        try {
            const user = await db.getUser(req.userId);
            if (user.blocked) return res.status(403).json({ error: 'Аккаунт в чёрном списке' });
            const body = req.body || {};
            const result = await transfer.transfer({
                userId: req.userId,
                email: body.email,
                credits: body.credits
            });
            if (!result.ok) return res.status(400).json(result);
            res.json(result);
        } catch (e) {
            console.error('API /api/transfer:', e.message);
            res.status(500).json({ error: 'Не удалось перенести кредиты' });
        }
    });

    // Сайт списывает кредиты у вошедшего клиента и просит бота начислить их.
    // Ключ остаётся на серверах, в страницу Тильды его класть нельзя.
    app.post('/api/internal/credit', async (req, res) => {
        if (!transfer.acceptKey(req.headers['x-transfer-key'])) {
            return res.status(403).json({ ok: false, error: 'Перенос не настроен' });
        }
        const body = req.body || {};
        const credits = Math.round(Number(body.credits));
        const transferId = String(body.transferId || '').trim().slice(0, 80);
        const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
        const telegram = String(body.telegram || body.telegramUserId || '').trim().slice(0, 40);
        if (!(credits > 0) || credits > 1000000 || transferId.length < 8 || !email.includes('@') || !telegram) {
            return res.status(400).json({ ok: false, error: 'Некорректные данные перевода' });
        }
        try {
            const user = await db.findTelegramUser(telegram);
            if (!user) {
                return res.status(400).json({ ok: false, error: 'Такого аккаунта в боте нет. Откройте бота, нажмите /start и укажите @username.' });
            }
            if (user.ambiguous) {
                return res.status(400).json({ ok: false, error: 'Укажите числовой id Telegram: такой @username найден у нескольких людей.' });
            }
            if (user.blocked) return res.status(400).json({ ok: false, error: 'Аккаунт в боте заблокирован' });
            const done = await db.creditIncoming({ id: transferId, userId: user.user_id, email, credits });
            if (!done.ok) return res.status(400).json(done);
            return res.json({ ok: true, balance: done.balance, duplicate: !!done.duplicate, telegram: String(user.user_id) });
        } catch (e) {
            console.error('API /api/internal/credit:', e.message);
            return res.status(500).json({ ok: false, error: 'Не удалось начислить кредиты в бот' });
        }
    });

    app.post('/api/transfer-in', requireUser, async (req, res) => {
        try {
            const user = await db.getUser(req.userId);
            if (user.blocked) return res.status(403).json({ error: 'Аккаунт в чёрном списке' });
            const body = req.body || {};
            const result = await transfer.transferFromSite({
                userId: req.userId,
                email: body.email,
                password: body.password,
                credits: body.credits
            });
            if (!result.ok) return res.status(400).json(result);
            res.json(result);
        } catch (e) {
            console.error('API /api/transfer-in:', e.message);
            res.status(500).json({ error: 'Не удалось перенести кредиты' });
        }
    });

    // ---- Админка: вход ----
    app.get('/api/maintenance', async (req, res) => {
        res.json({ on: await maintenance.isOn(), message: maintenance.NOTICE });
    });

    app.get('/api/admin/maintenance', requireAdmin, async (req, res) => {
        res.json({ on: await maintenance.isOn() });
    });

    app.post('/api/admin/maintenance', requireAdmin, async (req, res) => {
        const on = await maintenance.setOn(req.body && req.body.on);
        logAdmin(req, 'техработы', '', on ? 'включены' : 'выключены');
        res.json({ ok: true, on });
    });

    app.post('/api/admin/login', (req, res) => {
        const out = auth.loginResult(req);
        if (out.token) return res.json({ token: out.token });
        return res.status(out.status).json({ error: out.error });
    });

    app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

    app.get('/api/admin/vk', requireAdmin, async (req, res) => {
        try {
            res.json({
                stats: await db.getStats('vk'),
                models: catalog.listModels({ includeDisabled: true }),
                groups: catalog.GROUPS,
                templates: await db.listTemplates(true)
            });
        } catch (e) {
            res.status(500).json({ error: 'Раздел ВК не открылся.' });
        }
    });

    app.post('/api/admin/vk/models', requireAdmin, async (req, res) => {
        try { res.json({ ok: true, models: await catalog.saveVkModels(db, req.body.models || {}) }); }
        catch (e) { res.status(500).json({ error: e.message }); }
    });

    function adminPlatform(value) {
        return value === 'vk' ? 'vk' : value === 'tg' ? 'tg' : '';
    }

    async function tellClient(userId, text, markdown) {
        const id = String(userId);
        if (Number(id) < 0) return vk.notify(id, text);
        const bot = app.locals.bot;
        if (!bot) return false;
        await bot.telegram.sendMessage(id, text, markdown ? { parse_mode: 'Markdown' } : undefined);
        return true;
    }

    async function vkBroadcast(token, peerId, text, keyboard) {
        const params = {
            peer_id: String(peerId),
            random_id: String(Math.floor(Math.random() * 2e9)),
            message: String(text || '').slice(0, 3500)
        };
        if (keyboard) params.keyboard = keyboard;
        const body = new URLSearchParams(Object.assign({ access_token: token, v: '5.199' }, params));
        const res = await axios.post('https://api.vk.com/method/messages.send', body.toString(), {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: 30000
        });
        const data = res.data || {};
        if (data.error) {
            const error = new Error(data.error.error_msg || 'vk');
            error.code = Number(data.error.error_code);
            throw error;
        }
        return data.response;
    }

    async function deliverVk(userId, text, group) {
        const id = Number(userId);
        if (!Number.isInteger(id) || id >= 0) throw new Error('не тот номер');
        const asked = String(group || '').replace(/\D/g, '');
        if (asked) {
            const item = vk.communityList().find(entry => entry.id === asked);
            if (!item || !item.token) throw new Error('сообщество не подключено');
            const peer = String(-id);
            await vkBroadcast(item.token, peer, text, vk.mainMenu(peer, item.id));
            return true;
        }
        let home = '';
        try { home = await db.communityOf(String(id)); } catch (e) { home = ''; }
        const targets = vk.communitiesForNotice(vk.communityList(), home);
        if (!targets.length) throw new Error('сообщество не подключено');
        const peer = String(-id);
        let last = null;
        for (const item of targets) {
            try {
                await vkBroadcast(item.token, peer, text, vk.mainMenu(peer, item.id));
                return true;
            } catch (error) {
                const code = Number(error && error.code);
                if (code === 912 || code === 911) {
                    try {
                        await vkBroadcast(item.token, peer, text, '');
                        return true;
                    } catch (again) { last = again; }
                } else last = error;
                if (home || code === 6) throw last;
            }
        }
        throw last || new Error('не ушло');
    }

    async function deliverTg(userId, text) {
        const bot = app.locals.bot;
        if (!bot) throw new Error('bot offline');
        try {
            await bot.telegram.sendMessage(String(userId), text);
            return true;
        } catch (error) {
            const response = error && error.response ? error.response : {};
            const wrapped = new Error((error && error.message) || 'telegram');
            wrapped.code = Number(response.error_code || error.code || 0);
            if (response.parameters && response.parameters.retry_after != null) wrapped.retryAfter = Number(response.parameters.retry_after);
            throw wrapped;
        }
    }

    function deliverBroadcast(userId, text, platform, group) {
        if (platform === 'vk' || Number(userId) < 0) return deliverVk(userId, text, group);
        return deliverTg(userId, text);
    }

    async function notifyAdmins(text) {
        const bot = app.locals.bot;
        if (!bot) return;
        for (const adminId of auth.adminIds()) {
            try { await bot.telegram.sendMessage(adminId, text, { parse_mode: 'Markdown' }); } catch (e) {}
        }
    }

    app.use((req, res, next) => {
        if (req.method !== 'POST') return next();
        const pathName = req.path || '';
        if (pathName !== '/api/admin/tickets/answer' && pathName !== '/api/admin/tickets/close') return next();
        res.on('finish', () => {
            if (res.statusCode < 200 || res.statusCode >= 300) return;
            const raw = req.body && req.body.id;
            const id = adminCore.numId(raw);
            logAdmin(req, pathName.endsWith('/close') ? 'закрыл диалог' : 'ответ в поддержке', id == null ? '' : String(id), '');
        });
        next();
    });

    app.use(supportChat.router({
        db,
        requireUser,
        requireAdmin,
        tellClient,
        notifyAdmins,
        adminPlatform,
        supportEnabled() { return !!catalog.getGeneral().support_enabled; }
    }));

    app.get('/api/admin/vk/communities', requireAdmin, (req, res) => {
        res.json({ communities: vk.adminHomes() });
    });

    app.get('/api/admin/vk/course-drops', requireAdmin, async (req, res) => {
        try {
            res.json({ people: await assistant.listCourseDrops() });
        } catch (e) {
            res.status(500).json({ error: 'Список на исключение не открылся.' });
        }
    });

    app.post('/api/admin/vk/course-drops/clear', requireAdmin, async (req, res) => {
        try {
            const id = Number(req.body && req.body.id);
            await assistant.clearCourseDrop(id);
            res.json({ ok: true, people: await assistant.listCourseDrops() });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Отметку не сохранили.' });
        }
    });

    app.get('/api/admin/vk/course', requireAdmin, async (req, res) => {
        try {
            const course = await assistant.courseList();
            if (!course.ok) return res.status(502).json({ error: course.error || 'Уроки второго бота не открылись.' });
            res.json({
                shelves: course.shelves || [],
                sections: course.sections || [],
                lessons: course.lessons || []
            });
        } catch (e) {
            res.status(500).json({ error: 'Уроки второго бота не открылись.' });
        }
    });

    app.post('/api/admin/vk/course/save', requireAdmin, async (req, res) => {
        try {
            const course = await assistant.courseSave(req.body || {});
            if (!course.ok) return res.status(400).json({ ok: false, error: course.error || 'Урок не сохранился.' });
            res.json({ ok: true, lesson: course.lesson || null });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Урок не сохранился.' });
        }
    });

    app.post('/api/admin/vk/course/section', requireAdmin, async (req, res) => {
        try {
            const course = await assistant.courseSection(req.body || {});
            if (!course.ok) return res.status(400).json({ ok: false, error: course.error || 'Раздел не сохранился.' });
            res.json({ ok: true, section: course.section || null });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Раздел не сохранился.' });
        }
    });

    app.post('/api/admin/vk/course/section/remove', requireAdmin, async (req, res) => {
        try {
            const course = await assistant.courseSectionRemove(req.body || {});
            if (!course.ok) return res.status(400).json({ ok: false, error: course.error || 'Раздел не удалился.' });
            res.json({ ok: true });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Раздел не удалился.' });
        }
    });

    app.post('/api/admin/vk/course/remove', requireAdmin, async (req, res) => {
        try {
            const id = req.body && typeof req.body.id === 'string' ? req.body.id : '';
            const course = await assistant.courseRemove(id);
            if (!course.ok) return res.status(400).json({ ok: false, error: course.error || 'Урок не снялся.' });
            res.json({ ok: true });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Урок не снялся.' });
        }
    });

    app.get('/api/admin/vk/assistant', requireAdmin, async (req, res) => {
        try {
            const pack = await assistant.adminList();
            pack.closed = communityClosed();
            pack.shopGate = shopGate();
            res.json(pack);
        } catch (e) {
            res.status(500).json({ error: 'Помощник доната не открылся.' });
        }
    });

    app.post('/api/admin/vk/assistant/gate', requireAdmin, async (req, res) => {
        try {
            const closed = !!(req.body && req.body.closed);
            const general = await catalog.saveGeneral(db, { community_closed: closed });
            res.json({ ok: true, closed: general.community_closed === true });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Вход не переключился.' });
        }
    });

    app.post('/api/admin/vk/assistant/shop-gate', requireAdmin, async (req, res) => {
        try {
            const raw = req.body && req.body.gate;
            const gate = raw === 'all' || raw === 'new' ? raw : '';
            const general = await catalog.saveGeneral(db, { shop_gate: gate });
            const saved = general.shop_gate === 'all' || general.shop_gate === 'new' ? general.shop_gate : '';
            res.json({ ok: true, gate: saved });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Вход не переключился.' });
        }
    });

    app.post('/api/admin/vk/assistant/sync', requireAdmin, async (req, res) => {
        try {
            const pack = await vk.communityDonut(vk.clubGroupId());
            if (pack.donorError) return res.status(502).json({ ok: false, error: pack.donorError });
            const result = await assistant.registerLive(pack.donors || []);
            res.json({ ok: true, on: result.on, off: result.off });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Список донов не обновился.' });
        }
    });

    app.post('/api/admin/vk/assistant/course', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const userId = assistant.vkId(body.userId);
            if (!userId || typeof body.open !== 'boolean') return res.status(400).json({ ok: false, error: 'Нужен номер ВК.' });
            const result = await assistant.setCourse(userId, body.open);
            if (!result) return res.status(404).json({ ok: false, error: 'Этот дон ещё не записан.' });
            res.json({ ok: true, course: result.course });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Доступ к кафедре не изменился.' });
        }
    });

    app.post('/api/admin/vk/assistant/active', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const userId = assistant.vkId(body.userId);
            if (!userId) return res.status(400).json({ ok: false, error: 'Нужен номер ВК.' });
            await assistant.applyEvent(body.active ? 'prolong' : 'expire', userId, '');
            res.json({ ok: true });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Статус дона не изменился.' });
        }
    });

    app.post('/api/admin/vk/assistant/demo/stop', requireAdmin, async (req, res) => {
        try {
            res.json(await assistant.stopDemo());
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Демонстрация не отключилась.' });
        }
    });

    app.post('/api/admin/vk/assistant/demo', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const checked = await vk.checkCommunityToken(body.token, body.groupId);
            const saved = await assistant.installDemo(checked.id, body.token, checked.name || 'Демонстрация');
            res.json(saved);
        } catch (e) {
            const message = e && e.public ? e.message : 'Демонстрация не подключилась.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/admin/vk/assistant/desk', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const saved = await assistant.saveDesk(body.userId, body);
            res.json(saved);
        } catch (e) {
            const message = e && e.public ? e.message : 'Карточка не сохранилась.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/admin/vk/assistant/shop', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const saved = await assistant.saveShop(body.userId, body);
            res.json(saved);
        } catch (e) {
            const message = e && e.public ? e.message : 'Настройки бота не сохранились.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.get('/api/admin/vk/assistant/ping', requireAdmin, async (req, res) => {
        try {
            res.json(await assistant.setupAlert());
        } catch (e) {
            res.status(500).json({ open: 0 });
        }
    });

    app.post('/api/admin/vk/assistant/setup/message', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const saved = await assistant.addSetupTalk(body.userId, body.text, 'dev');
            res.json(saved);
        } catch (e) {
            const message = e && e.public ? e.message : 'Сообщение не отправилось.';
            res.status(400).json({ ok: false, error: message });
        }
    });

    app.post('/api/admin/vk/assistant/setup/close', requireAdmin, async (req, res) => {
        try {
            const result = await assistant.finishSetup(req.body && req.body.userId);
            res.json(result);
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Заявка не закрылась.' });
        }
    });

    app.post('/api/admin/vk/assistant/wipe', requireAdmin, async (req, res) => {
        try {
            const result = await assistant.wipeCommunity(req.body && req.body.groupId);
            if (!result.ok) return res.status(400).json(result);
            res.json(result);
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Данные сообщества не удалились.' });
        }
    });

    app.post('/api/admin/vk/assistant/drop', requireAdmin, async (req, res) => {
        try {
            const result = await assistant.adminDrop(req.body && req.body.groupId);
            if (!result.ok) return res.status(400).json(result);
            res.json(result);
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Сообщество не отключилось.' });
        }
    });

    function refuseBananaAdmin(res, group) {
        if (!vk.isBananaCommunity(group)) return false;
        res.status(404).json({ ok: false, error: 'В бананаПапе нет рейтинга, магазина и доната.' });
        return true;
    }

    app.get('/api/admin/vk/donut', requireAdmin, async (req, res) => {
        try {
            const groupId = vk.communityId(req.query.group);
            if (refuseBananaAdmin(res, groupId)) return;
            const report = await vk.communityDonut(groupId);
            const rows = await db.listDonutLog(report.id, 200);
            const faces = await vk.attachFaces(rows.map(row => ({ user_id: String(-Number(row.user_id)) })));
            const named = new Map(faces.map(row => [String(row.userId), row]));
            const events = rows.map(row => {
                const face = named.get(String(-Number(row.user_id))) || {};
                return {
                    userId: Number(row.user_id),
                    name: face.name || `ВК ${row.user_id}`,
                    photo: face.photo || '',
                    kind: row.kind,
                    amount: Number(row.amount) || 0,
                    at: row.created_at
                };
            });
            res.json({ report, events });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось открыть донаты.' });
        }
    });

    app.get('/api/admin/vk/rating', requireAdmin, async (req, res) => {
        try {
            const now = new Date();
            const range = req.query.period === 'previous' ? activity.previousMonth(now) : activity.monthRange(now);
            const group = vk.communityId(req.query.group);
            if (refuseBananaAdmin(res, group)) return;
            const pack = await vk.monthActivity(group, range, 200, { sync: req.query.period !== 'previous' });
            const rows = await vk.attachFaces(pack.rows);
            const hidden = await vk.attachFaces((pack.hidden || []).map(id => ({ user_id: id })));
            const key = `vk_rate_bonus_${group}_${range.start.toISOString().slice(0, 10)}`;
            const saved = await db.getSettings([key]);
            res.json({
                week: range.label,
                period: req.query.period === 'previous' ? 'previous' : 'current',
                rules: activity.rulesText(),
                points: activity.POINTS,
                posts: pack.posts.length,
                rows,
                hidden,
                paid: saved[key] || null
            });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось открыть рейтинг.' });
        }
    });

    app.post('/api/admin/vk/rating-hide', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const group = vk.communityId(body.group);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBananaAdmin(res, group)) return;
            const ids = await vk.setRatingHidden(group, body.userId, !!body.hide);
            res.json({ ok: true, hidden: ids });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Не удалось изменить список рейтинга.' });
        }
    });

    app.post('/api/admin/vk/rating-bonus', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const group = vk.communityId(body.group);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBananaAdmin(res, group)) return;
            const now = new Date();
            const range = body.period === 'current' ? activity.monthRange(now) : activity.previousMonth(now);
            const period = range.start.toISOString().slice(0, 10);
            const key = `vk_rate_bonus_${group}_${period}`;
            const saved = await db.getSettings([key]);
            const rows = await vk.attachFaces((await vk.monthActivity(group, range, 200)).rows);
            const places = (Array.isArray(body.places) ? body.places : []).slice(0, 3);
            const grants = activity.bonusGrants(rows, places, 0).filter(grant => grant.place <= 3);
            if (!grants.length) return res.json({ ok: false, error: 'Укажите сумму для первых трёх мест.' });
            const run = await grantRatingPrizes(db.pool, {
                group,
                period,
                grants,
                reasonOf: (grant) => `Рейтинг · ${range.label} · место ${grant.place}`
            });
            const winners = run.winners.map((grant) => {
                const row = rows.find(item => String(item.userId) === String(grant.userId));
                return { name: row && row.name || 'Ученик', points: row && row.points || 0, amount: grant.amount };
            });
            for (const grant of run.winners) {
                try {
                    await tellClient(grant.userId, `Приз рейтинга: ${grant.amount} кредитов.\n${range.label}, место ${grant.place}.\nБаланс: ${grant.balance} кр.`);
                } catch (e) {}
            }
            if (run.count > 0) {
                const paid = { at: new Date().toISOString(), count: run.count, total: run.total, label: range.label };
                await db.setSetting(key, paid);
                let posted = false;
                try { posted = await vk.publishPrize(group, range, winners); } catch (e) { posted = false; }
                return res.json({ ok: true, count: run.count, total: run.total, label: range.label, posted, error: '' });
            }
            if (run.skipped > 0 && run.failed === 0) {
                return res.json({
                    ok: false,
                    already: !body.again,
                    paid: saved[key] || null,
                    error: body.again ? 'Этим людям приз уже начислен.' : 'За этот месяц бонус уже начислен.'
                });
            }
            res.json({ ok: false, count: 0, total: 0, label: range.label, posted: false, error: 'Не получилось начислить' });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Не удалось начислить бонус.' });
        }
    });

    app.get('/api/admin/vk/shop', requireAdmin, async (req, res) => {
        try {
            const group = vk.communityId(req.query.group);
            if (!group) return res.status(400).json({ error: 'Нет сообщества' });
            if (refuseBananaAdmin(res, group)) return;
            const items = await shop.listItems(group, false);
            const orders = await shop.listOrders(group);
            const faces = await vk.attachFaces(orders.map(row => ({ user_id: row.userId })));
            const named = new Map(faces.map(row => [String(row.userId), row]));
            const promos = await promo.listAdmin(group);
            res.json({
                packages: catalog.listPackages().map(item => ({ id: item.id, title: item.title, price: item.price, credits: item.credits })),
                promos,
                items,
                orders: orders.map(row => {
                    const face = named.get(String(row.userId)) || {};
                    return Object.assign({}, row, { name: face.name || row.userId, photo: face.photo || '' });
                }),
                fresh: orders.filter(row => row.status === 'new').length
            });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось открыть магазин.' });
        }
    });

    app.post('/api/admin/vk/shop-item', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const group = vk.communityId(body.group);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBananaAdmin(res, group)) return;
            const saved = await shop.saveItem(group, body);
            res.json(saved);
        } catch (e) {
            res.status(400).json({ ok: false, error: e && e.code === 'photo' ? e.message : 'Не удалось сохранить товар.' });
        }
    });

    app.post('/api/admin/vk/shop-order', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const group = vk.communityId(body.group);
            const action = String(body.action || '');
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBananaAdmin(res, group)) return;
            if (action === 'cancel') return res.json(await shop.cancelOrder(group, body.id));
            if (action === 'done') {
                const result = await shop.finishOrder(group, body.id);
                if (result.ok) {
                    try { await tellClient(result.order.user_id, `Заказ магазина выполнен: ${result.order.title}.`); } catch (e) {}
                }
                return res.json(result);
            }
            if (action === 'credit') {
                const taken = await shop.takeCreditOrder(group, body.id);
                if (!taken.ok) return res.json(taken);
                try {
                    await tellClient(taken.order.userId, `Обмен бонусов: ${taken.order.credits} кредитов.\nБаланс: ${taken.balance} кр.`);
                } catch (e) {}
                return res.json({ ok: true, credits: taken.order.credits, balance: taken.balance });
            }
            res.json({ ok: false, error: 'Неизвестное действие.' });
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Не удалось обработать заявку.' });
        }
    });

    app.post('/api/admin/vk/promo', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const group = vk.communityId(body.group);
            if (!group) return res.status(400).json({ ok: false, error: 'Нет сообщества' });
            if (refuseBananaAdmin(res, group)) return;
            if (body.action === 'off') return res.json(await promo.closeAdmin(group, body.id));
            res.json(await promo.addAdmin(group, body));
        } catch (e) {
            res.status(500).json({ ok: false, error: 'Код не сохранился.' });
        }
    });

    app.get('/api/admin/gen-failures', requireAdmin, async (req, res) => {
        try {
            res.json(await db.adminGenFailures(req.query));
        } catch (e) {
            res.status(500).json({ error: 'gen_failures' });
        }
    });

    app.get('/api/admin/stats', requireAdmin, async (req, res) => {
        try { res.json({ stats: await db.getStats(adminPlatform(req.query.platform) || undefined, req.query.group) }); }
        catch (e) { res.status(500).json({ error: e.message }); }
    });

    function adminScope(platform, group, alias) {
        const params = [];
        const gate = platform === 'vk' ? `${alias}.user_id < 0` : platform === 'tg' ? `${alias}.user_id > 0` : 'TRUE';
        const id = String(group || '').replace(/\D/g, '');
        const groupSql = id ? ` AND ${alias}.vk_group = $${params.push(id) && params.length}` : '';
        return { where: `${gate}${groupSql}`, params };
    }
    function adminPct(part, whole) {
        if (!whole) return null;
        return Math.round((Number(part) * 1000) / Number(whole)) / 10;
    }
    async function attachAdminInsights(analytics, platform, group, period) {
        const payers = analytics.payers || [];
        const ids = payers.map(row => String(row.id || '')).filter(Boolean);
        if (ids.length) {
            const extra = await db.pool.query(
                `SELECT u.user_id::text AS id,
                        COALESCE((SELECT SUM(p.credits)::int FROM yookassa_payment p WHERE p.user_id = u.user_id::text), 0) AS ltv,
                        COALESCE((SELECT (-SUM(h.delta))::int FROM history h WHERE h.user_id = u.user_id AND h.delta < 0
                          AND (h.reason LIKE 'Генерация · %' OR h.reason LIKE 'Шаблон · %' OR h.reason LIKE 'ВК · %')), 0) AS spent
                 FROM users u WHERE u.user_id::text = ANY($1::text[])`,
                [ids]
            );
            const byId = new Map(extra.rows.map(row => [row.id, row]));
            analytics.payers = payers.map(row => {
                const found = byId.get(String(row.id)) || {};
                return Object.assign({}, row, { ltv: Number(found.ltv) || 0, spent: Number(found.spent) || 0 });
            });
        }
        const scope = adminScope(platform, group, 'u');
        const kept = await db.pool.query(
            `SELECT COUNT(*) FILTER (WHERE u.created_at <= NOW() - INTERVAL '7 days')::int AS base7,
                    COUNT(*) FILTER (WHERE u.created_at <= NOW() - INTERVAL '7 days' AND u.last_seen >= u.created_at + INTERVAL '7 days')::int AS back7,
                    COUNT(*) FILTER (WHERE u.created_at <= NOW() - INTERVAL '30 days')::int AS base30,
                    COUNT(*) FILTER (WHERE u.created_at <= NOW() - INTERVAL '30 days' AND u.last_seen >= u.created_at + INTERVAL '30 days')::int AS back30
             FROM users u WHERE ${scope.where}`,
            scope.params
        );
        const hold = kept.rows[0] || {};
        analytics.retention = { week: adminPct(hold.back7, hold.base7), month: adminPct(hold.back30, hold.base30) };
        const days = period === 'today' ? 1 : period === '7' ? 7 : period === '30' ? 30 : 0;
        if (days) {
            const span = days === 1
                ? `(date_trunc('day', now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow')`
                : `(now() - interval '${days} days')`;
            const hours = await db.pool.query(
                `SELECT to_char((h.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Moscow', 'HH24') AS hour,
                        COUNT(*)::int AS n
                 FROM history h JOIN users u ON u.user_id = h.user_id
                 WHERE ${scope.where} AND h.delta < 0
                   AND (h.reason LIKE 'Генерация · %' OR h.reason LIKE 'Шаблон · %' OR h.reason LIKE 'ВК · %')
                   AND h.created_at >= ${span}
                 GROUP BY 1`,
                scope.params
            );
            const byHour = new Map(hours.rows.map(row => [row.hour, Number(row.n) || 0]));
            analytics.peaks = Array.from({ length: 24 }, (_, hour) => {
                const label = String(hour).padStart(2, '0');
                return { label, gens: Math.round(((byHour.get(label) || 0) / days) * 10) / 10 };
            });
        }
    }
    async function adminRuns(userId) {
        const id = String(userId);
        const works = await db.pool.query(
            `SELECT w.model, w.created_at, COALESCE(t.title, '') AS template
             FROM works w LEFT JOIN templates t ON t.id = w.template_id
             WHERE w.user_id = $1 ORDER BY w.created_at DESC LIMIT 20`,
            [id]
        );
        const hist = await db.pool.query(
            `SELECT created_at, reason FROM history
             WHERE user_id = $1 AND (
               reason LIKE 'Генерация · %' OR reason LIKE 'Шаблон · %' OR reason LIKE 'ВК · %'
               OR reason = 'Возврат · генерация не вышла'
             ) ORDER BY id DESC LIMIT 40`,
            [id]
        );
        const used = new Set();
        const rows = [];
        hist.rows.forEach(row => {
            const reason = String(row.reason || '');
            const refund = reason === 'Возврат · генерация не вышла';
            const at = new Date(row.created_at).getTime();
            let model = '';
            let template = '';
            if (reason.startsWith('Шаблон · ')) template = reason.slice('Шаблон · '.length);
            else if (reason.startsWith('Генерация · ')) model = reason.slice('Генерация · '.length);
            else if (reason.startsWith('ВК · ')) model = reason.slice('ВК · '.length);
            if (!refund) {
                const match = works.rows.findIndex((work, index) => {
                    if (used.has(index)) return false;
                    if (Math.abs(new Date(work.created_at).getTime() - at) > 2 * 60 * 1000) return false;
                    if (model && work.model && work.model !== model) return false;
                    return true;
                });
                if (match >= 0) {
                    used.add(match);
                    if (!template) template = works.rows[match].template || '';
                    if (!model) model = works.rows[match].model || '';
                }
            }
            rows.push({ at: row.created_at, model, template, status: refund ? 'refund' : 'ok' });
        });
        works.rows.forEach((work, index) => {
            if (used.has(index)) return;
            rows.push({ at: work.created_at, model: work.model || '', template: work.template || '', status: 'ok' });
        });
        rows.sort((a, b) => new Date(b.at) - new Date(a.at));
        return rows.slice(0, 20);
    }
    function sendCsv(res, name, rows) {
        const cell = value => {
            const text = value == null ? '' : String(value);
            return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
        };
        const body = '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="' + name + '"');
        res.send(body);
    }

    app.get('/api/admin/analytics', requireAdmin, async (req, res) => {
        try {
            const platform = adminPlatform(req.query.platform) || undefined;
            const analytics = await db.getAnalytics(platform, req.query.group, req.query.period);
            await attachAdminInsights(analytics, platform, req.query.group, req.query.period);
            res.json({ ok: true, analytics });
        } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
    });

    app.get('/api/admin/users', requireAdmin, async (req, res) => {
        try {
            const q = (req.query.q || '').toString().trim();
            const blocked = req.query.blocked === '1' ? 'blocked' : req.query.blocked === '0' ? 'blocked = false' : '';
            const balance = req.query.balance === 'plus' ? 'balance > 0' : req.query.balance === 'zero' ? 'balance <= 0' : '';
            const seen = req.query.seen === '1' ? "last_seen >= NOW() - INTERVAL '1 day'"
                : req.query.seen === '7' ? "last_seen >= NOW() - INTERVAL '7 days'"
                : req.query.seen === '30' ? "last_seen >= NOW() - INTERVAL '30 days'"
                : req.query.seen === 'idle' ? "(last_seen IS NULL OR last_seen < NOW() - INTERVAL '30 days')"
                : '';
            const platform = adminPlatform(req.query.platform);
            const group = String(req.query.group || '').replace(/\D/g, '');
            const digits = q.replace(/\D/g, '');
            const gate = platform === 'vk' ? 'AND user_id < 0' : platform === 'tg' ? 'AND user_id > 0' : '';
            const params = [`%${q}%`];
            let search = `(user_id::text ILIKE $1 OR COALESCE(username,'') ILIKE $1)`;
            if (digits) {
                params.push(`%${digits}`);
                search = `(${search} OR user_id::text LIKE $${params.length})`;
            }
            let groupSql = '';
            if (group) {
                params.push(group);
                groupSql = ` AND user_id IN (SELECT user_id FROM vk_member WHERE group_id = $${params.length})`;
            }
            const extra = [blocked, balance, seen].filter(Boolean).map(part => ` AND ${part}`).join('');
            const result = await db.pool.query(
                `SELECT user_id::text AS user_id, username, balance, current_model, blocked, gens, spent, created_at, last_seen, vk_group::text AS vk_group,
                        COALESCE((SELECT string_agg(m.group_id::text, ',' ORDER BY m.seen_at DESC) FROM vk_member m WHERE m.user_id = users.user_id), '') AS groups
                 FROM users
                 WHERE ${search} ${gate}${groupSql}${extra}
                 ORDER BY last_seen DESC NULLS LAST LIMIT ${blocked === 'blocked' ? 200 : 100}`,
                params
            );
            res.json({ users: result.rows });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.get('/api/admin/user', requireAdmin, async (req, res) => {
        try {
            const found = await db.adminClient(req.query.userId);
            if (!found) return res.status(404).json({ ok: false, error: 'Клиент не найден' });
            const runs = await adminRuns(found.user.user_id);
            res.json({ ok: true, user: found.user, history: found.history, runs });
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    app.post('/api/admin/balance', requireAdmin, async (req, res) => {
        try {
            const { userId, delta, reason } = req.body || {};
            if (!userId || delta === undefined) return res.status(400).json({ error: 'userId and delta required' });
            const newBalance = await db.updateBalance(userId, Number(delta), reason || 'Админ');
            if (newBalance !== null) logAdmin(req, 'баланс', userId, (Number(delta) > 0 ? '+' : '') + Number(delta));
            if (newBalance !== null && Number(delta) !== 0) {
                const sign = Number(delta) > 0 ? `Начислено ${delta}` : `Списано ${Math.abs(delta)}`;
                try { await tellClient(userId, `${sign} кредитов.\nБаланс: ${newBalance} кр.`); } catch (e) {}
            }
            res.json({ ok: newBalance !== null, balance: newBalance, error: newBalance === null ? 'Не получилось изменить баланс' : '' });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/api/admin/block', requireAdmin, async (req, res) => {
        try {
            const { userId, blocked } = req.body || {};
            if (!userId) return res.status(400).json({ error: 'userId required' });
            let next = blocked;
            if (typeof next !== 'boolean') next = !(await db.getUser(userId)).blocked;
            await db.setBlocked(userId, next);
            logAdmin(req, next ? 'блок' : 'разблок', userId, '');
            res.json({ ok: true, blocked: next });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/api/admin/message', requireAdmin, async (req, res) => {
        try {
            const { userId, text } = req.body || {};
            if (!userId || !text) return res.status(400).json({ error: 'userId and text required' });
            const vkUser = Number(userId) < 0;
            if (!vkUser && !app.locals.bot) return res.status(503).json({ error: 'bot offline' });
            const sent = await tellClient(userId, String(text), !vkUser);
            if (!sent) return res.status(503).json({ error: vkUser ? 'Сообщение во ВК не ушло' : 'Сообщение не ушло' });
            res.json({ ok: true });
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    });

    app.get('/api/admin/broadcast/audience', requireAdmin, async (req, res) => {
        try {
            const platform = adminPlatform(req.query.platform) || 'tg';
            const group = platform === 'vk' ? String(req.query.group || '').replace(/\D/g, '') : '';
            const total = await db.listUserIds(platform, { group });
            const subscribers = platform === 'vk' ? await db.listUserIds(platform, { mail: true, group }) : total;
            res.json({ ok: true, total: total.length, subscribers: subscribers.length, group });
        } catch (e) {
            res.status(500).json({ ok: false, error: e.message });
        }
    });

    broadcastJobs.attachBroadcast(app, {
        requireAdmin,
        listIds: (platform, subscribers, group) => db.listUserIds(platform, { mail: !!subscribers, group }),
        send: (id, text, platform, group) => deliverBroadcast(id, text, platform, group),
        note: (line) => db.note('admin', line),
        line: adminCore.adminLine,
        readState: async () => {
            const saved = await db.getSettings([broadcastJobs.STATE_KEY]);
            return saved[broadcastJobs.STATE_KEY] || null;
        },
        writeState: (value) => db.setSetting(broadcastJobs.STATE_KEY, value),
        who: (req) => req.admin,
        gate: async (platform) => {
            if (platform === 'resume') {
                const saved = await db.getSettings([broadcastJobs.STATE_KEY]);
                const state = saved[broadcastJobs.STATE_KEY];
                if (state && state.platform === 'tg' && !app.locals.bot) return { status: 503, body: { error: 'bot offline' } };
                return null;
            }
            if (platform === 'tg' && !app.locals.bot) return { status: 503, body: { error: 'bot offline' } };
            return null;
        }
    });

    // ---- Админка: шаблоны ----
    app.get('/api/admin/templates', requireAdmin, async (req, res) => {
        try {
            const audience = req.query.audience === 'vk' ? 'vk' : req.query.audience === 'tg' ? 'tg' : undefined;
            const every = req.query.all === '1';
            const place = req.query.audience === 'vk' ? 'vk' : 'tg';
            const group = String(req.query.group || '').replace(/\D/g, '');
            const name = botUsername();
            const templates = (await db.listTemplates(true, every ? undefined : audience)).map(row => templatesSrc.attachChannelLink(row, name, place, group));
            const topicCatalog = await db.listTopicCatalog();
            res.json({ templates, topicCatalog });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    app.post('/api/admin/template-topics', requireAdmin, async (req, res) => {
        try {
            const topicCatalog = await db.rememberTopics(req.body && req.body.name);
            res.json({ ok: true, topicCatalog });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/api/admin/templates', requireAdmin, async (req, res) => {
        try {
            const { title, prompt } = req.body || {};
            if (!title || !prompt) return res.status(400).json({ error: 'title and prompt required' });
            const template = await db.saveTemplate(req.body);
            logAdmin(req, req.body.id ? 'правка шаблона' : 'новый шаблон', template && template.id, title);
            res.json({ ok: true, template });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/api/admin/templates/link', requireAdmin, async (req, res) => {
        try {
            const tpl = await templatesSrc.getFull(req.body && req.body.id);
            if (!tpl) return res.status(404).json({ error: 'Шаблон скрыт или не найден. Сначала включите показ в кабинете.' });
            const place = req.body && req.body.audience === 'vk' ? 'vk' : 'tg';
            const url = templatesSrc.templateShareLink(tpl, botUsername(), place);
            res.json({ ok: true, url, title: tpl.title });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/api/admin/templates/channel', requireAdmin, async (req, res) => {
        try {
            const tpl = await templatesSrc.getFull(req.body && req.body.id);
            if (!tpl) return res.status(404).json({ error: 'Шаблон скрыт или не найден. Сначала включите показ в кабинете.' });
            if (tpl.audience === 'vk') {
                return res.status(400).json({ error: 'Этот шаблон только во ВК. Скопируйте ссылку приложения и вставьте её в пост.' });
            }
            const gateBot = app.locals.bot;
            if (!gateBot) return res.status(503).json({ error: 'Бот сейчас недоступен' });
            const url = share.templateLink(botUsername(), tpl.id);
            const posted = await share.sendChannel(gateBot.telegram, {
                ...share.imagePayload(tpl.image),
                caption: share.templateCaption(tpl),
                button: share.BUTTON,
                url
            });
            if (!posted.ok) return res.status(502).json({ error: posted.error });
            db.note('tpl', `в канал шаблон «${tpl.title}»`).catch(() => {});
            res.json({ ok: true, url });
        } catch (e) {
            res.status(500).json({ error: 'Не удалось отправить шаблон в канал' });
        }
    });

    app.post('/api/admin/templates/delete', requireAdmin, async (req, res) => {
        try {
            await db.deleteTemplate(req.body.id);
            logAdmin(req, 'удаление шаблона', req.body && req.body.id, '');
            res.json({ ok: true });
        }
        catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ---- Админка: модели / пакеты / общие настройки ----
    app.get('/api/admin/models', requireAdmin, (req, res) => {
        res.json({
            models: catalog.listModels({ includeDisabled: true }),
            groups: catalog.GROUPS,
            providers: catalog.PROVIDERS,
            kie: !!String(process.env.KIE_API_KEY || '').trim()
        });
    });

    app.get('/api/admin/export/users', requireAdmin, async (req, res) => {
        try {
            const q = (req.query.q || '').toString().trim();
            const blocked = req.query.blocked === '1' ? 'blocked' : req.query.blocked === '0' ? 'blocked = false' : '';
            const balance = req.query.balance === 'plus' ? 'balance > 0' : req.query.balance === 'zero' ? 'balance <= 0' : '';
            const seen = req.query.seen === '1' ? "last_seen >= NOW() - INTERVAL '1 day'"
                : req.query.seen === '7' ? "last_seen >= NOW() - INTERVAL '7 days'"
                : req.query.seen === '30' ? "last_seen >= NOW() - INTERVAL '30 days'"
                : req.query.seen === 'idle' ? "(last_seen IS NULL OR last_seen < NOW() - INTERVAL '30 days')"
                : '';
            const platform = adminPlatform(req.query.platform);
            const group = String(req.query.group || '').replace(/\D/g, '');
            const digits = q.replace(/\D/g, '');
            const gate = platform === 'vk' ? 'AND user_id < 0' : platform === 'tg' ? 'AND user_id > 0' : '';
            const params = [`%${q}%`];
            let search = `(user_id::text ILIKE $1 OR COALESCE(username,'') ILIKE $1)`;
            if (digits) {
                params.push(`%${digits}`);
                search = `(${search} OR user_id::text LIKE $${params.length})`;
            }
            let groupSql = '';
            if (group) {
                params.push(group);
                groupSql = ` AND user_id IN (SELECT user_id FROM vk_member WHERE group_id = $${params.length})`;
            }
            const extra = [blocked, balance, seen].filter(Boolean).map(part => ` AND ${part}`).join('');
            const result = await db.pool.query(
                `SELECT user_id::text AS user_id, COALESCE(username, '') AS username, balance,
                        blocked, COALESCE(gens, 0) AS gens, COALESCE(spent, 0) AS spent, created_at, last_seen
                 FROM users WHERE ${search} ${gate}${groupSql}${extra}
                 ORDER BY last_seen DESC NULLS LAST LIMIT 20000`,
                params
            );
            const rows = [['Номер', 'Имя', 'Баланс', 'ЧС', 'Генерации', 'Потрачено', 'Регистрация', 'Визит']];
            result.rows.forEach(row => rows.push([
                row.user_id, row.username, row.balance, row.blocked ? 'да' : '', row.gens, row.spent,
                row.created_at ? new Date(row.created_at).toISOString() : '',
                row.last_seen ? new Date(row.last_seen).toISOString() : ''
            ]));
            logAdmin(req, 'выгрузка клиентов', '', String(result.rows.length));
            sendCsv(res, 'clients.csv', rows);
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    app.get('/api/admin/export/payments', requireAdmin, async (req, res) => {
        try {
            const scope = adminScope(adminPlatform(req.query.platform), req.query.group, 'u');
            const result = await db.pool.query(
                `SELECT p.payment_id, p.user_id, COALESCE(u.username, '') AS username, p.credits, p.created_at
                 FROM yookassa_payment p JOIN users u ON u.user_id::text = p.user_id
                 WHERE ${scope.where}
                 ORDER BY p.created_at DESC LIMIT 20000`,
                scope.params
            );
            const rows = [['Платёж', 'Номер', 'Имя', 'Сумма', 'Когда']];
            result.rows.forEach(row => rows.push([
                row.payment_id, row.user_id, row.username, row.credits,
                row.created_at ? new Date(row.created_at).toISOString() : ''
            ]));
            logAdmin(req, 'выгрузка платежей', '', String(result.rows.length));
            sendCsv(res, 'payments.csv', rows);
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    app.get('/api/admin/ledger', requireAdmin, async (req, res) => {
        try {
            const scope = adminScope(adminPlatform(req.query.platform), req.query.group, 'u');
            const params = scope.params.slice();
            const q = String(req.query.q || '').trim();
            let search = '';
            if (q) {
                params.push(`%${q}%`);
                const n = params.length;
                search = ` AND (h.reason ILIKE $${n} OR u.user_id::text ILIKE $${n} OR COALESCE(u.username,'') ILIKE $${n})`;
            }
            const sign = req.query.sign === 'plus' ? ' AND h.delta > 0' : req.query.sign === 'minus' ? ' AND h.delta < 0' : '';
            const result = await db.pool.query(
                `SELECT h.created_at, u.user_id::text AS user_id, COALESCE(u.username, '') AS username,
                        h.delta, h.balance, h.reason
                 FROM history h JOIN users u ON u.user_id = h.user_id
                 WHERE ${scope.where}
                   AND h.reason NOT LIKE 'Генерация · %'
                   AND h.reason NOT LIKE 'Шаблон · %'
                   AND h.reason NOT LIKE 'ВК · %'
                   AND h.reason NOT LIKE 'Возврат%'
                   AND h.reason <> 'Пополнение ЮKassa'
                   AND h.reason <> 'Приветственный бонус'
                   ${search}${sign}
                 ORDER BY h.id DESC LIMIT 200`,
                params
            );
            res.json({ ok: true, rows: result.rows });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    app.get('/api/admin/journal', requireAdmin, async (req, res) => {
        try {
            const query = req.query || {};
            const limit = query.limit == null || query.limit === '' ? 200 : query.limit;
            const filter = {};
            if (query.kind) filter.kind = query.kind;
            if (query.q) filter.q = query.q;
            if (query.before) filter.before = query.before;
            res.json({ items: await db.listJournal(limit, filter) });
        } catch (e) {
            res.status(500).json({ error: 'Журнал недоступен' });
        }
    });

    app.post('/api/admin/models', requireAdmin, async (req, res) => {
        try {
            const pricesOnly = !!(req.body && req.body.pricesOnly);
            const save = pricesOnly ? catalog.saveModelPrices : catalog.saveModels;
            const models = await save(db, req.body.models || {});
            logAdmin(req, pricesOnly ? 'цены моделей' : 'модели', '', pricesOnly ? 'цены' : 'цены и тумблеры');
            res.json({ ok: true, models });
        }
        catch (e) { res.status(500).json({ error: e.message }); }
    });

    app.get('/api/admin/packages', requireAdmin, (req, res) => res.json({ packages: catalog.listPackages() }));

    app.post('/api/admin/packages', requireAdmin, async (req, res) => {
        try {
            const packages = await catalog.savePackages(db, req.body.packages || []);
            logAdmin(req, 'пакеты', '', String((req.body.packages || []).length));
            res.json({ ok: true, packages });
        }
        catch (e) { res.status(500).json({ error: e.message }); }
    });

    app.get('/api/admin/general', requireAdmin, (req, res) => {
        const audience = req.query.platform === 'vk' ? 'vk' : 'tg';
        res.json({ general: catalog.getGeneral(), models: publicModels(audience) });
    });

    app.post('/api/admin/general', requireAdmin, async (req, res) => {
        try {
            const general = await catalog.saveGeneral(db, req.body.general || {});
            logAdmin(req, 'настройки', '', Object.keys((req.body && req.body.general) || {}).join(', '));
            res.json({ ok: true, general });
        }
        catch (e) { res.status(500).json({ error: e.message }); }
    });

    app.get('/api/admin/audit', requireAdmin, async (req, res) => {
        const marks = require('../core/audit-marks');
        const key = marks.keyFor(req.query.platform, req.query.group);
        if (!key) return res.status(400).json({ error: 'область' });
        try {
            const saved = await db.getSettings([key]);
            res.json({ ok: true, marks: marks.read(saved[key]) });
        } catch (e) {
            res.status(500).json({ error: 'аудит' });
        }
    });

    app.post('/api/admin/audit', requireAdmin, async (req, res) => {
        const marks = require('../core/audit-marks');
        const key = marks.keyFor(req.body && req.body.platform, req.body && req.body.group);
        if (!key) return res.status(400).json({ error: 'область' });
        try {
            const clean = marks.clean(req.body && req.body.marks);
            await db.setSetting(key, clean);
            res.json({ ok: true, marks: clean });
        } catch (e) {
            res.status(500).json({ error: 'аудит' });
        }
    });

    app.get('/api/admin/database', requireAdmin, async (req, res) => {
        const google = require('../core/google-copy');
        let postgres = false;
        try {
            await db.pool.query('SELECT 1');
            postgres = true;
        } catch (e) {
            postgres = false;
        }
        let openCharges = [];
        try {
            const rows = await db.pool.query(
                "SELECT id, amount, status, created_at FROM gen_charge WHERE status = 'open' ORDER BY created_at ASC LIMIT 30"
            );
            openCharges = rows.rows.map(row => ({
                id: String(row.id),
                amount: row.amount,
                status: row.status,
                at: row.created_at
            }));
        } catch (e) {
            openCharges = [];
        }
        res.json({
            ok: true,
            postgres,
            google: google.status(),
            journal: { days: db.JOURNAL_DAYS, max: db.JOURNAL_MAX },
            openCharges,
            note: 'Открытая операция после сбоя не возвращается автоматически и не запускает вторую генерацию.'
        });
    });

    app.post('/api/admin/database/sync', requireAdmin, async (req, res) => {
        const google = require('../core/google-copy');
        const result = await google.syncSafe(db);
        res.json(result);
    });

    const passwordWarning = auth.passwordStartupWarning();
    if (passwordWarning) db.note('sys', passwordWarning).catch(() => {});

    if (!options || options.listen !== false) {
        const PORT = process.env.PORT || 10000;
        app.listen(PORT, '0.0.0.0', () => {
            console.log(`📱 Интерфейс и Мини-приложение запущены на порту ${PORT}`);
        });
    }

    return app;
}

module.exports = { startWebApp, grantRatingPrizes, vkPageOrigin, vkCorsHeaders, vkRequestToken, cacheWork, cachedWork, clearWorkCache, loadWorkBytes, fillWorkRange, takeWorkSend, clearWorkSendJobs, deliverSavedWork, sendWorkToChatOnce, autoSendOnDone, savedWorkIds, slimGeneration, vkAutoSendOn, VK_FILE_REJECTED, VK_SEND_UNKNOWN };
