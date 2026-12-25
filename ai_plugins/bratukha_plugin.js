require('dotenv').config();
const axios = require('axios');
const { randomUUID } = require('node:crypto');
const banana3 = require('../core/nano-banana-3');
const photoInput = require('../core/photo-input');
const { buildSiteInput, siteModes, collectResultUrls, mediaName, mediaType, assertVoiceText, voiceInput } = require('../core/bratukha_input');

function providerFact(data) {
    if (data == null || data === '') return 'тело пусто';
    if (typeof data === 'string') return 'текст ' + Buffer.byteLength(data);
    if (typeof data !== 'object') return 'вид иной';
    const nested = data.error && typeof data.error === 'object' ? data.error : data;
    const raw = nested.code != null ? nested.code : nested.error_code;
    let code = '';
    if (typeof raw === 'number' && Number.isFinite(raw)) code = String(raw);
    else if (typeof raw === 'string' && /^[a-z0-9_]{1,40}$/i.test(raw)) code = raw;
    let size = 0;
    try { size = Buffer.byteLength(JSON.stringify(data)); } catch (error) { size = 0; }
    return 'json ' + size + (code ? ', код ' + code : '');
}

function safeApiMessage(data, status) {
    const nested = data && data.error && typeof data.error === 'object' ? data.error : data;
    const message = nested && typeof nested.message === 'string' ? nested.message : '';
    if (message && message.length <= 180 && !/https?:\/\//i.test(message)) return message;
    return 'Ошибка API: статус ' + status + ', ' + providerFact(data);
}

// Берем URL из переменных Railway или ставим рабочий дефолт
const BRATUKHA_API_URL = process.env.BRATUKHA_API_URL || 'https://bratuha.ru/api/v1';

// Каталог актуальных моделей (видео строго ограничены вашим списком)
const BRATUKHA_MODELS = [
    // 🎵 Аудио
    { slug: 'qwen3-tts', name: 'Qwen3 TTS', category: 'audio', price: 10, currency: 'RUB', unit: 'начатые 1000 символов' },
    { slug: 'qwen3-tts-flash', name: 'Qwen3 TTS Flash', category: 'audio', price: 10, currency: 'RUB', unit: 'начатые 1000 символов' },
    
    // 🖼 Картинки и апскейл
    { slug: banana3.key, name: banana3.spec.name, category: 'image', price: banana3.option().rubles, currency: 'RUB', unit: 'изображение' },
    { slug: 'phota-enhance', name: 'Phota Enhance', category: 'image', price: 44, unit: 'запуск' },
    { slug: 'p-image-upscale', name: 'Pruna AI P-ImageUpscale', category: 'image', price: 1.5, unit: 'МП' },
    { slug: 'qwen-image-2-1', name: 'Qwen Image 2.1', category: 'image', price: 8, unit: 'изображение' },
    { slug: 'qwen-image-3-0', name: 'Qwen Image 3.0', category: 'image', price: 9, unit: 'изображение' },
    { slug: 'recraft-creative-upscale', name: 'Recraft Creative Upscale', category: 'image', price: 80, unit: 'изображение' },
    { slug: 'recraft-crisp-upscale', name: 'Recraft Crisp Upscale', category: 'image', price: 2, unit: 'изображение' },
    { slug: 'recraft-v4', name: 'Recraft V4', category: 'image', price: 14, unit: 'запрос' },
    { slug: 'recraft-v4-1', name: 'Recraft V4.1', category: 'image', price: 12, unit: 'запрос' },
    { slug: 'runway-gen4-image', name: 'Runway Gen4 Image', category: 'image', price: 16, unit: 'изображение' },
    { slug: 'sam-3d', name: 'SAM 3D', category: 'image-3d', price: 8, unit: 'изображение' },
    { slug: 'seedream-4-0', name: 'Seedream 4.0', category: 'image', price: 8, unit: 'изображение' },
    { slug: 'seedream-4-5', name: 'Seedream 4.5', category: 'image', price: 10, unit: 'изображение' },

    // 🎬 Видео и анимация (строго ваш список)
    { slug: 'veo', name: 'Veo 3.1 Видео', category: 'video', price: 400, unit: 'генерация' },
    { slug: 'sora-2', name: 'Sora 2.0', category: 'video', price: 50, unit: 'генерация' },
    { slug: 'seedance-1-0', name: 'Seedance 1.0', category: 'video', price: 20, unit: 'генерация' },
    { slug: 'seedance-1-5-pro', name: 'Seedance 1.5 Pro', category: 'video', price: 14, unit: 'видео' },
    { slug: 'seedance-2-0-apimart', name: 'Seedance 2.0', category: 'video', price: 10, unit: 'сек. видео' },
    { slug: 'pruna-ai-p-video-2-pro', name: 'Pruna P-Video 2 Pro', category: 'video', price: 4, unit: 'сек. видео' }
];

// Модели, которые требуют картинку на вход
const MODELS_REQUIRING_IMAGE = [
    'phota-enhance',
    'p-image-upscale',
    'recraft-creative-upscale',
    'recraft-crisp-upscale'
];

async function uploadBuffer(apiKey, buf, mimeType = 'image/jpeg', filename = 'input_file.jpg') {
    const contentType = mimeType || 'image/jpeg';
    const directLimit = 10 * 1024 * 1024;

    if (buf.length <= directLimit) {
        const res = await axios.post(
            `${BRATUKHA_API_URL}/uploads`,
            {
                filename,
                content_type: contentType,
                data: buf.toString('base64'),
            },
            {
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                },
                timeout: 60_000,
                maxRedirects: 0
            }
        );

        if (!res.data?.url) {
            throw new Error('В ответе /uploads нет url: ' + providerFact(res.data));
        }
        return res.data.url;
    }

    const presignRes = await axios.post(
        `${BRATUKHA_API_URL}/uploads/presign`,
        {
            filename,
            content_type: contentType,
            size: buf.length,
        },
        {
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            timeout: 30_000,
            maxRedirects: 0
        }
    );

    const { url, fields, publicUrl } = presignRes.data || {};
    if (!url || !fields || !publicUrl) {
        throw new Error('Неполный ответ /uploads/presign: ' + providerFact(presignRes.data));
    }

    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
        form.append(key, String(value));
    }

    const blob = new Blob([buf], { type: contentType });
    form.append('file', blob, filename);

    const uploadRes = await fetch(url, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(120_000),
    });

    if (!uploadRes.ok) {
        throw new Error('Ошибка загрузки на presigned URL: ' + uploadRes.status);
    }

    return publicUrl;
}

