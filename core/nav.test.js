const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { crumb, hereLine, menuText, NAV_MENU, navCollides } = require('./nav');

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

test('на экранах первого уровня нет кнопки «← Назад»', () => {
    const home = sliceFn('getModelSelectionKeyboard');
    const packs = sliceFn('packagesKeyboard');
    const button = sliceFn('menuButton');
    assert.equal(button.includes("'nav_menu'"), true);
    assert.equal(home.includes('← Назад'), false);
    assert.equal(home.includes('menuButton()'), true);
    assert.equal(packs.includes('← Назад'), false);
    assert.equal(packs.includes('buy_pkg_'), true);
    assert.equal(packs.includes('menuButton()'), true);
    const group = sliceFn('getGroupKeyboard');
    assert.equal(group.includes('← Назад'), true);
    assert.equal(group.includes('models_home'), true);
    assert.equal(group.includes('menuButton()'), true);
    assert.equal(botSrc.split('← Назад').length - 1, 1);
});

test('клавиатуры шагов переноса не получили новых кнопок', () => {
    for (const name of ['transferMenuKeyboard', 'amountKeyboard', 'confirmKeyboard', 'pullAmountKeyboard', 'pullConfirmKeyboard']) {
        const body = sliceFn(name);
        assert.equal(body.includes('nav_menu'), false, name);
        assert.equal(body.includes('← Назад'), false, name);
    }
});

test('старые подписи остаются в MENU_TEXTS и hears, текст /start не менялся', () => {
    const menu = botSrc.slice(botSrc.indexOf('const MENU_TEXTS'), botSrc.indexOf('];', botSrc.indexOf('const MENU_TEXTS')));
    for (const label of ['Во ВК', '📢 Канал', 'Канал', 'Ещё боты', 'Еще боты', 'Сайт', 'ВК', 'Макс']) {
        assert.equal(menu.includes(label), true, label);
        assert.equal(botSrc.includes(`'${label}'`) || botSrc.includes(`"${label}"`), true, label);
    }
    assert.equal(botSrc.includes('Меню внизу. «Ещё боты» — боты во ВКонтакте и в Макс. «Сайт» — кабинет на babayagaland.ru.'), true);
    assert.equal(botSrc.includes('Меню обновлено'), false);
});

test('главная клавиатура остаётся из двенадцати кнопок', () => {
    const body = sliceFn('mainKeyboard');
    for (const label of ['📱 Кабинет', '✨ Модель', '💳 Баланс', '➕ Пополнить', '↔️ Перенос', 'Во ВК', '📢 Канал', 'Ещё боты', 'Сайт', '💬 Поддержка', '❓ Справка']) {
        assert.equal(body.includes(label), true, label);
    }
    assert.equal(body.includes('← Назад'), false);
});

test('nav_menu правит сообщение на месте и без parse_mode', () => {
    const start = botSrc.indexOf("bot.action('nav_menu'");
    assert.notEqual(start, -1);
    const body = botSrc.slice(start, start + 1200);
    const answer = body.indexOf('answerCbQuery');
    const edit = body.indexOf('editMessageText');
    assert.equal(answer > 0 && edit > answer, true);
    assert.equal(body.includes('parse_mode'), false);
    assert.equal(body.includes('bot.start'), false);
});
