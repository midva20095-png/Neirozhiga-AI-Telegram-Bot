const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { crumb, hereLine, menuText, NAV_MENU, navCollides } = require('./nav');
const catalog = require('./catalog');
const { shortHelp, shouldSendMenuRefresh, replySupport, replySupportNav, replySupportWrite } = require('./bot');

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

test('старые подписи остаются в MENU_TEXTS и hears', () => {
    const menu = botSrc.slice(botSrc.indexOf('const MENU_TEXTS'), botSrc.indexOf('];', botSrc.indexOf('const MENU_TEXTS')));
    for (const label of ['Во ВК', '📢 Канал', 'Канал', 'Ещё боты', 'Еще боты', 'Сайт', 'ВК', 'Макс', 'Ещё']) {
        assert.equal(menu.includes(`'${label}'`), true, label);
    }
    for (const label of ['Во ВК', '📢 Канал', 'Канал', 'Ещё боты', 'Еще боты', 'Сайт', 'ВК', 'Макс']) {
        assert.equal(botSrc.includes(`bot.hears('${label}'`) || botSrc.includes(`'${label}'`), true, label);
    }
    assert.notEqual(botSrc.indexOf("bot.hears('Во ВК'"), -1);
    assert.notEqual(botSrc.indexOf("bot.hears(['📢 Канал', 'Канал']"), -1);
    assert.notEqual(botSrc.indexOf("bot.hears(['Ещё боты', 'Еще боты', 'ВК', 'Макс']"), -1);
    assert.notEqual(botSrc.indexOf("bot.hears('Сайт'"), -1);
    assert.notEqual(botSrc.indexOf("bot.hears('Ещё'"), -1);
});