function creationRefused(error) {
    const response = error && error.response;
    if (!response || response.status !== 400) return false;
    const data = response.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    if (data.id || data.operation_id) return false;
    const details = data.error;
    return !!details && typeof details === 'object' && details.code === 'validation_error';
}

// Keep optional chat updates out of the provider's payload and retry logic.
function report(onStage, stage) {
    if (typeof onStage !== 'function') return;
    try { Promise.resolve(onStage(stage)).catch(() => {}); } catch (_) {}
}

async function postOperation(apiKey, built, operationKey, onStage) {
    const payload = { tool: built.tool, input: built.input };
    const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
    if (built.tool === banana3.key) {
        payload.max_price = built.max_price;
        headers['Idempotency-Key'] = operationKey || randomUUID();
    }
    try {
        const createRes = await axios.post(`${BRATUKHA_API_URL}/operations`, payload, {
            headers,
            timeout: 30_000,
            maxRedirects: 0
        });
        const operationId = createRes.data?.id || createRes.data?.operation_id;
        if (!operationId) {
            const error = new Error('Не удалось получить номер операции');
            error.response = { status: createRes.status, data: createRes.data };
            throw error;
        }
        report(onStage, createRes.data?.status === 'queued' ? 'queued' : 'generating');
        return operationId;
    } catch (err) {
        if (err.response) {
            const errData = err.response.data || {};
            console.error(`🚨 [Bratukha API Error] Status: ${err.response.status}`, providerFact(errData));
            const error = new Error(safeApiMessage(errData, err.response.status));
            error.response = err.response;
            throw error;
        }
        throw err;
    }
}

