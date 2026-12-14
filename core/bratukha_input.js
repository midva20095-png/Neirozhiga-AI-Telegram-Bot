// Сборка запроса в Братуху. Поля те же, что на сайте, чтобы модели и режимы совпадали.

const banana3 = require('./nano-banana-3');
const TEXT_WORDS = /надпис|текст|написа|подпис|титр|слоган|логотип/i;
const VOICE_WORDS = /говор|скаж|произн|озвуч|голос|поёт|поет|песн|диалог|реплик|кричит|шепч/i;
const QUOTE_RE = /[«"“„']([^«»"“”„']{1,120})[»"”']/g;
const ORIENT = {
    '16:9': 'Горизонтальное видео 16:9.',
    '9:16': 'Вертикальное видео 9:16.',
    '1:1': 'Квадратное видео 1:1.'
};

function quotes(prompt) {
    const out = [];
    const re = new RegExp(QUOTE_RE.source, 'g');
    let m;
    while ((m = re.exec(prompt || ''))) {
        if (m[1] && m[1].trim()) out.push(m[1].trim());
    }
    return out;
}

function textRule(prompt) {
    const quoted = quotes(prompt);
    if ((quoted.length && TEXT_WORDS.test(prompt || '')) || (quoted.length && !VOICE_WORDS.test(prompt || ''))) {
        return 'На экране крупная чёткая надпись ровно такая: ' + quoted.slice(0, 3).map(q => `«${q}»`).join('; ') + '. Других надписей нет.';
    }
    if (TEXT_WORDS.test(prompt || '')) return 'Надпись на экране сделай так, как описано выше, крупно и чётко. Других надписей и субтитров нет.';
    return 'Без надписей, букв, субтитров, логотипов и водяных знаков на экране.';
}

function soundRule(prompt) {
    if (VOICE_WORDS.test(prompt || '')) return 'Звук: речь и голоса только те, что описаны выше, плюс естественные звуки сцены.';
    return 'Звук: только атмосферная музыка и естественные звуки сцены, без речи и без закадрового голоса.';
}

function videoPrompt(prompt, hasImage, aspect) {
    let p = String(prompt || '').trim().replace(/\.+$/, '');
    if (hasImage) p = p.replace(/^\s*оживи(те)?\s+(эту\s+|мою\s+)?(картинку|изображение|фото|фотографию|фотку)\s*(,|и\s+)?\s*/i, '').trim();
    const parts = [];
    if (hasImage) {
        parts.push(p ? `Оживи изображение: ${p}.` : 'Оживи изображение.');
        parts.push('Сохрани тех же людей, их лица, предметы, композицию, цвета и стиль исходной картинки.');
        parts.push('Плавное естественное движение, кинематографичная камера.');
    } else {
        parts.push(p ? `${p}.` : '');
        parts.push('Плавное кинематографичное видео, детальная картинка.');
    }
    parts.push(ORIENT[aspect] || '', textRule(p), soundRule(p));
    return parts.filter(Boolean).join(' ');
}

function imagePrompt(prompt, imageCount) {
    let text = String(prompt || '').trim().replace(/\.+$/, '') + '.';
    const quoted = quotes(prompt);
    if (quoted.length) text += ' Текст на изображении — дословно, без ошибок: ' + quoted.slice(0, 3).map(q => `«${q}»`).join('; ') + '.';
    else if (!TEXT_WORDS.test(prompt || '')) text += ' Без лишних надписей и водяных знаков.';
    const count = Number(imageCount) || 0;
    if (count > 1) text = 'Используй все приложенные изображения, ни одно не пропускай: ' + text + ' Сохрани лица и узнаваемые детали с каждого исходного фото.';
    else if (count === 1) text = 'Используй приложенное изображение: ' + text + ' Сохрани лица и узнаваемые детали с исходного фото.';
    return text;
}