test('главная клавиатура из семи кнопок', () => {
    const body = sliceFn('mainKeyboard');
    for (const label of ['📱 Кабинет', '✨ Модель', '💳 Баланс', '➕ Пополнить', '↔️ Перенос', '💬 Поддержка', '❓ Справка', 'Ещё']) {
        assert.equal(body.includes(label), true, label);
    }
    for (const label of ['Во ВК', '📢 Канал', 'Ещё боты', 'Сайт']) {
        assert.equal(body.includes(label), false, label);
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

test('короткая справка режется по первой пустой строке', () => {
    assert.equal(shortHelp('Как пользоваться\n1. Шаг\n\nМодели\nЧат'), 'Как пользоваться\n1. Шаг');
    assert.equal(shortHelp('Текст без пустой строки'), 'Текст без пустой строки');
    const full = catalog.clientHelp('tg');
    const cut = shortHelp(full);
    assert.equal(full.includes('\n\n'), true);
    assert.equal(cut.includes('\n\n'), false);
    assert.equal(cut.includes('Модели'), false);
    assert.match(cut, /^Как пользоваться/);
});

test('«Меню обновлено» не уходит повторно тому же пользователю', () => {
    assert.equal(shouldSendMenuRefresh(424242, 'Ещё'), true);
    assert.equal(shouldSendMenuRefresh(424242, '💳 Баланс'), false);
    assert.equal(shouldSendMenuRefresh(424242, 'нарисуй кота'), false);
    assert.equal(shouldSendMenuRefresh(424243, 'привет'), false);
    assert.equal(shouldSendMenuRefresh(424243, 'Ещё'), true);
    const mark = botSrc.indexOf('bot.use(async (ctx, next) => {\n        await next();');
    assert.notEqual(mark, -1);
    const block = botSrc.slice(mark, mark + 400);
    assert.equal(block.indexOf('await next()') < block.indexOf("'Меню обновлено'"), true);
    assert.equal(block.includes('shouldSendMenuRefresh'), true);
    const gen = botSrc.indexOf('async function collectAndGenerate');
    const genEnd = botSrc.indexOf('\nasync function ', gen + 10);
    assert.equal(botSrc.slice(gen, genEnd).includes('Меню обновлено'), false);
    const start = botSrc.indexOf('bot.start(');
    const startBody = botSrc.slice(start, start + 2200);
    assert.equal(startBody.includes("'Меню обновлено'"), true);
    assert.equal(startBody.includes('Меню внизу'), false);
    assert.equal(startBody.includes('menuRefreshed.add'), true);
});

test('экран «Ещё» и справка без нижней клавиатуры', () => {
    const more = sliceFn('moreKeyboard');
    for (const label of ['Сайт', 'Бот во ВК', 'Бот в Макс', 'Канал']) {
        assert.equal(more.includes(label), true, label);
    }
    assert.equal(more.includes('menuButton()'), true);
    assert.equal(more.includes('← Назад'), false);
    assert.equal(more.includes('mainKeyboard'), false);
    const hears = botSrc.slice(botSrc.indexOf("bot.hears('Ещё'"), botSrc.indexOf("bot.hears('Сайт'"));
    assert.equal(hears.includes("crumb('🏠 Меню', 'Ещё')"), true);
    assert.equal(hears.includes('mainKeyboard'), false);
    const help = botSrc.slice(botSrc.indexOf("bot.hears(['ℹ Справка'"), botSrc.indexOf("bot.action('vk_move_start'"));
    assert.equal(help.includes('shortHelp('), true);
    assert.equal(help.includes('mainKeyboard'), false);
    assert.equal(sliceFn('helpKeyboard').includes("'nav_support'"), true);
    const balance = botSrc.slice(botSrc.indexOf("bot.hears(['💳 Баланс'"), botSrc.indexOf("bot.hears(['🤖 Модель'"));
    assert.equal(balance.includes('mainKeyboard'), false);
    assert.equal(balance.includes('balanceKeyboard()'), true);
    assert.equal(sliceFn('balanceKeyboard').includes("'nav_topup'"), true);
    assert.equal(sliceFn('balanceKeyboard').includes("'nav_transfer'"), true);
});

test('новые nav не пересекаются со старыми regexp', () => {
    for (const id of ['nav_topup', 'nav_transfer', 'nav_support', 'nav_write']) {
        assert.equal(navCollides(id), false, id);
    }
    for (const id of ['nav_topup', 'nav_transfer']) {
        const body = botSrc.slice(botSrc.indexOf(`bot.action('${id}'`), botSrc.indexOf(`bot.action('${id}'`) + 280);
        assert.equal(body.includes('answerCbQuery'), true, id);
        assert.equal(body.includes('userAwaitingEmail.delete'), true, id);
        assert.equal(body.includes('userAwaitingSupport.delete'), true, id);
    }
    const nav = sliceFn('replySupportNav');
    assert.equal(nav.includes('answerCbQuery'), true);
    assert.equal(nav.includes('userAwaitingEmail.delete'), true);
    assert.equal(nav.includes('userAwaitingSupport.delete'), true);
    assert.equal(nav.includes('openSupport(ctx)'), true);
    assert.equal(sliceFn('replySupport').includes('openSupport(ctx)'), true);
    assert.equal(sliceFn('replySupportWrite').includes('writeSupport(ctx)'), true);
    assert.equal(sliceFn('supportUnavailable').includes('Поддержка временно недоступна. Попробуйте позже.'), true);
    assert.equal(botSrc.split('Поддержка временно недоступна').length - 1, 1);
    assert.notEqual(botSrc.indexOf("bot.action('nav_write'"), -1);
    const chooser = sliceFn('supportChooser');
    assert.equal(chooser.includes('Открыть чат поддержки'), true);
    assert.equal(chooser.includes('&go=help'), true);
    assert.equal(chooser.includes('Написать здесь'), true);
    assert.equal(chooser.includes("'nav_write'"), true);
    assert.equal(chooser.includes('#help'), false);
    const opened = botSrc.slice(botSrc.indexOf('async function openSupport'), botSrc.indexOf('async function writeSupport'));
    const writing = botSrc.slice(botSrc.indexOf('async function writeSupport'), botSrc.indexOf('async function replySupport'));
    assert.equal(opened.includes('userAwaitingSupport.set'), false);
    assert.equal(writing.includes('userAwaitingSupport.set'), true);
    assert.equal(writing.includes('cancel_support'), true);
    assert.equal(writing.includes('mainKeyboard'), false);
    assert.equal(opened.includes('mainKeyboard'), false);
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

test('оплата и перенос не менялись, в генерации только workId', () => {
    const root = path.join(__dirname, '..');
    const frozen = execFileSync('git', ['diff', '--name-only', 'origin/main', '--', 'core/pay.js', 'core/transfer.js'], {
        cwd: root,
        encoding: 'utf8'
    });
    assert.equal(frozen, '');
    const diff = execFileSync('git', ['diff', '-U0', 'origin/main', '--', 'core/generate.js'], {
        cwd: root,
        encoding: 'utf8'
    });
    const changed = diff.split('\n').filter(line => /^[+-]/.test(line) && !line.startsWith('+++') && !line.startsWith('---'));
    assert.deepEqual(changed, [
        '+        let workId = null;',
        '-            await db.saveWork(id, { kind: result.type, model: model.name, prompt: shown, buffer: result.buffer, templateId });',
        '+            workId = await db.saveWork(id, { kind: result.type, model: model.name, prompt: shown, buffer: result.buffer, templateId }) || null;',
        '-            modelName: model.name',
        '+            modelName: model.name,',
        '+            workId'
    ]);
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
