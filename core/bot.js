require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const axios = require('axios');
const db = require('./db');
const catalog = require('./catalog');
const gen = require('./generate');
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
const videoWait = require('./video-wait');
const works = require('./works');
const { crumb, hereLine, menuText } = require('./nav');
const { createTelegramLock, ownPolling, launchPolling, stopLaunch } = require('./telegram-lock');

const bot = new Telegraf(process.env.BOT_TOKEN, { handlerTimeout: 16 * 60 * 1000 });
vk.setTelegramNotify((id, text) => bot.telegram.sendMessage(id, text));

const userAwaitingEmail = new Map();
const userAwaitingSupport = new Map();
const mediaGroupBuffers = new Map();
const userPendingRatio = new Map();
const userPendingAvatar = new Map();
const userPendingPhotos = new Map();
const userTransfer = new Map();
const menuRefreshed = new Set();

const MENU_TEXTS = [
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
    return Markup.keyboard([
        [Markup.button.webApp('📱 Кабинет', webappUrlFor(userId))],
        ['✨ Модель', '💳 Баланс'],
        ['➕ Пополнить', '↔️ Перенос'],
        ['💬 Поддержка', '❓ Справка'],
        ['Ещё']
    ]).resize().persistent().placeholder('Напишите запрос или пришлите фото');
}

function shortHelp(text) {
    const raw = String(text || '');
    const cut = raw.indexOf('\n\n');
    return cut === -1 ? raw : raw.slice(0, cut);
}

function takeMenuRefresh(sent, userId, text, menuTexts) {
    if (!userId || !text || !menuTexts.includes(text)) return false;
    if (sent.has(userId)) return false;
    sent.add(userId);
    return true;
}

function shouldSendMenuRefresh(userId, text) {
    return takeMenuRefresh(menuRefreshed, userId, text, MENU_TEXTS);
}

function withHere(path, text) {
    return `${hereLine(path)}\n\n${text}`;
}

function menuButton() {
    return Markup.button.callback('🏠 Меню', 'nav_menu');
}

function currentModelLine(currentMode) {
    const now = catalog.getModel(currentMode);
    if (!now) return `Сейчас: ${currentMode}`;
    return `Сейчас: ${now.name} · ${catalog.priceLabel(now)}`;
}

function modelHomeText(currentMode) {
    return `${crumb('🏠 Меню', '✨ Модель')}\n${currentModelLine(currentMode)}\nВыберите раздел: текст, картинки, видео или музыка.`;
}

function modelGroupText(group, currentMode) {
    return `${crumb('🏠 Меню', '✨ Модель', catalog.GROUPS[group])}\n${currentModelLine(currentMode)}`;
}

function siteUrl() {
    return catalog.getGeneral().site_url || 'https://babayagaland.ru';
}

function otherBotsKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.url('Бот во ВКонтакте', catalog.vkBotUrl())],
        [Markup.button.url('Бот в Макс', 'https://max.ru/se14387925_bot')]
    ]);
}

function moreKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.url('Сайт', siteUrl())],
        [Markup.button.url('Бот во ВК', catalog.vkBotUrl())],
        [Markup.button.url('Бот в Макс', 'https://max.ru/se14387925_bot')],
        [Markup.button.url('Канал', channel.CHANNEL_URL)],
        [menuButton()]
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
        [Markup.button.webApp('📱 Открыть кабинет', webappUrlFor(userId))],
        [Markup.button.callback('Поддержка', 'nav_support')],
        [menuButton()]
    ]);
}

async function showTopup(ctx) {
    await ctx.reply(`${crumb('🏠 Меню', '➕ Пополнить')}\nВыберите пакет пополнения:`, packagesKeyboard());
}

async function supportUnavailable(ctx) {
    await ctx.reply('Поддержка временно недоступна. Попробуйте позже.');
}

