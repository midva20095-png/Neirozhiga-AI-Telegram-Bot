require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const axios = require('axios');
const db = require('./db');
const catalog = require('./catalog');
const gen = require('./generate');
const neon = require('./neon');
const neonRoom = ctx => 'tg:'+ctx.chat.id+':'+(ctx.message?.message_thread_id || ctx.callbackQuery?.message?.message_thread_id || 0);
const auth = require('./auth');
const transferApi = require('./transfer');
const channel = require('./channel');
const share = require('./share');
const templatesSrc = require('./templates');
const vk = require('./vk');
const bridge = require('./bridge');
const maintenance = require('./maintenance');
const promo = require('./promo');
const pay = require('./pay');
const payAttempt = require('./pay-attempt');
const chatProgress = require('./chat-progress');
const works = require('./works');
const { crumb, hereLine } = require('./nav');
const chatMenu = require('./telegram-menu');
const banana3 = require('./nano-banana-3');
const bananaPicker = require('./telegram-banana-3');
const { menuButton } = chatMenu;
const { createTelegramLock, ownPolling, launchPolling, stopLaunch } = require('./telegram-lock');

const bot = new Telegraf(process.env.BOT_TOKEN, { handlerTimeout: 16 * 60 * 1000 });
vk.setTelegramNotify((id, text) => bot.telegram.sendMessage(id, text));

const userAwaitingEmail = new Map();
const userAwaitingSupport = new Map();
const photoInput = require('./photo-input');
const mediaGroupBuffers = photoInput.inbox();
const mediaSlot = ctx => ctx.chat.id + ':' + ctx.from.id;
const userPendingRatio = new Map();
const userPendingAvatar = new Map();
const userPendingPhotos = new Map();
const userTransfer = new Map();
const menuRefreshed = new Set();

// Expire abandoned photo selections without keeping the original buffers alive in timers.
function expireBananaInput(store, userId) {
    const item = store.get(userId);
    const token = crypto.randomUUID();
    item.expiry = token;
    setTimeout(() => {
        if (store.get(userId)?.expiry === token) store.delete(userId);
    }, 10 * 60 * 1000).unref();
}

const LEGACY_BUTTONS = [
    '📱 Кабинет',
    '✨ Модель', '🤖 Модель', '🤖 Выбрать модель ИИ', '🤖 Сменить модель', '🤖 Модели',
    '💳 Мой баланс', '💳 Баланс',
    '💰 Пополнить', '💰 Пополнить баланс', '➕ Пополнить',
    '↔️ Перенос', 'Перенос', 'Во ВК',
    '📢 Канал', 'Канал',
    'Ещё боты', 'Еще боты',
    'Сайт',
    'ВК', 'Макс',
    '↗️ На сайт', 'На сайт',
    '↙️ С сайта', 'С сайта',
    '💬 Поддержка', 'ℹ Справка', 'ℹ️ Справка', '❓ Справка',
    'Ещё'
];
const MENU_TEXTS = [...LEGACY_BUTTONS, ...chatMenu.TASKS, chatMenu.HELP];

bot.catch((err, ctx) => {
    console.error(`⚠️ Ошибка в Telegraf для ${ctx?.updateType || 'события'}:`, err.message);
});

bot.use(async (ctx, next) => {
    if (ctx.from && !ctx.from.is_bot) {
        try { await db.touchUser(ctx.from.id, ctx.from.username ? '@' + ctx.from.username : ctx.from.first_name); } catch (e) {}
    }
    return next();
});

function baseWebappUrl() {
    return (process.env.WEBAPP_URL || 'https://neirozhiga-ai-telegram-bot-production-7ae5.up.railway.app').replace(/\/$/, '');
}

// Кнопка web_app в обычной клавиатуре открывает Mini App с пустым initData,
// поэтому для надёжного определения пользователя подписываем id и кладём в ссылку.
function webappUrlFor(userId) {
    return `${baseWebappUrl()}/?v=20#tk=${auth.signUserId(userId)}`;
}

function worksOpenUrl(userId) {
    return `${webappUrlFor(userId)}&go=hist`;
}

function mainKeyboard(userId) {
    return chatMenu.mainKeyboard(webappUrlFor(userId));
}

// Existing clients can still send a button from the previous reply keyboard.
function shouldSendMenuRefresh(userId, text) {
    if (!userId || !LEGACY_BUTTONS.includes(text) || menuRefreshed.has(userId)) return false;
    menuRefreshed.add(userId);
    return true;
}

function leaveInput(userId) {
    userAwaitingEmail.delete(userId);
    userAwaitingSupport.delete(userId);
    userTransfer.delete(userId);
}

async function screen(ctx, text, keyboard) {
    if (ctx.callbackQuery) {
        try {
            return await ctx.editMessageText(text, keyboard);
        } catch (error) {
            if (/message is not modified/i.test(error.description || error.message || '')) return;
        }
    }
    return ctx.reply(text, keyboard);
}

async function activeModel(userId) {
    const key = await db.getCurrentModel(userId);
    return catalog.getModel(key) || catalog.getModel(catalog.defaultModelKey());
}

async function showHome(ctx) {
    const userId = ctx.from.id;
    leaveInput(userId);
    userPendingRatio.delete(userId);
    const model = await activeModel(userId);
    const text = chatMenu.welcome(await getUserBalance(userId), model);
    if (ctx.callbackQuery) return screen(ctx, text, chatMenu.homeKeyboard(webappUrlFor(userId)));
    menuRefreshed.add(userId);
    return ctx.reply(text, mainKeyboard(userId));
}

async function showModels(ctx, value) {
    const userId = ctx.from.id;
    leaveInput(userId);
    const current = await activeModel(userId);
    const route = chatMenu.parseGroup(value);
    if (!route) {
        return screen(ctx, 'Выберите, что хотите сделать.\n' + chatMenu.activeLine(current),
            chatMenu.homeKeyboard(webappUrlFor(userId)));
    }
    const { text, keyboard } = chatMenu.modelScreen(route, current);
    return screen(ctx, text, keyboard);
}

async function showBalance(ctx) {
    leaveInput(ctx.from.id);
    const balance = await getUserBalance(ctx.from.id);
    const model = await activeModel(ctx.from.id);
    return screen(ctx, '💳 Баланс · ' + balance + ' кр.\n' + chatMenu.activeLine(model) +
        '\n\nПополните баланс или перенесите кредиты между ботом, сайтом и ВК.', balanceKeyboard());
}

function withHere(path, text) {
    return `${hereLine(path)}\n\n${text}`;
}

function siteUrl() {
    return catalog.getGeneral().site_url || 'https://babayagaland.ru';
}

function otherBotsKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.url('Бот во ВКонтакте', catalog.vkBotUrl())],
        [Markup.button.url('Бот в Макс', 'https://max.ru/se14387925_bot')],
        [menuButton()]
    ]);
}

function moreKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.url('Сайт', siteUrl())],
        [Markup.button.url('Бот во ВК', catalog.vkBotUrl())],
        [Markup.button.url('Бот в Макс', 'https://max.ru/se14387925_bot')],
        [Markup.button.url('Канал', channel.CHANNEL_URL)],
        [Markup.button.callback('‹ Помощь', 'nav_help'), menuButton()]
    ]);
}

function balanceKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback('➕ Пополнить', 'nav_topup'), Markup.button.callback('↔️ Перенос', 'nav_transfer')],
        [menuButton()]
    ]);
}

function helpKeyboard(userId) {
    return Markup.inlineKeyboard([
        [Markup.button.callback('💬 Написать в поддержку', 'nav_write')],
        [Markup.button.webApp('📱 Чат поддержки в кабинете', webappUrlFor(userId) + '&go=help')],
        [Markup.button.url('📢 Канал', channel.CHANNEL_URL), Markup.button.callback('Сайт и боты', 'nav_more')],
        [menuButton()]
    ]);
}

async function showHelp(ctx) {
    leaveInput(ctx.from.id);
    return screen(ctx, [
        '❓ Как пользоваться ботом',
        '',
        '1. Нажмите «Текст», «Картинки», «Видео», «Музыка и голос» или «Улучшить фото».',
        '2. Выберите модель по названию и цене. Сам выбор бесплатный.',
        '3. Отправьте запрос в этот чат. Модель останется выбранной для следующих сообщений.',
        '',
        '«Баланс» — пополнение и перенос кредитов.',
        '«Кабинет» — история работ и шаблоны.',
        'Если клавиатура скрыта, отправьте /menu.'
    ].join('\n'), helpKeyboard(ctx.from.id));
}

function balanceBack() {
    return [Markup.button.callback('‹ Баланс', 'nav_balance'), menuButton()];
}

async function showTopup(ctx) {
    leaveInput(ctx.from.id);
    await screen(ctx, '💳 Баланс › Пополнение\nВыберите пакет кредитов.', packagesKeyboard());
}

function cancelTopupKeyboard() {
    return Markup.inlineKeyboard([[Markup.button.callback('❌ Отмена', 'cancel_topup')]]);
}

async function supportUnavailable(ctx) {
    await ctx.reply('Поддержка временно недоступна. Попробуйте позже.');
}

function supportChooser(userId) {
    return Markup.inlineKeyboard([
        [Markup.button.webApp('Открыть чат поддержки', `${webappUrlFor(userId)}&go=help`)],
        [Markup.button.callback('Написать здесь', 'nav_write')],
        [Markup.button.callback('‹ Помощь', 'nav_help'), menuButton()]
    ]);
}

