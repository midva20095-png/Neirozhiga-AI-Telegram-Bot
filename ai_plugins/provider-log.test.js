require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

test('журнал Братухи не печатает тело ответа с подписью', async () => {
    process.env.BRATUKHA_API_KEY = 'provider-log-test';
    const plugin = require('./bratukha_plugin');
    const original = axios.post;
    const logs = [];
    const errorLog = console.error;
    console.error = (...args) => logs.push(args.join(' '));
    const secret = 'https://signed.example/secret-token';
    axios.post = async (url) => {
        const href = String(url);
        if (href.endsWith('/uploads')) {
            return { data: { error: { code: 'upload_rejected', message: secret } } };
        }
        const error = new Error('fail');
        error.response = {
            status: 400,
            data: { error: { code: 'validation_error', message: secret } }
        };
        throw error;
    };
    try {
        const upload = await plugin.processRequest({
            prompt: 'кот',
            modelKey: 'qwen-image-2-1',
            fileBuffer: Buffer.from('jpeg')
        }).then(() => null, error => error);
        assert.equal(String(upload && upload.message || '').includes(secret), false);
        assert.match(upload.message, /upload_rejected|тело|json/);
        const created = await plugin.processRequest({
            prompt: 'Привет',
            modelKey: 'qwen3-tts'
        }).then(() => null, error => error);
        assert.equal(String(created && created.message || '').includes(secret), false);
        assert.match(created.message, /validation_error/);
        const text = logs.join('\n');
        assert.equal(text.includes(secret), false);
        assert.match(text, /код validation_error/);
    } finally {
        axios.post = original;
        console.error = errorLog;
        delete process.env.BRATUKHA_API_KEY;
    }
});
