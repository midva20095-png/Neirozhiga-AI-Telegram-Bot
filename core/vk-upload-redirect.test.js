require('./test-secrets');
const http = require('http');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const vk = require('./vk');

const sample = { buffer: Buffer.from('tone-bytes'), filename: 'neuroyaga.mp3', type: 'audio/mpeg', title: 'Аудио.mp3' };

function listen(handler) {
    return new Promise(resolve => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

function close(server) {
    return new Promise(resolve => server.close(resolve));
}

function readBody(req) {
    return new Promise(resolve => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks)));
    });
}

test('редиректы загрузки сохраняют или меняют метод по коду ответа', async () => {
    const hits = [];
    const server = await listen(async (req, res) => {
        const body = await readBody(req);
        const url = new URL(req.url, 'http://127.0.0.1');
        hits.push({ method: req.method, path: url.pathname, body, type: req.headers['content-type'] || '' });
        const mode = url.pathname.slice(1);
        if (/^(301|302|303|307|308)$/.test(mode)) {
            res.writeHead(Number(mode), { Location: '/land?sig=secret-query' });
            res.end();
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ file: 'secret-file-value' }));
    });
    const logs = [];
    const original = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
        const port = server.address().port;
        const base = 'http://127.0.0.1:' + port;
        for (const code of [301, 302, 303, 307, 308]) {
            const uploaded = await vk.postFile(base + '/' + code, 'file', sample, 5000);
            assert.equal(uploaded.file, 'secret-file-value');
            const facts = vk.uploadFactsOf(uploaded);
            assert.equal(facts.redirects, 1);
            assert.equal(facts.file, 'есть');
            assert.equal(facts.kind, 'json');
            assert.equal(facts.host, '127.0.0.1');
            const first = hits.filter(hit => hit.path === '/' + code).at(-1);
            const last = hits.filter(hit => hit.path === '/land').at(-1);
            assert.equal(first.method, 'POST');
            assert.equal(first.body.includes(sample.buffer), true);
            assert.match(first.type, /multipart\/form-data/);
            if (code === 307 || code === 308) {
                assert.equal(facts.method, 'POST');
                assert.equal(last.method, 'POST');
                assert.equal(last.body.includes(sample.buffer), true);
                assert.equal(Buffer.compare(last.body, first.body), 0);
            } else {
                assert.equal(facts.method, 'GET');
                assert.equal(last.method, 'GET');
                assert.equal(last.body.length, 0);
            }
        }
        const text = logs.join('\n');
        assert.equal(text.includes('sig='), false);
        assert.equal(text.includes('secret-file-value'), false);
        assert.equal(text.includes('secret-query'), false);
    } finally {
        console.log = original;
        await close(server);
    }
});

