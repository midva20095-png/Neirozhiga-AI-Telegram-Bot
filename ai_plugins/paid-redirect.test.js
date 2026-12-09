require('../core/test-secrets');
const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const imageSpec = {
    key: 'gpt-image-2',
    kind: 'image',
    site: true,
    cheapFirst: true,
    quality: 'medium',
    resolution: '1k'
};
const sunoSpec = {
    key: 'suno',
    kind: 'audio',
    site: true,
    image: 'forbidden',
    quality: 'song'
};
const kieSpec = {
    key: 'kie-deepseek',
    kind: 'text',
    image: 'forbidden',
    kieChat: { style: 'responses', path: '/openai/v1/responses', model: 'deepseek-v4-1-flash', maxTokens: 20, maxChars: 100 }
};

function fresh(name) {
    const resolved = require.resolve(name);
    delete require.cache[resolved];
    return require(name);
}

function listen() {
    const hits = [];
    let code = 307;
    const server = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
            hits.push(req.method + ' ' + req.url.split('?')[0]);
            if (req.url.startsWith('/oauth-ok')) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ access_token: 'local-token' }));
                return;
            }
            if (req.url.startsWith('/replay')) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ id: 'should-not-run' }));
                return;
            }
            res.writeHead(code, { Location: '/replay?sig=secret-location' });
            res.end();
        });
    });
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => resolve({
            server,
            hits,
            base: 'http://127.0.0.1:' + server.address().port,
            setCode(next) { code = next; }
        }));
    });
}

async function rejectOnce(fn) {
    try {
        await fn();
        assert.fail('платный POST не должен завершиться успехом на редиректе');
    } catch (error) {
        assert.equal(String(error && error.message || '').includes('secret-location'), false);
    }
}

test('реальные пути моделей не повторяют платный POST на 307 и 308', async () => {
    const gate = await listen();
    const prev = {
        bratukhaUrl: process.env.BRATUKHA_API_URL,
        bratukhaKey: process.env.BRATUKHA_API_KEY,
        kieUrl: process.env.KIE_API_URL,
        kieKey: process.env.KIE_API_KEY,
        gigaUrl: process.env.GIGACHAT_API_URL,
        gigaAuth: process.env.GIGACHAT_AUTH_URL,
        gigaKey: process.env.GIGACHAT_AUTH_KEY,
        geminiKey: process.env.GEMINI_API_KEY,
        geminiBase: process.env.GEMINI_API_BASE
    };
    process.env.BRATUKHA_API_URL = gate.base;
    process.env.BRATUKHA_API_KEY = 'paid-redirect-test';
    process.env.KIE_API_URL = gate.base;
    process.env.KIE_API_KEY = 'paid-redirect-test';
    process.env.GIGACHAT_API_URL = gate.base + '/chat';
    process.env.GIGACHAT_AUTH_URL = gate.base + '/oauth-ok';
    process.env.GIGACHAT_AUTH_KEY = 'paid-redirect-test';
    try {
        const bratukha = fresh('./bratukha_plugin');
        const kie = fresh('./kie_plugin');
        const gigachat = fresh('./gigachat_plugin');
        const calls = [
            () => bratukha.processRequest({ prompt: 'Привет', modelKey: 'qwen3-tts', pauseMs: 0 }),
            () => bratukha.processRequest({ prompt: 'Привет', modelKey: 'qwen3-tts-flash', pauseMs: 0 }),
            () => bratukha.processRequest({ prompt: 'песня про море', modelKey: 'suno', quality: 'song', pauseMs: 0, spec: sunoSpec }),
            () => bratukha.processRequest({ prompt: 'кот на крыше', modelKey: 'gpt-image-2', quality: 'medium', pauseMs: 0, spec: imageSpec }),
            () => kie.processRequest({ prompt: 'короткий ответ', spec: kieSpec })
        ];
        for (const code of [307, 308]) {
            gate.setCode(code);
            const before = gate.hits.length;
            for (const call of calls) await rejectOnce(call);
            const added = gate.hits.slice(before);
            assert.equal(added.some(line => line.startsWith('GET ')), false);
            assert.equal(added.filter(line => line === 'POST /replay').length, 0);
            assert.equal(added.filter(line => line === 'POST /operations').length, 4);
            assert.equal(added.filter(line => line === 'POST /openai/v1/responses').length, 1);
        }
        const beforeUpload = gate.hits.length;
        await rejectOnce(() => bratukha.processRequest({
            prompt: 'картинка',
            modelKey: 'qwen-image',
            pauseMs: 0,
            fileBuffer: Buffer.from('png')
        }));
        const uploadHits = gate.hits.slice(beforeUpload);
        assert.deepEqual(uploadHits, ['POST /uploads']);
        process.env.GEMINI_API_KEY = 'paid-redirect-test';
        process.env.GEMINI_API_BASE = gate.base;
        const gemini = fresh('./google_gemini_plugin');
        for (const code of [307, 308]) {
            gate.setCode(code);
            const mark = gate.hits.length;
            await rejectOnce(() => gemini.processRequest({ prompt: 'привет', modelKey: 'flash' }));
            const added = gate.hits.slice(mark);
            assert.equal(added.includes('POST /replay'), false);
            assert.equal(added.length, 1);
            assert.equal(added[0].startsWith('POST '), true);
        }
        const beforeAuth = gate.hits.length;
        process.env.GIGACHAT_AUTH_URL = gate.base + '/oauth-redirect';
        const again = fresh('./gigachat_plugin');
        await rejectOnce(() => again.processRequest({ prompt: 'привет', modelKey: 'giga-lite' }));
        const authHits = gate.hits.slice(beforeAuth);
        assert.deepEqual(authHits, ['POST /oauth-redirect']);
        process.env.GIGACHAT_AUTH_URL = gate.base + '/oauth-ok';
        const chat = fresh('./gigachat_plugin');
        for (const code of [307, 308]) {
            gate.setCode(code);
            const mark = gate.hits.length;
            await rejectOnce(() => chat.processRequest({ prompt: 'привет', modelKey: 'giga-lite' }));
            const added = gate.hits.slice(mark);
            assert.equal(added.includes('POST /replay'), false);
            assert.equal(added.includes('POST /chat'), true);
        }
    } finally {
        for (const [key, value] of Object.entries({
            BRATUKHA_API_URL: prev.bratukhaUrl,
            BRATUKHA_API_KEY: prev.bratukhaKey,
            KIE_API_URL: prev.kieUrl,
            KIE_API_KEY: prev.kieKey,
            GIGACHAT_API_URL: prev.gigaUrl,
            GIGACHAT_AUTH_URL: prev.gigaAuth,
            GIGACHAT_AUTH_KEY: prev.gigaKey,
            GEMINI_API_KEY: prev.geminiKey,
            GEMINI_API_BASE: prev.geminiBase
        })) {
            if (value == null) delete process.env[key];
            else process.env[key] = value;
        }
        await new Promise(resolve => gate.server.close(resolve));
    }
});
