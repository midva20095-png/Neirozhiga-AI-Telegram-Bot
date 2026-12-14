require('../core/test-secrets');
// Потерянный ответ POST не доказывает, что операция не создана.
// Неизвестный исход по-прежнему доходит до settleProviderFailure: финансовый возврат этим PR не меняется.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const catalog = require('../core/catalog');
const db = require('../core/db');

const imageSpec = {
    key: 'gpt-image-2',
    kind: 'image',
    site: true,
    cheapFirst: true,
    quality: 'medium',
    resolution: '1k'
};

function httpError(status, data) {
    const error = new Error('HTTP ' + status);
    error.response = { status, data: data || {} };
    return error;
}

function lostError() {
    const error = new Error('timeout of 30000ms exceeded');
    error.code = 'ECONNABORTED';
    return error;
}

function png() {
    const body = Buffer.alloc(40);
    body[0] = 0x89;
    body[1] = 0x50;
    body[2] = 0x4e;
    body[3] = 0x47;
    return body;
}

async function withFakes(run) {
    const prev = {
        bratukha: process.env.BRATUKHA_API_KEY,
        kie: process.env.KIE_API_KEY,
        post: axios.post,
        get: axios.get,
        note: db.note
    };
    process.env.BRATUKHA_API_KEY = 'paid-post-test';
    process.env.KIE_API_KEY = 'paid-post-test';
    db.note = async () => {};
    try {
        await run();
    } finally {
        axios.post = prev.post;
        axios.get = prev.get;
        db.note = prev.note;
        if (prev.bratukha === undefined) delete process.env.BRATUKHA_API_KEY;
        else process.env.BRATUKHA_API_KEY = prev.bratukha;
        if (prev.kie === undefined) delete process.env.KIE_API_KEY;
        else process.env.KIE_API_KEY = prev.kie;
    }
}

function operations(posts) {
    return posts.filter(item => String(item.url).endsWith('/operations'));
}

test('обёртки не ставят перехватчики, неизвестный исход остаётся на прежнем возврате', () => {
    const bratukha = fs.readFileSync(path.join(__dirname, 'bratukha_plugin.js'), 'utf8');
    const kie = fs.readFileSync(path.join(__dirname, 'kie_plugin.js'), 'utf8');
    const generate = fs.readFileSync(path.join(__dirname, '../core/generate.js'), 'utf8');
    assert.equal(bratukha.includes('interceptors'), false);
    assert.equal(kie.includes('interceptors'), false);
    assert.equal(bratukha.includes('axiosRetry'), false);
    assert.equal(kie.includes('axiosRetry'), false);
    const operations = [...bratukha.matchAll(/axios\.post\(`\$\{BRATUKHA_API_URL\}\/operations`, payload, \{([^;]+?)\}\);/g)];
    assert.equal(operations.length, 2);
    for (const [, config] of operations) assert.match(config, /maxRedirects: 0/);
    assert.match(kie, /async function postJson[\s\S]*?maxRedirects: 0/);
    assert.match(kie, /validateStatus: \(\) => true/);
    assert.match(generate, /settleProviderFailure\(chargeId\)/);
    assert.equal(catalog.quote(catalog.getModel('gpt-image-2'), { quality: 'medium' }), 30);
    assert.equal(catalog.quote(catalog.getModel('suno'), { quality: 'song' }), 30);
    assert.equal(catalog.quote(catalog.getModel('qwen3-tts'), {}), 100);
    assert.equal(catalog.quote(catalog.getModel('qwen3-tts-flash'), {}), 100);
});

test('потерянный и серверный ответ cheap не создают normal', async () => {
    const plugin = require('./bratukha_plugin');
    const cases = [
        lostError(),
        Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
        httpError(500, { message: 'down' }),
        httpError(502, { message: 'down' }),
        httpError(503, { message: 'down' }),
        httpError(504, { message: 'down' }),
        httpError(400, { message: 'bad request' })
    ];
    await withFakes(async () => {
        for (const failure of cases) {
            const posts = [];
            axios.post = async (url, body) => {
                posts.push({ url, body });
                throw failure;
            };
            axios.get = async () => { throw lostError(); };
            await assert.rejects(() => plugin.processRequest({
                prompt: 'кот на крыше',
                modelKey: 'gpt-image-2',
                quality: 'medium',
                pauseMs: 0,
                spec: imageSpec
            }));
            assert.equal(operations(posts).length, 1);
            assert.equal(operations(posts)[0].body.input.mode, 'cheap');
        }
    });
});

