require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const axios = require('axios');
const vk = require('./vk');

const sample = {
    buffer: Buffer.from('tone-bytes'),
    filename: 'neuroyaga.mp3',
    type: 'audio/mpeg'
};

function serve(handler) {
    return new Promise(resolve => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

test('postFile отправляет поле file и те же байты одним запросом', async () => {
    const payload = Buffer.from('tone-bytes-для-проверки-multipart');
    const hits = [];
    const server = await serve((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            hits.push({
                method: req.method,
                url: req.url,
                type: req.headers['content-type'] || '',
                length: req.headers['content-length'] || '',
                encoding: req.headers['transfer-encoding'] || '',
                agent: req.headers['user-agent'] || '',
                raw: Buffer.concat(chunks)
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ file: 'doc-token' }));
        });
    });
    try {
        const port = server.address().port;
        const saved = await vk.postFile('http://127.0.0.1:' + port + '/upload', 'file', {
            buffer: payload,
            filename: 'neuroyaga.mp3',
            type: 'audio/mpeg'
        }, 5000);
        assert.equal(saved.file, 'doc-token');
        assert.equal(hits.length, 1);
        const hit = hits[0];
        assert.equal(hit.method, 'POST');
        assert.equal(hit.url, '/upload');
        assert.match(hit.type, /^multipart\/form-data; boundary=/);
        assert.equal(hit.encoding, '');
        assert.equal(Number(hit.length), hit.raw.length);
        assert.equal(hit.agent, 'Mozilla/5.0');
        const at = hit.raw.indexOf(payload);
        assert.equal(at >= 0, true);
        assert.equal(hit.raw.indexOf(payload, at + 1), -1);
        const boundary = hit.type.split('boundary=')[1];
        assert.equal(Boolean(boundary), true);
        assert.equal(hit.raw.includes(Buffer.from('--' + boundary)), true);
        const text = hit.raw.toString('latin1');
        assert.match(text, /name="file"/);
        assert.match(text, /filename="neuroyaga.mp3"/);
        assert.match(text, /Content-Type: audio\/mpeg/);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('HTTP 200 с ошибкой в теле не считается успешной загрузкой и не теряет статус', async () => {
    const server = await serve((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('not-json');
    });
    try {
        const port = server.address().port;
        await assert.rejects(() => vk.postFile('http://127.0.0.1:' + port + '/upload', 'file', {
            buffer: Buffer.from('abc'),
            filename: 'neuroyaga.mp3',
            type: 'audio/mpeg'
        }, 5000), error => {
            assert.equal(error.uploadAnswer, true);
            assert.equal(error.uploadStatus, 200);
            assert.equal(error.uploadUnreadable, true);
            assert.equal(vk.uploadNote(error), 'нечитаемый ответ');
            assert.equal(vk.uploadNote(error).includes('HTTP 504'), false);
            return true;
        });
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('HTTP 200 с отказом в теле не считается успешной загрузкой', async () => {
    const server = await serve((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'rejected' }));
    });
    try {
        const port = server.address().port;
        await assert.rejects(() => vk.postFile('http://127.0.0.1:' + port + '/upload', 'file', sample, 5000), error => {
            assert.equal(error.uploadAnswer, true);
            assert.equal(error.uploadStatus, 200);
            assert.equal(error.uploadUnreadable, undefined);
            assert.equal(vk.uploadNote(error), 'HTTP 200, ответ не принят');
            return true;
        });
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('HTTP 504 и локальный таймаут остаются разными причинами', async () => {
    const gateway = await serve((req, res) => {
        res.writeHead(504, { 'Content-Type': 'text/plain' });
        res.end('gateway');
    });
    const hung = await serve(() => {});
    try {
        const gatewayPort = gateway.address().port;
        const gatewayUrl = 'http://127.0.0.1:' + gatewayPort + '/upload?sig=secret-token';
        await assert.rejects(() => vk.postFile(gatewayUrl, 'file', sample, 5000), error => {
            assert.equal(error.response.status, 504);
            assert.equal(error.uploadAnswer, undefined);
            const note = vk.uploadNote(error);
            assert.equal(note, 'HTTP 504');
            assert.equal(note.includes('таймаут'), false);
            assert.equal(note.includes('secret-token'), false);
            return true;
        });
        const hungPort = hung.address().port;
        const hungUrl = 'http://127.0.0.1:' + hungPort + '/upload?sig=secret-token';
        await assert.rejects(() => vk.postFile(hungUrl, 'file', sample, 200), error => {
            assert.equal(error.code, 'ECONNABORTED');
            assert.equal(error.response, undefined);
            const note = vk.uploadNote(error);
            assert.equal(note, 'таймаут ECONNABORTED');
            assert.equal(note.includes('HTTP'), false);
            assert.equal(note.includes('secret-token'), false);
            assert.equal(note.includes(String(hungPort)), false);
            return true;
        });
        const leaked = new Error('timeout of 200ms exceeded http://upload.example/secret-token');
        leaked.code = 'ECONNABORTED';
        assert.equal(vk.uploadNote(leaked), 'таймаут ECONNABORTED');
        const unsafe = new Error('fail');
        unsafe.code = 'http://upload.example/secret-token';
        assert.equal(vk.uploadNote(unsafe), 'сеть');
        assert.equal(vk.uploadNote(unsafe).includes('secret-token'), false);
    } finally {
        await new Promise(resolve => gateway.close(resolve));
        await new Promise(resolve => hung.close(resolve));
    }
});

test('обрыв соединения пишет безопасный код сети и не печатает адрес', async () => {
    const hits = [];
    const server = await serve((req, res) => {
        hits.push(req.method);
        req.socket.destroy();
    });
    const axiosPost = axios.post;
    const originalLog = console.log;
    const originalError = console.error;
    const logs = [];
    console.log = (...args) => logs.push(args.join(' '));
    console.error = (...args) => logs.push(args.join(' '));
    const port = server.address().port;
    axios.post = async function (url, data, config) {
        if (String(url).startsWith('https://api.vk.com/')) {
            return { data: { response: { upload_url: 'http://127.0.0.1:' + port + '/up?act=signed-secret' } } };
        }
        return axiosPost.call(axios, url, data, config);
    };
    try {
        await assert.rejects(() => vk.sendDoc('community-token-value', 42, sample, '', 'Аудио.mp3', Date.now() + 800));
        assert.equal(hits.length, 1);
        assert.equal(hits[0], 'POST');
        const text = logs.join('\n');
        assert.match(text, /попытка 1\/3: сеть ECONNRESET/);
        assert.match(text, /файл в чат не ушёл: шаг postFile, сеть ECONNRESET/);
        assert.equal(text.includes('community-token-value'), false);
        assert.equal(text.includes('signed-secret'), false);
        assert.equal(text.includes('tone-bytes'), false);
        assert.equal(text.includes('HTTP 504'), false);
    } finally {
        axios.post = axiosPost;
        console.log = originalLog;
        console.error = originalError;
        await new Promise(resolve => server.close(resolve));
    }
});
