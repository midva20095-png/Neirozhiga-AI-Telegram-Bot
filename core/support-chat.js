const express = require('express');
const sharp = require('sharp');

const IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_EDGE = 1600;
const IMAGES_PER_MESSAGE = 5;
const IMAGES_PER_DAY = 30;
const MESSAGE_GAP_MS = 5000;
const TEXT_LIMIT = 4000;
const APP_NOTE = 'Есть ответ поддержки, откройте Кабинет → Помощь';
const CLOSED_MARK = 'Диалог закрыт';

const sentAt = new Map();

function resetSupportLimits() {
    sentAt.clear();
}

function isAppSource(source) {
    return source === 'webapp' || source === 'vk-app';
}

function appSource(userId) {
    return Number(userId) < 0 ? 'vk-app' : 'webapp';
}

function sourceLabel(ticket) {
    const source = String((ticket && ticket.source) || 'bot');
    if (source === 'vk-app') return 'сообщество ВК';
    if (source === 'webapp' && Number(ticket.user_id) < 0) return 'сообщество ВК';
    if (source === 'webapp') return 'приложение Telegram';
    return 'бот';
}

function isClosedStatus(status) {
    return status === 'closed' || status === 'answered';
}

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function decodeImage(input) {
    const raw = String(input || '');
    const marked = raw.match(/^data:image\/[a-z0-9.+-]+;base64,(.+)$/i);
    const b64 = (marked ? marked[1] : raw).replace(/\s/g, '');
    if (!b64 || b64.length > 8 * 1024 * 1024) throw httpError(400, 'Файл больше 5 МБ');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > IMAGE_BYTES) throw httpError(400, 'Файл больше 5 МБ');
    return buf;
}