test('обычный режим только после документированного HTTP 400 validation_error', async () => {
    const plugin = require('./bratukha_plugin');
    const documented = {
        error: {
            code: 'validation_error',
            message: 'Некорректные данные запроса',
            request_id: 'req-test'
        }
    };
    const unsafe = [
        httpError(500, documented),
        httpError(502, 'validation_error'),
        httpError(503, documented),
        httpError(504, documented),
        httpError(400, 'validation_error'),
        httpError(400, { error: { type: 'validation_error', message: 'validation_error' } }),
        httpError(400, { id: 'op-created', error: { code: 'validation_error', message: 'Некорректные данные запроса' } }),
        httpError(400, { error: { code: 'insufficient_funds', message: 'Недостаточно средств' } })
    ];
    await withFakes(async () => {
        for (const failure of unsafe) {
            const posts = [];
            axios.post = async (url, body) => {
                posts.push({ url, body });
                throw failure;
            };
            await assert.rejects(() => plugin.processRequest({
                prompt: 'кот на крыше',
                modelKey: 'gpt-image-2',
                quality: 'medium',
                pauseMs: 0,
                spec: imageSpec
            }));
            assert.equal(operations(posts).length, 1);
            assert.equal(operations(posts)[0].body.input.mode, 'cheap');
        }

        const accepted = [];
        axios.post = async (url, body) => {
            accepted.push({ url, body });
            if (accepted.length === 1) return { status: 200, data: { status: 'queued' } };
            throw lostError();
        };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        }));
        assert.equal(operations(accepted).length, 1);

        const lostBody = [];
        axios.post = async (url, body) => {
            lostBody.push({ url, body });
            if (lostBody.length === 1) return { status: 200, data: documented };
            throw lostError();
        };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        }));
        assert.equal(operations(lostBody).length, 1);

        const posts = [];
        axios.post = async (url, body) => {
            posts.push({ url, body });
            if (posts.length === 1) throw httpError(400, documented);
            throw lostError();
        };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        }));
        const ops = operations(posts);
        assert.equal(ops.length, 2);
        assert.deepEqual(ops.map(item => item.body.input.mode), ['cheap', 'normal']);
        assert.equal(ops[1].body.input.quality, 'medium');
    });
});

test('редирект не отправляет платный POST повторно', async () => {
    const http = require('node:http');
    const hits = [];
    const server = http.createServer((req, res) => {
        hits.push(req.method + ' ' + req.url);
        res.writeHead(307, { Location: '/operations-again' });
        res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
        await assert.rejects(() => axios.post(`http://127.0.0.1:${port}/operations`, { tool: 'gpt-image-2' }, {
            timeout: 5000,
            maxRedirects: 0,
            headers: { 'Content-Type': 'application/json' }
        }));
        assert.deepEqual(hits, ['POST /operations']);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('validation_error без номера позволяет обычный режим, normal остаётся самостоятельным', async () => {
    const plugin = require('./bratukha_plugin');
    await withFakes(async () => {
        const posts = [];
        axios.post = async (url, body) => {
            posts.push({ url, body });
            if (posts.length === 1) {
                throw httpError(400, { error: { code: 'validation_error', message: 'validation_error' } });
            }
            throw lostError();
        };
        axios.get = async () => { throw lostError(); };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        }));
        const ops = operations(posts);
        assert.equal(ops.length, 2);
        assert.deepEqual(ops.map(item => item.body.input.mode), ['cheap', 'normal']);
        assert.equal(ops[1].body.input.quality, 'medium');

        posts.length = 0;
        axios.post = async (url, body) => {
            posts.push({ url, body });
            throw lostError();
        };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'low',
            pauseMs: 0,
            spec: imageSpec
        }));
        assert.equal(operations(posts).length, 1);
        assert.equal(operations(posts)[0].body.input.mode, 'normal');
    });
});

