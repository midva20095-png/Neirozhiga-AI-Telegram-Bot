require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { crumb, hereLine, menuText, NAV_MENU, navCollides } = require('./nav');
const catalog = require('./catalog');
const chatMenu = require('./telegram-menu');
const { shouldSendMenuRefresh, replySupport, replySupportNav, replySupportWrite } = require('./bot');

const botSrc = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');

function sliceFn(name) {
    const start = botSrc.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, name);
    const next = botSrc.indexOf('\nfunction ', start + 1);
    return botSrc.slice(start, next === -1 ? undefined : next);
}

test('crumb собирает адрес простым текстом', () => {
    assert.equal(crumb('🏠 Меню', '✨ Модель', 'Текст'), '🏠 Меню › ✨ Модель › Текст');
    assert.equal(crumb('🏠 Меню', 'Модель a_b*c'), '🏠 Меню › Модель a_b*c');
});

test('строка шага называет выход «Отмена»', () => {
    assert.equal(
        hereLine(crumb('🏠 Меню', '↔️ Перенос', 'На сайт')),
        'Вы в разделе: 🏠 Меню › ↔️ Перенос › На сайт. Выйти: «Отмена».'
    );
    assert.equal(hereLine('🏠 Меню › 💬 Поддержка').includes('← Меню'), false);
});

test('экран меню без разметки Markdown', () => {
    assert.equal(menuText(12, 'Чат_Pro*'), '🏠 Меню\n\nБаланс: 12 кр.\nМодель: Чат_Pro*');
});

test('nav_menu не попадает в чужие regexp', () => {
    assert.equal(NAV_MENU, 'nav_menu');
    assert.equal(navCollides(NAV_MENU), false);
    for (const id of ['models_home', 'noop_current', 'set_model_flash', 'buy_pkg_1', 'transfer_start', 'pull_amt_all', 'vk_move_yes', 'optq_low', 'optd_5', 'brat_ratio_auto', 'sub_check', 'cancel_support', 'action_choose_ai', 'action_buy_credits']) {
        assert.equal(navCollides(id), true, id);
    }
});

test('основная клавиатура открывает пять задач, баланс, кабинет и помощь', () => {
    const markup = chatMenu.mainKeyboard('https://example.org/').reply_markup;
    assert.equal(markup.is_persistent, true);
    assert.equal(markup.resize_keyboard, true);
    assert.deepEqual(markup.keyboard.map(row => row.map(b => b.text || b)), [
        ['💬 Текст', '🖼 Картинки'], ['🎬 Видео', '🎵 Музыка и голос'],
        ['✨ Улучшить фото', '💳 Баланс'], ['📱 Кабинет', '❓ Помощь']
    ]);
    assert.equal(markup.keyboard[3][0].web_app.url, 'https://example.org/');
    const home = chatMenu.homeKeyboard('https://example.org/').reply_markup.inline_keyboard;
    assert.deepEqual(home.map(row => row.map(b => b.text)), markup.keyboard.map(row => row.map(b => b.text || b)));
});

const buttons = view => view.keyboard.reply_markup.inline_keyboard.flat();
const choices = view => buttons(view).filter(b => b.callback_data.startsWith('set_model_'));
const keys = view => choices(view).map(b => b.callback_data.slice('set_model_'.length));
const page = id => chatMenu.modelScreen(chatMenu.parseGroup(id), catalog.getModel('flash'));
async function catalogue(t, changes = {}) {
    const models = Object.fromEntries(catalog.BASE_MODELS.map(m => [m.key, {enabled:true}]));
    Object.assign(models, changes);
    await catalog.load({getSettings: async () => ({ models })});
    t.after(() => catalog.load({getSettings: async () => ({})}));
}

test('все текстовые модели видны сразу, с актуальными ценами, лимитами и поддержкой фото', async t => {
    await catalogue(t, { 'giga-lite': {enabled:true, cost:0, limit:30}, 'giga-max': {enabled:true, cost:3,limit:null},
        'flash': {cost:2, short:'Мой чат'} });
    const view = page('text');
    const list = choices(view);
    assert.equal(list.length, catalog.listModels().filter(m => m.kind === 'text').length);
    assert.equal(list.filter(b => b.text.includes('✅')).length,1);
    assert.ok(list.some(b => b.text === '✅ Мой чат 📷 · 2 кр'));
    assert.ok(list.some(b => b.text.includes('бесплатно · 30/день')));
    assert.ok(list.some(b => b.text === 'Giga Max · 3 кр'));
    assert.ok(!view.text.includes('админке'));
    assert.equal(buttons(view).length, list.length + 1);
    for (const old of ['free','text_pro','cheap']) assert.deepEqual(keys(page(old)), keys(view));
    assert.deepEqual(keys(page('cheap_image')), keys(page('image')));
    for (const old of ['video_mid','video_top']) assert.deepEqual(keys(page(old)), keys(page('video')));
});

