// Потерянный ответ POST /operations не доказывает, что операция не создана.
// Suno и обе озвучки не должны создавать вторую. Повтор cheap→normal у GPT Image 2
// сейчас есть: тест фиксирует его, чтобы изменение не прошло незамеченным.
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

const lost = () => {
    const error = new Error('timeout of 30000ms exceeded');
    error.code = 'ECONNABORTED';
    return error;
};

async function withPosts(run) {
    const posts = [];
    const gets = [];
    const post = axios.post;
    const get = axios.get;
    axios.post = async (url, body) => {
        posts.push({ url: String(url), body });
        throw lost();
    };
    axios.get = async (url) => {
        gets.push(String(url));
        throw lost();
    };
    if (!process.env.BRATUKHA_API_KEY) process.env.BRATUKHA_API_KEY = 'paid-post-test';
    if (!process.env.KIE_API_KEY) process.env.KIE_API_KEY = 'paid-post-test';
    try {
        await run(posts, gets);
    } finally {
        axios.post = post;
        axios.get = get;
    }
}

function operations(posts) {
    return posts.filter(item => item.url.endsWith('/operations'));
}

test('потерянный ответ не создаёт вторую платную операцию Suno и Qwen', async () => {
    const plugin = require('./bratukha_plugin');
    const prompt = 'песня для проверки границ запроса';
    await withPosts(async (posts, gets) => {
        await assert.rejects(() => plugin.processRequest({
            prompt,
            modelKey: 'qwen3-tts',
            spec: { key: 'qwen3-tts', kind: 'audio' }
        }), /timeout/);
        await assert.rejects(() => plugin.processRequest({
            prompt,
            modelKey: 'qwen3-tts-flash',
            spec: { key: 'qwen3-tts-flash', kind: 'audio' }
        }), /timeout/);
        await assert.rejects(() => plugin.processRequest({
            prompt,
            modelKey: 'suno',
            quality: 'song',
            spec: { key: 'suno', kind: 'audio', site: true, quality: 'song' }
        }), /timeout/);
        assert.equal(operations(posts).length, 3);
        assert.equal(gets.length, 0);
    });
});

test('GPT Image 2 после потерянного дешёвого POST создаёт вторую операцию', async () => {
    const plugin = require('./bratukha_plugin');
    await withPosts(async (posts) => {
        await assert.rejects(() => plugin.processRequest({
            prompt: 'кот на крыше',
            modelKey: 'gpt-image-2',
            quality: 'medium',
            spec: { key: 'gpt-image-2', kind: 'image', site: true, cheapFirst: true, quality: 'medium', resolution: '1k' }
        }), /timeout/);
        const ops = operations(posts);
        assert.equal(ops.length, 2);
        assert.deepEqual(ops.map(item => item.body.input.mode), ['cheap', 'normal']);
    });
});

test('Kie: обрыв createTask не повторяет задачу, HTTP 500 чата повторяет', async () => {
    const db = require('../core/db');
    db.note = async () => {};
    const kie = require('./kie_plugin');
    const posts = [];
    const post = axios.post;
    axios.post = async (url, body) => {
        posts.push(String(url));
        if (String(url).includes('/openai/')) return { status: 500, data: { msg: 'down' } };
        throw lost();
    };
    if (!process.env.KIE_API_KEY) process.env.KIE_API_KEY = 'paid-post-test';
    try {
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
        assert.equal(posts.length, 2);
        assert.equal(posts.every(url => url.includes('/openai/v1/responses')), true);
    } finally {
        axios.post = post;
    }
});
