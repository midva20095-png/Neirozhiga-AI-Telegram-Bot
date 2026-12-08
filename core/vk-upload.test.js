const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vk = require('./vk');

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
        assert.equal(hit.raw.includes(payload), true);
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
            return true;
        });
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
