// Telegram chat only. The shared model catalogue and the VK / Mini App groups stay intact.
const { Markup } = require('telegraf');
const catalog = require('./catalog');
const banana3 = require('./nano-banana-3');
const { crumb } = require('./nav');

const { callback, webApp } = Markup.button;
const SECTIONS = {
    text: '💬 Текст',
    image: '🖼 Картинки',
    video: '🎬 Видео',
    music: '🎵 Музыка и голос',
    fix: '✨ Улучшить фото'
};
const BALANCE = '💳 Баланс';
const HELP = '❓ Помощь';
const CABINET = '📱 Кабинет';
const TASKS = Object.values(SECTIONS);
const PAGE_SIZE = 6;
const OLD_GROUPS = {
    text_pro: 'text', cheap: 'text', free: 'text',
    cheap_image: 'image', video_mid: 'video', video_top: 'video'
};
const menuButton = () => callback('🏠 Меню', 'nav_menu');

function mainKeyboard(url) {
    return Markup.keyboard([
        [SECTIONS.text, SECTIONS.image],
        [SECTIONS.video, SECTIONS.music],
        [SECTIONS.fix, BALANCE],
        [webApp(CABINET, url), HELP]
    ]).resize().persistent().placeholder('Напишите запрос или выберите раздел');
}

function sectionOf(model) {
    if (model.group === 'fix') return 'fix';
    if (model.kind === 'audio') return 'music';
    if (Object.hasOwn(SECTIONS, model.kind)) return model.kind;
    return Object.hasOwn(OLD_GROUPS, model.group) ? OLD_GROUPS[model.group] : model.group;
}

function homeKeyboard(url) {
    const button = key => callback(SECTIONS[key], 'models_' + key);
    return Markup.inlineKeyboard([
        [button('text'), button('image')],
        [button('video'), button('music')],
        [button('fix'), callback(BALANCE, 'nav_balance')],
        [webApp(CABINET, url), callback(HELP, 'nav_help')]
    ]);
}

function price(model) {
    const limit = model.provider === 'giga' && Number.isFinite(model.limit) ? ' · ' + model.limit + '/день' : '';
    return catalog.priceLabel(model) + limit;
}

function activeLine(model) {
    return model ? 'Текущая модель · ' + model.short + ' · ' + price(model) : 'Сейчас нет доступных моделей.';
}

function nextStep(model) {
    if (model.metered) return 'Напишите вопрос текстом. ' + (require('./bratukha-text').has(model.key) ? require('./bratukha-text').hint(model.key) : require('./neon').hint);
    if (model.key === banana3.key) return 'Опишите картинку или пришлите до 14 фото и напишите, что изменить. Затем выберите разрешение и подтвердите цену.';
    if (model.audio) return 'Отправьте фото, затем голосовое сообщение. Человек на фото произнесёт вашу запись.';
    if (model.image === 'required') return 'Пришлите фото и напишите в подписи, что с ним сделать.';
    if (model.kind === 'audio') return model.key === 'suno'
        ? 'Опишите песню, жанр и настроение или пришлите текст песни.'
        : 'Напишите текст, который нужно озвучить.';
    if (model.kind === 'text') return model.image === 'optional'
        ? 'Напишите вопрос в чат. Можно приложить фото с вопросом в подписи.'
        : 'Напишите вопрос в чат. Эта модель принимает только текст.';
    const action = model.kind === 'video' ? 'Опишите, что должно происходить в ролике.' : 'Опишите, какую картинку хотите получить.';
    return action + (model.image === 'optional' ? ' Можно приложить фото.' : ' Пришлите только текст.');
}

function welcome(balance, model) {
    return ['🏠 Главное меню', activeLine(model), 'Баланс · ' + balance + ' кр.',
        '', model && nextStep(model), 'Чтобы сменить модель, выберите раздел на клавиатуре.',
        'Пополнение и перенос — в «Балансе». Поддержка — в «Помощи».'
    ].filter(line => line != null).join('\n');
}

function modelButton(model, currentKey) {
    const selected = model.key === currentKey ? '✅ ' : model.key === banana3.key ? '🆕 ' : '';
    let hint = '';
    if (model.kind === 'text' && model.image === 'optional') hint = ' 📷';
    if (model.kind === 'video' && model.image === 'required') hint = ' 📷';
    if (model.kind === 'image' && model.image === 'forbidden') hint = ' · без фото';
    if (model.key === 'suno') hint = ' · песня';
    if (model.key === 'kie-deepseek') hint = ' · кратко';
    return callback(selected + model.short + hint + ' · ' + price(model), 'set_model_' + model.key);
}

