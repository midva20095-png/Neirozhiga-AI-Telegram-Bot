'use strict';

const { randomBytes } = require('node:crypto');
const { Markup } = require('telegraf');
const catalog = require('./catalog');
const banana = require('./nano-banana-3');

const names = { auto:'Авто', opaque:'Сплошной', transparent:'Прозрачный PNG' };

// Each screen has a different nonce. Consume it synchronously, before answering Telegram.
function render(model, job) {
    const token = randomBytes(9).toString('hex');
    const rows = [];
    const values = [];
    const button = (label, value) => {
        values.push(value);
        return Markup.button.callback(label, 'nb3:' + token + ':' + value);
    };
    const choice = model.qualities.find(q => q.id === job.quality);
    const amount = choice ? catalog.quote(model, {quality:choice.id}) : null;
    const lines = [model.name + (choice ? ' · ' + choice.name + ' · ' + amount + ' кр.' : '')];
    let step;
    if (!choice) {
        step = 'quality';
        lines.push('Выберите режим и разрешение. В обычном режиме можно настроить фон.');
        for (const q of model.qualities) {
            rows.push([button(q.name + ' · ' + catalog.quote(model,{quality:q.id}) + ' кр.', q.id)]);
        }
    } else if (!job.aspect) {
        step = 'aspect';
        lines.push('Выберите формат. «Авто» сохранит пропорции первого фото. Без фото получится квадрат.');
        const formats = model.aspects.map(a => button(a === 'auto' ? 'Авто' : a, a));
        while (formats.length) rows.push(formats.splice(0, 3));
    } else if (banana.backgrounds(choice.id).length && !job.background) {
        step = 'background';
        lines.push('Выберите фон.' + (banana.option(choice.id).size === '8K' ? ' Прозрачный фон доступен до 4K.' : ''));
        for (const id of banana.backgrounds(choice.id)) rows.push([button(names[id], id)]);
    } else {
        step = 'confirm';
        lines.push('Формат · ' + (job.aspect === 'auto' ? 'Авто' : job.aspect));
        if (job.background) lines.push('Фон · ' + names[job.background]);
        if (job.fileBuffers.length) lines.push('Прикреплено фото · ' + job.fileBuffers.length);
        lines.push('', job.prompt.length > 240 ? job.prompt.slice(0, 237) + '…' : job.prompt);
        rows.push([button('Создать · ' + amount + ' кр.', 'run')]);
    }
    const footer = [];
    if (step !== 'quality') footer.push(button('‹ Назад', 'back'));
    footer.push(button('✖ Отмена', 'cancel'));
    rows.push(footer);
    job.picker = {token, step, amount, values};
    return {text: lines.join('\n'), keyboard: Markup.inlineKeyboard(rows)};
}

function choose(job, token, value) {
    const state = job?.picker;
    if (!state || job.modelKey !== banana.key || state.token !== token || !state.values.includes(value)) return 'stale';
    delete job.picker;
    if (value === 'cancel') return 'cancel';
    if (state.step === 'confirm' && value === 'run') {
        job.confirmedPrice = state.amount;
        return 'run';
    }
    if (value === 'back') {
        if (job.background) job.background = null;
        else if (job.aspect) job.aspect = null;
        else job.quality = null;
    } else {
        job[state.step] = value;
    }
    return 'show';
}

module.exports = { render, choose };