function operationOutcome(status) {
    const value = String(status || '').toLowerCase();
    if (value === 'completed' || value === 'success' || value === 'succeeded' || value === 'done') return 'ready';
    if (value === 'failed' || value === 'error' || value === 'cancelled' || value === 'canceled') return 'failed';
    return 'wait';
}

async function waitOperation(apiKey, operationId, attempts, pauseMs, onStage) {
    let emptyReady = 0;
    let lastStatus = '';
    const pause = Number.isFinite(pauseMs) ? pauseMs : 3000;
    console.log(`Братуха: операция ${operationId}, жду результат.`);
    for (let attempt = 0; attempt < attempts; attempt++) {
        await new Promise(resolve => setTimeout(resolve, pause));
        let statusRes;
        try {
            statusRes = await axios.get(`${BRATUKHA_API_URL}/operations/${operationId}`, {
                headers: { Authorization: `Bearer ${apiKey}` },
                timeout: 15_000
            });
        } catch (pollErr) {
            if (pollErr.response?.status === 429 || pollErr.response?.status === 503) {
                const retryAfter = pollErr.response.headers['retry-after'] || 2;
                await new Promise(r => setTimeout(r, retryAfter * 1000));
                continue;
            }
            if (attempt === attempts - 1) throw pollErr;
            continue;
        }
        const opData = statusRes.data || {};
        const status = String(opData.status || '');
        const outcome = operationOutcome(status);
        if (status !== lastStatus && outcome === 'wait') {
            report(onStage, status === 'queued' ? 'queued' : 'generating');
        }
        if (status !== lastStatus || attempt % 20 === 0) {
            console.log(`Братуха ${operationId}: ${status || 'без статуса'}`);
            lastStatus = status;
        }
        if (outcome === 'ready') {
            if (collectResultUrls(opData).length || emptyReady >= 4) return opData;
            emptyReady += 1;
            continue;
        }
        if (outcome === 'failed') {
            const message = opData.error_message || opData.error?.message || 'Нейросеть не смогла выполнить задачу';
            console.error(`Братуха ${operationId}: ${message}`);
            throw new Error(message);
        }
    }
    console.error(`Братуха ${operationId}: статус «${lastStatus || 'без статуса'}» не сменился`);
    throw new Error('Слишком долгое ожидание ответа от нейросети');
}

function resultUrls(opData, kind) {
    return collectResultUrls(opData, kind);
}

function isMedia(body, contentType) {
    if (!body || body.length < 32) return false;
    const type = String(contentType || '').toLowerCase();
    if (type.startsWith('video/') || type.startsWith('audio/')) return true;
    if (body[0] === 0x89 && body[1] === 0x50) return true;
    if (body[0] === 0xff && body[1] === 0xd8) return true;
    if (body[0] === 0x47 && body[1] === 0x49) return true;
    if (body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3) return true;
    const head = body.slice(0, 64).toString('latin1');
    return head.startsWith('RIFF') || head.includes('ftyp') || head.startsWith('ID3') || head.startsWith('OggS');
}

async function collectSiteFiles(urls, limit, pauseMs, download) {
    const files = [];
    const fetchFile = download || downloadUrl;
    const count = Math.min(limit, Array.isArray(urls) ? urls.length : 0);
    for (let i = 0; i < count; i += 1) {
        try {
            files.push(await fetchFile(urls[i], pauseMs));
        } catch (error) {
            if (!files.length) throw error;
            console.error('Братуха: следующий файл не скачался');
            break;
        }
    }
    return files;
}

async function downloadUrl(url, pauseMs) {
    let lastErr = null;
    const pause = Number.isFinite(pauseMs) ? pauseMs : 2000;
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const mediaRes = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout: 180_000,
                maxRedirects: 5,
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                headers: { Accept: 'video/*,audio/*,image/*,*/*', 'User-Agent': 'Mozilla/5.0' }
            });
            const body = Buffer.from(mediaRes.data);
            const contentType = mediaRes.headers && (mediaRes.headers['content-type'] || '');
            if (isMedia(body, contentType)) {
                console.log(`Братуха: файл скачан, ${body.length} байт`);
                return body;
            }
            console.error(`Братуха: по ссылке не файл (${contentType || 'тип не указан'}, ${body.length} байт)`);
            lastErr = new Error('По ссылке пришёл не файл');
        } catch (err) {
            lastErr = err;
        }
        await new Promise(resolve => setTimeout(resolve, pause));
    }
    throw lastErr || new Error('Не удалось скачать картинку');
}