function walk(start) {
    const result = [];
    let next = start;
    const seen = new Set();
    while (next) {
        assert.ok(!seen.has(next));
        seen.add(next);
        const view = page(next);
        for (const b of buttons(view)) {
            assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
        }
        assert.ok(buttons(view).some(b => b.callback_data === 'nav_menu'));
        if (start !== 'text') assert.ok(choices(view).length <= 6);
        result.push(...keys(view));
        next = buttons(view).find(b => b.text.includes('Следующие'))?.callback_data.slice(7);
    }
    return result;
}

test('весь каталог доступен ровно по одному разу, выбор ведёт назад к странице модели', async t => {
    await catalogue(t);
    const all = catalog.listModels();
    const actual = Object.keys(chatMenu.SECTIONS).flatMap(walk);
    assert.deepEqual(actual.sort(), all.map(m => m.key).sort());
    for (const model of all) {
        const view = chatMenu.selectedScreen(model);
        assert.ok(view.text.includes(catalog.priceLabel(model)));
        assert.ok(keys(page(buttons(view)[0].callback_data.slice(7))).includes(model.key), model.key);
    }
    assert.equal(chatMenu.parseGroup('constructor'), null);
    assert.equal(chatMenu.parseGroup('toString'), null);
    assert.equal(chatMenu.parseGroup('text:-1:all'), null);
    assert.ok(keys(page('video:999:all')).length > 0);
});

test('фильтры видео учитывают требования к фото и не сбрасываются при перелистывании', async t => {
    await catalogue(t);
    const models = catalog.listModels().filter(m => m.kind === 'video');
    const ids = rows => rows.map(m => m.key).sort();
    assert.deepEqual(walk('video:0:photo').sort(), ids(models.filter(m => m.image === 'optional' || m.image === 'required')));
    assert.deepEqual(walk('video:0:prompt').sort(), ids(models.filter(m => m.image !== 'required')));
    assert.match(chatMenu.selectedScreen(catalog.getModel('wan-2-2-avatar')).text,/фото, затем голосовое/);
    assert.match(chatMenu.selectedScreen(catalog.getModel('qwen3-tts')).text,/озвучить/);
});

test('выключенные модели не появляются, у пустого раздела есть выход', async t => {
    await catalogue(t, Object.fromEntries(catalog.BASE_MODELS.filter(m => m.kind === 'text').map(m => [m.key, {enabled:false}])));
    const view = page('text');
    assert.equal(keys(view).length,0);
    assert.match(view.text,/нет доступных моделей/);
    assert.ok(buttons(view).some(b => b.callback_data === 'nav_menu'));
});

test('этапы ввода суммы и подтверждения сохраняют прежние кнопки', () => {
    for (const name of ['amountKeyboard','confirmKeyboard','pullAmountKeyboard','pullConfirmKeyboard']) {
        const body = sliceFn(name);
        assert.doesNotMatch(body,/nav_menu|balanceBack|menuButton|← Назад/);
        assert.match(body,/transfer_cancel/);
    }
});

test('обновление старой клавиатуры предлагается один раз и не вызывается обычным запросом', () => {
    assert.equal(shouldSendMenuRefresh(424242, 'Ещё'), true);
    assert.equal(shouldSendMenuRefresh(424242, '💳 Баланс'), false);
    assert.equal(shouldSendMenuRefresh(424243, 'привет'), false);
    assert.equal(shouldSendMenuRefresh(424243, '💬 Текст'), false);
    assert.equal(shouldSendMenuRefresh(424243, '✨ Модель'), true);
    for (const id of ['nav_topup','nav_balance','nav_help','nav_more','nav_transfer','nav_support','nav_write']) {
        assert.equal(navCollides(id),false,id);
    }
});

test('при support_enabled=false кнопка и nav отвечают одинаково', async () => {
    await catalog.load({ getSettings: async () => ({ general: JSON.stringify({ support_enabled: false }) }) });
    try {
        assert.equal(catalog.getGeneral().support_enabled, false);
        const button = capture();
        const nav = capture();
        await replySupport(button);
        await replySupportNav(nav);
        assert.deepEqual(button.replies, nav.replies);
        assert.equal(button.replies.length, 1);
        assert.equal(button.replies[0].text, 'Поддержка временно недоступна. Попробуйте позже.');
        const write = capture();
        await replySupportWrite(write);
        assert.deepEqual(write.replies, button.replies);
    } finally {
        await catalog.load({ getSettings: async () => ({}) });
    }
});

function capture() {
    const replies = [];
    return {
        from: { id: 9001 },
        replies,
        reply: async (text, extra) => { replies.push({ text, extra }); },
        answerCbQuery: async () => {}
    };
}
