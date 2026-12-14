'use strict';

// https://bratuha.ru/tools/nano-banana-3/api
// Keep provider rubles separate from the retail credit price. The same row sets max_price.
const key = 'nano-banana-3';
const markup = 3;
const maxPhotos = 14;
const aspects = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '5:4', '4:5'];
const rates = {
    cheap:  { '1K': 4, '2K': 4, '4K': 4 },
    normal: { '1K': 4, '2K': 5, '4K': 8, '8K': 20 }
};
const options = Object.entries(rates).flatMap(([mode, sizes]) =>
    Object.entries(sizes).map(([size, rubles]) => ({
        id: mode + '_' + size.toLowerCase(),
        name: (mode === 'cheap' ? 'Эконом ' : 'Обычный ') + size,
        mode, size, rubles, cost: rubles * markup
    }))
);
const spec = {
    key, name: 'Nano Banana 3', short: 'Nano Banana 3',
    desc: 'Создание и правка картинок до 8K. В режиме «Эконом» доступны 1K, 2K и 4K.',
    group: 'image', kind: 'image', provider: 'bratukha', site: true, image: 'optional', vkDefault: false,
    ratio: true, aspects, cost: options[0].cost, quality: options[0].id,
    qualities: options.map(({ id, name, cost }) => ({ id, name, cost }))
};

function reject(message) {
    const error = new Error(message);
    error.code = 'user';
    throw error;
}

function option(id) {
    const found = options.find(item => item.id === (id == null || id === '' ? spec.quality : id));
    if (!found) reject('Выберите доступный режим и разрешение заново.');
    return found;
}

function backgrounds(id) {
    const {mode, size} = option(id);
    if (mode === 'cheap') return [];
    return size === '8K' ? ['auto', 'opaque'] : ['auto', 'opaque', 'transparent'];
}

function settings(quality, tune) {
    const allowed = backgrounds(quality);
    const background = tune?.background;
    if (tune != null && (typeof tune !== 'object' || Array.isArray(tune) ||
        Object.keys(tune).some(field => field !== 'background'))) {
        reject('Проверьте настройки изображения.');
    }
    if (background != null && !allowed.includes(background)) {
        reject('Для этого режима или разрешения выбранный фон недоступен.');
    }
    return allowed.length ? {background: background ?? 'auto'} : {};
}

function validate({prompt, quality, aspect, tune, count = 0}) {
    const text = typeof prompt === 'string' ? prompt.trim() : '';
    const length = Array.from(text).length;
    if (length < 3 || length > 20000) reject('Введите описание длиной от 3 до 20 000 символов.');
    if (count > maxPhotos) reject('Можно приложить не больше 14 фото.');
    const ratio = aspect == null || aspect === '' ? 'auto' : aspect;
    if (!aspects.includes(ratio)) reject('Выберите формат изображения из списка.');
    const row = option(quality);
    return {mode:row.mode, prompt:text, aspect_ratio:ratio, image_size:row.size, ...settings(quality, tune)};
}

function build({prompt, quality, aspect, tune, imageUrls = []}) {
    const input = validate({prompt, quality, aspect, tune, count:imageUrls.length});
    for (const raw of imageUrls) {
        let url;
        try { url = new URL(raw); } catch (_) {}
        if (!url || !['http:', 'https:'].includes(url.protocol) || !/\.(jpe?g|png|webp)$/i.test(url.pathname)) {
            reject('Не получилось загрузить фото. Пришлите его в другом формате.');
        }
    }
    if (imageUrls.length) input.image_urls = imageUrls;
    return {tool:key, input, max_price:option(quality).rubles};
}

module.exports = {key, spec, maxPhotos, option, backgrounds, settings, validate, build};