function supportChooser(userId) {
    return Markup.inlineKeyboard([
        [Markup.button.webApp('Открыть чат поддержки', `${webappUrlFor(userId)}&go=help`)],
        [Markup.button.callback('Написать здесь', 'nav_write')]
    ]);
}

async function openSupport(ctx) {
    if (!catalog.getGeneral().support_enabled) {
        await supportUnavailable(ctx);
        return;
    }
    userAwaitingEmail.delete(ctx.from.id);
    userAwaitingSupport.delete(ctx.from.id);
    await ctx.reply(crumb('🏠 Меню', '💬 Поддержка'), supportChooser(ctx.from.id));
}

async function writeSupport(ctx) {
    if (!catalog.getGeneral().support_enabled) {
        await supportUnavailable(ctx);
        return;
    }
    userAwaitingSupport.set(ctx.from.id, true);
    await ctx.reply(
        withHere(crumb('🏠 Меню', '💬 Поддержка'),
            `💬 *Служба поддержки*\n\nОпишите вопрос одним сообщением — администратор ответит в ближайшее время:`),
        { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('❌ Отмена', 'cancel_support')]]) }
    );
}

async function replySupport(ctx) {
    userAwaitingEmail.delete(ctx.from.id);
    await openSupport(ctx);
}

async function replySupportNav(ctx) {
    try { await ctx.answerCbQuery(); } catch (e) {}
    userAwaitingEmail.delete(ctx.from.id);
    userAwaitingSupport.delete(ctx.from.id);
    await openSupport(ctx);
}

async function replySupportWrite(ctx) {
    try { await ctx.answerCbQuery(); } catch (e) {}
    userAwaitingEmail.delete(ctx.from.id);
    userAwaitingSupport.delete(ctx.from.id);
    await writeSupport(ctx);
}

function transferMenuKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback('↗️ На сайт', 'transfer_start'), Markup.button.callback('↙️ С сайта', 'pull_start')],
        [Markup.button.callback('Во ВК', 'vk_move_start')]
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
    userAwaitingEmail.delete(ctx.from.id);
    userAwaitingSupport.delete(ctx.from.id);
    const balance = await getUserBalance(ctx.from.id);
    const site = catalog.getGeneral().site_url || 'сайт';
    await ctx.reply(
        `${crumb('🏠 Меню', '↔️ Перенос')}\n\n` +
        `↔️ Перенос баланса\n\n` +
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
    rows.push([Markup.button.callback(`Весь баланс · ${balance} кр`, 'transfer_amt_all')]);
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
        if (balance <= 0) {
            userTransfer.delete(userId);
            await ctx.reply('На балансе 0 кредитов. Сначала пополните его, потом перенесите на сайт.', mainKeyboard(userId));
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
        const response = await axios.get(fileLink.href, { responseType: 'arraybuffer' });
        return Buffer.from(response.data);
    } catch (e) {
        return null;
    }
}

function modelButton(model, currentMode) {
    const mark = model.key === currentMode ? '✅ ' : '';
    const cap = model.provider === 'giga' ? (model.limit === null ? ' · без лимита' : ` · ${model.limit}/день`) : '';
    return Markup.button.callback(`${mark}${model.short} · ${catalog.priceLabel(model)}${cap}`, `set_model_${model.key}`);
}

function getModelSelectionKeyboard(currentMode) {
    const rows = [];
    const groups = Object.keys(catalog.GROUPS).filter(g => catalog.modelsByGroup(g).length > 0);
    for (let i = 0; i < groups.length; i += 2) {
        const row = [Markup.button.callback(catalog.GROUPS[groups[i]], `models_${groups[i]}`)];
        if (groups[i + 1]) row.push(Markup.button.callback(catalog.GROUPS[groups[i + 1]], `models_${groups[i + 1]}`));
        rows.push(row);
    }
    const now = catalog.getModel(currentMode);
    rows.push([Markup.button.callback(`Сейчас: ${now ? now.short : currentMode}`, 'noop_current')]);
    rows.push([menuButton()]);
    return Markup.inlineKeyboard(rows);
}