async function openSupport(ctx) {
    if (!catalog.getGeneral().support_enabled) {
        await supportUnavailable(ctx);
        return;
    }
    await screen(ctx, '💬 Где вам удобнее написать в поддержку?', supportChooser(ctx.from.id));
}

async function writeSupport(ctx) {
    if (!catalog.getGeneral().support_enabled) {
        await supportUnavailable(ctx);
        return;
    }
    userAwaitingSupport.set(ctx.from.id, true);
    await screen(ctx,
        withHere(crumb('🏠 Меню', '💬 Поддержка'),
            'Опишите вопрос одним сообщением. Ответ придёт в этот чат.'),
        Markup.inlineKeyboard([[Markup.button.callback('❌ Отмена', 'cancel_support')]])
    );
}

async function replySupport(ctx) {
    leaveInput(ctx.from.id);
    await openSupport(ctx);
}

async function replySupportNav(ctx) {
    try { await ctx.answerCbQuery(); } catch (e) {}
    leaveInput(ctx.from.id);
    await openSupport(ctx);
}

async function replySupportWrite(ctx) {
    try { await ctx.answerCbQuery(); } catch (e) {}
    leaveInput(ctx.from.id);
    await writeSupport(ctx);
}

function transferMenuKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback('↗️ На сайт', 'transfer_start'), Markup.button.callback('↙️ С сайта', 'pull_start')],
        [Markup.button.callback('Во ВК', 'vk_move_start')],
        balanceBack()
    ]);
}

async function openSharedTemplate(ctx, id) {
    const tpl = await templatesSrc.getFull(id);
    if (!tpl) {
        await ctx.reply('Этот шаблон сейчас недоступен.');
        return;
    }
    const url = `${webappUrlFor(ctx.from.id)}&tpl=${encodeURIComponent(tpl.id)}`;
    const keyboard = Markup.inlineKeyboard([[Markup.button.webApp('Открыть шаблон', url)]]);
    const caption = share.templateCaption(tpl);
    const media = share.imagePayload(tpl.image);
    if (media.bytes && /^image\/(jpeg|png)$/.test(media.mime)) {
        await ctx.replyWithPhoto({ source: media.bytes }, { caption, ...keyboard });
    } else if (media.photoUrl) {
        await ctx.replyWithPhoto(media.photoUrl, { caption, ...keyboard });
    } else {
        await ctx.reply(caption, keyboard);
    }
}

async function beginVkMove(ctx) {
    userAwaitingEmail.delete(ctx.from.id);
    userAwaitingSupport.delete(ctx.from.id);
    userTransfer.set(ctx.from.id, { dir: 'vk', step: 'id' });
    await ctx.reply(
        withHere(crumb('🏠 Меню', '↔️ Перенос', 'Во ВК'),
            `Во ВКонтакте отдельный баланс.\nВаш номер в Telegram: ${ctx.from.id}\nЕго вписывают в чате ВК кнопкой «Перенос», чтобы прислать кредиты сюда.\n\nНапишите номер ВК. Он показан в чате ВК после кнопки «Перенос».`),
        Markup.inlineKeyboard([[Markup.button.callback('Отмена', 'transfer_cancel')]])
    );
}

async function showTransferMenu(ctx) {
    leaveInput(ctx.from.id);
    const balance = await getUserBalance(ctx.from.id);
    const site = catalog.getGeneral().site_url || 'сайт';
    await screen(ctx,
        `💳 Баланс › Перенос\n\n` +
        `В боте сейчас: ${balance} кр.\n` +
        `Ваш номер в Telegram: ${ctx.from.id}. Его вписывают в кабинете ВК, чтобы перенести кредиты сюда.\n` +
        `«На сайт» переносит кредиты на почту кабинета ${site}.\n` +
        `«С сайта» возвращает их в бот. Нужны почта и пароль сайта, пароль не сохраняется.\n` +
        `«Во ВК» переносит кредиты на номер из кабинета ВКонтакте.`,
        transferMenuKeyboard()
    );
}

function amountKeyboard(balance) {
    const presets = [50, 100, 300, 500, 1000, 2500].filter(n => n < balance);
    const rows = [];
    for (let i = 0; i < presets.length; i += 3) {
        rows.push(presets.slice(i, i + 3).map(n => Markup.button.callback(`${n} кр`, `transfer_amt_${n}`)));
    }
    if (balance >= 1) {
        const all = Number.isInteger(balance) ? 'Весь баланс' : 'Все целые кредиты';
        rows.push([Markup.button.callback(`${all} · ${Math.floor(balance)} кр`, 'transfer_amt_all')]);
    }
    rows.push([Markup.button.callback('Отмена', 'transfer_cancel')]);
    return Markup.inlineKeyboard(rows);
}

function confirmKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback('✅ Перенести', 'transfer_yes'), Markup.button.callback('Отмена', 'transfer_cancel')]
    ]);
}

function pullAmountKeyboard(balance) {
    const presets = [50, 100, 300, 500, 1000, 2500].filter(n => n < balance);
    const rows = [];
    for (let i = 0; i < presets.length; i += 3) {
        rows.push(presets.slice(i, i + 3).map(n => Markup.button.callback(`${n} кр`, `pull_amt_${n}`)));
    }
    rows.push([Markup.button.callback(`Весь баланс · ${balance} кр`, 'pull_amt_all')]);
    rows.push([Markup.button.callback('Отмена', 'transfer_cancel')]);
    return Markup.inlineKeyboard(rows);
}

function pullConfirmKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback('✅ Перенести', 'pull_yes'), Markup.button.callback('Отмена', 'transfer_cancel')]
    ]);
}

async function beginTransfer(ctx) {
    userAwaitingEmail.delete(ctx.from.id);
    userAwaitingSupport.delete(ctx.from.id);
    userPendingRatio.delete(ctx.from.id);
    const balance = await getUserBalance(ctx.from.id);
    userTransfer.set(ctx.from.id, { step: 'email' });
    const site = catalog.getGeneral().site_url || 'сайт';
    await ctx.reply(
        withHere(crumb('🏠 Меню', '↔️ Перенос', 'На сайт'),
            `↗️ Перенос на сайт\n\n` +
            `Кредиты на сайте привязаны к почте, с которой вы входите в кабинет (${site}).\n\n` +
            `В боте сейчас: ${balance} кр.\n\n` +
            `Напишите эту почту:`),
        Markup.inlineKeyboard([[Markup.button.callback('Отмена', 'transfer_cancel')]])
    );
}

async function beginPull(ctx) {
    userAwaitingEmail.delete(ctx.from.id);
    userAwaitingSupport.delete(ctx.from.id);
    userPendingRatio.delete(ctx.from.id);
    userTransfer.set(ctx.from.id, { step: 'email', dir: 'in' });
    const site = catalog.getGeneral().site_url || 'сайт';
    await ctx.reply(
        withHere(crumb('🏠 Меню', '↔️ Перенос', 'С сайта'),
            `↙️ Перенос с сайта в бот\n\n` +
            `Кредиты спишутся с кабинета на сайте (${site}) и появятся здесь.\n` +
            `Нужны почта и пароль, с которыми вы входите на сайте: так нельзя забрать чужой баланс. Пароль нигде не сохраняется.\n\n` +
            `Напишите почту:`),
        Markup.inlineKeyboard([[Markup.button.callback('Отмена', 'transfer_cancel')]])
    );
}

async function handlePullText(ctx, text) {
    const userId = ctx.from.id;
    const state = userTransfer.get(userId);
    if (!state) return;
    if (state.step === 'email') {
        const email = text.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            await ctx.reply('Это не похоже на почту. Напишите адрес, с которым входите на сайте, например name@mail.ru');
            return;
        }
        state.email = email;
        state.step = 'password';
        await ctx.reply(
            withHere(crumb('🏠 Меню', '↔️ Перенос', 'С сайта'),
                `Почта на сайте: ${email}\n\n` +
                `Напишите пароль от этого кабинета. Он проверяется на сайте и не сохраняется.\n` +
                `Если не хотите оставлять пароль в переписке — откройте кабинет, вкладка «Баланс».`),
            Markup.inlineKeyboard([[Markup.button.callback('Отмена', 'transfer_cancel')]])
        );
        return;
    }
    if (state.step === 'password') {
        const password = String(text || '');
        if (password.trim().length < 4) {
            await ctx.reply('Пароль слишком короткий. Напишите пароль от кабинета на сайте.');
            return;
        }
        state.password = password;
        await ctx.reply('Проверяем пароль и баланс на сайте…');
        const look = await transferApi.siteBalance({ email: state.email, password });
        if (!look.ok) {
            state.password = '';
            await ctx.reply(look.error || 'Не удалось проверить кабинет. Напишите пароль ещё раз или нажмите «Отмена».');
            return;
        }
        if (!(look.credits > 0)) {
            userTransfer.delete(userId);
            await ctx.reply(`На сайте у ${state.email} сейчас 0 кр. Переносить нечего.`, mainKeyboard(userId));
            return;
        }
        state.siteBalance = look.credits;
        state.step = 'amount';
        await ctx.reply(
            withHere(crumb('🏠 Меню', '↔️ Перенос', 'С сайта'),
                `На сайте ${look.credits} кр.\nСколько перенести в бот? Нажмите кнопку или напишите число.`),
            pullAmountKeyboard(look.credits)
        );
        return;
    }
    const n = parseInt(String(text).replace(/\s/g, ''), 10);
    if (!Number.isFinite(n) || n <= 0) {
        await ctx.reply('Напишите целое число кредитов или нажмите кнопку с суммой.');
        return;
    }
    if (state.siteBalance && n > state.siteBalance) {
        await ctx.reply(`На сайте ${state.siteBalance} кр. — больше перенести нельзя.`);
        return;
    }
    state.amount = n;
    state.step = 'confirm';
    await ctx.reply(
        withHere(crumb('🏠 Меню', '↔️ Перенос', 'С сайта'),
            `Перенести ${n} кр. с ${state.email} в бот?\nОни спишутся на сайте и появятся здесь.`),
        pullConfirmKeyboard()
    );
}

