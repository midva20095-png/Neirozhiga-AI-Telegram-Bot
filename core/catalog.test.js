require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('./catalog');
const input = require('./bratukha_input');

function model(key) {
    const m = catalog.getModel(key, { includeDisabled: true });
    assert.ok(m, key);
    return m;
}

const SITE_KEYS = [
    'nano-banana', 'gpt-image-2', 'grok-image', 'seedream-4-5', 'wan-2-7-image', 'suno',
    'veo-3-1-lite', 'veo-3-1-fast', 'veo-3-1-quality',
    'wan-3-0-480', 'wan-3-0-720', 'wan-3-0-prime-480', 'wan-3-0-prime-720',
    'seedance-2-5-480', 'seedance-2-5-720',
    'kling-2-1-standard', 'kling-2-1-pro', 'kling-2-1-master',
    'gemini-omni', 'pika-720', 'pika-1080',
    'grok-video-480', 'grok-video-720',
    'seedance-1-0', 'seedance-2-0-apimart', 'wan-2-2-avatar', 'sora-2', 'pruna-ai-p-video-2-pro'
];

test('модели сайта есть в боте и помечены как запрос с сайта', () => {
    for (const key of SITE_KEYS) {
        const m = model(key);
        assert.equal(m.site, true, key);
        assert.equal(m.provider, 'bratukha', key);
    }
});

test('гугл остаётся на прежних ключах и называется как на сайте', () => {
    assert.equal(model('flash').name, 'Чат Flash');
    assert.equal(model('flash').provider, 'google');
    assert.equal(model('flash').group, 'text');
    assert.equal(model('flash_25').name, 'Чат Flash 2');
    assert.equal(model('pro').name, 'Чат Pro');
    assert.equal(model('pro').group, 'text_pro');
    assert.equal(model('nanobanana').name, 'Картинка');
    assert.equal(model('nanobanana').group, 'image');
    assert.equal(model('nanobanana_pro').name, 'Картинка Pro');
    const sizes = catalog.templateFormats(model('nanobanana'), '');
    assert.ok(sizes.includes('1:1') && sizes.includes('9:16') && sizes.includes('16:9') && sizes.includes('21:9'));
    assert.deepEqual(catalog.templateFormats(model('nanobanana'), '9:16, 1:1'), ['9:16', '1:1']);
    assert.deepEqual(catalog.templateFormats(model('flash'), ''), []);
    assert.equal(catalog.quote(model('flash'), {}), 4);
    assert.equal(catalog.priceLabel(model('flash')), '4 кр');
});

test('цены совпадают с сайтом', () => {
    const nano = model('nano-banana');
    assert.equal(catalog.quote(nano, { quality: 'cheap' }), 3);
    assert.equal(catalog.quote(nano, {}), 6);
    assert.match(catalog.priceLabel(nano), /^от /);

    const grok = model('grok-video-480');
    assert.equal(catalog.quote(grok, { duration: 10 }), 60);
    assert.equal(catalog.fromPrice(grok), 36);

    assert.equal(catalog.quote(model('kling-2-1-standard'), { duration: 10 }), 150);
    assert.equal(catalog.quote(model('sora-2'), { duration: 4 }), 120);
    assert.equal(catalog.quote(model('sora-2'), { duration: 8 }), 240);
    assert.equal(catalog.quote(model('suno'), { quality: 'song' }), 30);
    assert.equal(catalog.priceLabel(model('suno')), '30 кр');
    assert.equal(catalog.quote(model('seedance-2-0-apimart'), {}), 90);
    assert.equal(catalog.quote(model('pruna-ai-p-video-2-pro'), { duration: 5 }), 140);
    assert.equal(catalog.quote(model('seedance-1-0'), {}), 60);
    assert.equal(catalog.quote(model('gpt-image-2'), { quality: 'low' }), 6);
    assert.equal(catalog.quote(model('gpt-image-2'), { quality: 'high' }), 90);
    assert.equal(catalog.quote(model('veo-3-1-quality'), {}), 300);
    assert.equal(catalog.quote(model('wan-2-2-avatar'), { quality: '720p', seconds: 4 }), 120);

    const giga = model('giga-lite');
    assert.equal(catalog.quote(giga, {}), 0);
    assert.equal(catalog.priceLabel(giga), 'бесплатно');
});

