require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const sharp = require('sharp');
const support = require('./support-chat');

function memoryDb() {
    const state = { tickets: [], posts: [], files: [], members: [], seq: 1 };
    const now = () => new Date();
    return {
        state,
        async getUser() { return { username: 'client' }; },
        async createTicket(userId, username, message, source) {
            const row = {
                id: state.seq++, user_id: String(userId), username, message, answer: null,
                status: 'open', source, created_at: now(), answered_at: null,
                client_read_at: null, staff_read_at: null
            };
            state.tickets.push(row);
            return row;
        },
        async answerTicket(id, answer) {
            const row = state.tickets.find((item) => item.id === Number(id));
            if (!row) return null;
            row.answer = answer;
            row.status = 'answered';
            row.answered_at = now();
            return row;
        },
        async listTickets(status) {
            return state.tickets.filter((item) => {
                if (status === 'closed') return item.status === 'closed' || item.status === 'answered';
                if (status && status !== 'all') return item.status === status;
                return true;
            }).slice().reverse();
        },
        async supportLatestApp(userId) {
            const rows = state.tickets.filter((item) => String(item.user_id) === String(userId) && (item.source === 'webapp' || item.source === 'vk-app'));
            return rows.length ? rows[rows.length - 1] : null;
        },
        async supportGetTicket(id) {
            return state.tickets.find((item) => item.id === Number(id)) || null;
        },
        async supportPosts(ids) {
            const set = new Set(ids.map(Number));
            return state.posts.filter((item) => set.has(Number(item.ticket_id)));
        },
        async supportAddPost(ticketId, role, body) {
            const row = { id: state.seq++, ticket_id: Number(ticketId), role, body: String(body || ''), created_at: now() };
            state.posts.push(row);
            return row;
        },
        async supportFileList(ids) {
            const set = new Set(ids.map(Number));
            return state.files.filter((item) => item.post_id && set.has(Number(item.ticket_id)));
        },
        async supportGetFile(id) {
            return state.files.find((item) => item.id === Number(id)) || null;
        },
        async supportInsertFile({ userId, mime, bytes }) {
            const row = { id: state.seq++, user_id: String(userId), mime, bytes, ticket_id: null, post_id: null, created_at: now() };
            state.files.push(row);
            return { id: row.id };
        },
        async supportLooseFiles(ids, userId) {
            const hour = Date.now() - 3600000;
            return state.files.filter((item) => ids.map(Number).includes(item.id) && item.user_id === String(userId) && !item.post_id && item.created_at.getTime() >= hour);
        },
        async supportBindFiles(ids, userId, ticketId, postId) {
            const rows = [];
            state.files.forEach((item) => {
                if (ids.map(Number).includes(item.id) && item.user_id === String(userId) && !item.post_id) {
                    item.ticket_id = ticketId;
                    item.post_id = postId;
                    rows.push({ id: item.id });
                }
            });
            return rows;
        },
        async supportDropFile(id, userId) {
            const index = state.files.findIndex((item) => item.id === Number(id) && item.user_id === String(userId) && !item.post_id);
            if (index >= 0) state.files.splice(index, 1);
        },
        async supportCountLoose(userId) {
            const hour = Date.now() - 3600000;
            return state.files.filter((item) => item.user_id === String(userId) && !item.post_id && item.created_at.getTime() >= hour).length;
        },
        async supportCountFilesToday(userId) {
            return state.files.filter((item) => item.user_id === String(userId)).length;
        },
        async supportSweepFiles() {
            const hour = Date.now() - 3600000;
            state.files = state.files.filter((item) => item.post_id || item.created_at.getTime() >= hour);
        },
        async supportMarkRead(id, who) {
            const row = state.tickets.find((item) => item.id === Number(id));
            if (!row) return;
            if (who === 'staff') row.staff_read_at = now();
            else row.client_read_at = now();
        },
        async supportClose(id) {
            const row = state.tickets.find((item) => item.id === Number(id) && item.status === 'open');
            if (!row) return null;
            row.status = 'closed';
            row.answered_at = now();
            return row;
        },
        async supportReopen(id) {
            const row = state.tickets.find((item) => item.id === Number(id) && (item.status === 'closed' || item.status === 'answered'));
            if (!row) return null;
            row.status = 'open';
            return row;
        },
        async supportDigest(platform, groupId) {
            const group = String(groupId || '').replace(/\D/g, '');
            return state.tickets.filter((item) => {
                const id = Number(item.user_id);
                if (platform === 'vk' && !(id < 0)) return false;
                if (platform === 'tg' && !(id > 0)) return false;
                if (!group) return true;
                return state.members.some((member) => member.user_id === String(item.user_id) && member.group_id === group);
            }).slice().reverse().map((item) => {
                const posts = state.posts.filter((post) => post.ticket_id === item.id);
                const last = posts.reduce((max, post) => Math.max(max, post.created_at.getTime()), 0);
                const client = posts.filter((post) => post.role === 'client').reduce((max, post) => Math.max(max, post.created_at.getTime()), 0);
                return {
                    id: item.id,
                    status: item.status,
                    source: item.source,
                    user_id: item.user_id,
                    staff_read_at: item.staff_read_at,
                    created_at: item.created_at,
                    last_at: last ? new Date(last) : null,
                    client_at: client ? new Date(client) : null
                };
            });
        },
        async supportPostsAfter(ticketId, afterId) {
            const after = Number(afterId) || 0;
            return state.posts.filter((item) => item.ticket_id === Number(ticketId) && item.id > after);
        },
        async supportInGroup(userId, groupId) {
            const group = String(groupId || '').replace(/\D/g, '');
            if (!group) return true;
            return state.members.some((member) => member.user_id === String(userId) && member.group_id === group);
        }
    };
}