async function handleTransferText(ctx, text) {
    const userId = ctx.from.id;
    const state = userTransfer.get(userId);
    if (!state) return;
    if (state.dir === 'in') {
        await handlePullText(ctx, text);
        return;
    }
    if (state.dir === 'vk') {
        if (state.step === 'id') {
            const to = bridge.vkAccount(text);
            if (!to) {
                await ctx.reply('Это не номер ВК. Откройте кабинет ВК, вкладка «Баланс», и напишите число оттуда.');
                return;
            }
            state.vkAccount = String(to);
            state.vkShown = String(-to);
            state.step = 'amount';
            const balance = await getUserBalance(userId);
            if (balance <= 0) {
                userTransfer.delete(userId);
                await ctx.reply('На балансе 0 кредитов. Сначала пополните его.', mainKeyboard(userId));
                return;
            }
            await ctx.reply(withHere(crumb('🏠 Меню', '↔️ Перенос', 'Во ВК'),
                `Номер ВК: ${state.vkShown}\nВ Telegram сейчас ${balance} кр.\nНапишите, сколько перенести.`));
            return;
        }
        const n = bridge.amountOf(text);
        if (!n) {
            await ctx.reply('Напишите целое число кредитов.');
            return;
        }
        const balance = await getUserBalance(userId);
        if (n > balance) {
            await ctx.reply(`На балансе ${balance} кр. — больше перенести нельзя.`);
            return;
        }
        state.amount = n;
        state.step = 'confirm';
        await ctx.reply(
            withHere(crumb('🏠 Меню', '↔️ Перенос', 'Во ВК'),
                `Перенести ${n} кр. на номер ВК ${state.vkShown}?`),
            Markup.inlineKeyboard([
                [Markup.button.callback('Перенести', 'vk_move_yes'), Markup.button.callback('Отмена', 'transfer_cancel')]
            ])
        );
        return;
    }
    if (state.step === 'email') {
        const email = text.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            await ctx.reply('Это не похоже на почту. Напишите адрес, с которым входите на сайте, например name@mail.ru');
            return;
        }
        const balance = await getUserBalance(userId);
        if (balance < 1) {
            userTransfer.delete(userId);
            await ctx.reply('Для переноса на сайт нужен хотя бы 1 целый кредит.', mainKeyboard(userId));
            return;
        }
        state.email = email;
        state.step = 'amount';
        await ctx.reply(
            withHere(crumb('🏠 Меню', '↔️ Перенос', 'На сайт'),
                `Почта на сайте: ${email}\nВ боте сейчас ${balance} кр.\n\nСколько перенести? Нажмите кнопку или напишите число.`),
            amountKeyboard(balance)
        );
        return;
    }
    const n = parseInt(String(text).replace(/\s/g, ''), 10);
    if (!Number.isFinite(n) || n <= 0) {
        await ctx.reply('Напишите целое число кредитов или нажмите кнопку с суммой.');
        return;
    }
    const balance = await getUserBalance(userId);
    if (n > balance) {
        await ctx.reply(`На балансе ${balance} кр. — больше перенести нельзя.`);
        return;
    }
    state.amount = n;
    state.step = 'confirm';
    await ctx.reply(
        withHere(crumb('🏠 Меню', '↔️ Перенос', 'На сайт'),
            `Перенести ${n} кр. на ${state.email}?\nОни спишутся в боте и появятся на сайте.`),
        confirmKeyboard()
    );
}

async function getUserBalance(userId) {
    try { return await db.getUserBalance(userId); } catch (e) { return 0; }
}

async function getTelegramFileBuffer(ctx, fileId) {
    try {
        const fileLink = await ctx.telegram.getFileLink(fileId);
        const response = await axios.get(fileLink.href, { responseType: 'arraybuffer', timeout:30000 });
        return Buffer.from(response.data);
    } catch (e) {
        return null;
    }
}

function packagesKeyboard() {
    const rows = catalog.listPackages().map(p => [Markup.button.callback(`💎 ${p.title} · ${p.price} ₽`, `buy_pkg_${p.id}`)]);
    rows.push(balanceBack());
    return Markup.inlineKeyboard(rows);
}

async function createYookassaPayment(amount, description, email, metadata, attemptId) {
    try {
        const shopId = process.env.YOOKASSA_SHOP_ID;
        const secretKey = process.env.YOOKASSA_SECRET_KEY;
        if (!shopId || !secretKey) return process.env.YOOKASSA_PAYMENT_URL || null;
        const response = await axios.post('https://api.yookassa.ru/v3/payments', {
            amount: { value: amount.toFixed(2), currency: 'RUB' },
            confirmation: { type: 'redirect', return_url: process.env.YOOKASSA_RETURN_URL || 'https://t.me/' },
            capture: true,
            description,
            metadata,
            receipt: {
                customer: { email },
                items: [{
                    description,
                    quantity: '1.00',
                    amount: { value: amount.toFixed(2), currency: 'RUB' },
                    vat_code: Number(process.env.YOOKASSA_VAT_CODE || '1')
                }]
            }
        }, {
            auth: { username: shopId, password: secretKey },
            headers: { 'Idempotence-Key': payAttempt.keyFor(attemptId) }
        });
        return response.data.confirmation.confirmation_url;
    } catch (error) {
        console.error('❌ Ошибка создания платежа в ЮKassa:', error.response?.data || error.message);
        return null;
    }
}

function savedWork(id) {
    if (typeof id === 'number') return Number.isInteger(id) && id > 0;
    if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return true;
    return false;
}

function confirmedSaves(result) {
    if (Array.isArray(result && result.saved)) return result.saved.some(savedWork);
    return savedWork(result && result.workId);
}

function deliveryMissedText(result) {
    const paid = Number(result && result.cost) > 0;
    const head = paid
        ? 'Генерация выполнена, но отправить результат не удалось. Кредиты списаны.'
        : 'Генерация выполнена, но отправить результат не удалось.';
    if (!confirmedSaves(result)) return head + ' Результат сейчас недоступен. Напишите в поддержку.';
    const type = result && result.type;
    const many = Array.isArray(result && result.saved) && result.saved.filter(savedWork).length > 1;
    const where = type === 'video'
        ? '🎬 Ваше видео готово! Его можно посмотреть и скачать в разделе „Мои работы“.'
        : type === 'image'
            ? '🖼 Ваше изображение готово! Его можно посмотреть и скачать в разделе „Мои работы“.'
            : many
                ? '🎵 Ваши композиции готовы!\n\nПрослушать и скачать их можно в разделе „Мои работы“.'
                : '🎵 Ваше аудио готово! Его можно прослушать и скачать в разделе „Мои работы“.';
    return `${head} ${where}`;
}

function deliveryMissedExtra(userId, result) {
    if (!confirmedSaves(result)) return undefined;
    return Markup.inlineKeyboard([[Markup.button.webApp('Мои работы', worksOpenUrl(userId))]]);
}

async function sendAudioFile(ctx, buffer, caption) {
    const facts = works.audioFacts(buffer);
    const filename = facts ? facts.filename : 'neuroyaga.bin';
    const file = { source: buffer, filename };
    if (facts && facts.mime === 'audio/wav') {
        await ctx.replyWithDocument(file, caption ? { caption } : {});
        return;
    }
    if (facts && (facts.mime === 'audio/mpeg' || facts.mime === 'audio/mp4')) {
        await ctx.replyWithAudio(file, caption ? { caption } : {});
        return;
    }
    await ctx.replyWithDocument(file, caption ? { caption } : {});
}

// Отправка результата генерации в чат.
async function sendResult(ctx, result, extra) {
    const suffix = `${extra || ''}💳 Списано: ${result.cost} кр. | Остаток: ${result.balance} кр.`;
    if (result.model === neon.key) {
        const chunks = neon.parts(result.text+'\n\n'+suffix);
        for (const part of chunks.slice(0,-1)) await ctx.reply(part);
        return ctx.reply(chunks.at(-1), Markup.inlineKeyboard([[Markup.button.callback('Новый диалог','neon_reset')]]));
    }
    if (result.buffer && result.type === 'image') {
        const caption = `${result.text || ''}\n\n${suffix}`.trim();
        if (result.model === banana3.key) {
            // Send the original so Telegram does not recompress large images or flatten transparency.
            const mime = works.sniffMime('image', result.buffer);
            const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
            return ctx.replyWithDocument({ source: result.buffer, filename: 'nano-banana-3.' + ext }, { caption });
        }
        const file = { source: result.buffer, filename: 'neuroyaga.png' };
        if (result.buffer.length > 9 * 1024 * 1024) {
            await ctx.replyWithDocument(file, { caption });
        } else {
            try {
                await ctx.replyWithPhoto({ source: result.buffer }, { caption });
            } catch (e) {
                await ctx.replyWithDocument(file, { caption });
            }
        }
    } else if (result.buffer && result.type === 'video') {
        await ctx.replyWithVideo({ source: result.buffer }, { caption: `${result.text || ''}\n\n${suffix}` });
    } else if (result.buffer && result.type === 'audio') {
        await sendAudioFile(ctx, result.buffer, `${result.text || ''}\n\n${suffix}`);
        for (const buf of result.extra || []) {
            try { await sendAudioFile(ctx, buf, ''); } catch (e) {}
        }
    } else {
        const full = `${result.text || 'Готово'}\n\n───────────────\n${suffix}`;
        try { await ctx.reply(full, { parse_mode: 'Markdown' }); } catch (e) { await ctx.reply(full); }
    }
}