function mediaName(buf, mime, role) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.alloc(0);
    const type = String(mime || '').toLowerCase();
    if (role === 'audio') {
        if (b.slice(0, 4).toString('ascii') === 'OggS' || type.includes('ogg') || type.includes('opus')) return 'voice.ogg';
        if (b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WAVE') return 'voice.wav';
        if (b.slice(0, 4).toString('ascii') === 'fLaC' || type.includes('flac')) return 'voice.flac';
        if ((b.length > 8 && b.slice(4, 8).toString('ascii') === 'ftyp') || type.includes('mp4') || type.includes('m4a') || type.includes('aac')) return 'voice.m4a';
        if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'voice.mp3';
        if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'voice.mp3';
        if (type.includes('mpeg') || type.includes('mp3')) return 'voice.mp3';
        return '';
    }
    if (b[0] === 0x89 && b[1] === 0x50) return 'photo.png';
    if (b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') return 'photo.webp';
    if (b[0] === 0xff && b[1] === 0xd8) return 'photo.jpg';
    if (type.includes('png')) return 'photo.png';
    if (type.includes('webp')) return 'photo.webp';
    return 'photo.jpg';
}

function mediaType(name) {
    const file = String(name || '').toLowerCase();
    if (file.endsWith('.png')) return 'image/png';
    if (file.endsWith('.webp')) return 'image/webp';
    if (file.endsWith('.jpg') || file.endsWith('.jpeg')) return 'image/jpeg';
    if (file.endsWith('.mp3')) return 'audio/mpeg';
    if (file.endsWith('.ogg') || file.endsWith('.opus')) return 'audio/ogg';
    if (file.endsWith('.wav')) return 'audio/wav';
    if (file.endsWith('.m4a') || file.endsWith('.aac')) return 'audio/mp4';
    if (file.endsWith('.flac')) return 'audio/flac';
    return '';
}

function buildSiteInput(spec, opts) {
    const o = opts || {};
    const tool = spec.tool || spec.key;
    const urls = o.imageUrls?.length ? o.imageUrls : (o.imageUrl ? [o.imageUrl] : []);
    const imageUrl = urls[0] || null;
    const aspect = o.aspect && o.aspect !== 'auto' ? o.aspect : '';
    const duration = o.duration || (spec.durations && spec.durations[0]) || null;
    const quality = o.quality || spec.quality || null;
    const kind = spec.kind;

    if (kind === 'audio' && tool === 'suno') {
        const mode = sunoMode(o.quality);
        const text = assertSunoText(o.prompt, mode);
        return sunoBody(tool, mode, text, o.tune);
    }

    if (spec.audio) {
        if (!imageUrl || !o.audioUrl) {
            const error = new Error(imageUrl ? 'Нужно голосовое сообщение.' : 'Нужно фото человека.');
            error.code = 'user';
            throw error;
        }
        const resolution = String(quality || '').toLowerCase() === '720p' ? '720p' : '480p';
        const input = { image: imageUrl, audio: o.audioUrl, resolution };
        const prompt = String(o.prompt || '').trim();
        if (prompt) input.prompt = prompt.slice(0, 2000);
        return { tool, input };
    }

    if (kind === 'image') {
        if (tool === banana3.key) return banana3.build({...o, quality, imageUrls: urls});
        const text = o.exact ? String(o.prompt || '').trim() : imagePrompt(o.prompt, urls.length);
        let input;
        if (tool === 'nano-banana') input = { mode: quality || 'normal', prompt: text.slice(0, 20000), image_size: aspect || 'auto' };
        else if (tool === 'seedream-4-5') input = { prompt: text.slice(0, 3000), size: aspect || 'auto', resolution: quality || '2K', n: 1 };
        else if (tool === 'wan-2-7-image') {
            input = { prompt: text.slice(0, 5000), tier: quality || 'standard', aspect_ratio: aspect || 'auto' };
            if (urls.length) input.input_urls = urls;
        } else if (tool === 'grok-image') {
            input = { prompt: text.slice(0, 5000) };
            if (!urls.length && aspect) input.aspect_ratio = aspect;
        } else {
            input = {
                prompt: text.slice(0, 20000),
                quality: quality || spec.quality || 'medium',
                size: aspect || 'auto',
                resolution: spec.resolution || '1k',
                mode: o.mode || 'normal'
            };
        }
        if (urls.length && tool !== 'wan-2-7-image') input.image_urls = urls;
        return { tool, input };
    }

    const full = videoPrompt(o.prompt, !!imageUrl, aspect || '16:9');
    const asp = aspect || '16:9';
    if (urls.length === 2 && tool === 'seedance-1-0') {
        return {tool, input:{seedance_generation_type:'image', model:'bytedance/v1-lite-image-to-video',
            prompt:full, image_url:imageUrl, end_image_url:urls[1], resolution:'720p', duration:'5', camera_fixed:false}};
    }
    if (urls.length === 2 && tool === 'pruna-ai-p-video-2-pro') {
        return {tool, input:{generation_type:'image', prompt:full, image:imageUrl, use_last_image:true,
            last_image:urls[1], duration:Number(duration || 5), resolution:'768p', mode:'cost'}};
    }
    if (tool === 'wan-3-0' || tool === 'wan-3-0-video-prime') {
        const prime = tool === 'wan-3-0-video-prime';
        const tkey = prime ? 'wan_3_0_prime_generation_type' : 'wan_3_0_generation_type';
        const input = { resolution: spec.resolution, duration: Number(duration || 5), audio: true };
        input[prime ? 'aspect_ratio' : 'size'] = imageUrl ? 'adaptive' : asp;
        if (imageUrl) Object.assign(input, { [tkey]: 'first_frame', frame_prompt: full.slice(0, 20000), first_frame_url: imageUrl });
        else Object.assign(input, { [tkey]: 'text', text_prompt: full.slice(0, 20000) });
        if (prime && urls.length === 2) Object.assign(input, {[tkey]:'frames',last_frame_url:urls[1]});
        return { tool, input };
    }
    if (tool === 'seedance-2-5') {
        const input = {
            seedance_2_5_generation_type: imageUrl ? 'image' : 'text',
            prompt: full.slice(0, 20000),
            size: imageUrl ? 'adaptive' : asp,
            resolution: spec.resolution,
            duration: Number(duration || 4),
            generate_audio: true,
            watermark: false,
            draft_mode: 'off',
            output_format: 'mp4'
        };
        if (imageUrl) input.image_urls = [imageUrl];
        return { tool, input };
    }
    if (tool === 'kling-2-1') {
        let km = spec.kmodel;
        if (km === 'master') km = imageUrl ? 'kling/v2-1-master-image-to-video' : 'kling/v2-1-master-text-to-video';
        const input = {
            mode: imageUrl ? 'image' : 'text',
            model: km,
            prompt: full.slice(0, 5000),
            duration: String(duration || 5),
            cfg_scale: 0.5,
            negative_prompt: 'blur, low quality, artifacts, text, watermark'
        };
        if (imageUrl) input.image_url = imageUrl;
        else input.aspect_ratio = asp;
        if (km === 'kling/v2-1-pro' && urls.length === 2) input.tail_image_url = urls[1];
        return { tool, input };
    }
    if (tool === 'veo-3-1') {
        const input = {
            generation_type: imageUrl ? 'image' : 'text',
            model: spec.vmodel,
            prompt: full.slice(0, 4000),
            aspect_ratio: asp === '9:16' ? '9:16' : '16:9',
            resolution: '1080p'
        };
        if (imageUrl) input.image_urls = imageUrl;
        return { tool, input };
    }
    if (tool === 'gemini-omni') {
        const input = {
            generation_type: 'video',
            prompt: full.slice(0, 4000),
            duration: String(duration || 4),
            aspect_ratio: asp === '9:16' ? '9:16' : '16:9',
            resolution: '1080p'
        };
        if (imageUrl) input.image_urls = [imageUrl];
        return { tool, input };
    }
    if (tool === 'pika') {
        const input = {
            pika_generation_type: imageUrl ? 'image_to_video' : 'text_to_video',
            prompt: full.slice(0, 4000),
            resolution: spec.resolution,
            duration_seconds_mode: String(duration || 5)
        };
        if (urls.length > 1) Object.assign(input, {pika_generation_type:'scenes', scenes_image_urls:urls,
            ingredients_mode:'precise', aspect_ratio:asp});
        else if (imageUrl) input.image_url = imageUrl;
        else input.aspect_ratio = asp;
        return { tool, input };
    }
    if (tool === 'grok-video') {
        const input = {
            model: imageUrl ? 'grok-imagine/image-to-video' : 'grok-imagine/text-to-video',
            prompt: full.slice(0, 5000),
            duration: Number(duration || 6),
            resolution: spec.resolution || '480p'
        };
        if (imageUrl) input.image_urls = urls;
        else input.aspect_ratio = aspect || '16:9';
        return { tool, input };
    }
    if (spec.key === 'sora-2' || tool === 'sora-2') {
        const input = {
            sora_ws_generation_type: imageUrl ? 'image' : 'text',
            sora_ws_model_tier: 'standard',
            prompt: full.slice(0, 5000),
            duration: String(duration || 4)
        };
        if (imageUrl) input.image = imageUrl;
        else input.size_std = aspect === '9:16' ? '720*1280' : '1280*720';
        return { tool: 'sora-2', input };
    }

    const input = { prompt: full, text: full };
    if (aspect) Object.assign(input, { aspect_ratio: aspect, ratio: aspect, ar: aspect, size: aspect });
    if (duration) Object.assign(input, { duration, seconds: duration });
    if (imageUrl) Object.assign(input, { image: imageUrl, image_url: imageUrl, images: [imageUrl], file_url: imageUrl, files: [imageUrl] });
    return { tool: spec.key, input };
}

function siteModes(spec, quality) {
    if (spec && spec.cheapFirst && quality !== 'low') return ['cheap', 'normal'];
    if (spec && spec.cheapFirst) return ['normal'];
    return [null];
}

function pushUrl(found, value) {
    const url = String(value || '').trim();
    if (!/^https?:\/\//i.test(url) || found.includes(url)) return;
    found.push(url);
}

const SKIP_RESULT_KEYS = new Set([
    'prompt', 'error', 'error_message', 'input',
    'preview', 'thumbnail', 'thumb', 'sample', 'cover', 'avatar', 'icon', 'poster'
]);

function listedUrls(value) {
    const found = [];
    const items = Array.isArray(value) ? value : [value];
    items.forEach(item => {
        if (typeof item === 'string') pushUrl(found, item);
        else if (item && typeof item === 'object') pushUrl(found, item.url || item.src || item.href);
    });
    return found;
}

function walkResult(node, found, depth) {
    if (!node || depth > 6) return;
    if (typeof node === 'string') {
        pushUrl(found, node);
        return;
    }
    if (Array.isArray(node)) {
        node.forEach(item => walkResult(item, found, depth + 1));
        return;
    }
    if (typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
        if (SKIP_RESULT_KEYS.has(key)) continue;
        if (typeof value === 'string') pushUrl(found, value);
        else walkResult(value, found, depth + 1);
    }
}

function collectResultUrls(opData, kind) {
    const found = [];
    const root = opData && Object.prototype.hasOwnProperty.call(opData, 'result') ? opData.result : opData;
    if (root && typeof root === 'object' && !Array.isArray(root)) {
        ['urls', 'videos', 'files', 'images'].forEach(key => {
            if (root[key] != null) listedUrls(root[key]).forEach(url => pushUrl(found, url));
        });
        ['video_url', 'url', 'audio_url', 'image_url'].forEach(key => {
            if (typeof root[key] === 'string') pushUrl(found, root[key]);
        });
    }
    if (!found.length) walkResult(root, found, 0);
    if (kind === 'video' || kind === 'audio') {
        const media = found.filter(url => /\.(mp4|webm|mov|m4v|mp3|wav|ogg|m4a)(\?|#|$)/i.test(url));
        if (media.length) return media;
        return found.filter(url => !/\.(png|jpe?g|webp|gif)(\?|#|$)/i.test(url));
    }
    const images = found.filter(url => /\.(png|jpe?g|webp|gif)(\?|#|$)/i.test(url));
    return images.length ? images : found;
}

function sunoTextLength(text) {
    let count = 0;
    for (const _ch of String(text || '')) count += 1;
    return count;
}

function voiceTextLimit(key) {
    return key === 'qwen3-tts-flash' ? 2000 : 5000;
}

function assertVoiceText(prompt, key) {
    const raw = String(prompt || '');
    const limit = voiceTextLimit(key);
    if (sunoTextLength(raw.trim()) < 1) {
        const error = new Error('Нужен текст для озвучки.');
        error.code = 'user';
        throw error;
    }
    const length = sunoTextLength(raw);
    if (length > limit) {
        const error = new Error('Текст длиннее лимита: ' + length + ' символов, можно ' + limit + '.');
        error.code = 'user';
        throw error;
    }
    return raw;
}

function sunoMode(quality) {
    if (quality === 'song' || quality === 'instrumental' || quality === 'sounds') return quality;
    return 'song';
}

function sunoTextLimit(quality) {
    return sunoMode(quality) === 'sounds' ? 500 : 3000;
}

function assertSunoText(prompt, quality) {
    const limit = sunoTextLimit(quality);
    const raw = String(prompt || '');
    const length = sunoTextLength(raw);
    if (length > limit) {
        const error = new Error('Текст длиннее лимита: ' + length + ' символов, можно ' + limit + '.');
        error.code = 'user';
        throw error;
    }
    const meaningful = sunoTextLength(raw.trim());
    if (meaningful < 3) {
        const error = new Error('Текст короче лимита: ' + meaningful + ' символов, нужно 3.');
        error.code = 'user';
        throw error;
    }
    return raw;
}

const SUNO_MODELS = ['V6', 'V6_MINI', 'V6_WILD'];
const SUNO_KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B', 'Cm', 'C#m', 'Dm', 'D#m', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'A#m', 'Bm'];
const QWEN_VOICES = ['Vivian', 'Serena', 'Ono_Anna', 'Sohee', 'Uncle_Fu', 'Dylan', 'Eric', 'Ryan', 'Aiden'];
const QWEN_LANGS = ['Russian', 'auto', 'English', 'Chinese', 'German', 'French', 'Spanish', 'Italian', 'Portuguese', 'Japanese', 'Korean'];
const FLASH_VOICES = ['Cherry', 'Ethan', 'Nofish', 'Jennifer', 'Ryan', 'Katerina', 'Elias', 'Jada', 'Dylan', 'Sunny', 'li', 'Marcus', 'Roy', 'Peter', 'Rocky', 'Kiki', 'Eric'];
const FLASH_LANGS = ['Russian', 'Auto', 'English', 'Chinese', 'German', 'French', 'Spanish', 'Italian', 'Portuguese', 'Japanese', 'Korean', 'Thai'];
const TUNE_NAMES = ['lyrics', 'style', 'title', 'duration', 'model', 'vocal', 'styleWeight', 'weirdness', 'audioWeight', 'tempo', 'key', 'loop', 'voice', 'language', 'styleNote', 'voiceDescription'];

function userTuneError(text) {
    const error = new Error(text);
    error.code = 'user';
    throw error;
}

function readTune(raw) {
    if (raw && (raw.clone || raw.audio || raw.reference || raw.voice_consent)) userTuneError('Клонирование голоса не включено.');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    TUNE_NAMES.forEach(name => {
        if (raw[name] == null) return;
        const text = String(raw[name]).trim();
        if (text) out[name] = text;
    });
    return out;
}

function unitRange(value, label) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 1) userTuneError(label + ' задаётся от 0 до 1.');
    return Math.round(n * 100) / 100;
}

function assertSunoTune(quality, tune, prompt) {
    const mode = sunoMode(quality);
    const t = readTune(tune);
    if (mode === 'sounds') {
        if (t.lyrics || t.style || t.title || t.vocal || t.styleWeight || t.weirdness || t.audioWeight || t.voiceDescription) {
            userTuneError('Для звуков доступны темп, тональность и зацикливание.');
        }
        if (t.model && !SUNO_MODELS.includes(t.model)) userTuneError('Такой версии Suno нет.');
        if (t.tempo && (!/^\d+$/.test(t.tempo) || Number(t.tempo) < 1 || Number(t.tempo) > 300)) userTuneError('Темп задаётся от 1 до 300.');
        if (t.key && !SUNO_KEYS.includes(t.key)) userTuneError('Такой тональности нет.');
        if (t.loop && t.loop !== 'true' && t.loop !== 'false') userTuneError('Зацикливание указывается как да или нет.');
        return t;
    }
    const advanced = !!(t.lyrics || t.style || t.title || t.duration || t.model || t.vocal || t.styleWeight || t.weirdness || t.audioWeight);
    if (!advanced) return t;
    if (t.model && !SUNO_MODELS.includes(t.model)) userTuneError('Такой версии Suno нет.');
    if (sunoTextLength(t.style || '') < 2 || sunoTextLength(t.style || '') > 1000) userTuneError('В расширенном режиме нужен стиль от 2 до 1000 символов.');
    if (sunoTextLength(t.title || '') < 1 || sunoTextLength(t.title || '') > 80) userTuneError('В расширенном режиме нужно название от 1 до 80 символов.');
    if (!/^\d+$/.test(String(t.duration || '')) || Number(t.duration) < 10 || Number(t.duration) > 360) userTuneError('Длина в расширенном режиме — от 10 до 360 секунд.');
    if (mode === 'instrumental' && (t.lyrics || t.vocal)) userTuneError('У инструментала нет текста и выбора голоса.');
    const lyrics = t.lyrics || (mode === 'song' ? String(prompt || '').trim() : '');
    if (mode === 'song' && (sunoTextLength(lyrics) < 3 || sunoTextLength(lyrics) > 5000)) userTuneError('В расширенном режиме нужен текст песни от 3 до 5000 символов.');
    if (t.vocal && t.vocal !== 'm' && t.vocal !== 'f') userTuneError('Голос указывается как мужской или женский.');
    if (t.styleWeight) unitRange(t.styleWeight, 'Вес стиля');
    if (t.weirdness) unitRange(t.weirdness, 'Необычность');
    if (t.audioWeight) unitRange(t.audioWeight, 'Вес звука');
    t.lyrics = lyrics;
    return t;
}

function assertQwenTune(key, tune) {
    const t = readTune(tune);
    const flash = key === 'qwen3-tts-flash';
    if (flash && (t.styleNote || t.voiceDescription || t.lyrics)) userTuneError('У короткой озвучки есть только голос и язык.');
    const voices = flash ? FLASH_VOICES : QWEN_VOICES;
    const langs = flash ? FLASH_LANGS : QWEN_LANGS;
    if (t.voice && !voices.includes(t.voice)) userTuneError('Такого голоса нет.');
    if (t.language && !langs.includes(t.language)) userTuneError('Такого языка нет.');
    if (!flash && t.styleNote && t.voiceDescription) userTuneError('Стиль готового голоса и описание нового голоса не сочетаются.');
    if (t.styleNote && sunoTextLength(t.styleNote) > 500) userTuneError('Инструкция стиля длиннее 500 символов.');
    if (t.voiceDescription && (sunoTextLength(t.voiceDescription) < 1 || sunoTextLength(t.voiceDescription) > 1000)) userTuneError('Описание голоса — до 1000 символов.');
    if (t.voiceDescription && t.voice) userTuneError('Готовый голос и описание нового голоса не сочетаются.');
    return t;
}

function assertTune(modelKey, quality, tune, prompt) {
    if (modelKey === banana3.key) return banana3.settings(quality, tune);
    if (modelKey === 'suno') return assertSunoTune(quality, tune, prompt);
    if (modelKey === 'qwen3-tts' || modelKey === 'qwen3-tts-flash') return assertQwenTune(modelKey, tune);
    if (Object.keys(readTune(tune)).length) userTuneError('У этой модели нет дополнительных параметров.');
    return {};
}

function sunoBody(tool, mode, text, tune) {
    const t = assertSunoTune(mode, tune, text);
    if (mode === 'sounds') {
        const input = { suno_generation_type: 'sounds', sounds_model: t.model || 'V6', sounds_prompt: text };
        if (t.tempo) input.sounds_tempo = Number(t.tempo);
        if (t.key) input.sounds_key = t.key;
        if (t.loop === 'true') input.sounds_loop = true;
        if (t.loop === 'false') input.sounds_loop = false;
        return { tool, input };
    }
    const advanced = !!(t.style || t.title || t.duration || t.model || t.vocal || t.styleWeight || t.weirdness || t.audioWeight || (t.lyrics && t.lyrics !== text));
    if (!advanced) {
        return {
            tool,
            input: {
                suno_generation_type: 'create_track',
                customMode: 'false',
                suno_model: 'V6',
                instrumental: mode === 'instrumental' ? 'true' : 'false',
                prompt_simple: text
            }
        };
    }
    const input = {
        suno_generation_type: 'create_track',
        customMode: 'true',
        suno_model: t.model || 'V6',
        instrumental: mode === 'instrumental' ? 'true' : 'false',
        style: t.style,
        title: t.title,
        duration: Number(t.duration)
    };
    if (mode !== 'instrumental') input.prompt_lyrics = t.lyrics;
    if (t.vocal || t.styleWeight || t.weirdness || t.audioWeight) {
        input.use_advanced = 'true';
        if (t.vocal) input.vocalGender = t.vocal;
        if (t.styleWeight) input.styleWeight = unitRange(t.styleWeight, 'Вес стиля');
        if (t.weirdness) input.weirdnessConstraint = unitRange(t.weirdness, 'Необычность');
        if (t.audioWeight) input.audioWeight = unitRange(t.audioWeight, 'Вес звука');
    }
    return { tool, input };
}

function voiceInput(key, text, tune) {
    const t = assertQwenTune(key, tune);
    if (key === 'qwen3-tts-flash') {
        const input = { text: text };
        if (t.voice) input.voice = t.voice;
        if (t.language) input.language_type = t.language;
        return input;
    }
    if (t.voiceDescription) {
        const input = { text: text, generation_type: 'design', voice_description: t.voiceDescription };
        if (t.language) input.language = t.language;
        return input;
    }
    if (!t.voice && !t.language && !t.styleNote) return { text: text };
    const input = { text: text, generation_type: 'preset' };
    if (t.voice) input.voice = t.voice;
    if (t.language) input.language = t.language;
    if (t.styleNote) input.style_instruction = t.styleNote;
    return input;
}

module.exports = { buildSiteInput, siteModes, videoPrompt, imagePrompt, mediaName, mediaType, collectResultUrls, sunoMode, sunoTextLength, sunoTextLimit, assertSunoText, voiceTextLimit, assertVoiceText, readTune, assertTune, voiceInput, SUNO_MODELS, QWEN_VOICES, FLASH_VOICES };