function tips(section, models) {
    if (section === 'text') {
        const withPhoto = models.some(m => m.image === 'optional');
        const pro = models.find(m => m.key === 'pro');
        return [withPhoto && '📷 рядом с названием — можно приложить фото.', pro && (pro.short + ' подходит для анализа и кода.')].filter(Boolean).join('\n');
    }
    if (section === 'video') return '📷 рядом с названием — фото обязательно.';
    if (section === 'fix') return 'Выберите обработку, затем пришлите фото с подписью.';
    if (section === 'music') return 'Выберите, что сделать с текстом — спеть или прочитать вслух.';
    return 'Можно добавить фото для правки, кроме моделей с пометкой «без фото».';
}

function pageId(section, page, filter) {
    return 'models_' + section + ':' + page + ':' + filter;
}

function parseGroup(value) {
    const match = /^([a-z_]+)(?::(\d{1,4}):(all|photo|prompt))?$/.exec(value);
    if (!match) return null;
    const section = Object.hasOwn(OLD_GROUPS, match[1]) ? OLD_GROUPS[match[1]] : match[1];
    if (!Object.hasOwn(SECTIONS, section)) return null;
    return { section, page: Number(match[2] || 0), filter: section === 'video' ? match[3] || 'all' : 'all' };
}

function orderedModels(section) {
    return catalog.listModels().filter(m => sectionOf(m) === section)
        .sort((a, b) => Number(b.key === banana3.key) - Number(a.key === banana3.key) ||
            catalog.fromPrice(a) - catalog.fromPrice(b) || a.order - b.order);
}

function modelScreen(route, current) {
    const { section, filter } = route;
    const all = orderedModels(section);
    const models = all.filter(m => filter === 'photo' ? m.image === 'optional' || m.image === 'required'
        : filter === 'prompt' ? m.image !== 'required' : true);
    // All text models stay in a single list, even when more providers are enabled.
    const size = section === 'text' ? Math.max(1, models.length) : PAGE_SIZE;
    const count = Math.max(1, Math.ceil(models.length / size));
    const page = Math.max(0, Math.min(route.page, count - 1));
    const title = crumb('🏠 Меню', SECTIONS[section]) + (count > 1 ? ' · ' + (page + 1) + '/' + count : '');
    const lines = [title, activeLine(current), ''];
    const rows = [];
    if (section === 'video' && all.length) {
        const filters = [['all','Все'], ['prompt','По тексту'], ['photo','Из фото']];
        rows.push(filters.map(([id,label]) => callback((filter === id ? '✓ ' : '') + label, pageId(section, 0, id))));
    }
    if (models.length) {
        const hint = tips(section, models);
        if (hint) lines.push(hint);
        lines.push('Нажмите на модель, затем отправьте запрос.');
        for (const model of models.slice(page * size, (page + 1) * size)) {
            rows.push([modelButton(model, current?.key)]);
        }
    } else {
        lines.push(all.length ? 'Для этого варианта пока нет моделей. Выберите «Все».' : 'Сейчас в этом разделе нет доступных моделей.');
    }
    if (count > 1) {
        const buttons = [];
        if (page > 0) buttons.push(callback('‹ Предыдущие', pageId(section, page - 1, filter)));
        if (page + 1 < count) buttons.push(callback('Следующие ›', pageId(section, page + 1, filter)));
        rows.push(buttons);
    }
    rows.push([menuButton()]);
    return { text: lines.join('\n'), keyboard: Markup.inlineKeyboard(rows) };
}

function selectedScreen(model) {
    const section = sectionOf(model);
    const index = orderedModels(section).findIndex(item => item.key === model.key);
    const page = section === 'text' || index < 0 ? 0 : Math.floor(index / PAGE_SIZE);
    return {
        text: '✅ ' + model.name + ' · ' + price(model) + '\n\n' + nextStep(model),
        keyboard: Markup.inlineKeyboard([
            [callback('Сменить модель', pageId(section, page, 'all')), menuButton()],
            ...(model.key === require('./neon').key ? [[callback('Новый диалог', 'neon_reset')]] : []),
            ...(model.kind === 'text' && model.key !== require('./neon').key ? [[callback('Новый чат', 'text_reset')]] : [])
        ])
    };
}

module.exports = { SECTIONS, BALANCE, CABINET, HELP, TASKS, menuButton, mainKeyboard, homeKeyboard,
    activeLine, welcome, parseGroup, modelScreen, selectedScreen };