test('кнопки моделей укладываются в лимит Telegram', () => {
    for (const m of catalog.listModels({ includeDisabled: true })) {
        const label = `${m.short} · ${catalog.priceLabel(m)}`;
        assert.ok(label.length <= 64, label);
        assert.ok(Buffer.byteLength(`set_model_${m.key}`) <= 64, m.key);
    }
    for (const id of ['text', 'text_pro', 'cheap', 'cheap_image', 'image', 'video', 'video_mid', 'video_top', 'music', 'free', 'fix']) {
        assert.ok(catalog.GROUPS[id]);
        const list = catalog.listModels({ includeDisabled: true }).filter(m => m.group === id);
        assert.ok(list.length > 0, id);
    }
});

test('видео Veo от Google в каталоге нет, Veo сайта остаётся', () => {
    assert.equal(catalog.getModel('veo', { includeDisabled: true }), null);
    const all = catalog.listModels({ includeDisabled: true });
    const googleVideo = all.filter(m => m.provider === 'google' && m.kind === 'video');
    assert.equal(googleVideo.length, 0);
    assert.equal(all.some(m => m.provider === 'proxyapi' || String(m.key).startsWith('px-')), false);
    assert.equal(model('veo-3-1-lite').provider, 'bratukha');
    assert.equal(model('veo-3-1-quality').cost, 300);
    const plugin = fs.readFileSync(path.join(__dirname, '../ai_plugins/google_gemini_plugin.js'), 'utf8');
    assert.equal(plugin.includes('veo-3.1-generate-preview'), false);
    assert.equal(plugin.includes("modelKey === 'veo'"), false);
});