test('после номера операции сбой GET и скачивания не создаёт новый POST', async () => {
    const plugin = require('./bratukha_plugin');
    await withFakes(async () => {
        const posts = [];
        axios.post = async (url, body) => {
            posts.push({ url, body });
            return { data: { id: 'op-accepted' } };
        };
        axios.get = async () => { throw lostError(); };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        }));
        assert.equal(operations(posts).length, 1);

        posts.length = 0;
        axios.get = async (url) => {
            if (String(url).includes('/operations/')) {
                return {
                    data: { status: 'completed', result: { urls: ['https://cdn.example/file.png'] } },
                    headers: {}
                };
            }
            throw lostError();
        };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        }));
        assert.equal(operations(posts).length, 1);

        posts.length = 0;
        axios.get = async (url) => {
            if (String(url).includes('/operations/')) {
                return { data: { status: 'failed', error_message: 'отказ модели' }, headers: {} };
            }
            throw lostError();
        };
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        }), /отказ модели/);
        assert.equal(operations(posts).length, 1);
    });
});

test('успешный cheap не меняет цену и параметры и не вызывает normal', async () => {
    const plugin = require('./bratukha_plugin');
    const before = catalog.quote(catalog.getModel('gpt-image-2'), { quality: 'medium' });
    await withFakes(async () => {
        const posts = [];
        axios.post = async (url, body) => {
            posts.push({ url, body });
            return { data: { id: 'op-ok' } };
        };
        axios.get = async (url) => {
            if (String(url).includes('/operations/')) {
                return {
                    data: { status: 'completed', result: { urls: ['https://cdn.example/file.png'] } },
                    headers: { 'content-type': 'application/json' }
                };
            }
            return { data: png(), headers: { 'content-type': 'image/png' } };
        };
        const result = await plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            pauseMs: 0,
            spec: imageSpec
        });
        assert.equal(result.type, 'image');
        assert.equal(operations(posts).length, 1);
        assert.equal(operations(posts)[0].body.input.mode, 'cheap');
        assert.equal(operations(posts)[0].body.input.quality, 'medium');
        assert.equal(operations(posts)[0].body.input.resolution, '1k');
    });
    assert.equal(catalog.quote(catalog.getModel('gpt-image-2'), { quality: 'medium' }), before);
    assert.equal(before, 30);
});

test('Suno и обе Qwen по потерянному ответу делают один POST', async () => {
    const plugin = require('./bratukha_plugin');
    await withFakes(async () => {
        const posts = [];
        axios.post = async (url, body) => {
            posts.push({ url, body });
            throw lostError();
        };
        axios.get = async () => { throw lostError(); };
        const prompt = 'песня для проверки одного запроса';
        for (const spec of [
            { key: 'suno', kind: 'audio', site: true, quality: 'song' },
            { key: 'qwen3-tts', kind: 'audio' },
            { key: 'qwen3-tts-flash', kind: 'audio' }
        ]) {
            const before = posts.length;
            await assert.rejects(() => plugin.processRequest({
                prompt,
                modelKey: spec.key,
                quality: spec.quality,
                pauseMs: 0,
                spec
            }));
            assert.equal(operations(posts).length, before + 1);
        }
    });
});

test('Kie не повторяет платный POST после 500, обрыва и validation max_output_tokens', async () => {
    const kie = require('./kie_plugin');
    await withFakes(async () => {
        const posts = [];
        axios.post = async (url) => {
            posts.push(String(url));
            if (String(url).includes('/openai/')) return { status: 500, data: { msg: 'down' } };
            throw lostError();
        };
        await assert.rejects(() => kie.processRequest({
            prompt: 'кот',
            spec: { key: 'kie-test', kind: 'image', kieModel: 'test-model', image: 'forbidden' }
        }), /не ответил/);
        assert.equal(posts.length, 1);

        posts.length = 0;
        await assert.rejects(() => kie.processRequest({
            prompt: 'короткий ответ',
            spec: {
                key: 'kie-deepseek',
                kind: 'text',
                kieChat: { style: 'responses', path: '/openai/v1/responses', model: 'deepseek-v4-1-flash', maxTokens: 800, maxChars: 3500 }
            }
        }));
        assert.equal(posts.length, 1);

        posts.length = 0;
        axios.post = async (url) => {
            posts.push(String(url));
            return { status: 400, data: { msg: 'max_output_tokens exceeded' } };
        };
        await assert.rejects(() => kie.processRequest({
            prompt: 'короткий ответ',
            spec: {
                key: 'kie-deepseek',
                kind: 'text',
                kieChat: { style: 'responses', path: '/openai/v1/responses', model: 'deepseek-v4-1-flash', maxTokens: 800, maxChars: 3500 }
            }
        }));
        assert.equal(posts.length, 1);
    });
});
