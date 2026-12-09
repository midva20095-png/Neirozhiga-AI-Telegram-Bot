require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const catalog = require('./catalog');
const plugin = require('../ai_plugins/bratukha_plugin');

function model(key) {
    const found = catalog.getModel(key, { includeDisabled: true });
    assert.ok(found, key);
    return found;
}

// processRequest доходит до axios.post и останавливается подменой. Сети нет.
async function capture(context) {
    const posts = [];
    const prevPost = axios.post;
    const prevKey = process.env.BRATUKHA_API_KEY;
    process.env.BRATUKHA_API_KEY = 'test-key';
    axios.post = async (url, body) => {
        posts.push({ url, body });
        throw new Error('mock-stop');
    };
    try {
        await plugin.processRequest(context);
        assert.fail('подмена должна остановить запрос до сети');
    } catch (error) {
        assert.equal(error.message, 'mock-stop');
    } finally {
        axios.post = prevPost;
        if (prevKey === undefined) delete process.env.BRATUKHA_API_KEY;
        else process.env.BRATUKHA_API_KEY = prevKey;
    }
    assert.equal(posts.length, 1);
    const base = process.env.BRATUKHA_API_URL || 'https://bratuha.ru/api/v1';
    assert.equal(posts[0].url, `${base}/operations`);
    return posts[0].body;
}

async function rejectLong(context, check) {
    const posts = [];
    const prevPost = axios.post;
    const prevKey = process.env.BRATUKHA_API_KEY;
    process.env.BRATUKHA_API_KEY = 'test-key';
    axios.post = async (url, body) => {
        posts.push({ url, body });
        throw new Error('mock-stop');
    };
    try {
        await assert.rejects(() => plugin.processRequest(context), check);
        assert.equal(posts.length, 0);
    } finally {
        axios.post = prevPost;
        if (prevKey === undefined) delete process.env.BRATUKHA_API_KEY;
        else process.env.BRATUKHA_API_KEY = prevKey;
    }
}

test('Suno песня: 30 кредитов, трек со словами', async () => {
    const suno = model('suno');
    assert.equal(catalog.quote(suno, { quality: 'song' }), 30);
    const short = await capture({
        spec: suno,
        modelKey: suno.key,
        quality: 'song',
        prompt: 'тихая песня про дождь'
    });
    assert.equal(short.tool, 'suno');
    assert.deepEqual(short.input, {
        suno_generation_type: 'create_track',
        customMode: 'false',
        suno_model: 'V6',
        instrumental: 'false',
        prompt_simple: 'тихая песня про дождь'
    });
    await rejectLong({
        spec: suno,
        modelKey: suno.key,
        quality: 'song',
        prompt: 'п'.repeat(3001)
    }, error => error.code === 'user' && error.message.includes('3001') && error.message.includes('3000'));
    const edge = await capture({
        spec: suno,
        modelKey: suno.key,
        quality: 'song',
        prompt: 'п'.repeat(3000)
    });
    assert.equal(edge.input.prompt_simple.length, 3000);
    assert.equal(catalog.quote(suno, { quality: 'song' }), 30);
});

test('Suno инструментал: 30 кредитов, тот же трек без слов', async () => {
    const suno = model('suno');
    assert.equal(catalog.quote(suno, { quality: 'instrumental' }), 30);
    const body = await capture({
        spec: suno,
        modelKey: suno.key,
        quality: 'instrumental',
        prompt: 'пианино'
    });
    assert.equal(body.tool, 'suno');
    assert.equal(body.input.suno_generation_type, 'create_track');
    assert.equal(body.input.customMode, 'false');
    assert.equal(body.input.suno_model, 'V6');
    assert.equal(body.input.instrumental, 'true');
    assert.equal(body.input.prompt_simple, 'пианино');
    assert.equal(body.input.sounds_prompt, undefined);
    await rejectLong({
        spec: suno,
        modelKey: suno.key,
        quality: 'instrumental',
        prompt: 'и'.repeat(3001)
    }, error => error.code === 'user' && error.message.includes('3001'));
});