function takeBuffers(context) {
    const many = Array.isArray(context && context.fileBuffers) ? context.fileBuffers.filter(Boolean) : [];
    if (many.length) {
        const issue = photoInput.problem(context.spec, many.length);
        if (issue) throw Object.assign(new Error(issue), {code:'user'});
        return many;
    }
    return context && context.fileBuffer ? [context.fileBuffer] : [];
}

async function runSite(context) {
    const spec = context.spec;
    const apiKey = context.apiKey;
    const buffers = takeBuffers(context);
    const isBanana3 = spec.key === banana3.key;
    if (isBanana3) {
        banana3.validate({ ...context, aspect: context.aspectRatio, count: buffers.length });
    }
    const imageUrls = [];
    if ((spec.image !== 'forbidden' && buffers.length) || context.audioBuffer) report(context.onStage, 'upload');
    if (spec.image !== 'forbidden' && buffers.length) {
        for (let i = 0; i < buffers.length; i++) {
            const mime = (context.mimeTypes && context.mimeTypes[i]) || context.mimeType || 'image/jpeg';
            const name = mediaName(buffers[i], mime, 'image');
            imageUrls.push(await uploadBuffer(apiKey, buffers[i], mediaType(name) || mime,
                buffers.length > 1 ? (i+1)+'-'+name : name));
        }
    }
    const imageUrl = imageUrls[0] || null;
    let audioUrl = null;
    if (context.audioBuffer) {
        const audioName = mediaName(context.audioBuffer, context.audioMime || '', 'audio');
        if (!audioName) {
            const error = new Error('Это голосовое не подходит. Отправьте запись голосом ещё раз.');
            error.code = 'user';
            throw error;
        }
        audioUrl = await uploadBuffer(apiKey, context.audioBuffer, mediaType(audioName), audioName);
    }
    const attempts = spec.kind === 'video' ? 300 : spec.kind === 'audio' ? 160 : 100;
    const modes = siteModes(spec, context.quality || spec.quality);
    const pauseMs = Number.isFinite(context.pauseMs) ? context.pauseMs : isBanana3 ? 5000 : undefined;
    let lastErr = null;
    for (const mode of modes) {
        let operationId = null;
        try {
            const built = buildSiteInput(spec, {
                prompt: context.prompt,
                imageUrl,
                imageUrls,
                exact: !!context.exactPrompt,
                audioUrl,
                aspect: context.aspectRatio,
                duration: context.duration,
                quality: context.quality,
                tune: context.tune,
                mode
            });
            if (imageUrls.length) console.log('Братуха: фото в запросе ' + imageUrls.length + ', модель ' + spec.key);
            const modelName = built.input && built.input.model ? ' ' + built.input.model : '';
            console.log(`🚀 [Bratukha] ${built.tool}${modelName}${mode ? ' (' + mode + ')' : ''}`);
            operationId = await postOperation(apiKey, built, context.operationKey, context.onStage);
            const opData = await waitOperation(apiKey, operationId, attempts, pauseMs, context.onStage);
            const urls = resultUrls(opData, spec.kind);
            if (!urls.length) throw new Error('Результат готов, но ссылки на него нет');
            const limit = isBanana3 || spec.kind === 'video' ? 1 : Math.min(2, urls.length);
            report(context.onStage, 'download');
            const files = await collectSiteFiles(urls, limit, pauseMs);
            const type = spec.kind === 'audio' ? 'audio' : spec.kind === 'video' ? 'video' : 'image';
            return { type, buffer: files[0], extra: files.slice(1), text: '' };
        } catch (e) {
            lastErr = e;
            if (mode === 'cheap' && !operationId && creationRefused(e)) {
                console.log(`⚠️ ${spec.key}: дешёвый запрос отклонён до создания операции, пробую обычный`);
                continue;
            }
            throw e;
        }
    }
    throw lastErr || new Error('Не получилось');
}