test('запрос в Братуху собирается как на сайте', () => {
    const veo = model('veo-3-1-lite');
    const veoIn = input.buildSiteInput(veo, { prompt: 'кот', aspect: '9:16' });
    assert.equal(veoIn.input.model, 'veo3.1-lite');
    assert.equal(veoIn.input.image_urls, undefined);

    const exact = input.buildSiteInput(model('nano-banana'), { prompt: 'Портрет {имя}', imageUrls: ['https://a', 'https://b'], exact: true });
    assert.equal(exact.input.prompt, 'Портрет {имя}');
    assert.deepEqual(exact.input.image_urls, ['https://a', 'https://b']);

    const banana = input.buildSiteInput(model('nano-banana'), { prompt: 'портрет', quality: 'cheap', imageUrl: 'https://img' });
    assert.equal(banana.input.mode, 'cheap');
    assert.equal(banana.input.image_urls[0], 'https://img');

    const kling = model('kling-2-1-standard');
    const klingIn = input.buildSiteInput(kling, { prompt: 'оживи', imageUrl: 'https://img', duration: 10 });
    assert.equal(klingIn.input.image_url, 'https://img');
    assert.equal(klingIn.input.duration, '10');

    const sora = input.buildSiteInput(model('sora-2'), { prompt: 'море', aspect: '9:16', duration: 4 });
    assert.equal(sora.input.size_std, '720*1280');

    const avatar = input.buildSiteInput(model('wan-2-2-avatar'), {
        prompt: 'Спокойно смотрит в камеру',
        imageUrl: 'https://cdn.example/portrait.jpg',
        audioUrl: 'https://cdn.example/voice.mp3',
        quality: '720p'
    });
    assert.equal(avatar.tool, 'wan-2-2-avatar');
    assert.equal(avatar.input.image, 'https://cdn.example/portrait.jpg');
    assert.equal(avatar.input.audio, 'https://cdn.example/voice.mp3');
    assert.equal(avatar.input.resolution, '720p');
    assert.equal(avatar.input.prompt, 'Спокойно смотрит в камеру');
    const plain = input.buildSiteInput(model('wan-2-2-avatar'), {
        imageUrl: 'https://cdn.example/portrait.jpg',
        audioUrl: 'https://cdn.example/voice.ogg'
    });
    assert.equal(plain.input.resolution, '480p');
    assert.equal(plain.input.prompt, undefined);
    const mp3 = Buffer.from([0x49, 0x44, 0x33, 0, 0, 0, 0, 0, 0, 0]);
    const ogg = Buffer.from('OggS');
    assert.equal(input.mediaName(mp3, 'audio/mpeg', 'audio'), 'voice.mp3');
    assert.equal(input.mediaName(ogg, 'audio/ogg', 'audio'), 'voice.ogg');
    assert.equal(input.mediaName(Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg', 'image'), 'photo.jpg');
    assert.equal(input.mediaName(Buffer.alloc(0), 'audio/webm', 'audio'), '');
    assert.equal(input.mediaType('voice.mp3'), 'audio/mpeg');
    assert.equal(input.mediaType('voice.ogg'), 'audio/ogg');
    assert.equal(input.mediaType('photo.png'), 'image/png');
    assert.equal(input.mediaType('photo.webp'), 'image/webp');
    assert.equal(sora.tool, 'sora-2');

    const song = input.buildSiteInput(model('suno'), { prompt: 'дождь', quality: 'instrumental' });
    assert.equal(song.input.instrumental, 'true');

    const gpt = model('gpt-image-2');
    assert.deepEqual(input.siteModes(gpt, 'high'), ['cheap', 'normal']);
    assert.deepEqual(input.siteModes(gpt, 'low'), ['normal']);
    assert.deepEqual(input.collectResultUrls({
        status: 'completed',
        input: { image_urls: ['https://cdn.example/source.jpg'] },
        result: { type: 'image', urls: ['https://storage.example/result.png'] }
    }), ['https://storage.example/result.png']);
    assert.deepEqual(input.collectResultUrls({
        result: { output: { images: [{ src: 'https://cdn.example/nested.jpg' }] } }
    }), ['https://cdn.example/nested.jpg']);
    assert.deepEqual(input.collectResultUrls({
        result: {
            preview: 'https://cdn.example/sample.png',
            type: 'image',
            urls: ['https://storage.example/result.png']
        }
    }), ['https://storage.example/result.png']);
    assert.deepEqual(input.collectResultUrls({
        result: {
            type: 'video',
            urls: ['https://storage.example/preview.jpg', 'https://storage.example/result.mp4'],
            video_url: 'https://storage.example/result.mp4'
        }
    }, 'video'), ['https://storage.example/result.mp4']);
});

test('цена из админки списывается, в том числе у GigaChat', async () => {
    const saved = {};
    await catalog.saveModels({ setSetting: async (key, value) => { saved[key] = value; } }, {
        'giga-pro': { cost: '15', enabled: true, limit: 10 },
        'giga-max': { cost: 20, enabled: true },
        'giga-ultra': { cost: 30, enabled: true },
        'nano-banana': { cost: 12, enabled: true },
        'sora-2': { cost: 240, enabled: true }
    });
    const pro = model('giga-pro');
    assert.equal(pro.group, 'text_pro');
    assert.equal(pro.cost, 15);
    assert.equal(pro.limit, 10);
    assert.equal(catalog.quote(pro, {}), 15);
    assert.equal(catalog.priceLabel(pro), '15 кр');
    assert.equal(catalog.quote(model('giga-max'), {}), 20);
    assert.equal(catalog.quote(model('giga-ultra'), {}), 30);
    assert.equal(catalog.quote(model('giga-lite'), {}), 0);
    assert.equal(catalog.priceLabel(model('giga-lite')), 'бесплатно');
    assert.equal(catalog.quote(model('nano-banana'), { quality: 'cheap' }), 6);
    assert.equal(catalog.quote(model('nano-banana'), {}), 12);
    assert.equal(catalog.quote(model('sora-2'), { duration: 4 }), 240);
    assert.equal(catalog.quote(model('sora-2'), { duration: 8 }), 480);
    assert.equal(saved.models['giga-pro'].cost, 15);
    assert.equal(saved.models['sora-2'].cost, 240);
});

test('справка для клиента перечисляет модели и не содержит служебного', () => {
    const text = catalog.clientHelp('tg');
    const vk = catalog.clientHelp('vk');
    assert.match(text, /Кредиты списываются, когда ответ готов/);
    assert.match(text, /Текст задания вам не показывается/);
    assert.match(text, /Чат Flash/);
    assert.match(text, /GPT Image 2/);
    assert.match(text, /Аудит сообщества/);
    assert.match(text, /https:\/\/vk\.com\/app54901511_-214554778#help/);
    assert.doesNotMatch(text + '\n' + vk, /vk\.me\/neuroyaga/);
    assert.match(text, /https:\/\/vk\.ru\/write-230706467/);
    assert.match(text, /https:\/\/max\.ru\/se14387925_bot/);
    assert.match(text, /https:\/\/babayagaland\.ru/);
    assert.match(vk, /Как пополнить/);
    assert.match(vk, /https:\/\/vk\.com\/@neuroyaga-navigator-po-klubu-babki-targetologa/);
    catalog.listModels({ audience: 'tg' }).forEach(model => assert.match(text, new RegExp(model.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))));
    assert.equal(/kie|railway|api[_ -]?key|себестоимость|оптом|админк|братух|промпт/i.test(text + '\n' + vk), false);
});

test('цена из админки ВК не включает модель в Telegram', async () => {
    const db = { setSetting: async () => {} };
    await catalog.saveModels(db, { flash: { enabled: false, cost: 4 } });
    await catalog.saveModelPrices(db, { flash: { cost: 9 } });
    const tg = catalog.getModel('flash', { includeDisabled: true });
    assert.equal(tg.enabled, false);
    assert.equal(tg.cost, 9);
    assert.equal(catalog.getModel('flash'), null);
    await catalog.saveModels(db, {});
    assert.equal(catalog.getModel('flash').cost, 4);
});

test('модель можно выключить только во ВК', async () => {
    const db = { setSetting: async () => {} };
    const key = 'flash';
    assert.ok(catalog.getModel(key, { audience: 'vk' }));
    await catalog.saveVkModels(db, { [key]: { enabled: false } });
    assert.equal(catalog.getModel(key, { audience: 'vk' }), null);
    assert.ok(catalog.getModel(key));
    await catalog.saveVkModels(db, {});
    assert.ok(catalog.getModel(key, { audience: 'vk' }));
});

const BRATUKHA_TEXT = [
    ['gpt-6-luna', 5, 'optional'],
    ['qwen3.5-9b', 5, 'optional'],
    ['seed-2.0-mini', 5, 'optional'],
    ['gemini-3.1-flash-lite-preview', 5, 'forbidden'],
    ['claude-haiku-5-5', 5, 'forbidden'],
    ['minimax-m3.1-flash', 5, 'forbidden'],
    ['gemini-3.8-flash', 5, 'optional'],
    ['qwen3.8-max', 5, 'forbidden'],
    ['gpt-5.6-terra', 6, 'optional'],
    ['gemini-4-carbon', 7, 'forbidden'],
    ['gemini-4-argon', 7, 'forbidden'],
    ['claude-fable-5.2', 22, 'forbidden'],
    ['claude-fable-5.1', 26, 'forbidden']
];

test('текстовые модели Братухи списываются по факту, как в документации Братухи', () => {
    for (const [key, cost, image] of BRATUKHA_TEXT) {
        const tg = model(key);
        const vk = catalog.getModel(key, { includeDisabled: true, audience: 'vk' });
        assert.equal(tg.kind, 'text', key);
        assert.equal(tg.provider, 'bratukha', key);
        assert.equal(tg.metered, true, key);
        assert.equal(tg.cost, cost, key);
        assert.equal(tg.image, image, key);
        assert.equal(catalog.quote(tg, {}), 0.01, key);
        assert.equal(catalog.priceLabel(tg), 'до ' + cost + ' кр', key);
        assert.ok(vk, key);
        assert.equal(vk.cost, cost, key);
        assert.equal(vk.metered, true, key);
    }
    assert.equal(catalog.quote(model('flash'), {}), 4);
    assert.equal(catalog.quote(model('pro'), {}), 15);
    assert.equal(catalog.quote(model('kie-deepseek'), {}), 2);
    assert.equal(model('gemini-4-neon').metered, true);
    assert.equal(catalog.quote(model('gemini-4-neon'), {}), 0.01);
    assert.equal(catalog.quote(model('nano-banana'), {}), 6);
});