test('диагностика различает 405, 504 и разные тела HTTP 200', async () => {
    const savedProxy = process.env.HTTP_PROXY;
    const savedNoProxy = process.env.NO_PROXY;
    process.env.HTTP_PROXY = 'http://secret-proxy.example:8080';
    process.env.NO_PROXY = '127.0.0.1';
    const server = await listen(async (req, res) => {
        const mode = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
        if (mode === '405') {
            res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' });
            res.end('method');
            return;
        }
        if (mode === '504') {
            res.writeHead(504, { 'Content-Type': 'text/html' });
            res.end('<html>gateway</html>');
            return;
        }
        const bodies = {
            ok: { status: 200, type: 'application/json', body: JSON.stringify({ file: 'secret-file-value' }) },
            errstr: { status: 200, type: 'application/json', body: JSON.stringify({ error: 'https://signed.example/secret' }) },
            errobj: { status: 200, type: 'application/json', body: JSON.stringify({ error: { error_code: 9, error_msg: 'https://signed.example/secret' } }) },
            nofile: { status: 200, type: 'application/json', body: JSON.stringify({ size: 1 }) },
            empty: { status: 200, type: 'application/json', body: JSON.stringify({ file: '' }) },
            html: { status: 200, type: 'text/html', body: '<html>secret-page</html>' },
            text: { status: 200, type: 'text/plain', body: 'plain secret-text' },
            blank: { status: 200, type: 'text/plain', body: '' }
        };
        const item = bodies[mode];
        res.writeHead(item.status, { 'Content-Type': item.type });
        res.end(item.body);
    });
    try {
        const base = 'http://127.0.0.1:' + server.address().port;
        const denied = await vk.postFile(base + '/405', 'file', sample, 5000).then(() => null, error => error);
        assert.equal(denied.response.status, 405);
        assert.equal(denied.uploadFacts.allow, 'GET,HEAD');
        assert.equal(denied.uploadFacts.kind, 'text');
        assert.equal(vk.uploadNote(denied), 'HTTP 405');
        const gateway = await vk.postFile(base + '/504', 'file', sample, 5000).then(() => null, error => error);
        assert.equal(gateway.uploadFacts.status, 504);
        assert.equal(gateway.uploadFacts.kind, 'html');
        assert.equal(vk.uploadNote(gateway), 'HTTP 504');
        const ok = await vk.postFile(base + '/ok', 'file', sample, 5000);
        assert.equal(ok.file, 'secret-file-value');
        assert.equal(vk.uploadFactsOf(ok).file, 'есть');
        const errstr = await vk.postFile(base + '/errstr', 'file', sample, 5000).then(() => null, error => error);
        assert.equal(errstr.uploadErrorKind, 'строка');
        assert.equal(errstr.uploadFacts.error, 'строка');
        assert.equal(errstr.message.includes('signed.example'), false);
        assert.equal(vk.uploadNote(errstr), 'HTTP 200, ответ не принят');
        const errobj = await vk.postFile(base + '/errobj', 'file', sample, 5000).then(() => null, error => error);
        assert.equal(errobj.uploadErrorKind, 'объект');
        assert.equal(errobj.code, 9);
        assert.equal(errobj.uploadFacts.code, '9');
        assert.equal(errobj.message.includes('signed.example'), false);
        const nofile = await vk.postFile(base + '/nofile', 'file', sample, 5000);
        assert.equal(nofile.file, undefined);
        assert.equal(vk.uploadFactsOf(nofile).file, 'нет');
        const empty = await vk.postFile(base + '/empty', 'file', sample, 5000);
        assert.equal(empty.file, '');
        assert.equal(vk.uploadFactsOf(empty).file, 'пусто');
        const html = await vk.postFile(base + '/html', 'file', sample, 5000).then(() => null, error => error);
        assert.equal(html.uploadUnreadable, true);
        assert.equal(html.uploadFacts.kind, 'html');
        assert.equal(vk.uploadNote(html), 'нечитаемый ответ');
        const text = await vk.postFile(base + '/text', 'file', sample, 5000).then(() => null, error => error);
        assert.equal(text.uploadFacts.kind, 'text');
        const blank = await vk.postFile(base + '/blank', 'file', sample, 5000).then(() => null, error => error);
        assert.equal(blank.uploadFacts.kind, 'empty');
        const line = vk.formatFacts(errobj.uploadFacts);
        assert.equal(line.includes('секрет') || line.includes('signed.example') || line.includes('secret-'), false);
        assert.match(line, /error объект/);
        assert.match(line, /код 9/);
        assert.match(line, /прокси HTTP_PROXY,NO_PROXY/);
        assert.equal(line.includes('secret-proxy'), false);
        assert.equal(line.includes('8080'), false);
    } finally {
        if (savedProxy == null) delete process.env.HTTP_PROXY;
        else process.env.HTTP_PROXY = savedProxy;
        if (savedNoProxy == null) delete process.env.NO_PROXY;
        else process.env.NO_PROXY = savedNoProxy;
        await close(server);
    }
});