function chatUnavailable() {
    const error = new Error('Ответ не получен целиком. Кредиты не списаны. Попробуйте ещё раз.');
    error.code = 'user';
    throw error;
}

function chatPlain(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map(part => (part && typeof part.text === 'string' ? part.text : '')).join('');
}

function parseChat(body) {
    const deltas = [];
    const finals = [];
    let usage = null;
    let limited = false;
    const accept = (item) => {
        if (!item || typeof item !== 'object' || item.error) chatUnavailable();
        const choices = item.choices || [];
        if (choices.length > 1) chatUnavailable();
        const choice = choices[0] || {};
        const reason = choice.finish_reason;
        if (reason && reason !== 'stop' && reason !== 'length') chatUnavailable();
        if (reason === 'length') limited = true;
        const piece = chatPlain((choice.delta || {}).content);
        const full = chatPlain((choice.message || {}).content);
        if (piece) deltas.push(piece);
        if (full) finals.push(full);
        if (item.usage && typeof item.usage === 'object') usage = item.usage;
    };
    if (body && typeof body === 'object') accept(body);
    else if (typeof body === 'string' && body.trimStart().startsWith('{')) {
        try { accept(JSON.parse(body)); } catch (e) { chatUnavailable(); }
    } else if (typeof body === 'string') {
        let done = false;
        for (const line of body.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (done) chatUnavailable();
            if (data === '[DONE]') done = true;
            else {
                try { accept(JSON.parse(data)); } catch (e) { chatUnavailable(); }
            }
        }
        if (!done) chatUnavailable();
    } else chatUnavailable();
    const text = deltas.join('').trim() || finals.join('').trim();
    if (!text) chatUnavailable();
    return { type: 'text', text, usage, limited };
}

function chatContent(prompt, buffers, mimeTypes, fallbackMime) {
    if (!buffers.length) return prompt;
    const content = [];
    for (let i = 0; i < buffers.length; i++) {
        const mime = (mimeTypes && mimeTypes[i]) || fallbackMime || 'image/jpeg';
        const name = mediaName(buffers[i], mime, 'image');
        const type = mediaType(name) || 'image/jpeg';
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
            const error = new Error('Эта модель принимает фото JPEG, PNG или WebP. Кредиты не списаны.');
            error.code = 'user';
            throw error;
        }
        content.push({ type: 'image_url', image_url: { url: 'data:' + type + ';base64,' + buffers[i].toString('base64') } });
    }
    content.push({ type: 'text', text: prompt });
    return content;
}

async function runChat(context) {
    const spec = context.spec || {};
    const apiKey = process.env.BRATUKHA_API_KEY || process.env.BRATUKHA_TOKEN;
    if (!apiKey) throw new Error('BRATUKHA_API_KEY не задан в переменных окружения');
    const prompt = String(context.prompt || '').trim();
    if (!prompt) {
        const error = new Error('Напишите сообщение.');
        error.code = 'user';
        throw error;
    }
    const buffers = takeBuffers(context);
    if (buffers.length && spec.image === 'forbidden') {
        const error = new Error('Эта модель работает только по тексту, без фото');
        error.code = 'user';
        throw error;
    }
    const plan = context.plan;
    if (!plan || !Number.isSafeInteger(plan.maxOutputTokens) || plan.maxOutputTokens < 1 || plan.maxOutputTokens > 1800 || !Array.isArray(plan.turns)) {
        chatUnavailable();
    }
    const content = chatContent(prompt, buffers, context.mimeTypes, context.mimeType);
    const messages = [];
    for (const turn of plan.turns) {
        messages.push({ role: 'user', content: turn.question });
        messages.push({ role: 'assistant', content: turn.answer });
    }
    messages.push({ role: 'user', content });
    const payload = {
        model: spec.key || context.modelKey,
        stream: true,
        stream_options: { include_usage: true },
        messages,
        max_tokens: plan.maxOutputTokens
    };
    try {
        const response = await axios.post(`${BRATUKHA_API_URL}/chat/completions`, payload, {
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            timeout: 90000,
            maxRedirects: 0,
            responseType: 'text',
            maxContentLength: 2097152
        });
        if (response.status !== 200) chatUnavailable();
        return parseChat(response.data);
    } catch (err) {
        if (err && err.code === 'user') throw err;
        if (err.response) {
            const status = err.response.status;
            if (status === 401 || status === 403) {
                const error = new Error('Эта модель пока не подключена.');
                error.code = 'user';
                throw error;
            }
            throw new Error(safeApiMessage(err.response.data, status));
        }
        chatUnavailable();
    }
}