async function notLowBalance(ctx, model, need) {
    const balance = await getUserBalance(ctx.from.id);
    const price = Number.isFinite(Number(need)) ? need : model.cost;
    if (balance < price) {
        await ctx.reply(
            `❌ *Недостаточно кредитов!*\nВаш баланс: ${balance} кр. Требуется: ${price} кр.`,
            { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('💰 Пополнить баланс', 'action_buy_credits')]]) }
        );
        return false;
    }
    return true;
}

async function startBot(app, ready) {
    await require('./database-start').initialize(() => db.initDB());
    console.log('✅ База данных PostgreSQL инициализирована');
    if (ready) ready();
    db.note('sys', 'Бот запущен').catch(() => {});
    try {
        const pending = await transferApi.resumePending();
        if (pending && pending.credited) console.log('✅ Доначислены кредиты с незавершённого переноса с сайта');
    } catch (err) {
        console.error('Перенос с сайта, проверка незавершённых:', err.message);
    }
    try { db.startGenRefundRecovery(); }
    catch (e) { console.error('gen_charge recovery start'); }
    await catalog.load(db);

    if (app) {
        app.get('/health', (req, res) => res.status(200).send('OK'));
        app.post('/yookassa-webhook', async (req, res) => {
            const event = req.body || {};
            if (event.event !== 'payment.succeeded') {
                await db.note('pay', `ЮKassa: ${event.event || 'пустое событие'}`);
                return res.status(200).send('OK');
            }
            const incomingId = String(event.object && event.object.id || '');
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(incomingId)) {
                await db.note('pay', 'ЮKassa: в уведомлении нет номера платежа');
                return res.status(200).send('OK');
            }
            const shopId = process.env.YOOKASSA_SHOP_ID;
            const secretKey = process.env.YOOKASSA_SECRET_KEY;
            if (!shopId || !secretKey) {
                await db.note('pay', 'ЮKassa: нет ключей, кредиты не начислены');
                return res.status(200).send('OK');
            }
            let payment = null;
            try {
                const response = await axios.get(`https://api.yookassa.ru/v3/payments/${incomingId}`, {
                    auth: { username: shopId, password: secretKey },
                    timeout: 15000
                });
                payment = response.data;
            } catch (error) {
                await db.note('pay', 'ЮKassa: не удалось проверить платёж у банка');
                return res.status(500).send('retry');
            }
            const accepted = pay.acceptedPayment(payment);
            if (!accepted) {
                await db.note('pay', `ЮKassa: платёж ${incomingId} не подтверждён`);
                return res.status(200).send('OK');
            }
            let credited;
            try {
                credited = await db.creditPayment({
                    paymentId: accepted.id,
                    userId: accepted.userId,
                    credits: accepted.credits
                });
            } catch (error) {
                try {
                    await db.note('pay', `ЮKassa: платёж ${accepted.id} не начислен, ЮKassa повторит`);
                } catch (err) {}
                return res.status(500).send('retry');
            }
            if (!credited.fresh) return res.status(200).send('OK');
            try {
                await db.note('pay', `ЮKassa: +${accepted.credits} кр. пользователю ${accepted.userId}, баланс ${credited.balance}`);
            } catch (err) {}
            const paidText = `Оплата получена. Начислено ${accepted.credits} кр. Баланс: ${credited.balance} кр.`;
            const group = payment.metadata && payment.metadata.vkGroup;
            try {
                if (String(accepted.userId).startsWith('-')) {
                    await vk.notify(accepted.userId, paidText, group || '');
                } else {
                    await bot.telegram.sendMessage(
                        accepted.userId,
                        `🎉 *Оплата успешно получена!*\n\n➕ Начислено: *${accepted.credits} кредитов*\n💳 Баланс: *${credited.balance} кредитов*`,
                        { parse_mode: 'Markdown' }
                    );
                }
            } catch (err) {
                try {
                    await db.note('pay', `ЮKassa: кредиты начислены, сообщение в чат не ушло (${accepted.userId})`);
                } catch (e) {}
            }
            return res.status(200).send('OK');
        });
    }

    // Бот обращается к боту (ответ на обращение из админки, рассылка и т.п.) через app.locals.
    if (app) app.locals.bot = bot;

    function channelKeyboard() {
        return Markup.inlineKeyboard([
            [Markup.button.url('Подписаться на канал', channel.CHANNEL_URL)],
            [Markup.button.callback('Я подписался', 'sub_check')]
        ]);
    }

    async function requireChannel(ctx) {
        const gate = await channel.subscribed(ctx.telegram, ctx.from.id);
        if (gate.ok) return true;
        const text = 'Чтобы пользоваться ботом, подпишитесь на канал НейроЯга. После подписки нажмите «Я подписался».';
        if (ctx.callbackQuery) {
            try { await ctx.answerCbQuery('Нужна подписка на канал'); } catch (e) {}
        }
        try { await ctx.reply(text, channelKeyboard()); } catch (e) {}
        return false;
    }

    // Register incoming photo updates before asynchronous access checks so a quick
    // follow-up prompt cannot overtake the album. Only enqueue files after access checks.
    const arriving = new Map();
    bot.use(async (ctx, next) => {
        if (!ctx.from || !ctx.chat || !ctx.message || ctx.from.is_bot) return next();
        const key = mediaSlot(ctx);
        const prev = arriving.get(key);
        if (!ctx.message.photo && !ctx.message.document) {
            if (prev) await prev;
            return next();
        }
        let release;
        const current = new Promise(resolve => { release = resolve; });
        arriving.set(key, current);
        try {
            if (prev) await prev;
            return await next();
        } finally {
            release();
            if (arriving.get(key) === current) arriving.delete(key);
        }
    });

    bot.use(async (ctx, next) => {
        if (!ctx.from || ctx.from.is_bot) return next();
        if (auth.isAdminId(ctx.from.id)) return next();
        if (!(await maintenance.isOn())) return next();
        if (ctx.callbackQuery) {
            try { await ctx.answerCbQuery('Идёт обновление'); } catch (e) {}
        }
        try { await ctx.reply(maintenance.NOTICE); } catch (e) {}
    });

    bot.use(async (ctx, next) => {
        if (!ctx.from || ctx.from.is_bot) return next();
        if (ctx.callbackQuery && ctx.callbackQuery.data === 'sub_check') return next();
        if (!(await requireChannel(ctx))) return;
        return next();
    });

    bot.action('sub_check', async (ctx) => {
        channel.clear(ctx.from.id);
        const gate = await channel.subscribed(ctx.telegram, ctx.from.id);
        if (!gate.ok) {
            try { await ctx.answerCbQuery('Подписки пока нет'); } catch (e) {}
            await ctx.reply('Подписки на канал ещё нет. Откройте канал, подпишитесь и нажмите кнопку ещё раз.', channelKeyboard());
            return;
        }
        try { await ctx.answerCbQuery('Подписка есть'); } catch (e) {}
        menuRefreshed.add(ctx.from.id);
        await ctx.reply('Подписка есть. Выберите задачу на клавиатуре.', mainKeyboard(ctx.from.id));
    });

    bot.use(async (ctx, next) => {
        const text = ctx.message?.text;
        const userId = ctx.from?.id;
        if (userId && (MENU_TEXTS.includes(text) || text?.startsWith('✅ '))) {
            userTransfer.delete(userId);
            if (chatMenu.TASKS.includes(text) || text === chatMenu.HELP) menuRefreshed.add(userId);
            if (shouldSendMenuRefresh(userId, text)) {
                try { await ctx.reply('Выберите задачу на клавиатуре. Все текстовые модели теперь в «Тексте».', mainKeyboard(userId)); }
                catch (e) { menuRefreshed.delete(userId); }
            }
        }
        return next();
    });

    bot.start(async (ctx) => {
        leaveInput(ctx.from.id);
        userPendingRatio.delete(ctx.from.id);
        if (await db.isBlocked(ctx.from.id)) {
            await ctx.reply('Доступ к боту ограничен. Напишите в поддержку, если это ошибка.');
            return;
        }
        const username = ctx.from.username ? '@' + ctx.from.username : ctx.from.first_name;
        await db.ensureUser(ctx.from.id, username);
        await showHome(ctx);
        const templateId = share.parseStart(ctx.startPayload);
        if (templateId) await openSharedTemplate(ctx, templateId);
        try {
            await ctx.telegram.setChatMenuButton({
                chat_id: ctx.chat.id,
                menu_button: { type: 'web_app', text: 'Кабинет', web_app: { url: webappUrlFor(ctx.from.id) } }
            });
        } catch (e) {}
    });

    bot.command('menu', showHome);
    bot.command('models', ctx => showModels(ctx, 'home'));
    bot.command('help', showHelp);
    bot.command('cancel', async ctx => {
        mediaGroupBuffers.clear(mediaSlot(ctx));
        userPendingPhotos.delete(mediaSlot(ctx));
        userPendingAvatar.delete(ctx.from.id);
        await showHome(ctx);
    });
    for (const [section, label] of Object.entries(chatMenu.SECTIONS)) {
        bot.hears(label, ctx => showModels(ctx, section));
    }
    bot.hears(['💳 Баланс', '💳 Мой баланс'], showBalance);
    bot.hears(['🤖 Модель', '✨ Модель', '🤖 Выбрать модель ИИ', '🤖 Модели', '🤖 Сменить модель'],
        ctx => showModels(ctx, 'home'));

    function navigate(trigger, handler) {
        bot.action(trigger, async ctx => {
            try { await ctx.answerCbQuery(); } catch (e) {}
            return handler(ctx);
        });
    }
    async function resetNeon(ctx) {
        try { await require('./neon-ledger').reset(db.pool,ctx.from.id,neonRoom(ctx)); }
        catch (_) { return ctx.reply('Не удалось сбросить память. Попробуйте ещё раз.'); }
        return ctx.reply('Начат новый диалог Gemini 4 Neon. Предыдущие сообщения больше не входят в запрос.');
    }
    navigate('neon_reset',resetNeon);
    navigate('text_reset', async ctx => {
        try { await require('./text-memory').reset(db.pool, ctx.from.id, neonRoom(ctx)); }
        catch (_) { return ctx.reply('Не удалось начать новый чат. Попробуйте ещё раз.'); }
        return ctx.reply('Начат новый чат. Предыдущие сообщения больше не входят в запрос.');
    });
    bot.command('newchat', async ctx => {
        const current = catalog.getModel(await db.getCurrentModel(ctx.from.id));
        if (!current || current.key === neon.key) return resetNeon(ctx);
        if (current.kind !== 'text') return resetNeon(ctx);
        try { await require('./text-memory').reset(db.pool, ctx.from.id, neonRoom(ctx)); }
        catch (_) { return ctx.reply('Не удалось начать новый чат. Попробуйте ещё раз.'); }
        return ctx.reply('Начат новый чат. Предыдущие сообщения больше не входят в запрос.');
    });
    navigate('nav_menu', showHome);
    navigate('nav_help', showHelp);
    navigate('nav_balance', showBalance);
    navigate('nav_more', ctx => {
        leaveInput(ctx.from.id);
        return screen(ctx, 'Сайт, канал и другие боты НейроЯги', moreKeyboard());
    });
    navigate(/^models_(.+)$/, ctx => showModels(ctx, ctx.match[1]));
    navigate(/^noop_.+$/, ctx => showModels(ctx, 'home'));
    navigate('nav_topup', showTopup);
    navigate('nav_transfer', showTransferMenu);
    navigate('cancel_topup', async ctx => {
        userAwaitingEmail.delete(ctx.from.id);
        return screen(ctx, 'Ввод данных для оплаты отменён.', Markup.inlineKeyboard([balanceBack()]));
    });

    bot.action('nav_support', async (ctx) => {
        await replySupportNav(ctx);
    });

    bot.action('nav_write', async (ctx) => {
        await replySupportWrite(ctx);
    });

    bot.hears(['💰 Пополнить', '💰 Пополнить баланс', '➕ Пополнить'], showTopup);

    bot.hears(['↔️ Перенос', 'Перенос'], async (ctx) => {
        await showTransferMenu(ctx);
    });

    bot.hears('Во ВК', async (ctx) => {
        await beginVkMove(ctx);
    });

    bot.hears(['📢 Канал', 'Канал'], async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        await ctx.reply(
            'Канал НейроЯга: новости, шаблоны и работы подписчиков.',
            Markup.inlineKeyboard([[Markup.button.url('Открыть канал', channel.CHANNEL_URL)]])
        );
    });

    bot.hears(['Ещё боты', 'Еще боты', 'ВК', 'Макс'], async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        await ctx.reply(
            'Ещё боты НейроЯги. Это отдельные боты: им можно писать, как этому. Это не группы и не сообщества.',
            otherBotsKeyboard()
        );
    });

    bot.hears('Ещё', async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        await ctx.reply(`${crumb('🏠 Меню', 'Ещё')}`, moreKeyboard());
    });

    bot.hears('Сайт', async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        const url = siteUrl();
        await ctx.reply(
            `Сайт НейроЯги: кабинет, лента и оплата.\n${url}`,
            Markup.inlineKeyboard([[Markup.button.url('Открыть сайт', url)]])
        );
    });

    bot.hears(['↗️ На сайт', 'На сайт'], async (ctx) => {
        await beginTransfer(ctx);
    });

    bot.hears(['↙️ С сайта', 'С сайта'], async (ctx) => {
        await beginPull(ctx);
    });

    bot.hears('💬 Поддержка', async (ctx) => {
        await replySupport(ctx);
    });

    bot.action('cancel_support', async (ctx) => {
        userAwaitingSupport.delete(ctx.from.id);
        await ctx.answerCbQuery('Отменено');
        try { await ctx.editMessageText('❌ Обращение в поддержку отменено.'); } catch (e) {}
    });

    bot.hears([chatMenu.HELP, 'ℹ Справка', 'ℹ️ Справка', '❓ Справка'], showHelp);

    bot.action('vk_move_start', async (ctx) => {
        await ctx.answerCbQuery();
        await beginVkMove(ctx);
    });

    bot.action('vk_move_yes', async (ctx) => {
        const state = userTransfer.get(ctx.from.id);
        if (!state || state.dir !== 'vk' || state.step !== 'confirm' || !state.vkAccount || !(state.amount > 0)) {
            await ctx.answerCbQuery('Начните перенос заново');
            return;
        }
        userTransfer.delete(ctx.from.id);
        const moved = await bridge.moveCredits(db, {
            fromId: String(ctx.from.id),
            toId: state.vkAccount,
            amount: state.amount,
            takeReason: `Перенос во ВК ${state.vkShown}`,
            giveReason: 'Перенос из Telegram'
        });
        await ctx.answerCbQuery(moved.ok ? 'Готово' : 'Не вышло');
        const text = moved.ok
            ? `Перенесли ${state.amount} кр. во ВК ${state.vkShown}. В Telegram осталось ${moved.balance} кр.`
            : moved.error;
        try { await ctx.editMessageText(text); } catch (e) { await ctx.reply(text); }
        if (moved.ok) {
            try { await vk.notify(state.vkAccount, `Из Telegram перенесли ${state.amount} кр. Они уже на балансе ВК.`); } catch (e) {}
        }
    });

    bot.action('transfer_start', async (ctx) => {
        await ctx.answerCbQuery();
        await beginTransfer(ctx);
    });

    bot.action('pull_start', async (ctx) => {
        await ctx.answerCbQuery();
        await beginPull(ctx);
    });

    bot.action('transfer_cancel', async (ctx) => {
        userTransfer.delete(ctx.from.id);
        await ctx.answerCbQuery('Отменено');
        try { await ctx.editMessageText('Перенос отменён. Кредиты остались в боте.'); } catch (e) {}
    });

    bot.action(/^transfer_amt_(.+)$/, async (ctx) => {
        const state = userTransfer.get(ctx.from.id);
        if (!state || !state.email) {
            await ctx.answerCbQuery('Начните перенос заново');
            return;
        }
        const balance = await getUserBalance(ctx.from.id);
        const raw = ctx.match[1];
        const amount = raw === 'all' ? Math.floor(balance) : parseInt(raw, 10);
        if (!(amount > 0) || amount > balance) {
            await ctx.answerCbQuery('Недостаточно кредитов');
            return;
        }
        state.amount = amount;
        state.step = 'confirm';
        await ctx.answerCbQuery();
        try {
            await ctx.editMessageText(
                withHere(crumb('🏠 Меню', '↔️ Перенос', 'На сайт'),
                    `Перенести ${amount} кр. на ${state.email}?\nОни спишутся в боте и появятся на сайте.`),
                confirmKeyboard()
            );
        } catch (e) {}
    });

    bot.action('transfer_yes', async (ctx) => {
        const state = userTransfer.get(ctx.from.id);
        if (!state || state.step !== 'confirm' || !state.email || !(state.amount > 0)) {
            await ctx.answerCbQuery('Начните перенос заново');
            return;
        }
        userTransfer.delete(ctx.from.id);
        await ctx.answerCbQuery('Переносим');
        try { await ctx.editMessageText('Переносим кредиты на сайт…'); } catch (e) {}
        const result = await transferApi.transfer({
            userId: ctx.from.id,
            email: state.email,
            credits: state.amount
        });
        const text = result.ok
            ? `Готово.\n\nНа сайте ${result.email}: ${result.siteCredits} кр.\nВ боте осталось: ${result.balance} кр.`
            : result.error;
        try { await ctx.editMessageText(text); } catch (e) { await ctx.reply(text); }
        await ctx.reply('Меню:', mainKeyboard(ctx.from.id));
    });

    bot.action(/^pull_amt_(.+)$/, async (ctx) => {
        const state = userTransfer.get(ctx.from.id);
        if (!state || state.dir !== 'in' || !state.email) {
            await ctx.answerCbQuery('Начните перенос заново');
            return;
        }
        const raw = ctx.match[1];
        const cap = Number(state.siteBalance) || 0;
        const amount = raw === 'all' ? cap : parseInt(raw, 10);
        if (!(amount > 0) || (cap && amount > cap)) {
            await ctx.answerCbQuery('Недостаточно кредитов на сайте');
            return;
        }
        state.amount = amount;
        state.step = 'confirm';
        await ctx.answerCbQuery();
        try {
            await ctx.editMessageText(
                withHere(crumb('🏠 Меню', '↔️ Перенос', 'С сайта'),
                    `Перенести ${amount} кр. с ${state.email} в бот?\nОни спишутся на сайте и появятся здесь.`),
                pullConfirmKeyboard()
            );
        } catch (e) {}
    });

    bot.action('pull_yes', async (ctx) => {
        const state = userTransfer.get(ctx.from.id);
        if (!state || state.dir !== 'in' || state.step !== 'confirm' || !state.email || !state.password || !(state.amount > 0)) {
            await ctx.answerCbQuery('Начните перенос заново');
            return;
        }
        const job = { email: state.email, password: state.password, amount: state.amount };
        userTransfer.delete(ctx.from.id);
        await ctx.answerCbQuery('Переносим');
        try { await ctx.editMessageText('Переносим кредиты с сайта…'); } catch (e) {}
        const result = await transferApi.transferFromSite({
            userId: ctx.from.id,
            email: job.email,
            password: job.password,
            credits: job.amount
        });
        const text = result.ok
            ? `Готово.\n\nВ боте сейчас: ${result.balance} кр.\nНа сайте ${result.email} осталось: ${result.siteCredits} кр.`
            : result.error;
        try { await ctx.editMessageText(text); } catch (e) { await ctx.reply(text); }
        await ctx.reply('Меню:', mainKeyboard(ctx.from.id));
    });

    navigate('action_choose_ai', ctx => showModels(ctx, 'home'));

    bot.action(/^set_model_(.+)$/, async (ctx) => {
        const model = catalog.getModel(ctx.match[1]);
        if (!model) {
            try { await ctx.answerCbQuery('Модель недоступна. Выберите другую.'); } catch (e) {}
            return showModels(ctx, 'home');
        }
        if (!await db.setCurrentModel(ctx.from.id, model.key)) {
            const message = 'Не удалось сменить модель. Попробуйте ещё раз.';
            try { await ctx.answerCbQuery(message, { show_alert: true }); }
            catch (e) { await ctx.reply(message); }
            return;
        }
        leaveInput(ctx.from.id);
        if (userPendingPhotos.get(mediaSlot(ctx))?.failed) userPendingPhotos.delete(mediaSlot(ctx));
        const pending = userPendingRatio.get(ctx.from.id);
        if (pending && pending.modelKey !== model.key) userPendingRatio.delete(ctx.from.id);
        try { await ctx.answerCbQuery('Выбрано · ' + model.short); } catch (e) {}
        const { text, keyboard } = chatMenu.selectedScreen(model);
        return screen(ctx, text, keyboard);
    });

    navigate('action_buy_credits', showTopup);

    bot.action(/^buy_pkg_(.+)$/, async (ctx) => {
        const pkg = catalog.getPackage(ctx.match[1]);
        if (!pkg) return ctx.answerCbQuery('⚠️ Пакет не найден');
        await ctx.answerCbQuery();
        leaveInput(ctx.from.id);
        userAwaitingEmail.set(ctx.from.id, { pkgId: pkg.id, attemptId: crypto.randomUUID() });
        await ctx.reply(
            withHere(crumb('🏠 Меню', '➕ Пополнить'),
                `✉ Вы выбрали: *${pkg.title}* (${pkg.price} ₽).\n\nЕсли есть промокод, напишите его. Если нет — сразу почту для чека.`),
            { parse_mode: 'Markdown', ...cancelTopupKeyboard() }
        );
    });

    function rowsOf(buttons, size) {
        const rows = [];
        for (let i = 0; i < buttons.length; i += size) rows.push(buttons.slice(i, i + size));
        return rows;
    }

    async function askOptions(ctx, userId) {
        const job = userPendingRatio.get(userId);
        const model = job && catalog.getModel(job.modelKey);
        if (!job || !model) {
            userPendingRatio.delete(userId);
            return ctx.reply('⚠️ Запрос устарел. Отправьте его ещё раз.');
        }
        if (model.key === banana3.key) {
            const view = bananaPicker.render(model, job);
            return screen(ctx, view.text, view.keyboard);
        }
        const attached = photoInput.label(job.fileBuffers, model);
        const qualities = model.qualities || [];
        if (qualities.length > 1 && !job.quality) {
            const buttons = qualities.map(q => {
                const price = q.perSec ? `${catalog.applyPrice(model, q.cost)} кр/сек` : `${catalog.quote(model, { quality: q.id })} кр`;
                return Markup.button.callback(`${q.name} · ${price}`, `optq_${q.id}`);
            });
            buttons.push(Markup.button.callback('❌ Отмена', 'optq_cancel'));
            return ctx.reply(`🎚 Режим · ${model.name}${attached}`, Markup.inlineKeyboard(rowsOf(buttons, 1)));
        }
        if ((model.durations || []).length > 1 && !job.duration) {
            const buttons = model.durations.map(d => {
                const price = catalog.quote(model, { duration: d, quality: job.quality || model.quality });
                return Markup.button.callback(`${d} сек · ${price} кр`, `optd_${d}`);
            });
            buttons.push(Markup.button.callback('❌ Отмена', 'optd_cancel'));
            return ctx.reply(`⏱ Длина · ${model.name}${attached}`, Markup.inlineKeyboard(rowsOf(buttons, 2)));
        }
        if (model.ratio && !model.noAspect && !job.aspect) {
            const aspects = (model.aspects && model.aspects.length) ? model.aspects : catalog.RATIOS;
            const buttons = aspects.map(a => Markup.button.callback(a, `brat_ratio_${a}`));
            if (!model.aspects) buttons.push(Markup.button.callback('Авто', 'brat_ratio_auto'));
            buttons.push(Markup.button.callback('❌ Отмена', 'brat_ratio_cancel'));
            return ctx.reply(`📐 Формат · ${model.name}${attached}`, Markup.inlineKeyboard(rowsOf(buttons, 3)));
        }
        const ready = job;
        userPendingRatio.delete(userId);
        return executeGeneration(ctx, ready);
    }

    bot.action(/^nb3:([0-9a-f]+):(.+)$/, async ctx => {
        const userId = ctx.from.id;
        const job = userPendingRatio.get(userId);
        if (job && job.slot !== mediaSlot(ctx)) return ctx.answerCbQuery('Откройте исходный чат.');
        if (mediaGroupBuffers.has(mediaSlot(ctx))) return ctx.answerCbQuery('Ещё загружаю фото. Дождитесь обновлённого меню.');
        const action = bananaPicker.choose(job, ctx.match[1], ctx.match[2]);
        if (action === 'stale') {
            return ctx.answerCbQuery('Эта кнопка устарела. Используйте последнее сообщение.');
        }
        if (action !== 'show') userPendingRatio.delete(userId);
        try { await ctx.answerCbQuery(); } catch (e) {}
        if (action === 'cancel') return screen(ctx, 'Создание отменено. Кредиты не списаны.');
        if (action === 'show') {
            if (userPendingRatio.get(userId) === job) return askOptions(ctx, userId);
            return;
        }
        try { await ctx.editMessageReplyMarkup({inline_keyboard: []}); } catch (e) {}
        return executeGeneration(ctx, job);
    });

    async function takeOption(ctx, field, value) {
        const userId = ctx.from.id;
        if (mediaGroupBuffers.has(mediaSlot(ctx))) return ctx.answerCbQuery('Ещё загружаю фото. Дождитесь обновлённого меню.');
        if (userPendingRatio.has(userId) && userPendingRatio.get(userId).slot !== mediaSlot(ctx)) return ctx.answerCbQuery('Откройте исходный чат.');
        if (userPendingRatio.get(userId)?.modelKey === banana3.key) return ctx.answerCbQuery('Эта кнопка устарела.');
        if (value === 'cancel') {
            userPendingRatio.delete(userId);
            await ctx.answerCbQuery('Отменено');
            try { await ctx.editMessageText('❌ Генерация отменена.'); } catch (e) {}
            return;
        }
        const pending = userPendingRatio.get(userId);
        if (!pending) {
            await ctx.answerCbQuery('Запрос устарел');
            try { await ctx.editMessageText('⚠️ Время ожидания истекло. Отправьте запрос заново.'); } catch (e) {}
            return;
        }
        pending[field] = field === 'duration' ? Number(value) : value;
        await ctx.answerCbQuery('Принято');
        try { await ctx.deleteMessage(); } catch (e) {}
        await askOptions(ctx, userId);
    }

    bot.action(/^optq_(.+)$/, async (ctx) => { await takeOption(ctx, 'quality', ctx.match[1]); });
    bot.action(/^optd_(\d+|cancel)$/, async (ctx) => { await takeOption(ctx, 'duration', ctx.match[1]); });
    bot.action(/^brat_ratio_(.+)$/, async (ctx) => { await takeOption(ctx, 'aspect', ctx.match[1]); });

    async function executeGeneration(ctx, job) {
        const userId = ctx.from.id;
        const fileBuffers = job.fileBuffers || [];
        const aspectRatio = job.aspect && job.aspect !== 'auto' ? job.aspect : null;
        let prepared;
        try {
            prepared = await gen.prepare({
                userId,
                modelKey: job.modelKey,
                hasImage: fileBuffers.length > 0,
                hasText: !!(job.prompt && job.prompt.trim()),
                duration: job.duration,
                quality: job.quality,
                audioSeconds: job.audioSeconds
            });
        } catch (e) {
            const shown = catalog.quote(catalog.getModel(job.modelKey) || { cost: 0 }, job);
            console.error('Подготовка генерации:', e.message);
            if (e.code === 'no_credits') return notLowBalance(ctx, catalog.getModel(job.modelKey) || { cost: shown }, shown);
            return ctx.reply(`⚠️ ${gen.userMessage(e)}`);
        }
        if (job.modelKey === banana3.key && prepared.price !== job.confirmedPrice) {
            return ctx.reply('Цена изменилась. Отправьте запрос заново, чтобы проверить новую цену. Кредиты не списаны.');
        }
        if (gen.isBusy(userId)) {
            return ctx.reply('⏳ Подождите, нейросеть ещё отвечает на предыдущий запрос.');
        }
        const notes = [];
        if (aspectRatio) notes.push(`📐 ${aspectRatio}`);
        if (job.duration) notes.push(`⏱ ${job.duration} сек`);
        const progress = chatProgress.create(prepared.model, job.quality);
        const waitMessage = progress
            ? await ctx.reply(progress.initial)
            : await ctx.reply('⏳ *Генерирую ответ...*', { parse_mode: 'Markdown' });
        progress?.watch(text => ctx.telegram.callApi('editMessageText', {
            chat_id: ctx.chat.id, message_id: waitMessage.message_id, text
        }, { signal: AbortSignal.timeout(4000) }));
        async function endWait(outcome) {
            if (progress) return progress.finish(outcome);
            try { await ctx.deleteMessage(waitMessage.message_id); } catch (e) {}
        }
        try {
            const result = await gen.run({
                userId,
                room: neonRoom(ctx), requestId: ctx.message?.message_id || ctx.update?.update_id,
                onStage: progress?.stage,
                prompt: job.prompt,
                model: prepared.model,
                plugin: prepared.plugin,
                fileBuffer: fileBuffers.length === 1 ? fileBuffers[0] : null,
                fileBuffers,
                aspectRatio,
                duration: job.duration,
                quality: job.quality,
                ...(job.background ? { tune: { background: job.background } } : {}),
                audioBuffer: job.audioBuffer,
                audioMime: job.audioMime,
                audioSeconds: job.audioSeconds
            });
            if (progress) progress.stage('sending');
            else await endWait();
            try {
                await sendResult(ctx, result, notes.length ? notes.join(' | ') + ' | ' : '');
                await progress?.finish('sent');
            } catch (error) {
                await progress?.finish('delivery');
                console.error('gen delivery');
                try {
                    const extra = deliveryMissedExtra(ctx.from.id, result);
                    if (extra) await ctx.reply(deliveryMissedText(result), extra);
                    else await ctx.reply(deliveryMissedText(result));
                } catch (err) {}
            }
            return;
        } catch (error) {
            await endWait('error');
            const { QUIET_ERROR } = gen;
            const shown = gen.userMessage(error);
            if (shown === QUIET_ERROR) db.note('gen', `${job.modelKey}: ${error.message || 'ошибка'}`).catch(() => {});
            if (error.code === 'no_credits') return notLowBalance(ctx, prepared.model, prepared.price);
            await ctx.reply(`⚠️ ${gen.userMessage(error)}`);
        }
    }

    async function collectAndGenerate(ctx, contexts, files = []) {
        const userId = ctx.from.id;
        if (await db.isBlocked(userId)) {
            return ctx.reply('Доступ ограничен. Генерации для этого аккаунта выключены.');
        }
        const list = contexts || [ctx];
        let prompt = '';
        for (const c of list) {
            const t = c.message?.text || c.message?.caption;
            if (t) { prompt = t; break; }
        }
        let modelKey = (await db.getCurrentModel(userId)) || catalog.defaultModelKey();
        if (!catalog.getModel(modelKey)) {
            if (modelKey === neon.key) return showModels(ctx, 'text');
            if (modelKey === banana3.key) return showModels(ctx, 'image');
            modelKey = catalog.defaultModelKey();
            await db.setCurrentModel(userId, modelKey);
        }
        const model = catalog.getModel(modelKey);
        const voiceModel = model.key === 'qwen3-tts' || model.key === 'qwen3-tts-flash';
        const isBanana3 = model.key === banana3.key;
        if (model.metered) {
            try { neon.question(prompt); } catch (error) { return ctx.reply(gen.userMessage(error)); }
        } else if (isBanana3 && prompt.trim()) {
            try { banana3.validate({prompt}); } catch (error) { return ctx.reply(gen.userMessage(error)); }
        } else if (!voiceModel && prompt.length > 3500) {
            return ctx.reply(`⚠️ Слишком длинный запрос (${prompt.length}). Лимит — 3500 символов.`);
        }

        const slot = mediaSlot(ctx);
        const fileBuffers = files.slice();
        let audioBuffer = null;
        let audioMime = null;
        let audioSeconds = 0;
        for (const c of list) {
            const voice = c.message?.voice || c.message?.audio;
            if (isBanana3 && voice) return ctx.reply('Пришлите текст или изображение с подписью.');
            if (voice && !audioBuffer) {
                audioBuffer = await getTelegramFileBuffer(ctx, voice.file_id);
                audioMime = c.message.voice ? 'audio/ogg' : (voice.mime_type || 'audio/mpeg');
                audioSeconds = Number(voice.duration) || 0;
            }
        }
        const held = userPendingPhotos.get(slot);
        if (!fileBuffers.length && held?.failed) return ctx.reply('Пришлите весь набор фото заново или нажмите /cancel. Кредиты не списаны.');
        if (!model.audio && held && Date.now() - held.at < 10 * 60 * 1000 && held.fileBuffers?.length) {
            fileBuffers.unshift(...held.fileBuffers);
        }
        userPendingPhotos.delete(slot);
        const open = userPendingRatio.get(userId);
        const append = !prompt.trim() && files.length && !model.audio && open?.modelKey === modelKey &&
            open.slot === slot && Date.now() - open.at < 10 * 60 * 1000;
        if (append) fileBuffers.unshift(...open.fileBuffers);
        const issue = photoInput.problem(model, fileBuffers.length);
        if (issue) {
            userPendingRatio.delete(userId);
            userPendingAvatar.delete(userId);
            return ctx.reply(issue);
        }
        if (append) {
            open.fileBuffers = fileBuffers;
            return askOptions(ctx, userId);
        }
        if (!model.audio && !prompt.trim() && fileBuffers.length) {
            userPendingPhotos.set(slot, {fileBuffers, at:Date.now()});
            expireBananaInput(userPendingPhotos, slot);
            const line = fileBuffers.length > 1
                ? 'Фото получил: ' + fileBuffers.length + '. Напишите, что сделать с этими кадрами.'
                : 'Фото получил. Напишите, что сделать с этим кадром.';
            return ctx.reply(line);
        }

        if (model.audio) {
            if (fileBuffers.length && audioBuffer) {
                userPendingAvatar.delete(userId);
            } else if (fileBuffers.length && !audioBuffer) {
                userPendingAvatar.set(userId, { slot, fileBuffers: fileBuffers.slice(), prompt, at: Date.now() });
                return ctx.reply('Фото получил. Теперь отправьте голосовое — человек на фото его произнесёт.');
            } else if (!fileBuffers.length && audioBuffer) {
                const saved = userPendingAvatar.get(userId);
                if (!saved || saved.slot !== slot || Date.now() - saved.at > 10 * 60 * 1000) {
                    userPendingAvatar.delete(userId);
                    return ctx.reply('⚠️ Говорящее фото: сначала отправьте фото, затем голосовое сообщение.');
                }
                fileBuffers.push(...saved.fileBuffers);
                if (!prompt.trim() && saved.prompt) prompt = saved.prompt;
                userPendingAvatar.delete(userId);
            } else {
                return ctx.reply('⚠️ Говорящее фото: отправьте фото, затем голосовое сообщение.');
            }
        } else if (model.image === 'required' && fileBuffers.length === 0) {
            return ctx.reply('⚠️ Для выбранной модели нужно прикрепить фото (с подписью-промптом).');
        } else if (model.image === 'forbidden' && !prompt.trim()) {
            return ctx.reply('⚠️ Эта модель работает только по тексту.');
        } else if (model.image !== 'required' && !prompt.trim() && fileBuffers.length === 0) {
            return ctx.reply('⚠️ Отправьте текст запроса или прикрепите фото.');
        }

        const needsChoice = (model.qualities || []).length > 1 || (model.durations || []).length > 1 || (model.ratio && !model.noAspect);
        const job = { slot, at:Date.now(), prompt, fileBuffers, modelKey, audioBuffer, audioMime, audioSeconds, quality: null, duration: null, aspect: null };
        if (needsChoice) {
            userPendingRatio.set(userId, job);
            if (isBanana3 || fileBuffers.length) expireBananaInput(userPendingRatio, userId);
            return askOptions(ctx, userId);
        }
        await executeGeneration(ctx, job);
    }

    const handleTextMessage = async (ctx) => {
        const text = ctx.message?.text || '';
        if (MENU_TEXTS.includes(text) || text.startsWith('✅ ')) return;
        const userId = ctx.from.id;
        if (await db.isBlocked(userId)) {
            return ctx.reply('Доступ ограничен. Генерации для этого аккаунта выключены.');
        }

        // Ответ администратора на обращение через reply в чате бота.
        if (auth.isAdminId(userId) && ctx.message.reply_to_message) {
            const repliedText = ctx.message.reply_to_message.text || '';
            const match = repliedText.match(/ID:\s*`?(\d+)`?/);
            if (match && match[1]) {
                try {
                    await bot.telegram.sendMessage(match[1], `💬 *Ответ поддержки:*\n\n${text}`, { parse_mode: 'Markdown' });
                    await ctx.reply('✅ Ответ доставлен пользователю.');
                } catch (err) {
                    await ctx.reply(`❌ Не удалось отправить: ${err.message}`);
                }
                return;
            }
        }

        if (userTransfer.has(userId)) {
            await handleTransferText(ctx, text);
            return;
        }

        if (userAwaitingSupport.has(userId)) {
            userAwaitingSupport.delete(userId);
            const username = ctx.from.username ? '@' + ctx.from.username : ctx.from.first_name;
            try { await db.createTicket(userId, username, text, 'bot'); } catch (e) {}
            const msg = `🚨 *Новое обращение в поддержку!*\n\n👤 ${ctx.from.first_name || 'Пользователь'} (ID: \`${userId}\`)\n💬 ${text}`;
            for (const adminId of auth.adminIds()) {
                try { await bot.telegram.sendMessage(adminId, msg, { parse_mode: 'Markdown' }); } catch (e) {}
            }
            await ctx.reply('✅ Сообщение отправлено в поддержку. Ответ придёт в этот чат.');
            return;
        }

        if (userAwaitingEmail.has(userId)) {
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            const waiting = userAwaitingEmail.get(userId);
            const pkgId = waiting && typeof waiting === 'object' ? waiting.pkgId : waiting;
            if (!emailRegex.test(text)) {
                const code = promo.normalizeCode(text);
                if (code && code === String(text || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')) {
                    const shown = await promo.canUse(code, String(userId), pkgId);
                    if (!shown.ok) return ctx.reply(shown.error);
                    userAwaitingEmail.set(userId, { pkgId, code, pay: shown.pay, attemptId: crypto.randomUUID() });
                    return ctx.reply(withHere(crumb('🏠 Меню', '➕ Пополнить'), `Промокод принят. К оплате ${shown.pay} ₽ вместо ${shown.full} ₽. Напишите почту для чека.`), cancelTopupKeyboard());
                }
            }
            if (emailRegex.test(text)) {
                const pkg = catalog.getPackage(pkgId);
                const picked = waiting && typeof waiting === 'object' ? waiting : {};
                userAwaitingEmail.delete(userId);
                if (!pkg) return ctx.reply('⚠️ Пакет не найден, выберите заново.');
                let amount = pkg.price;
                let promoId = 0;
                if (picked.code) {
                    const deal = await promo.take(picked.code, userId, pkg.id);
                    if (!deal.ok) {
                        userAwaitingEmail.set(userId, { pkgId: pkg.id, attemptId: picked.attemptId });
                        return ctx.reply(deal.error);
                    }
                    amount = deal.pay;
                    promoId = deal.id;
                }
                await ctx.reply(`⏳ Генерирую ссылку на оплату для ${text}...`);
                let attemptId = picked.attemptId;
                if (picked.attemptFor && picked.attemptFor !== text) attemptId = crypto.randomUUID();
                const paymentUrl = await createYookassaPayment(amount, `Покупка ${pkg.title}`, text, {
                    userId: String(userId),
                    credits: String(pkg.credits),
                    promo: promoId ? String(promoId) : ''
                }, attemptId);
                if (paymentUrl) {
                    const sum = amount === pkg.price ? `${pkg.price} ₽` : `${amount} ₽ вместо ${pkg.price} ₽`;
                    return ctx.reply(
                        `💳 Ссылка на оплату готова! ${sum}\n\nЧек придёт на *${text}*.\nНажмите кнопку ниже:`,
                        { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.url('🔗 Оплатить в ЮKassa', paymentUrl)]]) }
                    );
                }
                if (promoId) await promo.giveBack(promoId, userId);
                userAwaitingEmail.set(userId, { pkgId: pkg.id, code: picked.code || '', pay: amount, attemptId, attemptFor: text });
                return ctx.reply('⚠️ Не удалось сформировать ссылку. Попробуйте позже.');
            }
            userAwaitingEmail.delete(userId);
        }

        if (mediaGroupBuffers.has(mediaSlot(ctx))) return queueAlbum(ctx);
        await collectAndGenerate(ctx);
    };

    function queueAlbum(ctx) {
        const key = mediaSlot(ctx);
        const fail = note => {
            userPendingPhotos.set(key, {failed:true, at:Date.now()});
            expireBananaInput(userPendingPhotos, key);
            userPendingRatio.delete(ctx.from.id);
            userPendingAvatar.delete(ctx.from.id);
            return ctx.reply(note);
        };
        mediaGroupBuffers.add(key, async () => {
            const m = ctx.message;
            const picture = m.photo?.at(-1) || m.document;
            if (!picture) return {ctx};
            let buffer = await getTelegramFileBuffer(ctx, picture.file_id);
            if (!buffer?.length) buffer = await getTelegramFileBuffer(ctx, picture.file_id);
            return {ctx, picture:true, buffer};
        }, 1200, async items => {
            items.sort((a,b) => a.ctx.message.message_id - b.ctx.message.message_id);
            const list = items.map(i => i.ctx);
            const albums = new Set(list.map(c => c.message.media_group_id).filter(Boolean));
            const captions = list.filter(c => c.message.caption?.trim());
            if (albums.size > 1 && captions.length > 1) {
                return fail('Получил разные альбомы с подписями. Пришлите их по одному. Кредиты не списаны.');
            }
            const pictures = items.filter(i => i.picture);
            const files = pictures.map(i => i.buffer).filter(b => b?.length);
            console.log('Telegram: вложений с фото ' + pictures.length + ', загружено ' + files.length);
            if (files.length !== pictures.length) return fail(photoInput.missing(files.length, pictures.length));
            return collectAndGenerate(list[0], list, files);
        }, () => fail('Не удалось загрузить все фото. Пришлите их заново. Кредиты не списаны.'));
    }

    // Данные из Mini App (web_app keyboard button). Основной канал — HTTP API, но шаблоны/оплата приходят сюда.
    bot.on('message', async (ctx, next) => {
        const raw = ctx.message?.web_app_data?.data;
        if (!raw) return next();
        if (await db.isBlocked(ctx.from.id)) return ctx.reply('Доступ ограничен.');
        let payload = null;
        try { payload = JSON.parse(raw); } catch (e) { payload = {}; }
        if (payload.action === 'run_template') {
            await ctx.reply('Шаблон запускается в кабинете. Текст запроса в чат не отправляется.');
            return;
        }
        if (payload.action === 'buy_credits') {
            return showTopup(ctx);
        }
        return next();
    });

    bot.on('text', handleTextMessage);

    bot.on(['voice', 'audio'], async ctx => mediaGroupBuffers.has(mediaSlot(ctx)) ? queueAlbum(ctx) : collectAndGenerate(ctx));

    bot.on('photo', queueAlbum);

    bot.on('document', async (ctx) => {
        const doc = ctx.message && ctx.message.document;
        const mime = String(doc && doc.mime_type || '').toLowerCase();
        const name = String(doc && doc.file_name || '').toLowerCase();
        if (!doc || (!mime.startsWith('image/') && !/\.(jpe?g|png|webp|gif)$/.test(name))) return;
        return queueAlbum(ctx);
    });

    // Имя бота нужно кабинету и на экземпляре без polling. getMe не запускает получение обновлений.
    try {
        const me = await bot.telegram.getMe();
        if (me && me.username && app) app.locals.botUsername = me.username;
    } catch (e) {}

    async function ownTelegram(gate) {
        if (!gate.owns()) return;
        try {
            await bot.telegram.setChatMenuButton({
                menu_button: { type: 'web_app', text: 'Кабинет', web_app: { url: baseWebappUrl() + '/?v=20' } }
            });
            if (gate.owns()) console.log('✅ Кнопка меню Mini App установлена');
        } catch (error) {
            if (!gate.owns()) return;
            console.error('❌ Не удалось поставить кнопку меню:', error && error.message ? error.message : 'сбой');
        }
        if (!gate.owns()) return;
        await ownPolling(bot.telegram, (gate) => launchPolling(bot, gate), gate);
    }

    // 409 значит, что старый контейнер ещё опрашивает Telegram. Повтор только пока эта сессия
    // держит блокировку. bot.stop() не дожидается конца launch — это делает stopLaunch.
    const telegramLock = createTelegramLock({
        connectionString: process.env.DATABASE_URL,
        stopPolling: () => stopLaunch(bot),
        onOwn: ownTelegram
    });
    const stopProcess = () => {
        telegramLock.shutdown().catch(() => {}).finally(() => process.exit(0));
    };
    process.once('SIGINT', stopProcess);
    process.once('SIGTERM', stopProcess);
    telegramLock.hold().catch(error => {
        const message = String(error && error.message ? error.message : 'сбой').replace(/postgres(?:ql)?:\/\/\S+/gi, 'база');
        console.error('Telegram lock:', message);
    });
}

module.exports = { startBot, shouldSendMenuRefresh, replySupport, replySupportNav, replySupportWrite, deliveryMissedText, deliveryMissedExtra, worksOpenUrl, confirmedSaves };