test('пустой file документа не уходит в docs.save, видео без file не ломается', async () => {
    const server = await listen(async (req, res) => {
        const mode = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(mode === 'video' ? JSON.stringify({ size: 1 }) : JSON.stringify({ file: '' }));
    });
    const axiosPost = axios.post;
    const logs = [];
    const originalLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    let saves = 0;
    try {
        const base = 'http://127.0.0.1:' + server.address().port;
        axios.post = async (url, body, config) => {
            const href = String(url);
            if (href.includes('api.vk.com')) {
                if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: base + '/empty' } } };
                if (href.includes('docs.save')) {
                    saves += 1;
                    return { data: { response: { doc: { id: 1, owner_id: 1 } } } };
                }
            }
            return axiosPost(url, body, config);
        };
        await assert.rejects(() => vk.sendDoc('community-token', 42, sample, '', 'Аудио.mp3'), error => {
            assert.equal(error.uploadAnswer, true);
            assert.equal(error.stage, 'postFile');
            return true;
        });
        assert.equal(saves, 0);
        const video = await vk.postFile(base + '/video', 'video_file', { buffer: Buffer.from('mp4'), filename: 'neuroyaga.mp4', type: 'video/mp4' }, 5000);
        assert.equal(video.size, 1);
        const text = logs.join('\n');
        assert.equal(text.includes('community-token'), false);
        assert.equal(text.includes(base), false);
    } finally {
        axios.post = axiosPost;
        console.log = originalLog;
        await close(server);
    }
});

test('неизвестная структура и длинные поля не считаются подтверждённой загрузкой', async () => {
    const axiosPost = axios.post;
    let saves = 0;
    axios.post = async (url) => {
        const href = String(url);
        if (href.includes('api.vk.com')) {
            if (href.includes('docs.getMessagesUploadServer')) {
                return { data: { response: { upload_url: 'http://upload.example/file?sig=secret-query' } } };
            }
            if (href.includes('docs.save')) {
                saves += 1;
                return { data: { response: { doc: { id: 1, owner_id: 1 } } } };
            }
        }
        return {
            status: 200,
            headers: {
                'content-type': 'application/json; charset=utf-8; url=https://signed.example/secret-token?sig=secret-query',
                allow: 'GET, TRACE, https://signed.example/secret-token'
            },
            data: { unexpected: true, error_text: 'https://signed.example/secret-token' },
            request: { _redirectable: { _redirectCount: 0, _options: { method: 'POST' }, _currentUrl: 'https://signed.example/secret-token?sig=secret-query' } }
        };
    };
    try {
        await assert.rejects(() => vk.sendDoc('community-token', 42, sample, '', 'Аудио.mp3'), error => {
            assert.equal(error.uploadAnswer, true);
            assert.equal(saves, 0);
            const line = vk.formatFacts(error.uploadFacts);
            assert.equal(line.includes('secret-token'), false);
            assert.equal(line.includes('sig='), false);
            assert.equal(line.includes('error_text'), false);
            assert.equal(line.includes('TRACE'), false);
            assert.equal(line.includes('url='), false);
            assert.match(line, /content-type application\/json/);
            assert.match(line, /file нет/);
            return true;
        });
    } finally {
        axios.post = axiosPost;
    }
});

test('уже разобранный объект не разбирается повторно', async () => {
    const axiosPost = axios.post;
    axios.post = async () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: { file: '{"file":"inner"}' }
    });
    try {
        const uploaded = await vk.postFile('http://127.0.0.1/upload', 'file', sample, 5000);
        assert.equal(uploaded.file, '{"file":"inner"}');
        assert.equal(vk.uploadFactsOf(uploaded).file, 'есть');
    } finally {
        axios.post = axiosPost;
    }
});

test('версии Axios, FormData и follow-redirects совпадают с lock-файлом', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '../package-lock.json'), 'utf8'));
    const names = ['axios', 'follow-redirects', 'form-data'];
    names.forEach(name => {
        const locked = lock.packages['node_modules/' + name].version;
        const installed = require(name + '/package.json').version;
        assert.equal(installed, locked);
    });
    assert.equal(require('axios/package.json').version, '1.20.0');
    assert.equal(require('follow-redirects/package.json').version, '1.16.0');
    assert.equal(require('form-data/package.json').version, '4.0.6');
});
