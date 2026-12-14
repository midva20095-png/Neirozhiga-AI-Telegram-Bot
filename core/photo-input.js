'use strict';

const banana = require('./nano-banana-3');

// Limits of the current request builders. Never silently turn a set into one frame.
function limit(model) {
    if (model?.image === 'forbidden' || model?.image === 'no') return 0;
    if (model?.key === banana.key) return banana.maxPhotos;
    if (model?.tool === 'grok-image' || model?.key === 'grok-image') return 5;
    if (model?.kind === 'video') {
        // https://bratuha.ru/tools/<tool>/api — active mode, no implicit truncation.
        if (model.tool === 'grok-video') return 6;
        if (model.tool === 'pika') return 5;
        if (model.kmodel === 'kling/v2-1-pro' || model.tool === 'wan-3-0-video-prime' ||
            ['seedance-1-0','seedance-1-5-pro','pruna-ai-p-video-2-pro'].includes(model.key)) return 2;
        return 1;
    }
    if (model?.audio) return 1;
    return 6;
}

function problem(model, count) {
    const max = limit(model);
    if (count <= max) return '';
    if (!max) return 'Эта модель работает без фото. Выберите другую модель или отправьте только текст. Кредиты не списаны.';
    if (max === 1) return 'Этот режим принимает только одно фото. Получено ' + count + '. Пришлите один кадр. Кредиты не списаны.';
    return 'Получено фото: ' + count + '. Пришлите набор заново, не больше ' + max + ' фото. Кредиты не списаны.';
}

function missing(got, count) {
    return 'Загрузилось фото: ' + got + ' из ' + count + '. Пришлите весь набор ещё раз. Генерацию не запускал, кредиты не списаны.';
}

function label(photos, model) {
    if (!photos?.length) return '';
    let text = '\nПрикреплено фото · ' + photos.length;
    if (photos.length === 2 && model?.kind === 'video' && limit(model) === 2 && model.key !== 'seedance-1-5-pro') {
        text += '\nПервое фото — начальный кадр, второе — конечный.';
    }
    if (photos.length > 1 && model?.tool === 'pika') text += '\nСоберу одну сцену из этих фото.';
    return text;
}

// Keep the batch addressable while media are downloading. A later message (including
// a prompt) invalidates the previous timer even if its callback is already awaiting I/O.
function inbox() {
    const batches = new Map();
    function clear(key) {
        clearTimeout(batches.get(key)?.timer);
        batches.delete(key);
    }
    function add(key, load, delay, finish, failed) {
        const batch = batches.get(key) || {items:[]};
        clearTimeout(batch.timer);
        const item = Promise.resolve().then(load).catch(() => null);
        batch.items.push(item);
        batches.set(key, batch);
        const timer = batch.timer = setTimeout(async () => {
            const items = await Promise.all(batch.items);
            if (batches.get(key)?.timer !== timer) return;
            batches.delete(key);
            try {
                if (items.some(item => !item)) await failed();
                else await finish(items);
            } catch (_) {
                console.error('Не удалось завершить обработку вложений.');
            }
        }, delay);
    }
    return { add, clear, has:key => batches.has(key) };
}

module.exports = { limit, problem, missing, label, inbox };