async function compressImage(buffer) {
    let meta;
    try {
        meta = await sharp(buffer, { failOn: 'none' }).metadata();
    } catch (error) {
        throw httpError(400, 'Можно прикрепить jpeg, png или webp');
    }
    const format = String(meta.format || '');
    if (format !== 'jpeg' && format !== 'png' && format !== 'webp') {
        throw httpError(400, 'Можно прикрепить jpeg, png или webp');
    }
    const out = await sharp(buffer, { failOn: 'none', limitInputPixels: 40e6 })
        .rotate()
        .resize({ width: IMAGE_EDGE, height: IMAGE_EDGE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
    return { mime: 'image/webp', bytes: out };
}

function idsOf(value) {
    const list = Array.isArray(value) ? value : [];
    const ids = [];
    list.forEach((item) => {
        const id = Number(item);
        if (Number.isInteger(id) && id > 0 && !ids.includes(id)) ids.push(id);
    });
    return ids.slice(0, IMAGES_PER_MESSAGE);
}

function stamp(value) {
    if (!value) return 0;
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? 0 : time;
}

function composeThread(ticket, posts, files) {
    const byPost = new Map();
    (files || []).forEach((file) => {
        const key = Number(file.post_id);
        if (!key) return;
        if (!byPost.has(key)) byPost.set(key, []);
        byPost.get(key).push({ id: Number(file.id) });
    });
    let items = [];
    if (posts && posts.length) {
        items = posts.map((post) => ({
            id: Number(post.id),
            role: post.role,
            body: post.body || '',
            at: post.created_at,
            files: byPost.get(Number(post.id)) || []
        }));
    } else if (ticket) {
        items.push({ id: 0, role: 'client', body: ticket.message || '', at: ticket.created_at, files: [] });
        if (ticket.answer) items.push({ id: 0, role: 'staff', body: ticket.answer, at: ticket.answered_at, files: [] });
    }
    if (ticket && isClosedStatus(ticket.status) && !items.some((item) => item.role === 'system')) {
        items.push({ id: 0, role: 'system', body: CLOSED_MARK, at: ticket.answered_at || ticket.created_at, files: [] });
    }
    return items;
}

function freshTicket(ticket, posts) {
    if (!ticket || ticket.status !== 'open') return false;
    if (!isAppSource(ticket.source)) return true;
    const seen = stamp(ticket.staff_read_at);
    const clientPosts = (posts || []).filter((post) => post.role === 'client');
    if (!clientPosts.length) return seen === 0;
    return clientPosts.some((post) => stamp(post.created_at) > seen);
}

function publicTicket(ticket, posts, files) {
    return {
        id: Number(ticket.id),
        user_id: ticket.user_id,
        username: ticket.username,
        message: ticket.message,
        answer: ticket.answer,
        status: ticket.status,
        source: ticket.source,
        created_at: ticket.created_at,
        answered_at: ticket.answered_at,
        app: isAppSource(ticket.source),
        source_label: sourceLabel(ticket),
        fresh: freshTicket(ticket, posts),
        posts: composeThread(ticket, posts, files)
    };
}

function clientDialog(ticket, posts, files) {
    if (!ticket) return null;
    return {
        id: Number(ticket.id),
        status: ticket.status,
        closed: isClosedStatus(ticket.status),
        source: ticket.source,
        posts: composeThread(ticket, posts, files)
    };
}

function digestOf(rows) {
    let open = 0;
    let closed = 0;
    let unread = 0;
    let latest = 0;
    (rows || []).forEach((row) => {
        if (isClosedStatus(row.status)) closed += 1;
        else if (row.status === 'open') open += 1;
        latest = Math.max(latest, stamp(row.created_at), stamp(row.last_at));
        if (row.status !== 'open') return;
        if (!isAppSource(row.source)) {
            unread += 1;
            return;
        }
        const seen = stamp(row.staff_read_at);
        const client = stamp(row.client_at);
        if (!client) {
            if (!seen) unread += 1;
            return;
        }
        if (client > seen) unread += 1;
    });
    return {
        unread,
        open,
        closed,
        all: (rows || []).length,
        latest: latest ? new Date(latest).toISOString() : null
    };
}

function unreadOf(ticket, posts) {
    if (!ticket || ticket.status !== 'open' || !isAppSource(ticket.source)) return false;
    const seen = stamp(ticket.client_read_at);
    return (posts || []).some((post) => (post.role === 'staff' || post.role === 'system') && stamp(post.created_at) > seen);
}

function takeMessageSlot(userId, now) {
    const key = String(userId);
    const prev = sentAt.get(key) || 0;
    if (now - prev < MESSAGE_GAP_MS) return false;
    sentAt.set(key, now);
    return true;
}

function router(deps) {
    const db = deps.db;
    const routes = express.Router();

    async function ownDialog(userId) {
        return db.supportLatestApp(userId);
    }

    routes.get('/api/support/unread', deps.requireUser, async (req, res) => {
        try {
            await db.supportSweepFiles();
            const ticket = await ownDialog(req.userId);
            const posts = ticket ? await db.supportPosts([ticket.id]) : [];
            res.json({ unread: unreadOf(ticket, posts) });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.get('/api/support', deps.requireUser, async (req, res) => {
        try {
            const ticket = await ownDialog(req.userId);
            if (ticket && ticket.status === 'open') await db.supportMarkRead(ticket.id, 'client');
            const posts = ticket ? await db.supportPosts([ticket.id]) : [];
            const files = ticket ? await db.supportFileList([ticket.id]) : [];
            const fresh = ticket ? Object.assign({}, ticket, { client_read_at: ticket.status === 'open' ? new Date() : ticket.client_read_at }) : null;
            res.json({ ok: true, dialog: clientDialog(fresh, posts, files) });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.get('/api/support/file/:id', deps.requireUser, async (req, res) => {
        try {
            const file = await db.supportGetFile(req.params.id);
            if (!file || !file.post_id) return res.status(404).json({ error: 'Нет файла' });
            const mine = String(file.user_id) === String(req.userId);
            let allowed = mine;
            if (!allowed && file.ticket_id) {
                const ticket = await db.supportGetTicket(file.ticket_id);
                allowed = !!(ticket && String(ticket.user_id) === String(req.userId));
            }
            if (!allowed) return res.status(404).json({ error: 'Нет файла' });
            if (file.mime !== 'image/webp' && file.mime !== 'image/jpeg') return res.status(404).json({ error: 'Нет файла' });
            res.setHeader('Content-Type', file.mime);
            res.setHeader('Cache-Control', 'private, no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.send(file.bytes);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.post('/api/support/image', deps.requireUser, async (req, res) => {
        try {
            if (!deps.supportEnabled()) return res.status(403).json({ error: 'disabled' });
            await db.supportSweepFiles();
            const loose = await db.supportCountLoose(req.userId);
            if (loose >= IMAGES_PER_MESSAGE) return res.status(400).json({ error: 'Можно прикрепить не больше 5 скриншотов' });
            const today = await db.supportCountFilesToday(req.userId);
            if (today >= IMAGES_PER_DAY) return res.status(400).json({ error: 'На сегодня лимит скриншотов исчерпан' });
            const packed = await compressImage(decodeImage(req.body && req.body.data));
            const saved = await db.supportInsertFile({ userId: req.userId, mime: packed.mime, bytes: packed.bytes });
            res.json({ ok: true, id: Number(saved.id) });
        } catch (error) {
            res.status(error.status || 500).json({ error: error.message });
        }
    });

    routes.post('/api/support/image/drop', deps.requireUser, async (req, res) => {
        try {
            await db.supportDropFile(req.body && req.body.id, req.userId);
            res.json({ ok: true });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.post('/api/support', deps.requireUser, async (req, res) => {
        try {
            if (!deps.supportEnabled()) return res.status(403).json({ error: 'disabled' });
            const message = String((req.body && req.body.message) || '').trim().slice(0, TEXT_LIMIT);
            const fileIds = idsOf(req.body && req.body.files);
            if (!message && !fileIds.length) return res.status(400).json({ error: 'Введите сообщение' });
            await db.supportSweepFiles();
            if (fileIds.length) {
                const loose = await db.supportLooseFiles(fileIds, req.userId);
                if (loose.length !== fileIds.length) return res.status(400).json({ error: 'Скриншот уже не прикреплён' });
            }
            if (!takeMessageSlot(req.userId, Date.now())) return res.status(429).json({ error: 'Подождите несколько секунд' });
            let ticket = await ownDialog(req.userId);
            let created = false;
            if (!ticket || ticket.status !== 'open') {
                const user = await db.getUser(req.userId);
                ticket = await db.createTicket(req.userId, user && user.username, message || 'Скриншот', appSource(req.userId));
                created = true;
            }
            const post = await db.supportAddPost(ticket.id, 'client', message);
            if (fileIds.length) await db.supportBindFiles(fileIds, req.userId, ticket.id, post.id);
            const note = `🚨 *Обращение из кабинета*\n\n👤 ID: \`${req.userId}\`\n💬 ${message || 'Скриншот'}`;
            try { await deps.notifyAdmins(note); } catch (error) {}
            res.json({ ok: true, ticket_id: Number(ticket.id), created });
        } catch (error) {
            res.status(error.status || 500).json({ error: error.message });
        }
    });

    routes.post('/api/support/close', deps.requireUser, async (req, res) => {
        try {
            const ticket = await ownDialog(req.userId);
            if (!ticket || ticket.status !== 'open' || !isAppSource(ticket.source)) {
                return res.status(400).json({ error: 'Нет открытого диалога' });
            }
            const closed = await db.supportClose(ticket.id);
            if (closed) {
                await db.supportAddPost(closed.id, 'system', CLOSED_MARK);
                await db.supportMarkRead(closed.id, 'client');
            }
            res.json({ ok: true });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.get('/api/admin/tickets/ping', deps.requireAdmin, async (req, res) => {
        try {
            const platform = deps.adminPlatform(req.query.platform);
            const rows = await db.supportDigest(platform || undefined, req.query.group);
            res.json(digestOf(rows));
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.get('/api/admin/tickets/posts', deps.requireAdmin, async (req, res) => {
        try {
            const id = Number(req.query.id);
            const after = Number(req.query.after) || 0;
            const ticket = id ? await db.supportGetTicket(id) : null;
            if (!ticket) return res.status(404).json({ error: 'Нет обращения' });
            const platform = deps.adminPlatform(req.query.platform);
            const user = Number(ticket.user_id);
            if (platform === 'vk' && !(user < 0)) return res.status(404).json({ error: 'Нет обращения' });
            if (platform === 'tg' && !(user > 0)) return res.status(404).json({ error: 'Нет обращения' });
            const group = String(req.query.group || '').replace(/\D/g, '');
            if (group && !(await db.supportInGroup(ticket.user_id, group))) {
                return res.status(404).json({ error: 'Нет обращения' });
            }
            const posts = await db.supportPostsAfter(id, after);
            const files = await db.supportFileList([id]);
            res.json({
                posts: posts.map((post) => ({
                    id: Number(post.id),
                    role: post.role,
                    body: post.body || '',
                    at: post.created_at,
                    files: files
                        .filter((file) => Number(file.post_id) === Number(post.id))
                        .map((file) => ({ id: Number(file.id) }))
                }))
            });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.get('/api/admin/tickets', deps.requireAdmin, async (req, res) => {
        try {
            const platform = deps.adminPlatform(req.query.platform);
            const tickets = await db.listTickets(req.query.status || 'open', platform || undefined, req.query.group);
            const ids = tickets.map((ticket) => ticket.id);
            const posts = ids.length ? await db.supportPosts(ids) : [];
            const files = ids.length ? await db.supportFileList(ids) : [];
            const byTicket = new Map();
            posts.forEach((post) => {
                const key = Number(post.ticket_id);
                if (!byTicket.has(key)) byTicket.set(key, []);
                byTicket.get(key).push(post);
            });
            res.json({
                tickets: tickets.map((ticket) => publicTicket(ticket, byTicket.get(Number(ticket.id)) || [], files))
            });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.post('/api/admin/tickets/seen', deps.requireAdmin, async (req, res) => {
        try {
            const ids = idsOf(req.body && req.body.ids);
            for (const id of ids) {
                const ticket = await db.supportGetTicket(id);
                if (ticket && isAppSource(ticket.source)) await db.supportMarkRead(id, 'staff');
            }
            res.json({ ok: true });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.get('/api/admin/tickets/file/:id', deps.requireAdmin, async (req, res) => {
        try {
            const file = await db.supportGetFile(req.params.id);
            if (!file || (file.mime !== 'image/webp' && file.mime !== 'image/jpeg')) return res.status(404).json({ error: 'Нет файла' });
            res.setHeader('Content-Type', file.mime);
            res.setHeader('Cache-Control', 'private, no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.send(file.bytes);
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.post('/api/admin/tickets/image', deps.requireAdmin, async (req, res) => {
        try {
            await db.supportSweepFiles();
            const packed = await compressImage(decodeImage(req.body && req.body.data));
            const saved = await db.supportInsertFile({ userId: '0', mime: packed.mime, bytes: packed.bytes });
            res.json({ ok: true, id: Number(saved.id) });
        } catch (error) {
            res.status(error.status || 500).json({ error: error.message });
        }
    });

    routes.post('/api/admin/tickets/answer', deps.requireAdmin, async (req, res) => {
        try {
            const id = Number(req.body && req.body.id);
            const answer = String((req.body && req.body.answer) || '').trim().slice(0, TEXT_LIMIT);
            const fileIds = idsOf(req.body && req.body.files);
            if (!id) return res.status(400).json({ error: 'id and answer required' });
            const ticket = await db.supportGetTicket(id);
            if (!ticket) return res.status(404).json({ error: 'Нет обращения' });
            if (!isAppSource(ticket.source)) {
                if (!answer) return res.status(400).json({ error: 'id and answer required' });
                const updated = await db.answerTicket(id, answer);
                if (updated) {
                    const vkUser = Number(updated.user_id) < 0;
                    const text = vkUser ? `Ответ поддержки:\n\n${answer}` : `💬 *Ответ поддержки:*\n\n${answer}`;
                    try { await deps.tellClient(updated.user_id, text, !vkUser); } catch (error) {}
                }
                return res.json({ ok: true, ticket: updated });
            }
            if (ticket.status !== 'open') return res.status(400).json({ error: 'Диалог закрыт' });
            if (!answer && !fileIds.length) return res.status(400).json({ error: 'id and answer required' });
            if (fileIds.length) {
                const loose = await db.supportLooseFiles(fileIds, '0');
                if (loose.length !== fileIds.length) return res.status(400).json({ error: 'Скриншот уже не прикреплён' });
            }
            const post = await db.supportAddPost(ticket.id, 'staff', answer);
            if (fileIds.length) await db.supportBindFiles(fileIds, '0', ticket.id, post.id);
            await db.supportMarkRead(ticket.id, 'staff');
            try { await deps.tellClient(ticket.user_id, APP_NOTE, false); } catch (error) {}
            res.json({ ok: true, ticket });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.post('/api/admin/tickets/close', deps.requireAdmin, async (req, res) => {
        try {
            const id = Number(req.body && req.body.id);
            const ticket = id ? await db.supportGetTicket(id) : null;
            if (!ticket || ticket.status !== 'open') {
                return res.status(400).json({ error: 'Нет открытого диалога' });
            }
            const closed = await db.supportClose(ticket.id);
            if (!closed) return res.status(400).json({ error: 'Нет открытого диалога' });
            if (isAppSource(ticket.source)) {
                await db.supportAddPost(closed.id, 'system', CLOSED_MARK);
            } else {
                const posts = await db.supportPosts([closed.id]);
                if (posts.length) await db.supportAddPost(closed.id, 'system', CLOSED_MARK);
                const vkUser = Number(closed.user_id) < 0;
                try { await deps.tellClient(closed.user_id, 'Диалог закрыт.', !vkUser); } catch (error) {}
            }
            res.json({ ok: true });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    routes.post('/api/admin/tickets/reopen', deps.requireAdmin, async (req, res) => {
        try {
            const id = Number(req.body && req.body.id);
            const ticket = id ? await db.supportGetTicket(id) : null;
            if (!ticket || !isClosedStatus(ticket.status)) {
                return res.status(400).json({ error: 'Нет закрытого диалога' });
            }
            const opened = await db.supportReopen(ticket.id);
            if (!opened) return res.status(400).json({ error: 'Нет закрытого диалога' });
            res.json({ ok: true });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    return routes;
}

module.exports = {
    APP_NOTE,
    CLOSED_MARK,
    IMAGES_PER_DAY,
    IMAGE_EDGE,
    compressImage,
    composeThread,
    isAppSource,
    resetSupportLimits,
    router,
    sourceLabel
};