async function processRequest(context) {
    const { prompt, mimeType, modelKey, aspectRatio } = context;
    if (context.spec && context.spec.kind === 'text') {
        return runChat(context);
    }
    if (context.spec && context.spec.site) {
        const apiKey = process.env.BRATUKHA_API_KEY || process.env.BRATUKHA_TOKEN;
        if (!apiKey) throw new Error('BRATUKHA_API_KEY не задан в переменных окружения');
        return runSite({ ...context, apiKey });
    }
    const apiKey = process.env.BRATUKHA_API_KEY || process.env.BRATUKHA_TOKEN;
    if (!apiKey) {
        throw new Error('❌ BRATUKHA_API_KEY не задан в переменных окружения Railway');
    }

    let toolSlug = modelKey;
    if (!toolSlug) {
        throw new Error('❌ Не указан slug модели для Братухи');
    }

    const allBuffers = takeBuffers(context);

    if (MODELS_REQUIRING_IMAGE.includes(toolSlug) && allBuffers.length === 0) {
        throw new Error('⚠️ Для выбранной модели обязательно требуется прикрепить изображение.');
    }

    const voice = toolSlug === 'qwen3-tts' || toolSlug === 'qwen3-tts-flash';
    if (voice) assertVoiceText(prompt, toolSlug);
    let inputData = {};
    if (voice) {
        Object.assign(inputData, voiceInput(toolSlug, prompt, context.tune));
        inputData.prompt = inputData.text;
    } else if (prompt) {
        inputData.prompt = prompt;
        inputData.text = prompt;
    }

    // Передаем соотношение сторон во все возможные параметры + дублируем в промпт.
    // Для озвучки text читается целиком, поэтому к нему ничего не добавляется.
    if (!voice && !context.exactPrompt && aspectRatio && aspectRatio !== 'auto') {
        inputData.aspect_ratio = aspectRatio;
        inputData.ratio = aspectRatio;
        inputData.ar = aspectRatio;
        inputData.image_size = aspectRatio;
        inputData.size = aspectRatio;

        // Жесткая вставка в промпт, чтобы модель точно сменила формат, если бэкенд не мапит поле
        if (inputData.prompt && !inputData.prompt.includes(aspectRatio)) {
            inputData.prompt = `${inputData.prompt}, aspect ratio ${aspectRatio}`;
        }
        if (inputData.text && !inputData.text.includes(aspectRatio)) {
            inputData.text = `${inputData.text}, aspect ratio ${aspectRatio}`;
        }
    }

    if (allBuffers.length > 0) {
        const uploadedUrls = [];
        for (let i = 0; i < allBuffers.length; i++) {
            const name = mediaName(allBuffers[i], mimeType || 'image/jpeg', 'image');
            const url = await uploadBuffer(
                apiKey,
                allBuffers[i],
                mediaType(name) || mimeType || 'image/jpeg',
                allBuffers.length > 1 ? (i+1)+'-'+name : name
            );
            uploadedUrls.push(url);
        }

        if (toolSlug === 'seedance-1-5-pro' && uploadedUrls.length === 2) {
            inputData = {prompt, input_urls:uploadedUrls, resolution:'720p', duration:'4', generate_audio:false,
                aspect_ratio:aspectRatio && aspectRatio !== 'auto' ? aspectRatio : '16:9'};
        } else if (uploadedUrls.length > 0) {
            inputData.image = uploadedUrls[0];
            inputData.image_url = uploadedUrls[0];
            inputData.images = uploadedUrls;
            inputData.image_urls = uploadedUrls;
            inputData.file_url = uploadedUrls[0];
            inputData.files = uploadedUrls;
        }
    }

    const payload = {
        tool: toolSlug,
        input: inputData
    };

    console.log(`🚀 [Bratukha Operations] Создание операции: ${toolSlug} ${!voice && aspectRatio ? `(формат: ${aspectRatio})` : ''}`);

    let createRes;
    try {
        createRes = await axios.post(`${BRATUKHA_API_URL}/operations`, payload, {
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            },
            timeout: 30_000,
            maxRedirects: 0
        });
    } catch (err) {
        if (err.response) {
            const errData = err.response.data;
            console.error(`🚨 [Bratukha API Error] Status: ${err.response.status}`, providerFact(errData));
            throw new Error(safeApiMessage(errData, err.response.status));
        }
        throw err;
    }

    const operationId = createRes.data?.id || createRes.data?.operation_id;
    if (!operationId) {
        throw new Error('❌ Не удалось получить ID операции от Братухи');
    }

    const maxAttempts = 120;
    const intervalMs = 3000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await new Promise(resolve => setTimeout(resolve, intervalMs));

        let statusRes;
        try {
            statusRes = await axios.get(`${BRATUKHA_API_URL}/operations/${operationId}`, {
                headers: {
                    'Authorization': `Bearer ${apiKey}`
                },
                timeout: 15_000,
            });
        } catch (pollErr) {
            if (pollErr.response?.status === 429 || pollErr.response?.status === 503) {
                const retryAfter = pollErr.response.headers['retry-after'] || 2;
                await new Promise(r => setTimeout(r, retryAfter * 1000));
                continue;
            }
            if (attempt === maxAttempts - 1) throw pollErr;
            continue;
        }

        const opData = statusRes.data;

        if (opData.status === 'completed') {
            const result = opData.result || opData;
            const resType = result?.type || '';
            const urls = result?.urls || result?.files || result?.images || result?.videos || [];
            const primaryUrl = urls[0] || result?.image_url || result?.video_url || result?.audio_url || result?.url;

            const isVideo = resType === 'video' || primaryUrl?.match(/\.(mp4|webm|mov)(\?.*)?$/i);
            const isAudio = resType === 'audio' || primaryUrl?.match(/\.(mp3|wav|ogg|m4a)(\?.*)?$/i);
            const isImage = resType === 'image' || primaryUrl?.match(/\.(png|jpg|jpeg|webp|gif)(\?.*)?$/i) || (!isVideo && !isAudio && primaryUrl);

            if (primaryUrl && isVideo) {
                const mediaRes = await axios.get(primaryUrl, { responseType: 'arraybuffer' });
                return { type: 'video', buffer: Buffer.from(mediaRes.data), text: result?.caption || '' };
            } else if (primaryUrl && isAudio) {
                const mediaRes = await axios.get(primaryUrl, { responseType: 'arraybuffer' });
                return { type: 'audio', buffer: Buffer.from(mediaRes.data), text: result?.caption || '' };
            } else if (primaryUrl && isImage) {
                const mediaRes = await axios.get(primaryUrl, { responseType: 'arraybuffer' });
                return { type: 'image', buffer: Buffer.from(mediaRes.data), text: result?.caption || '' };
            } else {
                return { type: 'text', text: typeof result === 'object' ? (result.caption || JSON.stringify(result)) : String(result) };
            }
        } else if (opData.status === 'failed') {
            throw new Error(opData.error_message || opData.error?.message || 'Выполнение завершилось ошибкой на стороне нейросети');
        }
    }

    throw new Error('⏱️ Превышено время ожидания ответа от нейросети');
}

class BratukhaPlugin {
    constructor(config = {}) {
        this.config = config;
    }

    async handleMessage(context) {
        return await processRequest(context);
    }
}

module.exports = BratukhaPlugin;
module.exports.BratukhaPlugin = BratukhaPlugin;
module.exports.processRequest = processRequest;
module.exports.operationOutcome = operationOutcome;
module.exports.isMedia = isMedia;
module.exports.collectSiteFiles = collectSiteFiles;
module.exports.BRATUKHA_MODELS = BRATUKHA_MODELS;
module.exports.parseChat = parseChat;
