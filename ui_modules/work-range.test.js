require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const auth = require('../core/auth');
const db = require('../core/db');
const vk = require('../core/vk');
const works = require('./webapp_server');

function fakeRes() {
    const headers = {};
    const res = {
        statusCode: 200,
        body: null,
        ended: false,
        headers,
        set(name, value) {
            headers[String(name).toLowerCase()] = String(value);
            return res;
        },
        status(code) {
            res.statusCode = code;
            return res;
        },
        send(body) {
            res.body = body;
            return res;
        },
        end() {
            res.ended = true;
            return res;
        }
    };
    return res;
}

function sendRange(bytes, header) {
    const res = fakeRes();
    works.fillWorkRange(res, bytes, header);
    return res;
}

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

function readResponse(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
        }).on('error', reject);
    });
}

test('ссылка скачивает исходные байты только владельцу и только в срок', async () => {
    process.env.BOT_TOKEN = 'file-route-secret';
    const original = db.getWork;
    const bytes = Buffer.from('original-mp3-bytes');
    db.getWork = async (userId, id) => {
        if (String(userId) !== '-42' || String(id) !== '5') return null;
        return { id: 5, mime: 'audio/mpeg', bytes };
    };
    const app = works.startWebApp({ listen: false });
    const server = await listen(app);
    try {
        const now = Math.floor(Date.now() / 1000);
        const port = server.address().port;
        const token = auth.signFileToken('-42', '5', now);
        const own = await readResponse(`http://127.0.0.1:${port}/api/works/5/file?ft=${encodeURIComponent(token)}&dl=1`);
        assert.equal(own.status, 200);
        assert.equal(Buffer.compare(own.body, bytes), 0);
        const swapped = await readResponse(`http://127.0.0.1:${port}/api/works/6/file?ft=${encodeURIComponent(token)}&dl=1`);
        assert.equal(swapped.status, 401);
        const expired = auth.signFileToken('-42', '5', now - auth.FILE_TOKEN_TTL_SEC - 5);
        const late = await readResponse(`http://127.0.0.1:${port}/api/works/5/file?ft=${encodeURIComponent(expired)}&dl=1`);
        assert.equal(late.status, 401);
        const foreign = auth.signFileToken('-43', '5', now);
        const other = await readResponse(`http://127.0.0.1:${port}/api/works/5/file?ft=${encodeURIComponent(foreign)}&dl=1`);
        assert.equal(other.status, 404);
        assert.equal(Buffer.compare(other.body, bytes) === 0, false);
        const cabinet = vk.worksOpenKeyboard(-42, 42, '214554778');
        assert.equal(cabinet.includes('Мои работы'), true);
        assert.equal(cabinet.includes('goal=hist'), true);
    } finally {
        db.getWork = original;
        await new Promise(resolve => server.close(resolve));
    }
});

test('файл работы отдаётся кусками Range', () => {
    const bytes = Buffer.from('abcdefghijklmnopqrstuvwxyz');
    const whole = sendRange(bytes);
    assert.equal(whole.statusCode, 200);
    assert.equal(whole.headers['accept-ranges'], 'bytes');
    assert.equal(whole.headers['content-length'], '26');
    assert.equal(whole.headers['content-range'], undefined);
    assert.equal(Buffer.from(whole.body).toString(), 'abcdefghijklmnopqrstuvwxyz');

    const start = sendRange(bytes, 'bytes=0-4');
    assert.equal(start.statusCode, 206);
    assert.equal(start.headers['content-range'], 'bytes 0-4/26');
    assert.equal(start.headers['content-length'], '5');
    assert.equal(Buffer.from(start.body).toString(), 'abcde');

    const middle = sendRange(bytes, 'bytes=10-14');
    assert.equal(middle.statusCode, 206);
    assert.equal(middle.headers['content-range'], 'bytes 10-14/26');
    assert.equal(middle.headers['content-length'], '5');
    assert.equal(Buffer.from(middle.body).toString(), 'klmno');

    const end = sendRange(bytes, 'bytes=21-25');
    assert.equal(end.statusCode, 206);
    assert.equal(end.headers['content-range'], 'bytes 21-25/26');
    assert.equal(end.headers['content-length'], '5');
    assert.equal(Buffer.from(end.body).toString(), 'vwxyz');

    const outside = sendRange(bytes, 'bytes=40-50');
    assert.equal(outside.statusCode, 416);
    assert.equal(outside.headers['content-range'], 'bytes */26');
    assert.equal(outside.headers['accept-ranges'], 'bytes');
    assert.equal(outside.ended, true);
});

test('повторный кусок берётся из памяти, а не из базы', async () => {
    works.clearWorkCache();
    let reads = 0;
    const row = { bytes: Buffer.from('video-bytes'), mime: 'video/mp4' };
    const first = await works.loadWorkBytes('user', 7, async () => {
        reads += 1;
        return row;
    }, 1000);
    const second = await works.loadWorkBytes('user', 7, async () => {
        reads += 1;
        return row;
    }, 1000);
    assert.equal(reads, 1);
    assert.equal(second.bytes, first.bytes);
    assert.equal(second.mime, 'video/mp4');
    const expired = await works.loadWorkBytes('user', 7, async () => {
        reads += 1;
        return row;
    }, 1000 + 60001);
    assert.equal(reads, 2);
    assert.equal(expired.bytes, row.bytes);
    works.clearWorkCache();
    works.cacheWork('user', 1, Buffer.from('a'), 'video/mp4', 1);
    works.cacheWork('user', 2, Buffer.from('b'), 'video/mp4', 2);
    works.cacheWork('user', 3, Buffer.from('c'), 'video/mp4', 3);
    works.cacheWork('user', 4, Buffer.from('d'), 'video/mp4', 4);
    assert.equal(works.cachedWork('user', 1, 4), null);
    assert.equal(works.cachedWork('user', 4, 4).bytes.toString(), 'd');
    works.clearWorkCache();
});

test('просмотр видео передаёт токен в адресе, общая проверка входа прежняя', () => {
    const src = fs.readFileSync(path.join(__dirname, 'webapp_server.js'), 'utf8');
    assert.match(src, /const token = req\.headers\['x-user-token'\] \|\| req\.query\.tk \|\| \(req\.body && req\.body\.tk\)/);
    assert.match(src, /app\.get\('\/api\/works\/:id', requireUser/);
    assert.match(src, /X-Content-Type-Options', 'nosniff'/);
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    assert.match(page, /function workWatchUrl\(id\)/);
    assert.match(page, /\?tk=' \+ encodeURIComponent\(token \|\| ''\)/);
    assert.match(page, /setTimeout\(function\(\)\{ finish\(false\); \}, 10000\)/);
    const saveSrc = fs.readFileSync(path.join(__dirname, '../public/save-work.js'), 'utf8');
    assert.match(saveSrc, /Отправлено в чат ✓\. Файл придёт от сообщества/);
    assert.match(page, /paintChatSend\(/);
    assert.doesNotMatch(page, /nySave\.sentStatus\(\)/);
    assert.doesNotMatch(page, /Файл отправлен в чат\. Сохраните его оттуда\./);
});