async function listen(db, notes) {
    const app = express();
    app.use(express.json({ limit: '12mb' }));
    app.use(support.router({
        db,
        requireUser(req, res, next) {
            const id = req.headers['x-user'];
            if (!id) return res.status(401).json({ error: 'auth_required' });
            req.userId = String(id);
            next();
        },
        requireAdmin(req, res, next) {
            if (req.headers['x-admin'] !== '1') return res.status(401).json({ error: 'admin_auth_required' });
            next();
        },
        async tellClient(userId, text) { notes.push({ userId: String(userId), text }); },
        async notifyAdmins() {},
        adminPlatform(value) { return value === 'vk' ? 'vk' : value === 'tg' ? 'tg' : ''; },
        supportEnabled() { return true; }
    }));
    const server = await new Promise((resolve) => {
        const handle = app.listen(0, '127.0.0.1', () => resolve(handle));
    });
    return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function call(base, method, url, body, headers) {
    const response = await fetch(base + url, {
        method,
        headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
        body: body == null ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (error) { data = { raw: text }; }
    return { status: response.status, data, text, type: response.headers.get('content-type') };
}

test('создание диалога, ответ админа и закрытие', async () => {
    support.resetSupportLimits();
    const db = memoryDb();
    const notes = [];
    const { server, base } = await listen(db, notes);
    try {
        const created = await call(base, 'POST', '/api/support', { message: 'Не открывается кабинет' }, { 'x-user': '42' });
        assert.equal(created.status, 200);
        assert.equal(created.data.ok, true);
        assert.equal(db.state.tickets[0].status, 'open');
        assert.equal(db.state.tickets[0].source, 'webapp');
        const reply = await call(base, 'POST', '/api/admin/tickets/answer', { id: created.data.ticket_id, answer: 'Проверяем' }, { 'x-admin': '1' });
        assert.equal(reply.status, 200);
        assert.equal(db.state.tickets[0].status, 'open');
        assert.equal(notes.length, 1);
        assert.equal(notes[0].text, support.APP_NOTE);
        assert.equal(notes[0].userId, '42');
        const mine = await call(base, 'GET', '/api/support', null, { 'x-user': '42' });
        assert.equal(mine.data.dialog.closed, false);
        assert.equal(mine.data.dialog.posts.some((post) => post.body === 'Проверяем' && post.role === 'staff'), true);
        const closed = await call(base, 'POST', '/api/admin/tickets/close', { id: created.data.ticket_id }, { 'x-admin': '1' });
        assert.equal(closed.status, 200);
        assert.equal(db.state.tickets[0].status, 'closed');
        const after = await call(base, 'GET', '/api/support', null, { 'x-user': '42' });
        assert.equal(after.data.dialog.closed, true);
        assert.equal(after.data.dialog.posts.some((post) => post.body === 'Диалог закрыт'), true);
        assert.equal(notes.length, 1);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('админ завершает открытый диалог из бота и клиент получает уведомление', async () => {
    support.resetSupportLimits();
    const db = memoryDb();
    const notes = [];
    const { server, base } = await listen(db, notes);
    try {
        const bot = await db.createTicket('-771473930', 'vk:771473930', 'Не пришло фото', 'bot');
        const closed = await call(base, 'POST', '/api/admin/tickets/close', { id: bot.id }, { 'x-admin': '1' });
        assert.equal(closed.status, 200);
        assert.equal(bot.status, 'closed');
        assert.equal(notes.length, 1);
        assert.equal(notes[0].userId, '-771473930');
        assert.equal(notes[0].text, 'Диалог закрыт.');
        const listed = await call(base, 'GET', '/api/admin/tickets?status=open&platform=vk', null, { 'x-admin': '1' });
        assert.equal(listed.data.tickets.some((item) => item.id === bot.id), false);
        const done = await call(base, 'GET', '/api/admin/tickets?status=closed&platform=vk', null, { 'x-admin': '1' });
        assert.equal(done.data.tickets.some((item) => item.id === bot.id && item.status === 'closed'), true);
        const again = await call(base, 'POST', '/api/admin/tickets/close', { id: bot.id }, { 'x-admin': '1' });
        assert.equal(again.status, 400);
        const reopened = await call(base, 'POST', '/api/admin/tickets/reopen', { id: bot.id }, { 'x-admin': '1' });
        assert.equal(reopened.status, 200);
        assert.equal(bot.status, 'open');
        const back = await call(base, 'GET', '/api/admin/tickets?status=open&platform=vk', null, { 'x-admin': '1' });
        assert.equal(back.data.tickets.some((item) => item.id === bot.id && item.status === 'open'), true);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('чужой диалог и чужой файл недоступны', async () => {
    support.resetSupportLimits();
    const db = memoryDb();
    const { server, base } = await listen(db, []);
    try {
        const png = await sharp({ create: { width: 20, height: 10, channels: 3, background: { r: 20, g: 40, b: 200 } } }).png().toBuffer();
        const uploaded = await call(base, 'POST', '/api/support/image', { data: png.toString('base64') }, { 'x-user': '7' });
        assert.equal(uploaded.status, 200);
        const sent = await call(base, 'POST', '/api/support', { message: 'Скрин', files: [uploaded.data.id] }, { 'x-user': '7' });
        assert.equal(sent.status, 200);
        const other = await call(base, 'GET', '/api/support', null, { 'x-user': '8' });
        assert.equal(other.data.dialog, null);
        const file = await fetch(base + '/api/support/file/' + uploaded.data.id, { headers: { 'x-user': '8' } });
        assert.equal(file.status, 404);
        const own = await fetch(base + '/api/support/file/' + uploaded.data.id, { headers: { 'x-user': '7' } });
        assert.equal(own.status, 200);
        assert.equal(own.headers.get('content-type'), 'image/webp');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('картинка сжимается, а загрузка не съедает лимит сообщения', async () => {
    support.resetSupportLimits();
    const db = memoryDb();
    const { server, base } = await listen(db, []);
    try {
        const wide = await sharp({ create: { width: 2000, height: 800, channels: 3, background: { r: 10, g: 180, b: 40 } } }).png().toBuffer();
        const first = await call(base, 'POST', '/api/support/image', { data: wide.toString('base64') }, { 'x-user': '3' });
        const second = await call(base, 'POST', '/api/support/image', { data: wide.toString('base64') }, { 'x-user': '3' });
        assert.equal(first.status, 200);
        assert.equal(second.status, 200);
        const stored = db.state.files[0];
        assert.equal(stored.mime, 'image/webp');
        const meta = await sharp(stored.bytes).metadata();
        assert.ok(meta.width <= support.IMAGE_EDGE);
        assert.ok(meta.height <= support.IMAGE_EDGE);
        const sent = await call(base, 'POST', '/api/support', { message: 'Два скрина', files: [first.data.id, second.data.id] }, { 'x-user': '3' });
        assert.equal(sent.status, 200);
        const again = await call(base, 'POST', '/api/support', { message: 'Сразу ещё' }, { 'x-user': '3' });
        assert.equal(again.status, 429);
        const third = await call(base, 'POST', '/api/support/image', { data: wide.toString('base64') }, { 'x-user': '3' });
        assert.equal(third.status, 200);
        const old = db.state.files.find((item) => item.id === third.data.id);
        old.created_at = new Date(Date.now() - 2 * 3600000);
        old.post_id = null;
        const kept = await call(base, 'POST', '/api/support/image', { data: wide.toString('base64') }, { 'x-user': '3' });
        assert.equal(kept.status, 200);
        assert.equal(db.state.files.some((item) => item.id === third.data.id), false);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('лимит скриншотов на сутки и ответ из бота не меняются', async () => {
    support.resetSupportLimits();
    const db = memoryDb();
    const notes = [];
    const { server, base } = await listen(db, notes);
    try {
        for (let i = 0; i < support.IMAGES_PER_DAY; i += 1) {
            db.state.files.push({
                id: 1000 + i, user_id: '9', mime: 'image/webp', bytes: Buffer.from('x'),
                ticket_id: 1, post_id: 1, created_at: new Date()
            });
        }
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
        const blocked = await call(base, 'POST', '/api/support/image', { data: png.toString('base64') }, { 'x-user': '9' });
        assert.equal(blocked.status, 400);
        const bot = await db.createTicket('15', '@client', 'Вопрос из бота', 'bot');
        const answer = await call(base, 'POST', '/api/admin/tickets/answer', { id: bot.id, answer: 'Ответ как раньше' }, { 'x-admin': '1' });
        assert.equal(answer.status, 200);
        assert.equal(bot.status, 'answered');
        assert.equal(bot.answer, 'Ответ как раньше');
        assert.equal(notes[0].text, '💬 *Ответ поддержки:*\n\nОтвет как раньше');
        const huge = Buffer.alloc(5 * 1024 * 1024 + 1, 1);
        const over = await call(base, 'POST', '/api/support/image', { data: huge.toString('base64') }, { 'x-user': '11' });
        assert.equal(over.status, 400);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('go=help открывает вкладку помощи и не режет токен с точкой', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
    const start = page.indexOf('function launchGoal(');
    const next = page.indexOf('\nfunction ', start + 1);
    const launchGoal = new Function(`${page.slice(start, next)}\nreturn launchGoal;`)();
    const fromHash = launchGoal('#tk=15.abcDEF0123456789_-abcdefghij&go=help', '');
    assert.equal(fromHash.tab, 'help');
    assert.equal(fromHash.tk, '15.abcDEF0123456789_-abcdefghij');
    const fromQuery = launchGoal('', '?tk=9.sigWithDot&go=help');
    assert.equal(fromQuery.tab, 'help');
    assert.equal(fromQuery.tk, '9.sigWithDot');
    assert.equal(launchGoal('', '?go=help').tab, 'help');
    assert.equal(launchGoal('#tk=15.abcDEF0123456789_-abcdefghij', '').tab, '');
    assert.equal(launchGoal('#help', '').tab, 'help');
    assert.equal(launchGoal('#hist', '').tab, 'hist');
    assert.equal(launchGoal('#tk=15.abcDEF0123456789_-abcdefghij&go=hist', '').tab, 'hist');
    assert.equal(launchGoal('#tk=15.abcDEF0123456789_-abcdefghij&go=hist', '').tk, '15.abcDEF0123456789_-abcdefghij');
    assert.equal(launchGoal('', '?go=hist').tab, 'hist');
    assert.equal(launchGoal('#tk=15.abcDEF0123456789_-abcdefghij&go=shop', '').tab, '');
    assert.equal(launchGoal('#rate', '').tab, 'rate');
    assert.equal(page.includes("if (window.__vkGoal === 'hist')"), true);
    assert.equal(page.includes('data-t="hist"'), true);
});

test('чат поддержки открывается в приложении ВК через #help, страница без кэша', () => {
    const root = path.join(__dirname, '..');
    const page = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
    const host = fs.readFileSync(path.join(root, 'vk-app/build.js'), 'utf8');
    const server = fs.readFileSync(path.join(root, 'ui_modules/webapp_server.js'), 'utf8');
    assert.match(page, /goal === 'help'/);
    assert.match(page, /__vkGoal === 'help'/);
    assert.match(page, /tab = 'help'/);
    assert.match(page, /id="supchat"/);
    assert.match(host, /goal === 'help'/);
    const bridge = fs.readFileSync(path.join(root, 'public/vk.html'), 'utf8');
    assert.match(bridge, /goal === 'rate' \|\| goal === 'site' \|\| goal === 'sub' \|\| goal === 'help' \|\| goal === 'hist'/);
    assert.match(server, /Cache-Control', 'no-cache'/);
    assert.match(server, /sendFile\(path\.join\(publicPath, 'index\.html'\)\)/);
});

test('опрос поддержки доступен только админу и не показывает чужое сообщество', async () => {
    support.resetSupportLimits();
    const db = memoryDb();
    const { server, base } = await listen(db, []);
    try {
        const guest = await call(base, 'GET', '/api/admin/tickets/ping?platform=vk&group=111', null, {});
        assert.equal(guest.status, 401);
        const user = await call(base, 'GET', '/api/admin/tickets/ping?platform=vk&group=111', null, { 'x-user': '-100' });
        assert.equal(user.status, 401);
        const own = await call(base, 'POST', '/api/support', { message: 'Своё обращение' }, { 'x-user': '-100' });
        const foreign = await call(base, 'POST', '/api/support', { message: 'Чужое обращение' }, { 'x-user': '-200' });
        assert.equal(own.status, 200);
        assert.equal(foreign.status, 200);
        db.state.members.push({ user_id: '-100', group_id: '111' }, { user_id: '-200', group_id: '222' });
        const mine = await call(base, 'GET', '/api/admin/tickets/ping?platform=vk&group=111', null, { 'x-admin': '1' });
        assert.equal(mine.status, 200);
        assert.equal(mine.data.unread, 1);
        assert.equal(mine.data.open, 1);
        assert.equal(mine.data.closed, 0);
        assert.equal(mine.data.all, 1);
        assert.ok(mine.data.latest);
        assert.equal(JSON.stringify(mine.data).includes('Своё обращение'), false);
        const other = await call(base, 'GET', '/api/admin/tickets/ping?platform=vk&group=222', null, { 'x-admin': '1' });
        assert.equal(other.data.unread, 1);
        assert.equal(other.data.all, 1);
        const hidden = await call(base, 'GET', '/api/admin/tickets/posts?id=' + foreign.data.ticket_id + '&after=0&platform=vk&group=111', null, { 'x-admin': '1' });
        assert.equal(hidden.status, 404);
        const posts = await call(base, 'GET', '/api/admin/tickets/posts?id=' + own.data.ticket_id + '&after=0&platform=vk&group=111', null, { 'x-admin': '1' });
        assert.equal(posts.status, 200);
        assert.equal(posts.data.posts.length, 1);
        assert.equal(posts.data.posts[0].body, 'Своё обращение');
        const seen = await call(base, 'POST', '/api/admin/tickets/seen', { ids: [own.data.ticket_id] }, { 'x-admin': '1' });
        assert.equal(seen.status, 200);
        const quiet = await call(base, 'GET', '/api/admin/tickets/ping?platform=vk&group=111', null, { 'x-admin': '1' });
        assert.equal(quiet.data.unread, 0);
        await db.supportAddPost(own.data.ticket_id, 'client', 'Ещё одно');
        const again = await call(base, 'GET', '/api/admin/tickets/ping?platform=vk&group=111', null, { 'x-admin': '1' });
        assert.equal(again.data.unread, 1);
        const newer = await call(base, 'GET', '/api/admin/tickets/posts?id=' + own.data.ticket_id + '&after=' + posts.data.posts[0].id + '&platform=vk&group=111', null, { 'x-admin': '1' });
        assert.equal(newer.data.posts.length, 1);
        assert.equal(newer.data.posts[0].body, 'Ещё одно');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