function getGroupKeyboard(group, currentMode) {
    const rows = catalog.modelsByGroup(group).map(model => [modelButton(model, currentMode)]);
    rows.push([Markup.button.callback('← Назад', 'models_home')]);
    rows.push([menuButton()]);
    return Markup.inlineKeyboard(rows);
}

function packagesKeyboard() {
    const rows = catalog.listPackages().map(p => [Markup.button.callback(`💎 ${p.title} · ${p.price} ₽`, `buy_pkg_${p.id}`)]);
    rows.push([menuButton()]);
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
    if (result.buffer && result.type === 'image') {
        const caption = `${result.text || ''}\n\n${suffix}`.trim();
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

async function startBot(app) {
    try {
        await db.initDB();
        console.log('✅ База данных PostgreSQL инициализирована');
        db.note('sys', 'Бот запущен').catch(() => {});
        try {
            const pending = await transferApi.resumePending();
            if (pending && pending.credited) console.log('✅ Доначислены кредиты с незавершённого переноса с сайта');
        } catch (err) {
            console.error('Перенос с сайта, проверка незавершённых:', err.message);
        }
    } catch (e) {
        console.error('❌ Критическая ошибка инициализации БД:', e.message);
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

    bot.use(async (ctx, next) => {
        const text = ctx.message && ctx.message.text;
        if (ctx.from && text && (MENU_TEXTS.includes(text) || text.startsWith('✅ '))) {
            userTransfer.delete(ctx.from.id);
        }
        return next();
    });

    bot.use(async (ctx, next) => {
        await next();
        const text = ctx.message && ctx.message.text;
        const userId = ctx.from && ctx.from.id;
        if (!shouldSendMenuRefresh(userId, text)) return;
        try { await ctx.reply('Меню обновлено', mainKeyboard(userId)); } catch (e) {}
    });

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
        await ctx.reply('Подписка есть. Можно пользоваться ботом.', mainKeyboard(ctx.from.id));
    });

    bot.start(async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        userPendingRatio.delete(ctx.from.id);
        userTransfer.delete(ctx.from.id);
        if (await db.isBlocked(ctx.from.id)) {
            await ctx.reply('Доступ к боту ограничен. Напишите в поддержку, если это ошибка.');
            return;
        }
        const username = ctx.from.username ? '@' + ctx.from.username : ctx.from.first_name;
        await db.ensureUser(ctx.from.id, username);
        const savedModel = (await db.getCurrentModel(ctx.from.id)) || catalog.defaultModelKey();
        const model = catalog.getModel(savedModel) || catalog.getModel(catalog.defaultModelKey());
        const balance = await getUserBalance(ctx.from.id);

        await ctx.reply(
            `🤖 *Главное меню*\n\n` +
            `💳 Баланс: *${balance} кредитов*\n` +
            `🎯 Модель: *${model ? model.name : savedModel}*\n\n` +
            `Весь функционал — в кабинете. Откройте его кнопкой ниже или кнопкой «Кабинет» рядом с полем ввода.`,
            {
                parse_mode: 'Markdown',
                ...Markup.inlineKeyboard([
                    [Markup.button.webApp('📱 Открыть кабинет', webappUrlFor(ctx.from.id))],
                    [Markup.button.url('📢 Канал', channel.CHANNEL_URL)]
                ])
            }
        );
        const templateId = share.parseStart(ctx.startPayload);
        if (templateId) await openSharedTemplate(ctx, templateId);
        menuRefreshed.add(ctx.from.id);
        await ctx.reply('Меню обновлено', mainKeyboard(ctx.from.id));
        try {
            await ctx.telegram.setChatMenuButton({
                chat_id: ctx.chat.id,
                menu_button: { type: 'web_app', text: 'Кабинет', web_app: { url: webappUrlFor(ctx.from.id) } }
            });
        } catch (e) {}
    });

    bot.hears(['💳 Баланс', '💳 Мой баланс'], async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        const balance = await getUserBalance(ctx.from.id);
        const model = catalog.getModel((await db.getCurrentModel(ctx.from.id)) || catalog.defaultModelKey());
        await ctx.reply(
            `${crumb('🏠 Меню', '💳 Баланс')}\nБаланс: ${balance} кр.\nМодель: ${model ? model.name : ''}`,
            balanceKeyboard()
        );
    });

    bot.hears(['🤖 Модель', '✨ Модель', '🤖 Выбрать модель ИИ', '🤖 Модели', '🤖 Сменить модель'], async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        const currentMode = (await db.getCurrentModel(ctx.from.id)) || catalog.defaultModelKey();
        await ctx.reply(modelHomeText(currentMode), getModelSelectionKeyboard(currentMode));
    });

    bot.action('nav_menu', async (ctx) => {
        const userId = ctx.from.id;
        userAwaitingEmail.delete(userId);
        userAwaitingSupport.delete(userId);
        userPendingRatio.delete(userId);
        userTransfer.delete(userId);
        try { await ctx.answerCbQuery(); } catch (e) {}
        let text = crumb('🏠 Меню');
        const keyboard = Markup.inlineKeyboard([[Markup.button.webApp('📱 Открыть кабинет', webappUrlFor(userId))]]);
        try {
            const savedModel = (await db.getCurrentModel(userId)) || catalog.defaultModelKey();
            const model = catalog.getModel(savedModel) || catalog.getModel(catalog.defaultModelKey());
            const balance = await getUserBalance(userId);
            text = menuText(balance, model ? model.name : savedModel);
        } catch (e) {}
        try {
            await ctx.editMessageText(text, keyboard);
        } catch (e) {
            try { await ctx.reply(text, keyboard); } catch (err) {}
        }
    });

    bot.action(/^models_(.+)$/, async (ctx) => {
        const group = ctx.match[1];
        const currentMode = (await db.getCurrentModel(ctx.from.id)) || catalog.defaultModelKey();
        await ctx.answerCbQuery();
        try {
            if (group === 'home') {
                await ctx.editMessageText(modelHomeText(currentMode), getModelSelectionKeyboard(currentMode));
            } else if (catalog.GROUPS[group]) {
                await ctx.editMessageText(modelGroupText(group, currentMode), getGroupKeyboard(group, currentMode));
            }
        } catch (e) {}
    });

    bot.action(/^noop_.+$/, async (ctx) => { await ctx.answerCbQuery('Выберите модель ниже 👇'); });

    bot.action('nav_topup', async (ctx) => {
        try { await ctx.answerCbQuery(); } catch (e) {}
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        await showTopup(ctx);
    });

    bot.action('nav_transfer', async (ctx) => {
        try { await ctx.answerCbQuery(); } catch (e) {}
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        await showTransferMenu(ctx);
    });

    bot.action('nav_support', async (ctx) => {
        await replySupportNav(ctx);
    });

    bot.action('nav_write', async (ctx) => {
        await replySupportWrite(ctx);
    });

    bot.hears(['💰 Пополнить', '💰 Пополнить баланс', '➕ Пополнить'], async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        await showTopup(ctx);
    });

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

    bot.hears(['ℹ Справка', 'ℹ️ Справка', '❓ Справка'], async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        userAwaitingSupport.delete(ctx.from.id);
        const help = shortHelp(catalog.clientHelp('tg'));
        await ctx.reply(`${crumb('🏠 Меню', '❓ Справка')}\n\n${help}`, helpKeyboard(ctx.from.id));
    });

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
        const amount = raw === 'all' ? balance : parseInt(raw, 10);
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

    bot.action('action_choose_ai', async (ctx) => {
        await ctx.answerCbQuery();
        const currentMode = (await db.getCurrentModel(ctx.from.id)) || catalog.defaultModelKey();
        await ctx.reply(modelHomeText(currentMode), getModelSelectionKeyboard(currentMode));
    });

    bot.action(/^set_model_(.+)$/, async (ctx) => {
        userAwaitingEmail.delete(ctx.from.id);
        const key = ctx.match[1];
        const model = catalog.getModel(key);
        if (!model) return ctx.answerCbQuery('Модель недоступна');
        await db.setCurrentModel(ctx.from.id, key);
        await ctx.answerCbQuery(`Выбрано: ${model.short}`);
        try { await ctx.editMessageText(`${crumb('🏠 Меню', '✨ Модель')}\n✅ ${model.short} · ${catalog.priceLabel(model)}. Пишите запрос.`); } catch (e) {}
        await ctx.reply('Меню:', mainKeyboard(ctx.from.id));
    });

    bot.action('action_buy_credits', async (ctx) => {
        await ctx.answerCbQuery();
        await showTopup(ctx);
    });

    bot.action(/^buy_pkg_(.+)$/, async (ctx) => {
        const pkg = catalog.getPackage(ctx.match[1]);
        if (!pkg) return ctx.answerCbQuery('⚠️ Пакет не найден');
        await ctx.answerCbQuery();
        userAwaitingEmail.set(ctx.from.id, { pkgId: pkg.id, attemptId: crypto.randomUUID() });
        await ctx.reply(
            withHere(crumb('🏠 Меню', '➕ Пополнить'),
                `✉ Вы выбрали: *${pkg.title}* (${pkg.price} ₽).\n\nЕсли есть промокод, напишите его. Если нет — сразу почту для чека.`),
            { parse_mode: 'Markdown' }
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
        const qualities = model.qualities || [];
        if (qualities.length > 1 && !job.quality) {
            const buttons = qualities.map(q => {
                const price = q.perSec ? `${catalog.applyPrice(model, q.cost)} кр/сек` : `${catalog.quote(model, { quality: q.id })} кр`;
                return Markup.button.callback(`${q.name} · ${price}`, `optq_${q.id}`);
            });
            buttons.push(Markup.button.callback('❌ Отмена', 'optq_cancel'));
            return ctx.reply(`🎚 Режим · ${model.name}`, Markup.inlineKeyboard(rowsOf(buttons, 1)));
        }
        if ((model.durations || []).length > 1 && !job.duration) {
            const buttons = model.durations.map(d => {
                const price = catalog.quote(model, { duration: d, quality: job.quality || model.quality });
                return Markup.button.callback(`${d} сек · ${price} кр`, `optd_${d}`);
            });
            buttons.push(Markup.button.callback('❌ Отмена', 'optd_cancel'));
            return ctx.reply(`⏱ Длина · ${model.name}`, Markup.inlineKeyboard(rowsOf(buttons, 2)));
        }
        if (model.ratio && !model.noAspect && !job.aspect) {
            const aspects = (model.aspects && model.aspects.length) ? model.aspects : catalog.RATIOS;
            const buttons = aspects.map(a => Markup.button.callback(a, `brat_ratio_${a}`));
            if (!model.aspects) buttons.push(Markup.button.callback('Авто', 'brat_ratio_auto'));
            buttons.push(Markup.button.callback('❌ Отмена', 'brat_ratio_cancel'));
            return ctx.reply(`📐 Формат · ${model.name}`, Markup.inlineKeyboard(rowsOf(buttons, 3)));
        }
        const ready = job;
        userPendingRatio.delete(userId);
        return executeGeneration(ctx, ready);
    }

    async function takeOption(ctx, field, value) {
        const userId = ctx.from.id;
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
        if (gen.isBusy(userId)) {
            return ctx.reply('⏳ Подождите, нейросеть ещё отвечает на предыдущий запрос.');
        }
        const notes = [];
        if (aspectRatio) notes.push(`📐 ${aspectRatio}`);
        if (job.duration) notes.push(`⏱ ${job.duration} сек`);
        const video = videoWait.isVideo(prepared.model);
        const waitMessage = await ctx.reply(video ? videoWait.line(0) : '⏳ *Генерирую ответ...*', video ? {} : { parse_mode: 'Markdown' });
        let videoTimer = null;
        let videoLive = false;
        if (video) {
            const started = Date.now();
            let shown = videoWait.line(0);
            videoLive = true;
            videoTimer = setInterval(() => {
                if (!videoLive) return;
                const next = videoWait.line(Date.now() - started);
                if (next === shown) return;
                shown = next;
                ctx.telegram.editMessageText(ctx.chat.id, waitMessage.message_id, undefined, next).catch(() => {});
            }, 8000);
        }
        try {
            const result = await gen.run({
                userId,
                prompt: job.prompt,
                model: prepared.model,
                plugin: prepared.plugin,
                fileBuffer: fileBuffers.length === 1 ? fileBuffers[0] : null,
                fileBuffers,
                aspectRatio,
                duration: job.duration,
                quality: job.quality,
                audioBuffer: job.audioBuffer,
                audioMime: job.audioMime,
                audioSeconds: job.audioSeconds
            });
            videoLive = false;
            if (videoTimer) clearInterval(videoTimer);
            videoTimer = null;
            try { await ctx.deleteMessage(waitMessage.message_id); } catch (e) {}
            try {
                await sendResult(ctx, result, notes.length ? notes.join(' | ') + ' | ' : '');
            } catch (error) {
                console.error('gen delivery');
                try {
                    const extra = deliveryMissedExtra(ctx.from.id, result);
                    if (extra) await ctx.reply(deliveryMissedText(result), extra);
                    else await ctx.reply(deliveryMissedText(result));
                } catch (err) {}
            }
            return;
        } catch (error) {
            videoLive = false;
            if (videoTimer) clearInterval(videoTimer);
            videoTimer = null;
            const { QUIET_ERROR } = gen;
            const shown = gen.userMessage(error);
            if (shown === QUIET_ERROR) db.note('gen', `${job.modelKey}: ${error.message || 'ошибка'}`).catch(() => {});
            try { await ctx.deleteMessage(waitMessage.message_id); } catch (e) {}
            if (error.code === 'no_credits') return notLowBalance(ctx, prepared.model, prepared.price);
            await ctx.reply(`⚠️ ${gen.userMessage(error)}`);
        }
    }

    async function collectAndGenerate(ctx, contexts) {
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
            modelKey = catalog.defaultModelKey();
            await db.setCurrentModel(userId, modelKey);
        }
        const model = catalog.getModel(modelKey);
        const voiceModel = model.key === 'qwen3-tts' || model.key === 'qwen3-tts-flash';
        if (!voiceModel && prompt.length > 3500) {
            return ctx.reply(`⚠️ Слишком длинный запрос (${prompt.length}). Лимит — 3500 символов.`);
        }

        const fileBuffers = [];
        let audioBuffer = null;
        let audioMime = null;
        let audioSeconds = 0;
        for (const c of list) {
            if (c.message?.photo && c.message.photo.length > 0) {
                const largest = c.message.photo[c.message.photo.length - 1];
                const buf = await getTelegramFileBuffer(c, largest.file_id);
                if (buf) fileBuffers.push(buf);
            }
            const doc = c.message?.document;
            const docName = String(doc && doc.file_name || '').toLowerCase();
            const docMime = String(doc && doc.mime_type || '').toLowerCase();
            if (doc && (docMime.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/.test(docName))) {
                const buf = await getTelegramFileBuffer(c, doc.file_id);
                if (buf) fileBuffers.push(buf);
            }
            const voice = c.message?.voice || c.message?.audio;
            if (voice && !audioBuffer) {
                audioBuffer = await getTelegramFileBuffer(ctx, voice.file_id);
                audioMime = c.message.voice ? 'audio/ogg' : (voice.mime_type || 'audio/mpeg');
                audioSeconds = Number(voice.duration) || 0;
            }
        }
        if (model.image === 'forbidden') fileBuffers.length = 0;

        if (!model.audio && model.image !== 'forbidden') {
            const held = userPendingPhotos.get(userId);
            if (held && Date.now() - held.at < 10 * 60 * 1000 && Array.isArray(held.fileBuffers) && held.fileBuffers.length) {
                fileBuffers.unshift(...held.fileBuffers);
            }
            const kept = fileBuffers.filter(Boolean).slice(-6);
            fileBuffers.length = 0;
            fileBuffers.push(...kept);
            if (!prompt.trim() && fileBuffers.length) {
                userPendingPhotos.set(userId, { fileBuffers: fileBuffers.slice(), at: Date.now() });
                const line = fileBuffers.length > 1
                    ? `Фото получил: ${fileBuffers.length}. Напишите, что сделать с этими кадрами.`
                    : 'Фото получил. Напишите, что сделать с этим кадром.';
                return ctx.reply(line);
            }
            if (prompt.trim()) userPendingPhotos.delete(userId);
        } else {
            userPendingPhotos.delete(userId);
        }

        if (model.audio) {
            if (fileBuffers.length && audioBuffer) {
                userPendingAvatar.delete(userId);
            } else if (fileBuffers.length && !audioBuffer) {
                userPendingAvatar.set(userId, { fileBuffers: fileBuffers.slice(), prompt, at: Date.now() });
                return ctx.reply('Фото получил. Теперь отправьте голосовое — человек на фото его произнесёт.');
            } else if (!fileBuffers.length && audioBuffer) {
                const saved = userPendingAvatar.get(userId);
                if (!saved || Date.now() - saved.at > 10 * 60 * 1000) {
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
        const job = { prompt, fileBuffers, modelKey, audioBuffer, audioMime, audioSeconds, quality: null, duration: null, aspect: null };
        if (needsChoice) {
            userPendingRatio.set(userId, job);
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
                    return ctx.reply(withHere(crumb('🏠 Меню', '➕ Пополнить'), `Промокод принят. К оплате ${shown.pay} ₽ вместо ${shown.full} ₽. Напишите почту для чека.`));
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

        const burstKey = `u:${userId}`;
        const burst = mediaGroupBuffers.get(burstKey);
        if (burst) {
            burst.contexts.push(ctx);
            clearTimeout(burst.timer);
            burst.timer = setTimeout(() => flushMedia(burstKey), 300);
            return;
        }
        await collectAndGenerate(ctx);
    };

    function flushMedia(key) {
        const current = mediaGroupBuffers.get(key);
        mediaGroupBuffers.delete(key);
        if (current && current.contexts.length > 0) collectAndGenerate(current.contexts[0], current.contexts);
    }

    function queueAlbum(ctx) {
        const mediaGroupId = ctx.message && ctx.message.media_group_id;
        const key = mediaGroupId ? `g:${mediaGroupId}` : `u:${ctx.from && ctx.from.id}`;
        let group = mediaGroupBuffers.get(key);
        if (!group) {
            group = { contexts: [] };
            mediaGroupBuffers.set(key, group);
        }
        group.contexts.push(ctx);
        clearTimeout(group.timer);
        group.timer = setTimeout(() => flushMedia(key), 1200);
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

    bot.on(['voice', 'audio'], async (ctx) => collectAndGenerate(ctx));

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

module.exports = { startBot, shortHelp, shouldSendMenuRefresh, replySupport, replySupportNav, replySupportWrite, deliveryMissedText, deliveryMissedExtra, worksOpenUrl, confirmedSaves };