test('Suno звуки: 30 кредитов, отдельный тип запроса', async () => {
    const suno = model('suno');
    assert.equal(catalog.quote(suno, { quality: 'sounds' }), 30);
    const body = await capture({
        spec: suno,
        modelKey: suno.key,
        quality: 'sounds',
        prompt: 'дождь по крыше'
    });
    assert.equal(body.tool, 'suno');
    assert.deepEqual(body.input, {
        suno_generation_type: 'sounds',
        sounds_model: 'V6',
        sounds_prompt: 'дождь по крыше'
    });
    const edge = await capture({
        spec: suno,
        modelKey: suno.key,
        quality: 'sounds',
        prompt: 'з'.repeat(500)
    });
    assert.equal(edge.input.sounds_prompt.length, 500);
    assert.equal(edge.input.suno_generation_type, 'sounds');
    await rejectLong({
        spec: suno,
        modelKey: suno.key,
        quality: 'sounds',
        prompt: 'з'.repeat(501)
    }, error => error.code === 'user' && error.message.includes('501') && error.message.includes('500'));
});

function supplierVoice(slug) {
    return plugin.BRATUKHA_MODELS.find(item => item.slug === slug) || null;
}

async function voiceCase(key, longLength) {
    const voice = model(key);
    assert.equal(voice.site, undefined);
    assert.equal(voice.cost, 100);
    assert.equal(catalog.quote(voice, {}), 100);
    const listed = supplierVoice(key);
    assert.ok(listed);
    assert.equal(listed.slug, voice.key);
    assert.equal(listed.price, 10);
    assert.equal(listed.currency, 'RUB');
    assert.equal(listed.unit, 'начатые 1000 символов');
    const shortText = 'Короткий текст';
    const short = await capture({ spec: voice, modelKey: voice.key, prompt: shortText, aspectRatio: '16:9' });
    assert.equal(short.tool, key);
    assert.deepEqual(short.input, { prompt: shortText, text: shortText });
    const longText = 'д'.repeat(longLength);
    const long = await capture({ spec: voice, modelKey: voice.key, prompt: longText });
    assert.equal(long.tool, key);
    assert.equal(long.input.prompt, longText);
    assert.equal(long.input.text, longText);
    assert.equal(catalog.quote(voice, {}), 100);
}

test('qwen3-tts: короткий и длинный текст стоят 100 кредитов', async () => {
    await voiceCase('qwen3-tts', 2500);
    const voice = model('qwen3-tts');
    await capture({ spec: voice, modelKey: voice.key, prompt: 'д'.repeat(5000) });
    await rejectLong({ spec: voice, modelKey: voice.key, prompt: 'д'.repeat(5001) }, error => error.code === 'user' && error.message.includes('5001') && error.message.includes('5000'));
    await rejectLong({ spec: voice, modelKey: voice.key, prompt: '' }, error => error.code === 'user' && error.message.includes('Нужен текст'));
    await rejectLong({ spec: voice, modelKey: voice.key, prompt: ' \n\t ' }, error => error.code === 'user' && error.message.includes('Нужен текст'));
    const padded = await capture({ spec: voice, modelKey: voice.key, prompt: '  я, я!  ', aspectRatio: '9:16' });
    assert.equal(padded.input.text, '  я, я!  ');
    assert.equal(padded.input.prompt, '  я, я!  ');
    assert.equal(JSON.stringify(padded.input).includes('aspect'), false);
});

test('qwen3-tts-flash: короткий и длинный текст стоят 100 кредитов', async () => {
    await voiceCase('qwen3-tts-flash', 2000);
    const voice = model('qwen3-tts-flash');
    await rejectLong({ spec: voice, modelKey: voice.key, prompt: 'д'.repeat(2001) }, error => error.code === 'user' && error.message.includes('2001') && error.message.includes('2000'));
    await rejectLong({ spec: voice, modelKey: voice.key, prompt: 'д'.repeat(2500) }, error => error.code === 'user' && error.message.includes('2000'));
    await rejectLong({ spec: voice, modelKey: voice.key, prompt: 'я' + ' '.repeat(2000) }, error => error.code === 'user' && error.message.includes('2001') && error.message.includes('2000'));
    const edge = await capture({ spec: voice, modelKey: voice.key, prompt: 'я'.repeat(2000) });
    assert.equal(edge.input.text.length, 2000);
});
