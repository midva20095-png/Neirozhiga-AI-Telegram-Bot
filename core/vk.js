const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');
const axios = require('axios');
const FormData = require('form-data');
const sharp = require('sharp');
const db = require('./db');
const bridge = require('./bridge');
const catalog = require('./catalog');
const banana3 = require('./nano-banana-3');
const bananaPicker = require('./banana-picker');
const photoInput = require('./photo-input');
const gen = require('./generate');
const neon = require('./neon');
const neonRoom = (group,peer) => 'vk:'+(group || 0)+':'+peer;
function neonBoard() {
    return asBoard([[textButton('Новый диалог',{a:'neon_reset'}),textButton('← Меню',{a:'pay_back'})]]);
}
const auth = require('./auth');
const activity = require('./activity');
const shop = require('./shop');
const promo = require('./promo');
const audit = require('./vk-audit');
const club = require('./vk-club');
const donut = require('./vk-donut');
const lesson = require('./vk-lesson');
const share = require('./share');
const maintenance = require('./maintenance');
const chatProgress = require('./chat-progress');
const payAttempt = require('./pay-attempt');
const works = require('./works');
let gigaPlugin = null;
try { gigaPlugin = require('../ai_plugins/gigachat_plugin'); } catch (e) {}

const API = 'https://api.vk.com/method';
const VERSION = '5.199';
const communityContext = new AsyncLocalStorage();

function currentGroup() {
    const store = communityContext.getStore();
    return String((store && store.groupId) || '').replace(/\D/g, '');
}

function accountId(vkUserId) {
    const id = Number(vkUserId);
    if (!Number.isInteger(id) || id <= 0 || id > Number.MAX_SAFE_INTEGER) return null;
    return -id;
}

function parsePayload(value) {
    if (!value) return null;
    if (typeof value === 'object') return value;
    try { return JSON.parse(value); } catch (e) { return null; }
}

function linkedText(message) {
    const text = String((message && message.text) || '').trim();
    const found = [];
    const buckets = [message && message.attachments];
    if (message && message.reply_message) buckets.push(message.reply_message.attachments);
    const forwarded = message && message.fwd_messages;
    if (Array.isArray(forwarded)) forwarded.forEach(item => buckets.push(item && item.attachments));
    buckets.forEach(list => {
        if (!Array.isArray(list)) return;
        list.forEach(item => {
            if (!item) return;
            if (item.type === 'link' && item.link && item.link.url) found.push(String(item.link.url));
            const owner = Number(item.wall && (item.wall.owner_id || item.wall.to_id));
            if (Number.isInteger(owner) && owner < 0) found.push(`https://vk.com/club${-owner}`);
        });
    });
    const extra = found.filter(link => link && !text.includes(link));
    return [text, ...extra].filter(Boolean).join('\n');
}

function readIncoming(update) {
    if (!update || update.type !== 'message_new') return null;
    const message = update.object && (update.object.message || update.object);
    if (!message || message.out) return null;
    const fromId = Number(message.from_id);
    const peerId = Number(message.peer_id || fromId);
    if (!Number.isInteger(fromId) || fromId <= 0 || !Number.isInteger(peerId) || peerId <= 0) return null;
    return {
        fromId,
        peerId,
        text: linkedText(message),
        payload: parsePayload(message.payload),
        photos: messagePhotoUrls(message),
        voice: messageVoice(message),
        messageId: Number(message.id) || 0,
        ...(message.conversation_message_id ? {cmid:Number(message.conversation_message_id)} : {})
    };
}

function urlsFromAttachments(list) {
    const urls = [];
    if (!Array.isArray(list)) return urls;
    list.forEach(item => {
        if (!item) return;
        if (item.type === 'doc') {
            const doc = item.doc || {};
            const ext = String(doc.ext || '').toLowerCase();
            const title = String(doc.title || '').toLowerCase();
            const image = ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp' || ext === 'gif' || /\.(jpe?g|png|webp|gif)$/.test(title);
            const url = image && /^https:\/\//i.test(String(doc.url || '')) ? String(doc.url) : '';
            if (image) urls.push(url);
            return;
        }
        if (item.type !== 'photo') return;
        if (!item.photo) { urls.push(''); return; }
        const sizes = Array.isArray(item.photo.sizes) ? item.photo.sizes : [];
        let best = null;
        sizes.forEach(size => {
            if (!size || !size.url) return;
            const area = (Number(size.width) || 0) * (Number(size.height) || 0);
            if (!best || area > best.area) best = { url: size.url, area };
        });
        const url = (item.photo.orig_photo && item.photo.orig_photo.url) || (best && best.url) || '';
        urls.push(url);
    });
    return urls;
}

function voiceFromAttachments(list) {
    if (!Array.isArray(list)) return null;
    for (const item of list) {
        const voice = item && item.type === 'audio_message' ? item.audio_message : null;
        if (!voice) continue;
        const mp3 = String(voice.link_mp3 || '');
        const ogg = String(voice.link_ogg || '');
        const url = /^https:\/\//i.test(mp3) ? mp3 : (/^https:\/\//i.test(ogg) ? ogg : '');
        if (!url) continue;
        const seconds = Math.round(Number(voice.duration) || 0);
        return { url, seconds: seconds > 0 ? seconds : 0, mime: url === mp3 ? 'audio/mpeg' : 'audio/ogg' };
    }
    return null;
}

function messageVoice(message) {
    return voiceFromAttachments(message && message.attachments)
        || voiceFromAttachments(message && message.reply_message && message.reply_message.attachments)
        || null;
}

function messagePhotoUrls(message) {
    const own = urlsFromAttachments(message && message.attachments);
    const replied = urlsFromAttachments(message && message.reply_message && message.reply_message.attachments);
    const forwarded = Array.isArray(message?.fwd_messages)
        ? message.fwd_messages.flatMap(m => urlsFromAttachments(m.attachments)) : [];
    const direct = own.concat(forwarded);
    return direct.length ? replied.filter(url => !url || !direct.includes(url)).concat(direct) : [];
}

const PHOTO_HOLD_MS = 15 * 60 * 1000;
function keepPhotos(previous, fresh, ageMs) {
    const held = Array.isArray(previous) && ageMs < PHOTO_HOLD_MS ? previous.filter(Boolean) : [];
    return held.concat(Array.isArray(fresh) ? fresh.filter(Boolean) : []);
}

function joinPhotoBurst(previous, incoming) {
    const prior = previous || {};
    const next = incoming || {};
    // Each attachment is a separate selection. Equal file size and header do not identify a photo.
    const photos = (prior.photos || []).concat(next.photos || []).filter((item, i, list) =>
        typeof item !== 'string' || list.indexOf(item) === i);
    return {
        prompt: String(next.prompt || prior.prompt || '').trim(),
        photos,
        groupId: String(next.groupId || prior.groupId || ''),
        voice: next.voice || prior.voice || null
    };
}

function readEvent(update) {
    if (!update || update.type !== 'message_event') return null;
    const obj = update.object || {};
    const userId = Number(obj.user_id);
    const peerId = Number(obj.peer_id || userId);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(peerId) || peerId <= 0) return null;
    return {
        userId,
        peerId,
        eventId: obj.event_id,
        payload: parsePayload(obj.payload) || {}
    };
}

function connectHint(error) {
    const code = Number(error && error.code);
    const msg = String((error && error.message) || '');
    if (/longpoll for this group is not enabled/i.test(msg)) {
        return 'В сообществе выключен Long Poll API.';
    }
    if (code === 5) return 'Ключ сообщества не принят. Создайте новый, с правом «Управление».';
    if (code === 15) return 'У ключа сообщества нет права «Управление».';
    if (code === 27 || code === 28) return 'Это не ключ сообщества. Нужен ключ доступа сообщества, не пользовательский и не сервисный.';
    if (code === 100) return 'Проверьте номер сообщества и включённый Long Poll API.';
    return 'Проверьте ключ сообщества и Long Poll API.';
}

function isGreeting(text) {
    return menuAction(text) === 'hello' || menuAction(text) === 'balance';
}

function menuAction(text, payload) {
    if (payload && payload.a) return String(payload.a);
    if (payload && payload.q) return 'quality';
    if (payload && payload.d != null && payload.d !== '') return 'duration';
    if (payload && payload.s) return 'size';
    if (payload && payload.g) return 'group';
    if (payload && payload.m) return 'model';
    if (payload && payload.p) return 'pack';
    if (payload && payload.command === 'start') return 'hello';
    const value = String(text || '').trim().toLowerCase();
    if (value === 'начать' || value === 'start' || value === '/start') return 'hello';
    if (value === 'баланс') return 'balance';
    if (value === 'модели' || value === 'модель') return 'models';
    if (value === 'пополнить') return 'pay';
    if (value === 'перенос') return 'move';
    if (value === 'справка/рейтинг' || value === 'справка / рейтинг') return 'more';
    if (value === 'справка' || value === 'помощь') return 'help';
    if (value === 'рейтинг') return 'rate';
    if (value === 'магазин') return 'shop';
    if (value === 'ученики') return 'honor';
    if (value === 'аудит') return 'audit';
    if (value === 'клуб') return 'club';
    if (value === 'админ' || value === 'администратор' || value === 'поддержка') return 'admin';
    if (value === 'бот ии') return 'models';
    if (value === 'назад' || value === '← меню') return 'pay_back';
    if (value === 'отмена') return 'opt_cancel';
    if (value === 'меню') return 'hello';
    if (value === 'к разделам' || value === '← разделы') return 'models';
    return '';
}

function fitLabel(text) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    return value.length <= 40 ? value : value.slice(0, 39) + '…';
}

function place() {
    return ['Меню'].concat(Array.prototype.slice.call(arguments)).filter(Boolean).join(' › ');
}

function here(path) {
    return `Вы в разделе: ${path}.`;
}

function screenLine(text) {
    return `${place.apply(null, Array.prototype.slice.call(arguments, 1))}\n\n${text}`;
}

function waitLine(name, text) {
    return `${here(place(name))}\n\n${text}`;
}

function closedHint(kind) {
    if (kind === 'audit') return `${here(place('Аудит'))}\nСейчас открыт аудит. Нажмите «← Меню», чтобы вернуться.`;
    if (kind === 'club') return `${here(place('Клуб'))}\nСейчас открыт клуб. Нажмите «← Меню», чтобы вернуться.`;
    return `${here(place('Поддержка'))}\nСейчас открыто окно поддержки. Нажмите «← Меню», чтобы вернуться.`;
}

function siteLink() {
    return catalog.getGeneral().site_url || 'https://babayagaland.ru';
}

function appBase() {
    return String(process.env.WEBAPP_URL || 'https://neirozhiga-ai-telegram-bot-production-7ae5.up.railway.app').replace(/\/$/, '');
}

function appCabinetUrl(account, options) {
    const opts = options || {};
    if (account == null) return siteLink();
    const params = new URLSearchParams();
    params.set('tk', auth.signUserId(account));
    if (opts.pkgId) params.set('pkg', String(opts.pkgId));
    if (opts.paid) params.set('paid', '1');
    const group = String(opts.groupId || '').replace(/\D/g, '');
    if (group) params.set('vk_group_id', group);
    return `${appBase()}/vk.html?${params.toString()}`;
}

function cabinetLink(account, pkgId, groupId) {
    if (account == null) return siteLink();
    return appCabinetUrl(account, { pkgId, groupId: groupId || currentGroup() });
}

function worksOpenUrl(account, groupId) {
    if (account == null) return '';
    const cabinet = appCabinetUrl(account, { groupId: groupId || currentGroup() });
    if (!cabinet.includes('/vk.html?')) return '';
    return cabinet + '&goal=hist';
}

function worksOpenKeyboard(account, peerId, groupId) {
    const button = linkButton('Мои работы', worksOpenUrl(account, groupId));
    if (!button) return '';
    const menu = JSON.parse(mainMenu(peerId, groupId));
    menu.buttons.unshift([button]);
    return JSON.stringify(menu);
}

function workFileUrl(account, workId) {
    const id = workSaved(workId) ? String(Number(workId)) : '';
    if (!id || account == null || account === '') return '';
    const token = auth.signFileToken(account, id);
    if (!token) return '';
    const url = `${appBase()}/api/works/${id}/file?ft=${encodeURIComponent(token)}&dl=1`;
    if (!/^https:\/\/\S+$/i.test(url) || url.length > 400) return '';
    return url;
}

function fileFallbackKeyboard(account, peerId, groupId, tracks) {
    const base = worksOpenKeyboard(account, peerId, groupId);
    if (!base) return '';
    const menu = JSON.parse(base);
    const extra = [];
    const seen = new Set();
    (Array.isArray(tracks) ? tracks : []).forEach(track => {
        const id = workSaved(track && track.id) ? String(Number(track.id)) : '';
        if (!id || seen.has(id)) return;
        seen.add(id);
        const button = linkButton(track.label || ('Скачать ' + seen.size), workFileUrl(account, id));
        if (button) extra.push([button]);
    });
    if (extra.length) menu.buttons = extra.concat(menu.buttons);
    return JSON.stringify(menu);
}

function linkButton(label, link) {
    const safe = String(link || '').trim();
    if (!/^https:\/\/\S+$/i.test(safe) || safe.length > 400) return null;
    return { action: { type: 'open_link', label: fitLabel(label), link: safe, payload: '{}' } };
}

const BANANA_ID = '233239057';

function isBananaCommunity(groupId) {
    const id = String(groupId || '').replace(/\D/g, '');
    if (!id) return false;
    if (id === BANANA_ID) return true;
    const configured = String(process.env.VK_GROUP_ID_3 || '').replace(/\D/g, '');
    return !!(configured && id === configured);
}

function textRows(groupId) {
    const help = [textButton('Справка', { a: 'help' }, 'secondary'), textButton('Рейтинг', { a: 'rate' }, 'secondary')];
    return [
        [textButton('Баланс', { a: 'balance' }, 'primary'), textButton('Модели', { a: 'models' }, 'primary')],
        [textButton('Пополнить', { a: 'pay' }, 'positive'), textButton('Перенос', { a: 'move' }, 'primary')],
        help
    ];
}

function textOnlyMenu() {
    return JSON.stringify({ one_time: false, buttons: textRows() });
}

function communityTitle(groupId) {
    const id = String(groupId || '').replace(/\D/g, '');
    if (id === '230706467') return 'Точки и Линии';
    if (id === '214554778') return 'НейроЯга';
    const banana = String(process.env.VK_GROUP_ID_3 || '').replace(/\D/g, '');
    if (id === '233239057' || (banana && id === banana)) return 'бананаПапа';
    if (id && id === clubGroupId()) return 'НейроЯга';
    return 'НейроЯга';
}

function clubGroupId() {
    const primary = String(process.env.VK_GROUP_ID || '').replace(/\D/g, '');
    const configured = String(process.env.VK_GROUP_ID_2 || '').replace(/\D/g, '');
    if (configured && configured !== primary) return configured;
    return '214554778';
}

function auditHere(groupId) {
    const current = String(groupId || currentGroup() || '').replace(/\D/g, '');
    if (!current || current !== clubGroupId()) return false;
    return communityList().some(item => item.id === current);
}

function keepsQuiet(groupId, peerId) {
    return Number(peerId) >= 2000000000 && auditHere(groupId);
}

function mainMenu(peerId, groupId) {
    const rows = [];
    const account = accountId(peerId);
    const cabinet = linkButton('Кабинет', account ? cabinetLink(account, '', groupId) : siteLink());
    if (cabinet) rows.push([cabinet]);
    rows.push(...textRows(groupId));
    rows.push([textButton('Поддержка', { a: 'admin' }, 'secondary')]);
    if (auditHere(groupId)) {
        rows.push([
            textButton('Аудит', { a: 'audit' }, 'secondary'),
            textButton('Клуб', { a: 'club' }, 'secondary')
        ]);
    }
    return JSON.stringify({ one_time: false, buttons: rows });
}

const pendingPay = new Map();
const pendingShop = new Map();
const pendingMove = new Map();
const pendingJob = new Map();
const pendingAudit = new Set();
const pendingClub = new Set();
const pendingAdmin = new Set();
const runningAudit = new Set();
let tellTelegram = async () => {};

function setTelegramNotify(fn) {
    if (typeof fn === 'function') tellTelegram = fn;
}

function payIntent(pending, amount, email) {
    const sig = [pending && pending.pkgId, amount, email, pending && pending.code || ''].join('|');
    if (!pending.attemptId || pending.paySig !== sig) {
        pending.attemptId = crypto.randomUUID();
        pending.paySig = sig;
    }
    return pending.attemptId;
}

function emailOk(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function moreKeyboard(groupId) {
    const row = [textButton('Справка', { a: 'help' }, 'primary'), textButton('Рейтинг', { a: 'rate' }, 'secondary')];
    return asBoard([
        row,
        [textButton('← Меню', { a: 'pay_back' }, 'secondary')]
    ]);
}

function payLockKeyboard() {
    return asBoard([[textButton('Назад', { a: 'pay_back' }, 'secondary')]]);
}

function menuBackKeyboard() {
    return asBoard([[textButton('← Меню', { a: 'pay_back' }, 'secondary')]]);
}

function supportLockKeyboard(account, groupId) {
    const cabinet = appCabinetUrl(account, { groupId: groupId || currentGroup() });
    const url = cabinet.includes('/vk.html?') ? `${cabinet}&goal=help` : '';
    const open = url ? linkButton('Открыть чат поддержки', url) : null;
    const back = [textButton('← Меню', { a: 'pay_back' }, 'secondary')];
    return asBoard(open ? [[open], back] : [back]);
}

function moveConfirmKeyboard() {
    return asBoard([
        [textButton('Перенести', { a: 'move_yes' }, 'positive')],
        [textButton('Назад', { a: 'pay_back' }, 'secondary')]
    ]);
}

function payLinkKeyboard(url) {
    return JSON.stringify({
        one_time: false,
        inline: false,
        buttons: [
            [{ action: { type: 'open_link', label: 'Оплатить', link: url, payload: '{}' } }],
            [textButton('Назад', { a: 'pay_back' }, 'secondary')]
        ]
    });
}

function chatReturnUrl(groupId) {
    const asked = String(groupId || '').replace(/\D/g, '');
    const group = asked || String(process.env.VK_GROUP_ID || '').replace(/\D/g, '');
    if (asked) return `https://vk.com/im?sel=-${asked}`;
    if (group) return `https://vk.com/im?sel=-${group}`;
    return siteLink();
}

function communitiesForNotice(list, groupId) {
    const id = String(groupId || '').replace(/\D/g, '');
    const items = Array.isArray(list) ? list : [];
    if (!id || id === '0') return items.slice();
    return items.filter(item => String(item.id) === id);
}

function textButton(label, payload, color) {
    return {
        action: { type: 'text', label: fitLabel(label), payload: JSON.stringify(payload) },
        color: color || 'secondary'
    };
}

function asBoard(rows) {
    return JSON.stringify({ one_time: false, inline: false, buttons: rows.slice(0, 10) });
}

function sectionKeyboard() {
    const groups = Object.keys(catalog.GROUPS).filter(group => catalog.modelsByGroup(group, 'vk').length > 0);
    const rows = [];
    for (let i = 0; i < groups.length; i += 2) {
        const row = [textButton(catalog.GROUPS[groups[i]], { g: groups[i] })];
        if (groups[i + 1]) row.push(textButton(catalog.GROUPS[groups[i + 1]], { g: groups[i + 1] }));
        rows.push(row);
    }
    rows.push([textButton('← Меню', { a: 'pay_back' }, 'secondary')]);
    return asBoard(rows);
}

function modelKeyboard(group, currentKey, page = 0) {
    const models = catalog.modelsByGroup(group, 'vk');
    const featured = models.findIndex(model => model.key === banana3.key);
    if (featured > 0) models.unshift(...models.splice(featured, 1));
    const pages = chunk(models, 9);
    const index = Number.isInteger(page) && page >= 0 && page < pages.length ? page : 0;
    const rows = (pages[index] || []).map(model => {
        const on = !!currentKey && model.key === currentKey;
        const badge = model.key === banana3.key ? '🆕 ' : '';
        const label = `${on ? '● ' : ''}${badge}${model.short} · ${catalog.priceLabel(model)}`;
        return [textButton(label, { m: model.key }, on ? 'primary' : undefined)];
    });
    const footer = [textButton('← Разделы', { a: 'models' })];
    if (index > 0) footer.push(textButton('‹ Назад', { g: group, page: index - 1 }));
    if (index + 1 < pages.length) footer.push(textButton('Далее ›', { g: group, page: index + 1 }));
    rows.push(footer);
    return asBoard(rows);
}

function chunk(items, size) {
    const rows = [];
    for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
    return rows;
}

function modelNeedsChoice(model) {
    if (!model) return false;
    return (model.qualities || []).length > 1 || (model.durations || []).length > 1 || (model.ratio && !model.noAspect);
}

function nextChoice(model, job) {
    if (!model || !job) return null;
    const qualities = model.qualities || [];
    if (qualities.length > 1 && !job.quality) {
        return {
            text: `Режим · ${model.name}. Выберите цену.`,
            rows: qualities.slice(0, 8).map(item => {
                const price = item.perSec
                    ? `${catalog.applyPrice(model, item.cost)} кр/сек`
                    : `${catalog.quote(model, { quality: item.id })} кр`;
                return [{ label: `${item.name} · ${price}`, payload: { q: item.id } }];
            })
        };
    }
    if ((model.durations || []).length > 1 && !job.duration) {
        return {
            text: `Длина · ${model.name}.`,
            rows: chunk(model.durations.slice(0, 8).map(seconds => {
                const price = catalog.quote(model, { duration: seconds, quality: job.quality || model.quality });
                return { label: `${seconds} сек · ${price} кр`, payload: { d: seconds } };
            }), 2)
        };
    }
    if (model.ratio && !model.noAspect && !job.aspect) {
        const aspects = (model.aspects && model.aspects.length) ? model.aspects : catalog.RATIOS.filter(item => item !== 'auto');
        const buttons = aspects.slice(0, 24).map(item => ({ label: item, payload: { s: item } }));
        if (!model.aspects) buttons.push({ label: 'Авто', payload: { s: 'auto' } });
        return { text: `Размер · ${model.name}.`, rows: chunk(buttons, 3) };
    }
    return null;
}

function choiceKeyboard(model, job) {
    if (model?.key === banana3.key) {
        const { text, rows, token } = bananaPicker.build(model, job);
        const buttons = rows.map(row => row.map(({ label, value }) =>
            textButton(label, { a: 'nb3', nonce: token, value }, value === 'run' ? 'primary' : 'secondary')
        ));
        return { text, keyboard: asBoard(buttons) };
    }
    const step = nextChoice(model, job);
    if (!step) return null;
    const rows = step.rows.map(row => row.map(item => textButton(item.label, item.payload)));
    const stepsBack = !!(job && (job.aspect || job.duration || job.quality));
    rows.push([textButton(stepsBack ? 'Назад' : '← Меню', { a: 'pay_back' }, 'secondary')]);
    return { text: step.text + photoInput.label(job.photos, model), keyboard: asBoard(rows) };
}

function payKeyboard() {
    const rows = catalog.listPackages().slice(0, 9).map(pkg => [
        textButton(`${pkg.title} · ${pkg.price} ₽`, { p: pkg.id }, 'positive')
    ]);
    rows.push([textButton('← Меню', { a: 'pay_back' }, 'secondary')]);
    return asBoard(rows);
}

async function call(token, method, params, timeoutMs) {
    const timeout = Number(timeoutMs) > 0 ? Math.min(30000, Math.max(1, Math.floor(Number(timeoutMs)))) : 30000;
    const body = new URLSearchParams({ ...params, access_token: token, v: VERSION });
    const res = await axios.post(`${API}/${method}`, body.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout
    });
    const data = res.data || {};
    if (data.error) {
        const err = new Error(data.error.error_msg || 'vk');
        err.code = data.error.error_code;
        throw err;
    }
    return data.response;
}

let keyboardNoted = false;

function noteKeyboard(error) {
    if (keyboardNoted) return;
    keyboardNoted = true;
    if (Number(error && error.code) === 912) {
        console.error('ВК не показывает кнопки. Сообщения → Настройки для бота → Возможности ботов → Включены.');
        return;
    }
    const detail = String(error && error.message || '').replace(/\s+/g, ' ').slice(0, 160);
    console.error(`ВК не принял клавиатуру${detail ? `: ${detail}` : ''}. Ставлю меню без ссылок.`);
}

function spareKeyboard(failed) {
    const clear = JSON.stringify({ one_time: false, buttons: [] });
    if (isSupportLock(failed) || isMenuBack(failed)) return payLockKeyboard();
    if (failed === payLockKeyboard()) return clear;
    const plain = textOnlyMenu();
    if (failed !== plain) return plain;
    if (failed !== clear) return clear;
    return '';
}

function modeHolds(mode, action) {
    if (mode !== 'audit' && mode !== 'club' && mode !== 'admin') return false;
    return action !== 'pay_back' && action !== 'opt_cancel';
}

function dialogKind(account) {
    const key = String(account);
    if (pendingAudit.has(key)) return 'audit';
    if (pendingClub.has(key)) return 'club';
    if (pendingAdmin.has(key)) return 'admin';
    return '';
}

async function rememberDialog(account, mode) {
    const key = String(account);
    pendingAudit.delete(key);
    pendingClub.delete(key);
    pendingAdmin.delete(key);
    if (mode === 'audit') pendingAudit.add(key);
    if (mode === 'club') pendingClub.add(key);
    if (mode === 'admin') pendingAdmin.add(key);
    const kept = mode === 'audit' || mode === 'club' || mode === 'admin' ? mode : '';
    try { await db.setVkMode(account, kept); } catch (error) {}
}

async function restoreDialog(account) {
    const live = dialogKind(account);
    if (live) return live;
    let mode = '';
    try { mode = await db.getVkMode(account); } catch (error) { return ''; }
    const key = String(account);
    if (mode === 'audit') pendingAudit.add(key);
    if (mode === 'club') pendingClub.add(key);
    if (mode === 'admin') pendingAdmin.add(key);
    return dialogKind(account);
}

function knownVkCode(error) {
    const code = error && error.code;
    if (typeof code === 'number' && Number.isFinite(code) && code !== 0) return code;
    if (typeof code === 'string' && /^[1-9]\d*$/.test(code)) return Number(code);
    return 0;
}

// Документированный отказ messages.send: сообщение не сохранено.
// Другой числовой код этого не доказывает.
const CONFIRMED_SEND_REFUSAL = new Set([901, 902, 911, 912]);

function confirmedSendRefusal(error) {
    return CONFIRMED_SEND_REFUSAL.has(knownVkCode(error));
}

function deliveryRandomId() {
    return String(crypto.randomInt(1, 2147483647));
}

function sendUncertain(error) {
    return !!(error && error.stage === 'messages.send' && !error.notStarted && !confirmedSendRefusal(error));
}

function maySwitchSender(error, home) {
    if (home) return false;
    if (sendUncertain(error)) return false;
    const code = knownVkCode(error);
    if (code === 901 || code === 902 || code === 911) return false;
    return true;
}

async function sendPlain(token, params, timeoutMs) {
    const plain = { ...params, random_id: deliveryRandomId() };
    delete plain.keyboard;
    return call(token, 'messages.send', plain, timeoutMs);
}

function callBudget(deadline) {
    if (!deadline) return 0;
    return deadline - Date.now();
}

async function sendMessage(token, params, deadline) {
    const left = callBudget(deadline);
    if (deadline && left <= 0) {
        const error = new Error('vk upload');
        error.deadlineSpent = true;
        error.notStarted = true;
        throw error;
    }
    try {
        return await call(token, 'messages.send', params, deadline ? left : 0);
    } catch (error) {
        const code = knownVkCode(error);
        if (!confirmedSendRefusal(error)) throw error;
        const againLeft = callBudget(deadline);
        if (deadline && againLeft <= 0) throw error;
        if (params.keyboard && (code === 912 || code === 911)) {
            noteKeyboard(error);
            const next = spareKeyboard(params.keyboard);
            if (next) {
                try {
                    return await call(token, 'messages.send', {
                        ...params,
                        random_id: deliveryRandomId(),
                        keyboard: next
                    }, deadline ? callBudget(deadline) : 0);
                } catch (again) {
                    if (!confirmedSendRefusal(again)) throw again;
                    const againCode = knownVkCode(again);
                    if (againCode !== 912 && againCode !== 911 && !params.attachment) throw again;
                    if (deadline && callBudget(deadline) <= 0) throw again;
                }
            }
            return sendPlain(token, params, deadline ? callBudget(deadline) : 0);
        }
        if (!params.attachment) throw error;
        return sendPlain(token, params, deadline ? callBudget(deadline) : 0);
    }
}

async function sendText(token, peerId, message, keyboard) {
    return sendMessage(token, {
        peer_id: String(peerId),
        random_id: deliveryRandomId(),
        message: String(message || '').slice(0, 3500),
        keyboard: keyboard || mainMenu(peerId)
    });
}

async function enableButtons(token, groupId) {
    try {
        await call(token, 'groups.setSettings', {
            group_id: groupId,
            messages: '1',
            bots_capabilities: '1',
            bots_start_button: '1',
            bots_add_to_chat: auditHere(groupId) ? '0' : '1'
        });
        console.log(`ВК ${groupId}: сообщения и кнопка «Начать» включены.`);
    } catch (error) {
        try {
            await call(token, 'groups.edit', { group_id: groupId, messages: '1' });
        } catch (e) {}
        console.error(`ВК ${groupId} не включил кнопку чата. Сообщения → Сообщения сообщества → Включены. Настройки для бота → Возможности ботов.`);
    }
}

async function enableActivity(token, groupId) {
    const params = {
        group_id: groupId,
        enabled: '1',
        api_version: VERSION,
        message_new: '1',
        message_event: '1',
        like_add: '1',
        like_remove: '1',
        wall_reply_new: '1',
        wall_reply_delete: '1',
        wall_reply_restore: '1',
        wall_repost: '1',
        wall_post_new: '1'
    };
    try {
        await call(token, 'groups.setLongPollSettings', params);
    } catch (error) {
        const code = Number(error && error.code);
        console.error(`ВК ${groupId}: события стены не включились целиком${code ? ` (${code})` : ''}.`);
        try {
            const slim = Object.assign({}, params);
            delete slim.like_add;
            delete slim.like_remove;
            delete slim.message_event;
            delete slim.wall_post_new;
            await call(token, 'groups.setLongPollSettings', slim);
        } catch (e) {}
    }
    try {
        const settings = await call(token, 'groups.getLongPollSettings', { group_id: groupId });
        const events = (settings && settings.events) || {};
        const on = ['like_add', 'wall_reply_new', 'wall_repost', 'wall_post_new'].filter(name => Number(events[name]) === 1);
        const shown = on.join(', ') || 'по стене';
        markCommunity(groupId, true, '', { events: shown });
        console.log(`ВК ${groupId}: события рейтинга ${shown}.`);
    } catch (e) {}
    try {
        const perm = await call(token, 'groups.getTokenPermissions', {});
        const names = ((perm && perm.permissions) || []).map(item => String(item.name || '')).filter(Boolean);
        if (names.length && !names.includes('wall')) {
            console.error(`ВК ${groupId}: у ключа нет права «Стена». Комментарии от имени сообщества ВК не примет. Сейчас у ключа: ${names.join(', ')}.`);
        }
    } catch (e) {}
    if (!auditHere(groupId)) return;
    try {
        await call(token, 'groups.setLongPollSettings', Object.assign({}, params, {
            donut_subscription_create: '1',
            donut_subscription_prolonged: '1',
            donut_subscription_cancelled: '1',
            donut_subscription_expired: '1'
        }));
        console.log(`ВК ${groupId}: события доната подписка, продление, отписка, окончание.`);
    } catch (error) {
        const code = Number(error && error.code);
        console.error(`ВК ${groupId}: событие доната не включилось${code ? ` (${code})` : ''}.`);
    }
}

const reactionSeen = new Map();
const reactionScanning = new Set();
const monthPostCache = new Map();

function monthCacheKey(groupId, range) {
    return `${String(groupId || '').replace(/\D/g, '')}:${range.start.toISOString()}`;
}

function cachedMonthPosts(groupId, range) {
    const saved = monthPostCache.get(monthCacheKey(groupId, range));
    return saved && Array.isArray(saved.posts) ? saved.posts : [];
}

function storeMonthPosts(groupId, range, posts, ready, wall) {
    const key = monthCacheKey(groupId, range);
    const prev = monthPostCache.get(key) || {};
    const prevPosts = Array.isArray(prev.posts) ? prev.posts : [];
    const map = new Map(prevPosts.map(item => [item.id, item]));
    for (const post of posts || []) {
        if (post && post.id) map.set(post.id, post);
    }
    const entry = {
        ready: !!(ready || prev.ready),
        posts: [...map.values()],
        wallOk: prev.wallOk === true,
        truncated: prev.truncated === true
    };
    if (wall && typeof wall.ok === 'boolean') entry.wallOk = wall.ok;
    if (wall && typeof wall.truncated === 'boolean') entry.truncated = wall.truncated;
    monthPostCache.set(key, entry);
    return entry.posts;
}

function monthPostsReady(groupId, range) {
    const saved = monthPostCache.get(monthCacheKey(groupId, range));
    return !!(saved && saved.ready);
}

function monthWallReady(groupId, range) {
    const saved = monthPostCache.get(monthCacheKey(groupId, range));
    return !!(saved && saved.wallOk && !saved.truncated);
}

function monthHasPost(groupId, range, postId) {
    const id = Number(postId);
    return cachedMonthPosts(groupId, range).some(item => item.id === id);
}

async function readWallPage(token, owner, offset) {
    const plain = { owner_id: owner, count: '100', offset: String(offset) };
    const filtered = Object.assign({ filter: 'owner' }, plain);
    let code = 0;
    try {
        const wall = await call(token, 'wall.get', filtered);
        const items = (wall && wall.items) || [];
        if (items.length || offset > 0) return { items, code: 0 };
    } catch (error) {
        code = Number(error && error.code) || -1;
    }
    try {
        const wall = await call(token, 'wall.get', plain);
        return { items: (wall && wall.items) || [], code: 0 };
    } catch (error) {
        return { items: [], code: Number(error && error.code) || code || -1 };
    }
}

async function fetchMonthPosts(token, groupId, range) {
    const owner = String(-Number(String(groupId || '').replace(/\D/g, '')));
    const start = Math.floor(range.start.getTime() / 1000);
    const collected = [];
    let offset = 0;
    let code = 0;
    let truncated = false;
    for (let page = 0; page < 4; page++) {
        const pack = await readWallPage(token, owner, offset);
        code = pack.code || code;
        const items = pack.items || [];
        if (!items.length) break;
        collected.push(...items);
        offset += items.length;
        const dated = items.filter(item => !Number(item && item.is_pinned));
        const oldest = dated.reduce((min, item) => {
            const date = Number(item && item.date) || 0;
            return date && date < min ? date : min;
        }, Number.MAX_SAFE_INTEGER);
        if (oldest < start || items.length < 100) break;
        if (page === 3) truncated = true;
    }
    return { posts: activity.postsInRange(collected, range.start, range.end), raw: collected.length, code, truncated };
}

async function loadMonthPosts(token, groupId, range) {
    let found = [];
    let raw = 0;
    let code = 0;
    let truncated = false;
    let sawOk = false;
    for (const item of readTokens(token)) {
        try {
            const pack = await fetchMonthPosts(item, groupId, range);
            raw = Math.max(raw, pack.raw);
            if (pack.code) code = pack.code;
            if (pack.code !== 0) continue;
            sawOk = true;
            code = 0;
            truncated = !!pack.truncated;
            found = pack.posts;
            if (pack.posts.length) break;
        } catch (error) {
            code = Number(error && error.code) || code || -1;
        }
    }
    if (!found.length) {
        const mark = code ? `, код ${code}` : '';
        console.error(`ВК ${groupId}: посты ${range.label} не найдены, стена отдала ${raw} записей${mark}.`);
    }
    return storeMonthPosts(groupId, range, found, found.length > 0 || raw > 0, {
        ok: sawOk && !truncated,
        truncated
    });
}

async function monthActivity(groupId, range, limit, options) {
    const id = String(groupId || '').replace(/\D/g, '');
    const item = communityList().find(entry => entry.id === id);
    let posts = cachedMonthPosts(id, range);
    if (item && item.token) {
        try { posts = await loadMonthPosts(item.token, id, range); } catch (error) {}
    }
    let wall = null;
    if (options && options.sync && item && item.token && posts.length) {
        try { wall = await scanCommunityActivity(item.token, id); } catch (error) { wall = null; }
    }
    const hidden = await ratingHidden(id);
    const cap = Math.min(200, Math.max(1, Math.round(Number(limit) || 50)));
    const source = Array.isArray(wall)
        ? activity.mergeRating(await db.listWeekActivity(range.start, id, range.end, limit, 'bot'), wall)
        : await db.listWeekActivity(range.start, id, range.end, limit, posts.map(post => post.id));
    return { posts, rows: activity.withoutHidden(source, hidden).slice(0, cap), hidden };
}

function ratingHideKey(groupId) {
    return `vk_rate_hide_${String(groupId || '').replace(/\D/g, '')}`;
}

async function ratingHidden(groupId) {
    try {
        const saved = await db.getSettings([ratingHideKey(groupId)]);
        const ids = saved[ratingHideKey(groupId)] && saved[ratingHideKey(groupId)].ids;
        return [...new Set((Array.isArray(ids) ? ids : []).map(activity.ratingAccount).filter(Boolean))];
    } catch (error) {
        return [];
    }
}

async function setRatingHidden(groupId, userId, hide) {
    const account = activity.ratingAccount(userId);
    const ids = new Set(await ratingHidden(groupId));
    if (account) {
        if (hide) ids.add(account);
        else ids.delete(account);
    }
    const next = [...ids];
    await db.setSetting(ratingHideKey(groupId), { ids: next });
    return next;
}

function rememberLivePost(update, groupId) {
    const post = activity.readWallPost(update, groupId);
    if (!post) return;
    const obj = (update && update.object) || {};
    const body = obj.post && typeof obj.post === 'object' ? obj.post : obj;
    const date = Number(body.date || obj.date) || Math.floor(Date.now() / 1000);
    const range = activity.monthRange(new Date());
    const posts = activity.postsInRange([{ id: post.postId, date }], range.start, range.end);
    if (posts.length) storeMonthPosts(groupId, range, posts, monthPostsReady(groupId, range));
}

function pause(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function awardReaction(groupId, kind, objectKey, vkId) {
    const account = accountId(vkId);
    if (!account) return;
    try {
        await db.ensureUser(account, `vk:${vkId}`);
        await db.recordActivity(account, kind, objectKey, activity.POINTS[kind] || 0, groupId);
    } catch (e) {}
}

const reactionFlight = new Map();

async function callRetry(token, method, params) {
    let last;
    for (let attempt = 0; attempt < 5; attempt++) {
        try { return await call(token, method, params); }
        catch (error) {
            last = error;
            const code = Number(error && error.code);
            if (code !== 6 && code !== 9 && code !== 10) throw error;
            await pause(400 * (attempt + 1));
        }
    }
    throw last;
}

function readTokens(token) {
    const list = [];
    const add = value => {
        const item = String(value || '').trim();
        if (item && !list.includes(item)) list.push(item);
    };
    add(token);
    try {
        const many = typeof audit.readerTokens === 'function' ? audit.readerTokens() : [audit.readerToken()];
        (Array.isArray(many) ? many : [many]).forEach(add);
    } catch (error) {}
    return list;
}

async function callReadable(tokens, method, params) {
    let pack = null;
    let last;
    for (const token of tokens) {
        try {
            const next = await callRetry(token, method, params);
            if (!pack || (next && Array.isArray(next.items) && next.items.length)) pack = next;
            if (pack && Array.isArray(pack.items) && pack.items.length) return pack;
        } catch (error) {
            last = error;
            const code = Number(error && error.code);
            if (code === 27 || code === 15 || code === 5 || code === 28) continue;
            if (!pack) throw error;
            return pack;
        }
    }
    if (pack) return pack;
    throw last || new Error(method);
}

async function listReactionIds(token, owner, postId, filter) {
    const ids = [];
    const seen = new Set();
    let offset = 0;
    let pages = 0;
    let complete = false;
    const pageSize = 1000;
    for (let page = 0; page < 3; page++) {
        await pause(80);
        let pack;
        try {
            pack = await callReadable(readTokens(token), 'likes.getList', {
                type: 'post',
                owner_id: String(owner),
                item_id: String(postId),
                count: String(pageSize),
                offset: String(offset),
                filter
            });
            pages += 1;
        } catch (error) {
            return { ids, ok: pages > 0, complete: false };
        }
        const items = (pack && pack.items) || [];
        for (const item of items) {
            const id = Number(item && item.id ? item.id : item);
            if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
            seen.add(id);
            ids.push(id);
        }
        const reached = offset + items.length;
        if (activity.reactionListComplete({
            fetched: reached,
            total: Number(pack && pack.count),
            shortPage: items.length < pageSize,
            failed: false
        })) {
            complete = true;
            break;
        }
        offset = reached;
    }
    return { ids, ok: pages > 0, complete };
}

async function applyFresh(groupId, kind, postId, freshIds, complete) {
    if (!complete) return false;
    const saved = await db.listPostActivity(groupId, kind, postId);
    const decision = activity.syncPost(saved, groupId, kind, postId, freshIds, true);
    for (const row of decision.remove) {
        await db.removeActivity(row.userId, row.kind, row.objectKey, groupId);
    }
    return true;
}

async function scanCommunityActivityNow(token, groupId, range) {
    const owner = -Number(String(groupId || '').replace(/\D/g, ''));
    if (!owner) return null;
    const month = range && range.start instanceof Date && range.end instanceof Date ? range : activity.monthRange(new Date());
    let posts = [];
    try { posts = await loadMonthPosts(token, groupId, month); } catch (error) { return null; }
    if (!monthWallReady(groupId, month)) return null;
    if (!posts.length) {
        const empty = [];
        empty.reconciled = true;
        return empty;
    }
    const score = new Map();
    const humans = new Set();
    let humanComments = 0;
    let sawWall = false;
    let reconciled = true;
    function bump(vkId, field) {
        const id = Number(vkId);
        if (!Number.isInteger(id) || id <= 0) return;
        const account = accountId(id);
        if (!account) return;
        const key = String(account);
        if (!score.has(key)) score.set(key, { user_id: key, username: '', likes: 0, comments: 0, reposts: 0, bot: 0 });
        score.get(key)[field] += 1;
    }
    for (const post of posts) {
        const likers = await listReactionIds(token, owner, post.id, 'likes');
        if (likers.ok) sawWall = true;
        for (const id of likers.ids) {
            bump(id, 'likes');
            await awardReaction(groupId, 'like', `post:${post.id}`, id);
        }
        try {
            if (!await applyFresh(groupId, 'like', post.id, likers.ids, likers.complete)) reconciled = false;
        } catch (error) {
            reconciled = false;
        }

        let comments = [];
        let commentsComplete = false;
        try {
            const pack = await listPostComments(token, owner, post.id);
            comments = (pack && pack.comments) || [];
            commentsComplete = !!(pack && pack.complete);
        } catch (e) {
            comments = [];
            commentsComplete = false;
        }
        const humanIds = [];
        for (const comment of comments) {
            const fromId = Number(comment && (comment.from_id || comment.user_id));
            if (!Number.isInteger(fromId) || fromId <= 0 || !comment.id) continue;
            humanIds.push(comment.id);
            humanComments += 1;
            humans.add(fromId);
            sawWall = true;
            bump(fromId, 'comments');
            await awardReaction(groupId, 'comment', `comment:${post.id}:${comment.id}`, fromId);
        }
        try {
            if (!await applyFresh(groupId, 'comment', post.id, humanIds, commentsComplete)) reconciled = false;
        } catch (error) {
            reconciled = false;
        }

        const copies = await listReactionIds(token, owner, post.id, 'copies');
        if (copies.ok) sawWall = true;
        for (const id of copies.ids) {
            bump(id, 'reposts');
            await awardReaction(groupId, 'repost', `repost:${post.id}:${id}`, id);
        }
        try {
            if (!await applyFresh(groupId, 'repost', post.id, copies.ids, copies.complete)) reconciled = false;
        } catch (error) {
            reconciled = false;
        }
    }
    console.log(`ВК ${groupId}: рейтинг ${month.label}, постов ${posts.length}, комментарии людей ${humanComments}, человек ${humans.size}, в зачёте ${score.size}.`);
    if (!sawWall) return null;
    const rows = [...score.values()];
    rows.reconciled = reconciled;
    return rows;
}

async function scanCommunityActivity(token, groupId, range) {
    const id = String(groupId || '').replace(/\D/g, '');
    if (!id) return;
    const month = range && range.start instanceof Date ? range : activity.monthRange(new Date());
    const key = `${id}:${month.start.toISOString()}`;
    if (reactionFlight.has(key)) return reactionFlight.get(key);
    const job = scanCommunityActivityNow(token, groupId, month).finally(() => reactionFlight.delete(key));
    reactionFlight.set(key, job);
    return job;
}

async function reconcileClosedMonth(groupId, range) {
    const id = String(groupId || '').replace(/\D/g, '');
    const item = communityList().find(entry => entry.id === id);
    if (!item || !item.token || !range || !(range.end instanceof Date) || range.end.getTime() > Date.now()) return false;
    let posts = [];
    try { posts = await loadMonthPosts(item.token, id, range); } catch (error) { return false; }
    if (!monthWallReady(id, range)) return false;
    if (!posts.length) return true;
    let wall = null;
    try { wall = await scanCommunityActivity(item.token, id, range); } catch (error) { return false; }
    return !!(wall && wall.reconciled);
}

function keepComment(list, seen, comment) {
    const id = Number(comment && comment.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) return;
    seen.add(id);
    list.push(comment);
}

async function listPostComments(token, owner, postId) {
    const tokens = readTokens(token);
    const list = [];
    const seen = new Set();
    let offset = 0;
    let complete = true;
    for (let page = 0; page < 6; page++) {
        await pause(80);
        let pack;
        try {
            pack = await callReadable(tokens, 'wall.getComments', {
                owner_id: String(owner),
                post_id: String(postId),
                count: '100',
                offset: String(offset),
                thread_items_count: '10'
            });
        } catch (error) {
            complete = false;
            break;
        }
        const items = (pack && pack.items) || [];
        if (!items.length) break;
        for (const comment of items) {
            keepComment(list, seen, comment);
            const thread = comment && comment.thread;
            const replies = (thread && thread.items) || [];
            replies.forEach(reply => keepComment(list, seen, reply));
            const total = Number(thread && thread.count) || 0;
            if (comment && comment.id && total > replies.length) {
                let threadOffset = 0;
                let threadDone = false;
                for (let deepPage = 0; deepPage < 4; deepPage++) {
                    await pause(80);
                    try {
                        const deep = await callReadable(tokens, 'wall.getComments', {
                            owner_id: String(owner),
                            post_id: String(postId),
                            comment_id: String(comment.id),
                            count: '100',
                            offset: String(threadOffset)
                        });
                        const more = (deep && deep.items) || [];
                        more.forEach(reply => keepComment(list, seen, reply));
                        threadOffset += more.length;
                        if (more.length < 100) {
                            threadDone = true;
                            break;
                        }
                    } catch (error) {
                        complete = false;
                        break;
                    }
                }
                if (!threadDone) complete = false;
            }
        }
        if (!complete) break;
        offset += items.length;
        const count = Number(pack && pack.count) || 0;
        if (items.length < 100 || (count && offset >= count)) break;
        if (page === 5) complete = false;
    }
    return { comments: list, complete };
}

const WALL_RECOUNT_MS = 12 * 60 * 60 * 1000;

function watchCommunityActivity(token, groupId) {
    if (reactionScanning.has(groupId)) return;
    reactionScanning.add(groupId);
    const tick = async () => {
        try { await scanCommunityActivity(token, groupId); } catch (e) {}
        setTimeout(tick, WALL_RECOUNT_MS);
    };
    setTimeout(tick, WALL_RECOUNT_MS);
}

function imageKind(buffer) {
    if (!buffer || buffer.length < 12) return null;
    if (buffer[0] === 0x89 && buffer[1] === 0x50) return { ext: 'png', type: 'image/png' };
    if (buffer[0] === 0xff && buffer[1] === 0xd8) return { ext: 'jpg', type: 'image/jpeg' };
    if (buffer[0] === 0x47 && buffer[1] === 0x49) return { ext: 'gif', type: 'image/gif' };
    return null;
}

async function fileForVk(buffer) {
    const kind = imageKind(buffer);
    if (kind && buffer.length <= 20 * 1024 * 1024) {
        try {
            const meta = await sharp(buffer, { failOn: 'none' }).metadata();
            const width = meta.width || 0;
            const height = meta.height || 0;
            const ratio = width && height ? Math.max(width, height) / Math.min(width, height) : 1;
            if (width && height && width + height <= 14000 && ratio <= 20) {
                return { buffer, filename: `neuroyaga.${kind.ext}`, type: kind.type };
            }
        } catch (error) {}
    }
    const jpeg = await sharp(buffer, { failOn: 'none', limitInputPixels: false }).rotate().resize({
        width: 1920,
        height: 1920,
        fit: 'inside',
        withoutEnlargement: true
    }).flatten({ background: '#ffffff' }).jpeg({ quality: 85, progressive: false }).toBuffer();
    return { buffer: jpeg, filename: 'neuroyaga.jpg', type: 'image/jpeg' };
}

function photoAttachment(photo) {
    if (!photo || photo.id == null || photo.owner_id == null) return '';
    const base = `photo${photo.owner_id}_${photo.id}`;
    return photo.access_key ? `${base}_${photo.access_key}` : base;
}

function unreadableUpload() {
    const error = new Error('ВК не принял файл');
    error.uploadUnreadable = true;
    return error;
}

const UPLOAD_FACTS = Symbol('uploadFacts');

function uploadHost(value) {
    try {
        const host = new URL(String(value)).hostname;
        return /^[a-z0-9.-]{1,80}$/i.test(host) ? host.toLowerCase() : '';
    } catch (error) {
        return '';
    }
}

function headerToken(value) {
    const text = String(value || '').split(';')[0].trim().toLowerCase();
    return /^[a-z0-9!#$&^_.+-]{1,40}(\/[a-z0-9!#$&^_.+-]{1,40})?$/.test(text) ? text : '';
}

function allowMethods(value) {
    return String(value || '').split(',')
        .map(part => part.trim().toUpperCase())
        .filter(part => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(part))
        .join(',');
}

function describedError(err) {
    if (typeof err === 'string' && err) return { error: 'строка', code: '' };
    if (!err || typeof err !== 'object') return { error: 'нет', code: '' };
    const raw = err.error_code != null ? err.error_code : err.code;
    let code = '';
    if (typeof raw === 'number' && Number.isFinite(raw)) code = String(raw);
    else if (typeof raw === 'string' && /^[1-9]\d{0,6}$/.test(raw)) code = raw;
    else if (typeof err.code === 'string' && /^[a-z0-9_]{1,40}$/i.test(err.code)) code = err.code;
    return { error: 'объект', code };
}

function objectKind(body) {
    let size = 0;
    try { size = Buffer.byteLength(JSON.stringify(body)); } catch (error) { size = 0; }
    const ownsFile = body && Object.prototype.hasOwnProperty.call(body, 'file');
    const file = ownsFile ? body.file : undefined;
    const fileState = typeof file === 'string' && file.length > 0 ? 'есть' : (file === '' ? 'пусто' : 'нет');
    const described = describedError(body && body.error);
    return { kind: 'json', size, file: fileState, error: described.error, code: described.code };
}

function bodyKind(data) {
    if (data == null || data === '') return { kind: 'empty', size: 0, file: 'нет', error: 'нет', code: '' };
    if (Buffer.isBuffer(data)) return { kind: 'buffer', size: data.length, file: 'нет', error: 'нет', code: '' };
    if (typeof data === 'string') {
        const size = Buffer.byteLength(data);
        const trimmed = data.trim();
        if (!trimmed) return { kind: 'empty', size, file: 'нет', error: 'нет', code: '' };
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return Object.assign(objectKind(parsed), { size });
            } catch (error) {
                return { kind: 'text', size, file: 'нет', error: 'нет', code: '' };
            }
        }
        return { kind: /<\s*html/i.test(trimmed) ? 'html' : 'text', size, file: 'нет', error: 'нет', code: '' };
    }
    if (typeof data === 'object' && !Array.isArray(data)) return objectKind(data);
    return { kind: 'other', size: 0, file: 'нет', error: 'нет', code: '' };
}

function redirectable(res) {
    const request = res && res.request;
    return request && (request._redirectable || request);
}

function redirectCount(res) {
    const count = redirectable(res) && redirectable(res)._redirectCount;
    return Number.isFinite(Number(count)) ? Number(count) : 0;
}

function finalMethod(res) {
    const method = redirectable(res) && redirectable(res)._options && redirectable(res)._options.method;
    return typeof method === 'string' && /^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method) ? method : '';
}

function responseHost(res) {
    const req = res && res.request;
    let raw = '';
    if (req && req.res && typeof req.res.responseUrl === 'string') raw = req.res.responseUrl;
    else if (req && typeof req._currentUrl === 'string') raw = req._currentUrl;
    else if (req && req._currentUrl && typeof req._currentUrl.href === 'string') raw = req._currentUrl.href;
    return uploadHost(raw);
}

function proxyNames() {
    const names = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];
    return [...new Set(names.filter(name => process.env[name]).map(name => name.toUpperCase()))];
}

function uploadFacts(res, data, started) {
    const status = Number(res && res.status) || 0;
    const headers = res && res.headers || {};
    const kind = bodyKind(data);
    return {
        status,
        contentType: headerToken(headers['content-type'] || headers['Content-Type']),
        size: kind.size,
        kind: kind.kind,
        file: kind.file,
        error: kind.error,
        code: kind.code,
        allow: status === 405 ? allowMethods(headers.allow || headers.Allow) : '',
        redirects: redirectCount(res),
        method: finalMethod(res) || 'POST',
        host: responseHost(res),
        ms: Math.max(0, Date.now() - (started || Date.now())),
        proxy: proxyNames()
    };
}

function formatFacts(facts) {
    if (!facts) return '';
    return [
        facts.status ? 'HTTP ' + facts.status : '',
        facts.contentType ? 'content-type ' + facts.contentType : '',
        'тело ' + facts.size,
        'вид ' + facts.kind,
        'file ' + facts.file,
        'error ' + facts.error,
        facts.code ? 'код ' + facts.code : '',
        facts.allow ? 'Allow ' + facts.allow : '',
        'редиректы ' + facts.redirects,
        'метод POST→' + facts.method,
        facts.host ? 'хост ' + facts.host : '',
        'длительность ' + facts.ms + ' мс',
        facts.proxy && facts.proxy.length ? 'прокси ' + facts.proxy.join(',') : 'прокси нет'
    ].filter(Boolean).join(', ');
}

function rememberFacts(target, facts) {
    if (target && typeof target === 'object') Object.defineProperty(target, UPLOAD_FACTS, { value: facts, enumerable: false });
    return target;
}

function readUpload(data) {
    let body = data;
    if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (e) { body = null; }
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw unreadableUpload();
    if (body.error) {
        const error = new Error('ВК не принял файл');
        const described = describedError(body.error);
        error.uploadErrorKind = described.error;
        if (described.code && /^[1-9]\d{0,6}$/.test(described.code)) error.code = Number(described.code);
        else if (described.code) error.uploadErrorCode = described.code;
        throw error;
    }
    return body;
}

function uploadFactsOf(value) {
    if (!value || typeof value !== 'object') return null;
    return value[UPLOAD_FACTS] || value.uploadFacts || null;
}

function usableDocFile(uploaded) {
    return !!(uploaded && typeof uploaded.file === 'string' && uploaded.file.length > 0);
}

async function postFile(url, field, file, timeoutMs) {
    const form = new FormData();
    form.append(field, file.buffer, { filename: file.filename, contentType: file.type });
    const started = Date.now();
    let res;
    try {
        res = await axios.post(url, form, {
            headers: form.getHeaders({ 'User-Agent': 'Mozilla/5.0' }),
            timeout: timeoutMs || 60000,
            maxBodyLength: Infinity,
            maxContentLength: Infinity
        });
    } catch (error) {
        if (error && error.response) error.uploadFacts = uploadFacts(error.response, error.response.data, started);
        throw error;
    }
    const facts = uploadFacts(res, res.data, started);
    try {
        return rememberFacts(readUpload(res.data), facts);
    } catch (error) {
        if (error && typeof error === 'object') {
            error.uploadStatus = Number(res.status) || 200;
            error.uploadAnswer = true;
            error.uploadFacts = facts;
        }
        throw error;
    }
}

async function deliverFile(token, peerId, caption, attachment, deadline, randomId, keyboard) {
    if (deadline && deadline - Date.now() <= 0) {
        const error = new Error('vk upload');
        error.deadlineSpent = true;
        error.notStarted = true;
        throw error;
    }
    const params = {
        peer_id: String(peerId),
        random_id: randomId || deliveryRandomId(),
        attachment,
        keyboard: keyboard || mainMenu(peerId)
    };
    if (caption) params.message = String(caption).slice(0, 3500);
    try {
        await sendMessage(token, params, deadline);
    } catch (error) {
        if (error && typeof error === 'object' && !error.stage) error.stage = 'messages.send';
        throw error;
    }
}

async function messagePhoto(file, width) {
    const buf = file && file.buffer;
    const limit = width || 2048;
    const isJpeg = buf && buf[0] === 0xff && buf[1] === 0xd8;
    if (isJpeg && buf.length <= 4 * 1024 * 1024 && limit >= 2048) {
        try {
            const meta = await sharp(buf, { failOn: 'none' }).metadata();
            const w = meta.width || 0;
            const h = meta.height || 0;
            if (w && h && w <= 4096 && h <= 4096 && !meta.isProgressive) {
                return { buffer: file.buffer, filename: file.filename, type: file.type, width: w, height: h };
            }
        } catch (error) {}
    }
    const jpeg = await sharp(buf, { failOn: 'none', limitInputPixels: false }).rotate().resize({
        width: limit,
        height: limit,
        fit: 'inside',
        withoutEnlargement: true
    }).flatten({ background: '#ffffff' }).jpeg({ quality: limit >= 2048 ? 85 : 75, progressive: false }).toBuffer();
    const meta = await sharp(jpeg, { failOn: 'none' }).metadata();
    return { buffer: jpeg, filename: 'neuroyaga.jpg', type: 'image/jpeg', width: meta.width || 0, height: meta.height || 0 };
}

function uploadPhotoField(photo) {
    if (typeof photo === 'string') {
        const value = photo.trim();
        if (!value || value === '[]' || value === '{}') return '';
        return value;
    }
    if (!photo || typeof photo !== 'object') return '';
    const value = JSON.stringify(photo);
    if (!value || value === '[]' || value === '{}' || value === 'null') return '';
    return value;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

const FILE_SEND_MS = 5 * 60 * 1000;

function communityByToken(token) {
    const list = typeof communityList === 'function' ? communityList() : [];
    if (!Array.isArray(list)) return null;
    for (let i = 0; i < list.length; i++) {
        if (list[i] && list[i].token === token) return list[i];
    }
    return null;
}

function uploadHttpStatus(error) {
    return Number(error && error.response && error.response.status) || 0;
}

function retryUpload(error) {
    const status = uploadHttpStatus(error);
    if (status === 502 || status === 503 || status === 504) return true;
    if (status) return false;
    if (error && error.uploadUnreadable) return true;
    const code = String(error && error.code || '');
    return code === 'ECONNRESET' || code === 'ECONNABORTED' || code === 'EPIPE' || code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED';
}

function safeNetCode(error) {
    const code = String(error && error.code || '');
    return /^E[A-Z][A-Z0-9_]{1,23}$/.test(code) ? code : '';
}

function transportNote(error) {
    const raw = error && error.code;
    if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))) return '';
    const code = safeNetCode(error);
    const message = String(error && error.message || '');
    if (code === 'ECONNABORTED' || /timeout/i.test(message)) return code ? 'таймаут ' + code : 'таймаут';
    if (code) return 'сеть ' + code;
    if (typeof raw === 'string' && raw) return 'сеть';
    return '';
}

function uploadNote(error) {
    const status = uploadHttpStatus(error);
    if (error && error.uploadUnreadable) return 'нечитаемый ответ';
    if (error && error.uploadAnswer) return 'HTTP ' + (error.uploadStatus || status || 200) + ', ответ не принят';
    if (status) return 'HTTP ' + status;
    return transportNote(error);
}

function videoSaveDenied(error) {
    const code = Number(error && error.code);
    return code === 5 || code === 15 || code === 27 || code === 28;
}

function callNote(error) {
    if (!error || error.code == null || error.code === '') return '';
    if (typeof error.code === 'string' && !/^\d+$/.test(error.code)) return '';
    if (typeof error.code !== 'number' && typeof error.code !== 'string') return '';
    const text = error.message ? String(error.message) : '';
    return '[' + error.code + ']' + (text ? ' ' + text : '');
}

function missHead(token, peerId) {
    const group = communityByToken(token);
    const id = group && group.id ? String(group.id) : '';
    const peer = peerId != null && peerId !== '' ? 'peer ' + peerId : '';
    const who = [id, peer].filter(Boolean).join(' ');
    return who ? 'ВК ' + who : 'ВК';
}

function noteFileMiss(token, peerId, step, error) {
    if (error && error.logged) return;
    const parts = ['шаг ' + step];
    const status = uploadHttpStatus(error);
    if (error && error.uploadUnreadable) parts.push('нечитаемый ответ');
    else if (error && error.uploadAnswer) parts.push('HTTP ' + (error.uploadStatus || status || 200) + ', ответ не принят');
    else if (status) parts.push('HTTP ' + status);
    else {
        const note = transportNote(error);
        if (note) parts.push(note);
    }
    const api = callNote(error);
    if (api) parts.push(api);
    console.error(missHead(token, peerId) + ': файл в чат не ушёл: ' + parts.join(', '));
    if (error && typeof error === 'object') error.logged = true;
}

function videoSaveType(error) {
    const code = Number(error && error.code);
    if (code === 5) return 'авторизация';
    if (code === 15) return 'доступ';
    if (code === 27) return 'ключ сообщества';
    if (code === 28) return 'ключ приложения';
    return '';
}

function noteVideoRefuse(token, peerId, error) {
    const group = communityByToken(token);
    const key = group && group.id ? String(group.id) : 'прочий';
    if (videoSaveNoted.has(key)) return;
    videoSaveNoted.add(key);
    const api = callNote(error);
    const type = videoSaveType(error);
    console.error(missHead(token, peerId) + ': не вставил видео: метод video.save' + (api ? ', ' + api : '') + (type ? ', тип ' + type : ''));
    if (error && typeof error === 'object') error.logged = true;
}

function noteUploadTry(token, peerId, file, attempt, note, seconds, facts) {
    const mb = (Math.max(1, Math.round((file && file.buffer ? file.buffer.length : 0) / (1024 * 1024) * 10)) / 10);
    const detail = facts ? ', ' + formatFacts(facts) : '';
    console.log(missHead(token, peerId) + ': загрузка файла ' + mb + ' МБ, попытка ' + attempt + '/3: ' + note + ', ' + seconds + ' с' + detail);
}

async function postFileAttempts(url, field, file, timeoutMs, deadline, markExhausted, trace) {
    const own = Number(timeoutMs) > 0 ? Number(timeoutMs) : 60000;
    let last = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
        const left = deadline ? deadline - Date.now() : own;
        if (deadline && left <= 0) {
            if (last && typeof last === 'object') last.deadlineSpent = true;
            if (last) throw last;
            break;
        }
        const timeout = deadline ? Math.min(own, left) : own;
        const started = Date.now();
        try {
            const body = await postFile(url, field, file, timeout);
            if (trace) noteUploadTry(trace.token, trace.peerId, file, attempt, 'HTTP 200', Math.max(1, Math.round((Date.now() - started) / 1000)), body && body[UPLOAD_FACTS]);
            return body;
        } catch (error) {
            last = error;
            if (trace) noteUploadTry(trace.token, trace.peerId, file, attempt, uploadNote(error) || 'сбой', Math.max(1, Math.round((Date.now() - started) / 1000)), error && error.uploadFacts);
            if (attempt >= 3 || !retryUpload(error)) {
                if (markExhausted && attempt >= 3 && error && typeof error === 'object') error.uploadsExhausted = true;
                throw error;
            }
            const pause = attempt === 1 ? 3000 : 8000;
            if (deadline && Date.now() + pause >= deadline) {
                if (error && typeof error === 'object') error.deadlineSpent = true;
                throw error;
            }
            await sleep(pause);
        }
    }
    if (last) throw last;
    throw new Error('vk upload');
}

async function postUpload(url, field, file) {
    const form = new FormData();
    form.append(field, file.buffer, { filename: file.filename, contentType: file.type });
    const res = await axios.post(url, form, {
        headers: form.getHeaders(),
        timeout: 60000,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        validateStatus: () => true
    });
    const raw = typeof res.data === 'string' ? res.data : JSON.stringify(res.data == null ? '' : res.data);
    let body = res.data;
    if (typeof body === 'string') {
        try { body = JSON.parse(body); }
        catch (error) { throw new Error('upload HTTP ' + res.status + ': ' + raw.slice(0, 150)); }
    }
    if (!body || typeof body !== 'object' || body.error) {
        throw new Error('upload HTTP ' + res.status + ': ' + raw.slice(0, 150));
    }
    return body;
}

async function uploadMessagePhoto(token, peerId, file) {
    const server = await call(token, 'photos.getMessagesUploadServer', { peer_id: String(peerId) });
    const uploaded = await postUpload(server.upload_url, 'photo', {
        buffer: file.buffer,
        filename: 'photo_' + Date.now() + '.jpg',
        type: 'image/jpeg'
    });
    const field = uploadPhotoField(uploaded && uploaded.photo);
    if (!field) throw new Error('photo empty: ' + JSON.stringify(uploaded).slice(0, 200));
    const saved = await call(token, 'photos.saveMessagesPhoto', {
        photo: field,
        server: String(uploaded.server),
        hash: uploaded.hash
    });
    const list = Array.isArray(saved) ? saved : [saved];
    const attachment = photoAttachment(list[0]);
    if (!attachment) throw new Error('vk photo');
    const remote = largestPhotoUrl(list[0]);
    if (remote) {
        try {
            const got = await axios.get(remote, { responseType: 'arraybuffer', timeout: 30000, maxRedirects: 3 });
            if (!(await samePicture(file.buffer, Buffer.from(got.data)))) throw new Error('photo mismatch');
        } catch (error) {
            if (String(error && error.message || '') === 'photo mismatch') throw error;
        }
    }
    return attachment;
}

function largestPhotoUrl(photo) {
    const sizes = photo && Array.isArray(photo.sizes) ? photo.sizes : [];
    let best = '';
    let area = -1;
    sizes.forEach(item => {
        if (!item || !item.url) return;
        const next = (Number(item.width) || 0) * (Number(item.height) || 0);
        if (next >= area) {
            area = next;
            best = item.url;
        }
    });
    const orig = photo && photo.orig_photo && photo.orig_photo.url;
    return orig || best;
}

async function samePicture(left, right) {
    const sample = buf => sharp(buf, { failOn: 'none' }).resize(16, 16, { fit: 'fill' }).removeAlpha().raw().toBuffer();
    const a = await sample(left);
    const b = await sample(right);
    if (!a.length || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
    return diff / a.length < 35;
}

async function sendPhoto(token, peerId, file, caption, keyboard) {
    let blob = await messagePhoto(file, 2048);
    let shrunk = false;
    if (blob.buffer.length > 1.5 * 1024 * 1024) {
        blob = await messagePhoto(blob, 1600);
        shrunk = true;
    }
    let lastError = null;
    const randomId = deliveryRandomId();
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const attachment = await uploadMessagePhoto(token, peerId, blob);
            await deliverFile(token, peerId, caption, attachment, undefined, randomId, keyboard);
            return;
        } catch (error) {
            lastError = error;
            if (sendUncertain(error)) throw error;
            const message = String(error && error.message || '');
            if (!shrunk && (blob.buffer.length > 800 * 1024 || /photo empty|photo mismatch|upload HTTP [45]/.test(message))) {
                blob = await messagePhoto(blob, 1280);
                shrunk = true;
            }
            if (attempt < 3) await sleep(attempt * 3000);
        }
    }
    throw lastError || new Error('vk photo');
}

function mediaFile(kind, buffer) {
    if (!buffer) return null;
    if (kind === 'video') return { buffer, filename: 'neuroyaga.mp4', type: 'video/mp4', title: 'Видео.mp4' };
    if (kind === 'audio') {
        const facts = works.audioFacts(buffer);
        if (!facts) return null;
        const title = facts.ext === 'wav' ? 'Аудио.wav' : facts.ext === 'ogg' ? 'Аудио.ogg' : facts.ext === 'm4a' ? 'Аудио.m4a' : 'Аудио.mp3';
        return { buffer, filename: facts.filename, type: facts.mime, title };
    }
    return null;
}

async function uploadMessageVideo(token, file, deadline) {
    const group = (typeof communityList === 'function' ? communityList() : []).find(item => item && item.token === token);
    const params = { name: 'НейроЯга', is_private: 1, wallpost: 0 };
    if (group && group.id) params.group_id = String(group.id);
    const saved = await call(token, 'video.save', params);
    if (!saved || !saved.upload_url || saved.video_id == null || saved.owner_id == null) throw new Error('vk video');
    await postFileAttempts(saved.upload_url, 'video_file', file, 180000, deadline, true);
    const key = saved.access_key ? `_${saved.access_key}` : '';
    return `video${saved.owner_id}_${saved.video_id}${key}`;
}

function stopForDeadline(error) {
    const spent = error && typeof error === 'object' ? error : new Error('vk upload');
    spent.deadlineSpent = true;
    return spent;
}

async function sendDoc(token, peerId, file, caption, title, deadline) {
    const limit = deadline || (Date.now() + FILE_SEND_MS);
    const randomId = deliveryRandomId();
    let step = 'docs.getMessagesUploadServer';
    try {
        const wait = String(file && file.type || '').startsWith('video/') ? 180000 : 60000;
        let uploaded = null;
        let last = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
            const left = limit - Date.now();
            if (left <= 0) {
                const spent = stopForDeadline(last);
                if (!last) {
                    spent.unattempted = true;
                    console.error(missHead(token, peerId) + ': отправку не начали, истёк срок');
                    spent.logged = true;
                }
                throw spent;
            }
            step = 'docs.getMessagesUploadServer';
            const server = await call(token, 'docs.getMessagesUploadServer', { peer_id: String(peerId), type: 'doc' }, left);
            const afterUrl = limit - Date.now();
            if (afterUrl <= 0) throw stopForDeadline(last);
            step = 'postFile';
            const started = Date.now();
            try {
                uploaded = await postFile(server.upload_url, 'file', file, Math.min(wait, afterUrl));
                if (!usableDocFile(uploaded)) {
                    const missing = new Error('ВК не принял файл');
                    missing.uploadAnswer = true;
                    missing.uploadStatus = 200;
                    missing.uploadFacts = uploaded && uploaded[UPLOAD_FACTS];
                    throw missing;
                }
                noteUploadTry(token, peerId, file, attempt, 'HTTP 200', Math.max(1, Math.round((Date.now() - started) / 1000)), uploaded[UPLOAD_FACTS]);
                break;
            } catch (error) {
                last = error;
                noteUploadTry(token, peerId, file, attempt, uploadNote(error) || 'сбой', Math.max(1, Math.round((Date.now() - started) / 1000)), error && error.uploadFacts);
                if (attempt >= 3 || !retryUpload(error)) throw error;
                const pause = attempt === 1 ? 3000 : 8000;
                if (Date.now() + pause >= limit) throw stopForDeadline(error);
                await sleep(pause);
            }
        }
        if (limit - Date.now() <= 0) throw stopForDeadline(last);
        if (!uploaded) throw last || new Error('vk upload');
        step = 'docs.save';
        const savedDoc = await call(token, 'docs.save', { file: uploaded.file, title: title || file.title || 'Картинка' }, limit - Date.now());
        const doc = savedDoc && (savedDoc.doc || savedDoc);
        if (!doc || doc.id == null || doc.owner_id == null) throw new Error('vk doc');
        if (limit - Date.now() <= 0) throw stopForDeadline(null);
        step = 'messages.send';
        await deliverFile(token, peerId, caption, `doc${doc.owner_id}_${doc.id}`, limit, randomId);
    } catch (error) {
        if (error && typeof error === 'object' && !error.stage) error.stage = step;
        noteFileMiss(token, peerId, step, error);
        throw error;
    }
}

const videoSaveNoted = new Set();
const videoSaveBlocked = new Set();

async function sendMedia(token, peerId, buffer, kind, caption, deadline) {
    if (kind === 'audio') {
        const refused = new Error('Аудио в чат ВК открывается кнопкой скачивания');
        refused.code = 'vk_audio_in_app';
        throw refused;
    }
    const file = mediaFile(kind, buffer);
    if (!file) throw new Error('vk file');
    const limit = deadline || (Date.now() + FILE_SEND_MS);
    let documentFallback = false;
    if (kind === 'video' && videoSaveBlocked.has(token)) {
        documentFallback = true;
        console.log(missHead(token, peerId) + ': video.save пропущен, отправляю файлом');
    }
    if (kind === 'video' && !videoSaveBlocked.has(token)) {
        try {
            const attachment = await uploadMessageVideo(token, file, limit);
            const randomId = deliveryRandomId();
            await deliverFile(token, peerId, caption, attachment, undefined, randomId);
            console.log('ВК: в чат ушло видео этой генерации.');
            return;
        } catch (error) {
            const onSend = error && error.stage === 'messages.send';
            const uncertainSend = sendUncertain(error);
            if (!onSend && communityByToken(token) && videoSaveDenied(error)) videoSaveBlocked.add(token);
            if (!onSend && videoSaveDenied(error)) noteVideoRefuse(token, peerId, error);
            if (error && (error.uploadsExhausted || error.deadlineSpent || Date.now() >= limit)) {
                noteFileMiss(token, peerId, error.uploadsExhausted || error.deadlineSpent ? 'postFile' : 'video.save', error);
                throw error;
            }
            if (uncertainSend) {
                console.error(missHead(token, peerId) + ': метод messages.send, результат не подтверждён. Документом не отправляю.');
                if (typeof error === 'object') error.logged = true;
                throw error;
            }
            if (onSend) {
                const code = knownVkCode(error);
                console.error(missHead(token, peerId) + ': метод messages.send, код ' + code + ', отказ подтверждён. Отправляю документом.');
            }
            documentFallback = true;
        }
    }
    try {
        await sendDoc(token, peerId, file, caption, file.title, limit);
    } catch (error) {
        if (documentFallback) console.error(missHead(token, peerId) + ': резерв документом не ушёл');
        throw error;
    }
    if (documentFallback) console.log(missHead(token, peerId) + ': резерв документом отправлен');
    console.log(kind === 'video' ? 'ВК: в чат ушло видео этой генерации.' : 'ВК: в чат ушло аудио этой генерации.');
}

async function sendImage(token, peerId, buffer, caption, original) {
    const file = original?.file || await fileForVk(buffer);
    // Without a download link the chat is the only way to keep the original (e.g. over 8 MiB).
    const documentFirst = original && !original.keyboard?.includes('/file?ft=');
    if (documentFirst) {
        try {
            await sendDoc(token, peerId, file, caption, file.filename, Date.now() + 60000);
            return;
        } catch (error) {
            if (sendUncertain(error)) throw error;
            caption = [caption, 'Не удалось передать оригинал. Отправляю копию для просмотра.'].filter(Boolean).join('\n');
        }
    }
    try {
        await sendPhoto(token, peerId, file, caption, original?.keyboard);
        console.log('ВК: в чат ушло фото этой генерации.');
    } catch (error) {
        const mismatch = /photo mismatch/.test(String(error && error.message || ''));
        if (documentFirst || sendUncertain(error)) throw error;
        console.error(mismatch
            ? 'ВК сохранил другую картинку. Отправляю файл с изображением этой генерации.'
            : `ВК не вставил фото (${error.message || ''}). Отправляю файлом.`);
        await sendDoc(token, peerId, file, caption, original?.file.filename);
    }
}

async function createPayment(amount, description, email, metadata, returnUrl) {
    const shopId = process.env.YOOKASSA_SHOP_ID;
    const secretKey = process.env.YOOKASSA_SECRET_KEY;
    if (!shopId || !secretKey) return null;
    const meta = Object.assign({}, metadata || {});
    const attemptId = meta.attemptId;
    delete meta.attemptId;
    const response = await axios.post('https://api.yookassa.ru/v3/payments', {
        amount: { value: Number(amount).toFixed(2), currency: 'RUB' },
        confirmation: { type: 'redirect', return_url: returnUrl || siteLink() },
        capture: true,
        description,
        metadata: meta,
        receipt: {
            customer: { email },
            items: [{
                description,
                quantity: '1.00',
                amount: { value: Number(amount).toFixed(2), currency: 'RUB' },
                vat_code: Number(process.env.YOOKASSA_VAT_CODE || '1')
            }]
        }
    }, {
        auth: { username: shopId, password: secretKey },
        headers: { 'Idempotence-Key': payAttempt.keyFor(attemptId) },
        timeout: 30000
    });
    return response.data && response.data.confirmation && response.data.confirmation.confirmation_url;
}

async function sendStatus(token, peerId, account, groupId) {
    const balance = await db.getUserBalance(account);
    const model = catalog.getModel((await db.getCurrentModel(account)) || catalog.defaultModelKey('vk'), { audience: 'vk' });
    const empty = Number(balance) > 0 ? '' : '\n\nСейчас 0 кредитов. Нажмите «Пополнить» или откройте «Баланс» в кабинете. После оплаты они придут в этот чат.';
    await sendText(token, peerId,
        `${communityTitle(groupId)}.\n\nБаланс: ${balance} кр.\nМодель: ${model ? model.name : 'текст'}.${empty}\n\n«Модели» — что генерировать. «Пополнить» — оплата в этот чат. «Кабинет» — история, баланс и помощь. «Шаблоны» и «Справка» — отдельные кнопки внизу. «Рейтинг» тоже.`
    );
}

async function sendHelp(token, peerId, groupId) {
    const board = mainMenu(peerId, groupId);
    await sendParts(token, peerId, screenLine(catalog.clientHelp('vk'), 'Справка'), board, board);
}

async function openMenu(token, peerId, account, action, groupId) {
    if (action === 'hello' || action === 'balance') return sendStatus(token, peerId, account, groupId);
    if (action === 'more') return sendText(token, peerId, 'Справка или рейтинг.', moreKeyboard(groupId));
    if (action === 'help') return sendHelp(token, peerId, groupId);
    if (action === 'rate') return sendRating(token, peerId, account, groupId);
    if (action === 'models') {
        const board = JSON.parse(sectionKeyboard());
        if (board.buttons.length < 2) return sendText(token, peerId, 'Сейчас нет доступных моделей.');
        return sendText(token, peerId, screenLine('Выберите раздел. Кнопки внизу, под полем ввода.', 'Модели'), sectionKeyboard());
    }
    if (action === 'pay') {
        const board = JSON.parse(payKeyboard());
        if (board.buttons.length < 2) return sendText(token, peerId, `Пополнение в чате сейчас недоступно. Откройте кабинет: ${siteLink()}`);
        return sendText(token, peerId, screenLine('Выберите пакет внизу. Другие кнопки скрыты. «← Меню» возвращает меню.', 'Пополнить'), payKeyboard());
    }
}

async function answerEvent(token, event, snackbar) {
    const params = {
        event_id: String(event.eventId || ''),
        user_id: String(event.userId),
        peer_id: String(event.peerId)
    };
    if (snackbar) params.event_data = JSON.stringify({ type: 'show_snackbar', text: String(snackbar).slice(0, 90) });
    await call(token, 'messages.sendMessageEventAnswer', params);
}

async function chooseModel(token, peerId, account, key) {
    const model = catalog.getModel(key, { audience: 'vk' });
    if (!model) return sendText(token, peerId, 'Модель недоступна.');
    if (await db.setCurrentModel(account, model.key) === false) {
        return sendText(token, peerId, 'Не удалось выбрать модель. Попробуйте ещё раз.', sectionKeyboard());
    }
    if (model.key === banana3.key) {
        return sendText(token, peerId, `${model.name} · ${catalog.priceLabel(model)}. Напишите, что создать или изменить. Можно приложить до 6 фото. Выберите режим и формат, затем подтвердите цену.`);
    }
    if (model.key === neon.key) return sendText(token,peerId,model.name+' · '+neon.hint,neonBoard());
    if (model.metered) return sendText(token,peerId,model.name+' · '+require('./bratukha-text').hint(model.key), asBoard([[textButton('Новый чат',{a:'text_reset'}),textButton('← Меню',{a:'pay_back'})]]));
    const choice = model.audio
        ? ' Отправьте фото, затем голосовое сообщение.'
        : (modelNeedsChoice(model) ? ' После запроса внизу будут цена и размер, как в Telegram.' : ' Напишите запрос.');
    return sendText(token, peerId, `${model.name}. ${catalog.priceLabel(model)}.${choice}`);
}

async function askOrRun(token, peerId, account, job) {
    const model = catalog.getModel(job.modelKey, { audience: 'vk' });
    const issue = photoInput.problem(model, job.photos?.length || 0);
    if (issue) {
        pendingJob.delete(String(account));
        return sendText(token, peerId, issue);
    }
    if (job.modelKey === banana3.key) {
        if (!model) {
            pendingJob.delete(String(account));
            return sendText(token, peerId, 'Модель недоступна. Выберите другую.', sectionKeyboard());
        }
        try {
            banana3.validate({ prompt: job.prompt, count: job.photos?.length || 0 });
        } catch (error) {
            pendingJob.delete(String(account));
            return sendText(token, peerId, gen.userMessage(error));
        }
    }
    const step = model && job.confirmedPrice == null && choiceKeyboard(model, job);
    if (step) {
        if (!job.photoSlot) {
            job.photoSlot = photoSlot(job.groupId, peerId, account);
            job.expiresAt = Date.now() + PHOTO_HOLD_MS;
        }
        if (job.photos?.length && !job.photoExpiry) {
            const stamp = job.photoExpiry = Symbol();
            setTimeout(() => {
                if (pendingJob.get(String(account))?.photoExpiry === stamp) pendingJob.delete(String(account));
            }, PHOTO_HOLD_MS).unref?.();
        }
        pendingJob.set(String(account), job);
        return sendText(token, peerId, step.text, step.keyboard);
    }
    pendingJob.delete(String(account));
    runJob(token, peerId, account, job).catch(() => {
        console.error('ВК: генерация не завершилась.');
    });
}

const runningJob = new Set();
const heldPhotos = new Map();

async function loadPhotoBuffers(urls) {
    const buffers = [];
    for (const url of urls) {
        let buf = null;
        if (/^https:\/\//i.test(String(url || ''))) {
            for (let attempt = 0; attempt < 2 && !buf; attempt++) {
                try {
                    const res = await axios.get(url, { responseType:'arraybuffer', timeout:30000, maxRedirects:3 });
                    const data = Buffer.from(res.data);
                    if (data.length > 32 && !/^(text\/|application\/json)/i.test(res.headers?.['content-type'] || '')) buf = data;
                } catch (_) {}
            }
        }
        buffers.push(buf);
    }
    return buffers;
}

function takeReferencePhotos(account, fresh) {
    const key = String(account);
    const held = heldPhotos.get(key);
    heldPhotos.delete(key);
    const age = held ? Date.now() - held.at : PHOTO_HOLD_MS;
    return keepPhotos(held && held.buffers, fresh, age);
}

function stashPhotos(account, fresh, prompt) {
    const key = String(account);
    const held = heldPhotos.get(key);
    const age = held ? Date.now() - held.at : PHOTO_HOLD_MS;
    const older = held && age < PHOTO_HOLD_MS ? held.buffers : [];
    const buffers = older.concat(fresh || []).filter(Boolean);
    const kept = String(prompt || (held && age < PHOTO_HOLD_MS ? held.prompt : '') || '');
    const expiry = Symbol();
    heldPhotos.set(key, { buffers, at: Date.now(), prompt: kept, expiry });
    setTimeout(() => {
        if (heldPhotos.get(key)?.expiry === expiry) heldPhotos.delete(key);
    }, PHOTO_HOLD_MS).unref?.();
    return buffers;
}

function takeHeldPrompt(account) {
    const held = heldPhotos.get(String(account));
    return held && Date.now()-held.at < PHOTO_HOLD_MS ? String(held.prompt || '') : '';
}

async function loadVoiceBuffer(voice) {
    if (!voice || !/^https:\/\//i.test(String(voice.url || ''))) return null;
    const seconds = Math.round(Number(voice.seconds) || 0);
    if (!(seconds > 0) || seconds > 120) return null;
    try {
        const res = await axios.get(voice.url, { responseType: 'arraybuffer', timeout: 30000, maxRedirects: 3 });
        const buffer = Buffer.from(res.data);
        if (buffer.length < 32 || buffer.length > 8 * 1024 * 1024) return null;
        return { buffer, mime: voice.mime || 'audio/ogg', seconds };
    } catch (error) {
        return null;
    }
}

async function beginAvatar(token, peerId, account, pack) {
    const modelKey = (await db.getCurrentModel(account)) || catalog.defaultModelKey('vk');
    const slot = photoSlot(pack.groupId, peerId, account);
    const remembered = takeHeldPrompt(slot);
    if (pack.fresh.length > 1) {
        heldPhotos.delete(slot);
        return sendText(token, peerId, photoInput.problem({audio:true}, pack.fresh.length));
    }
    if (pack.fresh.length && !pack.voice) {
        heldPhotos.delete(slot);
        stashPhotos(slot, pack.fresh, pack.text || remembered);
        await sendText(token, peerId, 'Фото получил. Теперь отправьте голосовое — человек на фото его произнесёт.');
        return;
    }
    if (pack.fresh.length) heldPhotos.delete(slot);
    const photos = takeReferencePhotos(slot, pack.fresh);
    const prompt = pack.text || remembered;
    if (!pack.voice) {
        if (photos.length) stashPhotos(slot, photos, prompt);
        await sendText(token, peerId, 'Говорящее фото: отправьте фото, затем голосовое сообщение.');
        return;
    }
    if (!photos.length) {
        await sendText(token, peerId, 'Сначала отправьте фото, затем голосовое сообщение.');
        return;
    }
    const audio = await loadVoiceBuffer(pack.voice);
    if (!audio) {
        stashPhotos(slot, photos, prompt);
        await sendText(token, peerId, 'Голосовое не прочиталось. Отправьте его ещё раз.');
        return;
    }
    return askOrRun(token, peerId, account, {
        prompt,
        modelKey,
        quality: '',
        duration: 0,
        aspect: '',
        groupId: pack.groupId || '',
        photos,
        audioBuffer: audio.buffer,
        audioMime: audio.mime,
        audioSeconds: audio.seconds
    });
}

async function completePhotos(token, incoming) {
    const urls = incoming.photos || [];
    if (!urls.length || (urls.length > 1 && urls.every(Boolean))) return urls;
    const methods = [];
    if (incoming.cmid) methods.push(['messages.getByConversationMessageId', {
        peer_id:String(incoming.peerId), conversation_message_ids:String(incoming.cmid)
    }]);
    if (incoming.messageId) methods.push(['messages.getById', {message_ids:String(incoming.messageId)}]);
    for (const [method, params] of methods) {
        try {
            const res = await call(token, method, params, 4000);
            const msg = res?.items?.[0];
            if (!msg || (msg.peer_id && Number(msg.peer_id) !== incoming.peerId)) continue;
            const full = messagePhotoUrls(msg);
            if (full.length > urls.length || (full.length === urls.length && full.every(Boolean))) return full;
        } catch (_) {}
    }
    return urls;
}

function watchProgress(token, peerId, messageId, keyboard, progress) {
    const id = Number(messageId);
    if (!id || !progress) return;
    let cmid;
    progress.watch(async (message, final) => {
        if (cmid == null) {
            const found = await call(token, 'messages.getById', { message_ids: String(id) }, 3000);
            const item = found?.items?.[0];
            cmid = Number(item?.conversation_message_id || item?.cmid) || 0;
        }
        await call(token, 'messages.edit', {
            peer_id: String(peerId),
            ...(cmid ? { cmid: String(cmid) } : { message_id: String(id) }),
            message,
            ...(final ? {} : { keyboard })
        }, 4000);
    });
}

const WORKS_PLACE = '\u201e\u041c\u043e\u0438 \u0440\u0430\u0431\u043e\u0442\u044b\u201c';
const BOTH_TRACKS_SENT = 'Готово! Обе композиции отправлены.';
const READY_BOTH = '🎵 Ваши композиции готовы!\n\nПрослушать и скачать их можно в разделе ' + WORKS_PLACE + '.';
const READY_ONE = '🎵 Ваше аудио готово! Его можно прослушать и скачать в разделе ' + WORKS_PLACE + '.';
const MUSIC_BOTH = '🎵 Ваши композиции готовы! Прослушать и скачать их можно в разделе ' + WORKS_PLACE + '.';
const MUSIC_ONE = '🎵 Ваша композиция готова! Прослушать и скачать её можно в разделе ' + WORKS_PLACE + '.';
const VOICE_READY = '🎙️ Ваша озвучка готова! Прослушать и скачать её можно в разделе ' + WORKS_PLACE + '.';
const READY_LEFT = 'Оставшиеся композиции можно прослушать и скачать в разделе ' + WORKS_PLACE + '.';
const READY_VIDEO = '🎬 Ваше видео готово! Его можно посмотреть и скачать в разделе ' + WORKS_PLACE + '.';
const READY_IMAGE = '🖼 Ваше изображение готово! Его можно посмотреть и скачать в разделе ' + WORKS_PLACE + '.';
const NOWHERE = 'Результат сейчас недоступен. Напишите в поддержку.';

function chargeSuffix(result) {
    const cost = Number(result && result.cost);
    if (!(cost > 0)) return '';
    const balance = result && result.balance;
    if (balance == null || balance === '') return ' Списано ' + cost + ' кр.';
    return ' Списано ' + cost + ' кр. Осталось ' + balance + '.';
}

const UNCERTAIN_SEND = 'Отправку в чат подтвердить не удалось.';

function workSaved(id) {
    if (typeof id === 'number') return Number.isInteger(id) && id > 0;
    if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return true;
    return false;
}

function confirmedSaves(result) {
    if (Array.isArray(result && result.saved)) return result.saved.some(workSaved);
    return workSaved(result && result.workId);
}

function keptCount(ids) {
    const seen = new Set();
    (Array.isArray(ids) ? ids : []).forEach(id => {
        if (workSaved(id)) seen.add(String(Number(id)));
    });
    return seen.size;
}

function pieceList(result) {
    const buffers = [result && result.buffer].concat(Array.isArray(result && result.extra) ? result.extra : []);
    const listed = Array.isArray(result && result.saved) ? result.saved : null;
    const pieces = [];
    const seen = new Set();
    for (let i = 0; i < buffers.length; i += 1) {
        const buffer = buffers[i];
        if (!Buffer.isBuffer(buffer) || buffer.length === 0 || seen.has(buffer)) continue;
        seen.add(buffer);
        const id = listed ? listed[i] : (i === 0 ? result && result.workId : null);
        pieces.push({ buffer, id });
    }
    return pieces;
}

function saveAlignment(sent, ids) {
    const flags = Array.isArray(sent) ? sent : [];
    const list = Array.isArray(ids) ? ids : [];
    const seen = new Set();
    let saved = 0;
    let savedUndelivered = 0;
    const total = Math.max(flags.length, list.length);
    for (let i = 0; i < total; i += 1) {
        if (!workSaved(list[i])) continue;
        const key = String(Number(list[i]));
        if (seen.has(key)) continue;
        seen.add(key);
        saved += 1;
        if (flags[i] !== true) savedUndelivered += 1;
    }
    return { saved, savedUndelivered };
}

function savedPlace(savedUndelivered) {
    if (savedUndelivered >= 2) return READY_BOTH;
    if (savedUndelivered === 1) return READY_ONE;
    return '';
}

function musicDeliveryText(result, sent, ids) {
    const flags = Array.isArray(sent) ? sent : [];
    const total = flags.length;
    if (total < 2) return '';
    const delivered = flags.filter(flag => flag === true).length;
    const unknown = flags.filter(flag => flag === 'unknown').length;
    const skipped = flags.filter(flag => flag === 'skipped').length;
    const align = saveAlignment(flags, ids);
    const kept = align.saved;
    const charge = chargeSuffix(result);
    if (delivered === total && unknown === 0 && skipped === 0) {
        if (total === 2) return BOTH_TRACKS_SENT + charge;
        let text = 'Готово! В чат отправлено ' + delivered + ' из ' + total + ' композиций.';
        if (kept > 0) text += ' Сохранено ' + kept + ' из ' + total + '.';
        return text + charge;
    }
    if (unknown > 0) {
        const place = savedPlace(align.savedUndelivered);
        const where = place ? ' ' + place : (align.saved ? '' : ' ' + NOWHERE);
        return UNCERTAIN_SEND + where + charge;
    }
    if (delivered > 0 && align.savedUndelivered > 0) {
        return 'В чат пришла часть композиций. ' + READY_LEFT + charge;
    }
    if (delivered > 0 && kept > 0) return (kept >= 2 ? READY_BOTH : READY_ONE) + charge;
    if (delivered > 0) return 'В чат пришла часть композиций.' + charge;
    if (kept >= 2) return READY_BOTH + charge;
    if (kept === 1) return READY_ONE + charge;
    return NOWHERE + charge;
}

function voiceModel(modelKey) {
    return modelKey === 'qwen3-tts' || modelKey === 'qwen3-tts-flash';
}

function audioCabinetText(result, modelKey) {
    const ids = Array.isArray(result && result.saved) ? result.saved : [result && result.workId];
    if (!keptCount(ids)) return NOWHERE;
    if (voiceModel(modelKey)) return VOICE_READY;
    if (keptCount(ids) >= 2) return MUSIC_BOTH;
    return MUSIC_ONE;
}

function readyLine(type, count) {
    if (type === 'video') return READY_VIDEO;
    if (type === 'image') return READY_IMAGE;
    if (count >= 2) return READY_BOTH;
    return READY_ONE;
}

function trackDeadline(result) {
    const cap = Date.now() + FILE_SEND_MS;
    const asked = Number(result && result.deliveryDeadline);
    if (Number.isFinite(asked) && asked < cap) return asked;
    return cap;
}

function noteTrack(index, error) {
    if (!error || typeof error !== 'object' || error.trackNoted) return;
    if (error.unattempted) {
        console.error('ВК: композиция ' + (index + 1) + ', отправку не начали, истёк срок');
        error.trackNoted = true;
        return;
    }
    const parts = ['композиция ' + (index + 1)];
    if (error.stage) parts.push('этап ' + error.stage);
    const status = uploadHttpStatus(error);
    if (error.uploadUnreadable) parts.push('нечитаемый ответ');
    else if (error.uploadAnswer) parts.push('HTTP ' + (error.uploadStatus || status || 200) + ', ответ не принят');
    else if (status) parts.push('HTTP ' + status);
    else {
        const note = transportNote(error);
        if (note) parts.push(note);
    }
    const api = callNote(error);
    if (api) parts.push(api);
    console.error('ВК: ' + parts.join(', '));
    error.trackNoted = true;
}

function trackState(error) {
    if (error && error.unattempted) return 'skipped';
    if (error && error.stage === 'messages.send' && !error.notStarted && !knownVkCode(error)) return 'unknown';
    return false;
}

function audioKeyboard(account, peerId, groupId, ids) {
    const saved = (Array.isArray(ids) ? ids : []).filter(workSaved);
    if (!saved.length) return supportLockKeyboard(account, groupId);
    const tracks = saved.map((id, index) => ({
        id,
        label: saved.length > 1 ? ('Скачать композицию №' + (index + 1)) : 'Скачать файл'
    }));
    return fileFallbackKeyboard(account, peerId, groupId, tracks);
}

async function deliverAudioTracks(token, peerId, result, groupId, modelKey) {
    const ids = Array.isArray(result && result.saved) ? result.saved : [result && result.workId];
    const kept = keptCount(ids);
    const text = (kept ? audioCabinetText(result, modelKey) : NOWHERE) + chargeSuffix(result);
    const owner = accountId(peerId);
    const group = groupId || currentGroup();
    await sendText(token, peerId, text, audioKeyboard(owner, peerId, group, ids));
    return [];
}

async function runJob(token, peerId, account, job) {
    const key = String(account);
    if (runningJob.has(key) || gen.isBusy(account)) {
        await sendText(token, peerId, 'Дождитесь завершения предыдущей генерации.', payLockKeyboard());
        return;
    }
    runningJob.add(key);
    let progress;
    try {
        const picked = catalog.getModel(job.modelKey, { audience: 'vk' });
        const photos = Array.isArray(job.photos) ? job.photos : [];
        const issue = photoInput.problem(picked, photos.length);
        if (issue) return sendText(token, peerId, issue);
        const prepared = await gen.prepare({
            userId: account,
            modelKey: job.modelKey,
            hasImage: photos.length > 0,
            hasText: !!(job.prompt && String(job.prompt).trim()),
            audience: 'vk',
            quality: job.quality || null,
            duration: job.duration || null,
            audioSeconds: job.audioSeconds || 0
        });
        if (job.modelKey === banana3.key && prepared.price !== job.confirmedPrice) {
            return sendText(token, peerId, 'Цена изменилась. Отправьте запрос заново, чтобы проверить новую цену. Кредиты не списаны.');
        }
        progress = chatProgress.create(prepared.model, job.quality);
        const keyboard = payLockKeyboard();
        const messageId = await sendText(token, peerId, progress?.initial || 'Делаю ответ…', keyboard);
        watchProgress(token, peerId, messageId, keyboard, progress);
        const result = await gen.run({
            userId: account,
            room: neonRoom(job.groupId,peerId), requestId: job.requestId,
            onStage: progress?.stage,
            prompt: job.prompt,
            model: prepared.model,
            plugin: prepared.plugin,
            fileBuffer: photos.length === 1 ? photos[0] : null,
            fileBuffers: photos.length > 1 ? photos : undefined,
            aspectRatio: job.aspect && job.aspect !== 'auto' ? job.aspect : null,
            ...(job.background ? { tune: { background: job.background } } : {}),
            duration: job.duration || null,
            quality: job.quality || null,
            audioBuffer: job.audioBuffer || null,
            audioMime: job.audioMime || 'audio/ogg',
            audioSeconds: job.audioSeconds || 0,
            reason: `ВК · ${prepared.model.name}`,
            groupId: job.groupId || ''
        });
        progress?.stage('sending');
        const done = `Готово. Списано ${result.cost} кр. Осталось ${result.balance}.`;
        const originalKeyboard = job.modelKey === banana3.key && workSaved(result.workId) &&
            String(accountId(peerId)) === String(account) && Number(peerId) < 2000000000
            ? fileFallbackKeyboard(account, peerId, job.groupId, [{ id: result.workId, label: 'Скачать оригинал' }])
            : '';
        try {
            if (result.buffer && result.type === 'image') {
                const pictures = [result.buffer].concat(result.extra || []).filter(Boolean);
                let sent = 0;
                let lastError = null;
                for (const picture of pictures) {
                    try {
                        const caption = sent === 0 ? done : '';
                        if (job.modelKey === banana3.key) {
                            const type = works.sniffMime('image', picture);
                            const filename = 'nano-banana-3.' + (type === 'image/jpeg' ? 'jpg' : type.split('/')[1]);
                            await sendImage(token, peerId, picture, caption, {
                                file: { buffer: picture, type, filename }, keyboard: originalKeyboard
                            });
                        } else {
                            await sendImage(token, peerId, picture, caption);
                        }
                        sent += 1;
                    } catch (pictureError) {
                        lastError = pictureError;
                    }
                }
                if (!sent) throw lastError || new Error('vk photo');
            } else if (result.type === 'audio') {
                await deliverAudioTracks(token, peerId, result, job.groupId, job.modelKey);
            } else if (result.buffer && result.type === 'video') {
                const files = [result.buffer].concat(result.extra || []).filter(Boolean);
                for (let i = 0; i < files.length; i++) {
                    await sendMedia(token, peerId, files[i], 'video', i === 0 ? done : '');
                }
            } else if (result.model === neon.key) {
                const chunks = neon.parts(result.text+'\n\n'+done);
                for (const part of chunks.slice(0,-1)) await sendText(token,peerId,part,keyboard);
                await sendText(token,peerId,chunks.at(-1),neonBoard());
            } else {
                const answer = String(result.text || 'Готово').slice(0, 3200);
                await sendText(token, peerId, `${answer}\n\n${done}`);
            }
            const delivered = result.type !== 'audio' || confirmedSaves(result);
            await progress?.finish(delivered ? 'sent' : 'delivery');
        } catch (sendError) {
            await progress?.finish('delivery');
            if (result && result.type === 'audio') {
                const savedAudio = confirmedSaves(result);
                const whereAudio = savedAudio ? audioCabinetText(result, job.modelKey) : NOWHERE;
                const audioKeys = audioKeyboard(account, peerId, job.groupId, Array.isArray(result.saved) ? result.saved : [result.workId]);
                await sendText(token, peerId, whereAudio + chargeSuffix(result), audioKeys);
                return;
            }
            const saved = confirmedSaves(result);
            const unknown = sendError && sendError.stage === 'messages.send' && !sendError.notStarted && !knownVkCode(sendError);
            const where = saved
                ? readyLine(result.type, keptCount(result.saved) || (workSaved(result.workId) ? 1 : 0))
                : NOWHERE;
            const savedIds = Array.isArray(result.saved) ? result.saved : [result.workId];
            const several = savedIds.filter(workSaved).length > 1;
            const tracks = savedIds.map((id, index) => ({
                id,
                label: several ? ('Композиция ' + (index + 1)) : 'Скачать файл'
            }));
            const keyboard = !saved
                ? supportLockKeyboard(account, job.groupId)
                : result.type === 'image'
                    ? originalKeyboard || worksOpenKeyboard(account, peerId, job.groupId)
                    : fileFallbackKeyboard(account, peerId, job.groupId, tracks);
            const head = unknown ? UNCERTAIN_SEND : done;
            await sendText(token, peerId, saved ? `${done} ${where}` : `${head} ${where}`, keyboard);
        }
        return;
    } catch (error) {
        await progress?.finish('error');
        if (error && error.code === 'no_credits') {
            await sendText(token, peerId, `${error.message}\n\nНажмите «Пополнить» внизу.`);
            return;
        }
        await sendText(token, peerId, gen.userMessage(error), menuBackKeyboard());
    } finally {
        runningJob.delete(key);
    }
}

async function holdPayment(token, peerId, account, text, action, groupId) {
    const key = String(account);
    const pending = pendingPay.get(key);
    if (!pending) return false;
    if (pending.stage === 'link') {
        await sendText(token, peerId, waitLine('Пополнить', 'Оплата ещё открыта. Нажмите «Оплатить» или «Назад».'), payLinkKeyboard(pending.url));
        return true;
    }
    if (action) {
        await sendText(token, peerId, waitLine('Пополнить', 'Сейчас нужна почта для чека или кнопка «Назад».'), payLockKeyboard());
        return true;
    }
    const email = String(text || '').trim();
    if (!emailOk(email)) {
        const code = promo.normalizeCode(email);
        if (code.length >= 4 && code.length === email.replace(/[^A-Za-z0-9]/g, '').length) {
            const shown = await promo.canUse(code, key, pending.pkgId);
            if (!shown.ok) {
                await sendText(token, peerId, waitLine('Пополнить', shown.error), payLockKeyboard());
                return true;
            }
            pendingPay.set(key, Object.assign({}, pending, { code, pay: shown.pay }));
            await sendText(token, peerId, waitLine('Пополнить', `Промокод принят. К оплате ${shown.pay} ₽ вместо ${shown.full} ₽. Напишите почту для чека.`), payLockKeyboard());
            return true;
        }
        await sendText(token, peerId, waitLine('Пополнить', 'Это не почта. Напишите адрес для чека или промокод. «Назад» возвращает к пакетам.'), payLockKeyboard());
        return true;
    }
    const pkg = catalog.getPackage(pending.pkgId);
    if (!pkg) {
        pendingPay.delete(key);
        await sendText(token, peerId, 'Пакет больше недоступен. Нажмите «Пополнить».', mainMenu(peerId));
        return true;
    }
    let amount = pkg.price;
    let promoId = 0;
    if (pending.code) {
        const deal = await promo.take(pending.code, key, pkg.id);
        if (!deal.ok) {
            pendingPay.set(key, { stage: 'email', pkgId: pkg.id, groupId: String(pending.groupId || groupId || '').replace(/\D/g, ''), attemptId: pending.attemptId, paySig: pending.paySig });
            await sendText(token, peerId, waitLine('Пополнить', deal.error), payLockKeyboard());
            return true;
        }
        amount = deal.pay;
        promoId = deal.id;
    }
    let url = null;
    try {
        const home = String(pending.groupId || groupId || '').replace(/\D/g, '');
        url = await createPayment(
            amount,
            `Покупка ${pkg.title}`,
            email,
            { userId: key, credits: String(pkg.credits), vkGroup: home, promo: promoId ? String(promoId) : '', attemptId: payIntent(pending, amount, email) },
            chatReturnUrl(home)
        );
    } catch (e) {
        url = null;
    }
    if (!url) {
        if (promoId) await promo.giveBack(promoId, key);
        await sendText(token, peerId, waitLine('Пополнить', 'Оплата не открылась. Напишите почту ещё раз или нажмите «Назад».'), payLockKeyboard());
        return true;
    }
    pendingPay.set(key, { stage: 'link', pkgId: pkg.id, url, groupId: String(pending.groupId || groupId || '').replace(/\D/g, '') });
    const sum = amount === pkg.price ? `${pkg.price} ₽` : `${amount} ₽ вместо ${pkg.price} ₽`;
    await sendText(
        token,
        peerId,
        waitLine('Пополнить', `Почта принята. К оплате ${sum}. Нажмите «Оплатить» — откроется страница банка.\n\nЕсли ВК спросит, подтвердите переход: это оплата. После оплаты кредиты придут в этот чат. «Назад» возвращает к пакетам.`),
        payLinkKeyboard(url)
    );
    return true;
}

async function holdMove(token, peerId, account, text, action) {
    const key = String(account);
    const pending = pendingMove.get(key);
    if (!pending) return false;
    if (action === 'move_yes') {
        if (pending.stage !== 'confirm' || !pending.to || !(pending.amount > 0)) {
            const early = pending.stage === 'amount' ? payLockKeyboard() : menuBackKeyboard();
            await sendText(token, peerId, waitLine('Перенос', 'Сначала напишите номер Telegram.'), early);
            return true;
        }
        const moved = await bridge.moveCredits(db, {
            fromId: key,
            toId: pending.to,
            amount: pending.amount,
            takeReason: `Перенос в Telegram ${pending.to}`,
            giveReason: 'Перенос из ВК'
        });
        pendingMove.delete(key);
        if (!moved.ok) {
            await sendText(token, peerId, `${moved.error}\n\nВы в меню.`, mainMenu(peerId));
            return true;
        }
        await sendText(token, peerId, `Перенесли ${pending.amount} кр. в Telegram. Здесь осталось ${moved.balance} кр.`, mainMenu(peerId));
        try { await tellTelegram(pending.to, `Из ВК перенесли ${pending.amount} кр. Они уже на балансе Telegram.`); } catch (e) {}
        return true;
    }
    const board = pending.stage === 'confirm' ? moveConfirmKeyboard() : (pending.stage === 'amount' ? payLockKeyboard() : menuBackKeyboard());
    if (action) {
        const backWord = pending.stage === 'who' ? '← Меню' : 'Назад';
        await sendText(token, peerId, waitLine('Перенос', `Сейчас перенос. Напишите данные или нажмите «${backWord}».`), board);
        return true;
    }
    if (pending.stage === 'who') {
        const raw = String(text || '').trim();
        let to = /^\d{5,15}$/.test(raw) ? raw : '';
        if (!to) {
            const found = await db.findTelegramUser(raw);
            if (found && found.ambiguous) {
                await sendText(token, peerId, waitLine('Перенос', 'Таких имён несколько. Напишите номер из Telegram.'), menuBackKeyboard());
                return true;
            }
            if (found) to = String(found.user_id);
        }
        if (!to || Number(to) <= 0) {
            await sendText(token, peerId, waitLine('Перенос', 'Это не номер Telegram. Напишите число или @имя, либо нажмите «← Меню».'), menuBackKeyboard());
            return true;
        }
        pending.to = to;
        pending.stage = 'amount';
        const balance = await db.getUserBalance(account);
        await sendText(token, peerId, waitLine('Перенос', `Номер Telegram: ${to}\nНа балансе ${balance} кр.\nНапишите, сколько перенести.`), payLockKeyboard());
        return true;
    }
    const amount = bridge.amountOf(text);
    const balance = await db.getUserBalance(account);
    if (!amount) {
        await sendText(token, peerId, waitLine('Перенос', 'Напишите целое число кредитов или нажмите «Назад».'), payLockKeyboard());
        return true;
    }
    if (amount > balance) {
        await sendText(token, peerId, waitLine('Перенос', `На балансе ${balance} кр. — больше перенести нельзя.`), payLockKeyboard());
        return true;
    }
    pending.amount = amount;
    pending.stage = 'confirm';
    await sendText(token, peerId, waitLine('Перенос', `Перенести ${amount} кр. в Telegram ${pending.to}?`), moveConfirmKeyboard());
    return true;
}

async function goBack(token, peerId, account, groupId) {
    const key = String(account);
    if (runningJob.has(key) || gen.isBusy(account)) {
        return sendText(token, peerId, 'Ответ ещё готовится.', payLockKeyboard());
    }
    const job = pendingJob.get(key);
    if (job?.modelKey === banana3.key) {
        if (String(job.groupId) !== String(groupId || '')) return;
        if (bananaPicker.choose(job, job.picker?.token, 'back') === 'show') return askOrRun(token, peerId, account, job);
    }
    if (job && (job.aspect || job.duration || job.quality)) {
        if (job.aspect) job.aspect = '';
        else if (job.duration) job.duration = 0;
        else job.quality = '';
        return askOrRun(token, peerId, account, job);
    }
    pendingJob.delete(key);
    const pay = pendingPay.get(key);
    if (pay && (pay.stage === 'email' || pay.stage === 'link')) {
        pendingPay.delete(key);
        return sendText(token, peerId, screenLine('Выберите пакет внизу. «← Меню» возвращает меню.', 'Пополнить'), payKeyboard());
    }
    pendingPay.delete(key);
    const move = pendingMove.get(key);
    if (move && move.stage === 'confirm') {
        move.stage = 'amount';
        move.amount = 0;
        return sendText(token, peerId, waitLine('Перенос', 'Напишите, сколько кредитов перенести. «Назад» — к номеру Telegram.'), payLockKeyboard());
    }
    if (move && move.stage === 'amount') {
        move.stage = 'who';
        return sendText(token, peerId, waitLine('Перенос', 'Напишите номер или @имя в Telegram. «← Меню» возвращает меню.'), menuBackKeyboard());
    }
    pendingMove.delete(key);
    pendingShop.delete(key);
    await rememberDialog(account, '');
    return sendText(token, peerId, 'Вы в меню.', mainMenu(peerId, groupId));
}

function messageParts(text) {
    const size = 3500;
    const src = String(text || '');
    const out = [];
    let rest = src;
    while (rest.length > size) {
        let cut = rest.lastIndexOf('\n', size);
        if (cut < size * 0.4) cut = size;
        out.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^\n+/, '');
    }
    if (rest) out.push(rest);
    return out.length ? out : [''];
}

async function sendParts(token, peerId, text, keyboard, between) {
    const parts = messageParts(text);
    const middle = between || menuBackKeyboard();
    for (let i = 0; i < parts.length; i++) {
        await sendText(token, peerId, parts[i], i === parts.length - 1 ? keyboard : middle);
    }
}

async function holdAudit(token, peerId, account, text, action, groupId) {
    const key = String(account);
    if (!pendingAudit.has(key)) return false;
    if (action) return false;
    const raw = String(text || '').trim();
    if (!raw) {
        await sendText(token, peerId, waitLine('Аудит', audit.guide()), menuBackKeyboard());
        return true;
    }
    if (runningAudit.has(key)) {
        await sendText(token, peerId, waitLine('Аудит', 'Отчёт уже готовится. Дождитесь его в этом чате. «← Меню» выходит из аудита.'), menuBackKeyboard());
        return true;
    }
    runningAudit.add(key);
    await sendText(token, peerId, waitLine('Аудит', 'Смотрю сообщество. Отчёт придёт в этот чат. После него можно сразу прислать следующую ссылку.'), menuBackKeyboard());
    audit.run(raw, token).then(async report => {
        const still = dialogKind(account) === 'audit';
        const board = still ? menuBackKeyboard() : mainMenu(peerId, groupId);
        await sendParts(token, peerId, report, board);
        if (!still) return;
        await sendText(token, peerId, waitLine('Аудит', 'Аудит всё ещё открыт. Следующую ссылку пришлите сюда же, без кнопок моделей. «← Меню» возвращает меню.'), menuBackKeyboard());
    }).catch(async error => {
        const shown = error && error.audit
            ? error.message
            : 'Не получилось разобрать это сообщество. Проверьте, что оно открытое и ссылка верная.';
        const stillAudit = dialogKind(account) === 'audit';
        const board = stillAudit ? menuBackKeyboard() : mainMenu(peerId, groupId);
        try { await sendText(token, peerId, stillAudit ? waitLine('Аудит', shown) : shown, board); } catch (e) {}
    }).finally(() => runningAudit.delete(key));
    return true;
}

async function holdDialog(token, peerId, account, text, action, groupId, mode) {
    if (mode === 'club') {
        if (action && action !== 'club') {
            return sendText(token, peerId, closedHint('club'), menuBackKeyboard());
        }
        if (action === 'club') return sendText(token, peerId, waitLine('Клуб', club.overview()), menuBackKeyboard());
        if (await holdClub(token, peerId, account, text, '', groupId)) return;
        return sendText(token, peerId, waitLine('Клуб', club.overview()), menuBackKeyboard());
    }
    if (action && action !== 'audit') {
        return sendText(token, peerId, closedHint('audit'), menuBackKeyboard());
    }
    if (action === 'audit') return sendText(token, peerId, waitLine('Аудит', audit.guide()), menuBackKeyboard());
    if (await holdAudit(token, peerId, account, text, '', groupId)) return;
    return sendText(token, peerId, waitLine('Аудит', audit.guide()), menuBackKeyboard());
}

function isMenuBack(failed) {
    let board;
    try { board = JSON.parse(failed); } catch (e) { return false; }
    const rows = board && board.buttons;
    if (!Array.isArray(rows) || rows.length !== 1 || !Array.isArray(rows[0]) || rows[0].length !== 1) return false;
    const action = rows[0][0] && rows[0][0].action;
    if (!action || action.type !== 'text' || action.label !== '← Меню') return false;
    try { return JSON.parse(action.payload || '{}').a === 'pay_back'; } catch (e) { return false; }
}

function isSupportLock(failed) {
    let board;
    try { board = JSON.parse(failed); } catch (e) { return false; }
    const rows = board && board.buttons;
    if (!Array.isArray(rows)) return false;
    const flat = rows.flat();
    const link = flat.some(button => button && button.action && button.action.type === 'open_link' && button.action.label === 'Открыть чат поддержки');
    const back = flat.some(button => {
        if (!button || !button.action || !button.action.payload) return false;
        try { return JSON.parse(button.action.payload).a === 'pay_back'; } catch (e) { return false; }
    });
    return link && back;
}

async function holdAdmin(token, peerId, account, text, action) {
    const board = supportLockKeyboard(account);
    if (action && action !== 'admin') {
        await sendText(token, peerId, closedHint('support'), board);
        return;
    }
    if (action === 'admin') {
        await sendText(token, peerId, waitLine('Поддержка', 'Напишите сообщение администратору. Пока открыто это окно, модели не запускаются. «← Меню» возвращает меню.'), board);
        return;
    }
    const raw = String(text || '').trim();
    if (!raw) {
        await sendText(token, peerId, waitLine('Поддержка', 'Напишите сообщение администратору. «← Меню» возвращает меню.'), board);
        return;
    }
    try { await db.createTicket(account, `vk ${peerId}`, raw, 'vk-admin'); } catch (error) {}
    const note = `Сообщение администратору из ВК ${peerId}:\n${raw.slice(0, 1500)}`;
    for (const adminId of auth.adminIds()) {
        try { await tellTelegram(adminId, note); } catch (error) {}
    }
    await sendText(token, peerId, waitLine('Поддержка', 'Сообщение ушло администратору. Ответ придёт в этот чат. Можно написать ещё. Модели молчат, пока не нажмёте «← Меню».'), board);
}

async function holdClub(token, peerId, account, text, action, groupId) {
    const key = String(account);
    if (!pendingClub.has(key)) return false;
    if (action) return false;
    const raw = String(text || '').trim();
    if (!raw) {
        await sendText(token, peerId, waitLine('Клуб', club.overview()), menuBackKeyboard());
        return true;
    }
    let posts = [];
    try { posts = await club.searchPosts(raw); } catch (error) {}
    await sendText(token, peerId, waitLine('Клуб', club.reply(raw, posts)), menuBackKeyboard());
    return true;
}

async function reply(token, peerId, account, text, payload, groupId, photoUrls, voice, incoming) {
    const slot = photoSlot(groupId, peerId, account);
    if (payload?.a==='neon_reset') {
        try { await require('./neon-ledger').reset(db.pool,account,neonRoom(groupId,peerId)); }
        catch (_) { return sendText(token,peerId,'Не удалось сбросить память. Попробуйте ещё раз.'); }
        return sendText(token,peerId,'Память Gemini 4 Neon в этом чате очищена.',neonBoard());
    }
    if (payload?.a==='text_reset' || text==='/newchat') {
        const current = catalog.getModel(await db.getCurrentModel(account), { audience: 'vk' });
        if (text==='/newchat' && (!current || current.key === neon.key || current.kind !== 'text')) {
            try { await require('./neon-ledger').reset(db.pool,account,neonRoom(groupId,peerId)); }
            catch (_) { return sendText(token,peerId,'Не удалось сбросить память. Попробуйте ещё раз.'); }
            return sendText(token,peerId,'Память Gemini 4 Neon в этом чате очищена.',neonBoard());
        }
        try { await require('./text-memory').reset(db.pool,account,neonRoom(groupId,peerId)); }
        catch (_) { return sendText(token,peerId,'Не удалось начать новый чат. Попробуйте ещё раз.'); }
        return sendText(token,peerId,'Начат новый чат. Предыдущие сообщения больше не входят в запрос.');
    }
    let action = menuAction(text, payload);
    if (action === 'audit' && !auditHere(groupId) && !(payload && payload.a === 'audit')) action = '';
    if (action === 'opt_cancel') {
        photoBursts.clear(slot);
        heldPhotos.delete(slot);
        pendingPay.delete(String(account));
        pendingMove.delete(String(account));
        pendingJob.delete(String(account));
        pendingShop.delete(String(account));
        await rememberDialog(account, '');
        try { await db.clearDonutSurvey(account, groupId); } catch (error) {}
        return sendText(token, peerId, 'Запрос отменён.', mainMenu(peerId, groupId));
    }
    if (action === 'pay_back') {
        try { await db.clearDonutSurvey(account, groupId); } catch (error) {}
        return goBack(token, peerId, account, groupId);
    }
    const mode = await restoreDialog(account);
    if (mode === 'admin' && modeHolds(mode, action)) return holdAdmin(token, peerId, account, text, action);
    if (modeHolds(mode, action) && auditHere(groupId)) return holdDialog(token, peerId, account, text, action, groupId, mode);
    if (await holdDonutSurvey(token, peerId, account, text, action, payload, groupId)) return;
    const choosing = ['nb3','quality','duration','size'].includes(action);
    const open = pendingJob.get(String(account));
    if (choosing && open?.photoSlot && open.photoSlot !== slot) return;
    if (choosing && photoBursts.has(slot)) {
        return sendText(token, peerId, 'Ещё загружаю фото. Дождитесь обновлённого меню.');
    }
    if (action === 'nb3') {
        const key = String(account);
        const job = pendingJob.get(key);
        if (!job) {
            if (runningJob.has(key)) return;
            return sendText(token, peerId, 'Эта кнопка устарела. Отправьте новый запрос.', mainMenu(peerId, groupId));
        }
        if (String(job.groupId) !== String(groupId || '')) return;
        const result = bananaPicker.choose(job, payload.nonce, payload.value);
        if (result === 'stale') return;
        if (result === 'cancel') {
            pendingJob.delete(key);
            return sendText(token, peerId, 'Запрос отменён. Кредиты не списаны.', mainMenu(peerId, groupId));
        }
        return askOrRun(token, peerId, account, job);
    }
    if (action === 'quality' || action === 'duration' || action === 'size') {
        const job = pendingJob.get(String(account));
        if (job?.modelKey === banana3.key) return;
        if (!job) return sendText(token, peerId, 'Запрос устарел. Напишите его ещё раз.', mainMenu(peerId));
        if (action === 'quality') job.quality = payload.q;
        if (action === 'duration') job.duration = Number(payload.d);
        if (action === 'size') job.aspect = payload.s;
        return askOrRun(token, peerId, account, job);
    }
    if (action === 'pack') {
        pendingJob.delete(String(account));
        pendingAudit.delete(String(account));
        pendingClub.delete(String(account));
        pendingAdmin.delete(String(account));
        const pkg = catalog.getPackage(payload && payload.p);
        if (!pkg) return sendText(token, peerId, 'Пакет недоступен.');
        pendingMove.delete(String(account));
        pendingPay.set(String(account), { stage: 'email', pkgId: pkg.id, groupId: String(groupId || '').replace(/\D/g, ''), attemptId: crypto.randomUUID() });
        return sendText(
            token,
            peerId,
            waitLine('Пополнить', `Пакет «${pkg.title}» — ${pkg.price} ₽, ${pkg.credits} кредитов.\n\nЕсли есть промокод, напишите его. Если нет — сразу почту для чека. «Назад» возвращает к пакетам.`),
            payLockKeyboard()
        );
    }
    if (action === 'move') {
        pendingJob.delete(String(account));
        pendingPay.delete(String(account));
        pendingAudit.delete(String(account));
        pendingClub.delete(String(account));
        pendingAdmin.delete(String(account));
        pendingMove.set(String(account), { stage: 'who' });
        const shown = String(account).replace(/^-/, '');
        return sendText(
            token,
            peerId,
            waitLine('Перенос', `Перенос в Telegram.\n\nВаш номер ВК: ${shown}. В Telegram нажмите «Во ВК» и впишите этот номер, чтобы прислать кредиты сюда.\n\nЧтобы отправить кредиты в Telegram, напишите номер или @имя. Другие кнопки скрыты. «← Меню» возвращает меню.`),
            menuBackKeyboard()
        );
    }
    if (await holdPayment(token, peerId, account, text, action, groupId)) return;
    if (await holdMove(token, peerId, account, text, action)) return;
    if (await holdShop(token, peerId, account, text, action, payload, groupId)) return;
    if (action === 'audit') {
        pendingJob.delete(String(account));
        pendingPay.delete(String(account));
        pendingMove.delete(String(account));
        if (!auditHere(groupId)) return sendText(token, peerId, 'Вы в меню.', mainMenu(peerId, groupId));
        await rememberDialog(account, 'audit');
        return sendText(
            token,
            peerId,
            waitLine('Аудит', audit.guide()),
            menuBackKeyboard()
        );
    }
    if (await holdAudit(token, peerId, account, text, action, groupId)) return;
    if (action === 'club') {
        pendingJob.delete(String(account));
        pendingPay.delete(String(account));
        pendingMove.delete(String(account));
        if (!auditHere(groupId)) return sendText(token, peerId, 'Вы в меню.', mainMenu(peerId, groupId));
        await rememberDialog(account, 'club');
        return sendText(token, peerId, waitLine('Клуб', club.overview()), menuBackKeyboard());
    }
    if (await holdClub(token, peerId, account, text, action, groupId)) return;
    if (action === 'admin') {
        pendingJob.delete(String(account));
        pendingPay.delete(String(account));
        pendingMove.delete(String(account));
        pendingShop.delete(String(account));
        await rememberDialog(account, 'admin');
        return holdAdmin(token, peerId, account, '', 'admin');
    }
    if (action) {
        pendingAudit.delete(String(account));
        pendingClub.delete(String(account));
        pendingAdmin.delete(String(account));
    }
    if (action === 'group') {
        pendingJob.delete(String(account));
        if (!payload || !Object.hasOwn(catalog.GROUPS, payload.g)) return sendText(token, peerId, 'Раздел недоступен.');
        const savedModel = await db.getCurrentModel(account);
        const groupName = catalog.GROUPS[payload.g];
        return sendText(token, peerId, screenLine(`${groupName}. Выберите модель внизу.`, 'Модели', groupName), modelKeyboard(payload.g, savedModel || '', payload.page));
    }
    if (action === 'model') {
        if (heldPhotos.get(slot)?.failedUntil) heldPhotos.delete(slot);
        pendingJob.delete(String(account));
        return chooseModel(token, peerId, account, payload && payload.m);
    }
    if (action) {
        pendingJob.delete(String(account));
        return openMenu(token, peerId, account, action, groupId);
    }
    if (photoBursts.has(slot) || photoUrls?.length) {
        return queuePhotoTurn(token, peerId, account, { prompt:text, photos:photoUrls || [], groupId, voice, incoming });
    }
    const fresh = [];
    if (text && heldPhotos.get(slot)?.failedUntil > Date.now()) {
        return sendText(token, peerId, 'Нужны все фото заново. Отправьте их вместе с описанием. Кредиты не списаны.');
    }
    const modelKeyNow = (await db.getCurrentModel(account)) || catalog.defaultModelKey('vk');
    const modelNow = catalog.getModel(modelKeyNow, { audience: 'vk' });
    if (modelNow && modelNow.audio) {
        return beginAvatar(token, peerId, account, { text, groupId, fresh, voice });
    }
    if (!text) {
        await sendText(token, peerId, 'Напишите запрос или нажмите кнопку внизу.');
        return;
    }
    const photos = takeReferencePhotos(slot, fresh);
    if (photos.length) console.log(`ВК: в запрос взято фото, ${photos.length} шт.`);
    const requestId = incoming?.cmid ? 'c'+incoming.cmid : incoming?.messageId;
    return askOrRun(token, peerId, account, { requestId, prompt: text, modelKey: modelKeyNow, quality: '', duration: 0, aspect: '', groupId: groupId || '', photos });
}

const photoBursts = photoInput.inbox();
const photoSlot = (groupId, peerId, account) => [groupId || '', peerId, account].join(':');

function queuePhotoTurn(token, peerId, account, pack) {
    const slot = photoSlot(pack.groupId, peerId, account);
    const fail = message => {
        const failedUntil = Date.now() + PHOTO_HOLD_MS;
        heldPhotos.set(slot, {failedUntil});
        setTimeout(() => {
            if (heldPhotos.get(slot)?.failedUntil === failedUntil) heldPhotos.delete(slot);
        }, PHOTO_HOLD_MS).unref?.();
        const job = pendingJob.get(String(account));
        if (job && String(job.groupId || '') === String(pack.groupId || '')) pendingJob.delete(String(account));
        return sendText(token, peerId, message);
    };
    photoBursts.add(slot, async () => {
        const urls = pack.incoming ? await completePhotos(token, pack.incoming) : pack.photos;
        const photos = urls.length > banana3.maxPhotos ? Array(urls.length).fill(null) : await loadPhotoBuffers(urls);
        if (urls.length) console.log('ВК: вложений с фото ' + pack.photos.length + ', после проверки ' + urls.length + ', загружено ' + photos.filter(Boolean).length);
        return {...pack, photos};
    }, 1600, async items => {
        const seen = new Set();
        const burst = items.filter(item => {
            const id = item.incoming?.cmid ? 'c' + item.incoming.cmid : item.incoming?.messageId;
            if (!id) return true;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        }).reduce(joinPhotoBurst, {});
        const modelKey = (await db.getCurrentModel(account)) || catalog.defaultModelKey('vk');
        const model = catalog.getModel(modelKey, {audience:'vk'});
        const issue = photoInput.problem(model, burst.photos.length);
        if (issue) {
            heldPhotos.delete(slot);
            pendingJob.delete(String(account));
            return sendText(token, peerId, issue);
        }
        const got = burst.photos.filter(Boolean).length;
        if (got !== burst.photos.length) return fail(photoInput.missing(got, burst.photos.length));
        if (heldPhotos.get(slot)?.failedUntil) heldPhotos.delete(slot);
        if (model?.audio) {
            return beginAvatar(token, peerId, account, {
                text:burst.prompt, groupId:burst.groupId, fresh:burst.photos, voice:burst.voice
            });
        }
        const photos = takeReferencePhotos(slot, burst.photos);
        const previous = pendingJob.get(String(account));
        if (!burst.prompt && previous?.modelKey === modelKey && previous.photoSlot === slot &&
            previous.expiresAt > Date.now()) {
            // A late photo belongs to the still-open selection. Rebuild the buttons and nonce.
            return askOrRun(token, peerId, account, {...previous, photos:previous.photos.concat(photos)});
        }
        const overflow = photoInput.problem(model, photos.length);
        if (overflow) {
            pendingJob.delete(String(account));
            return sendText(token, peerId, overflow);
        }
        if (!burst.prompt) {
            stashPhotos(slot, photos);
            const line = photos.length > 1
                ? 'Фото получил: ' + photos.length + '. Напишите, что сделать с этими кадрами.'
                : 'Фото получил. Напишите, что сделать с этим человеком или кадром.';
            return sendText(token, peerId, line);
        }
        console.log('ВК: в запрос взято фото, ' + photos.length + ' шт.');
        return askOrRun(token, peerId, account, {
            prompt:burst.prompt, modelKey, quality:'', duration:0, aspect:'', groupId:burst.groupId, photos
        });
    }, () => fail('Не удалось загрузить все фото. Пришлите их заново. Кредиты не списаны.'));
}

async function handleEvent(token, event, groupId) {
    const account = accountId(event.userId);
    if (!account) return;
    const payload = event.payload || {};
    let snackbar = '';
    if (payload.m) {
        const model = catalog.getModel(payload.m, { audience: 'vk' });
        if (model) {
            await db.setCurrentModel(account, model.key);
            snackbar = `Выбрано: ${model.short}`;
        }
    } else if (payload.p) {
        snackbar = 'Напишите почту для чека';
    }
    try { await answerEvent(token, event, snackbar); } catch (e) {}
    await db.ensureUser(account, `vk:${event.userId}`);
    return reply(token, event.peerId, account, '', payload, groupId);
}

async function noteActivity(update, groupId) {
    const hit = activity.parseCommunityActivity(update, groupId);
    if (!hit) return;
    const postId = activity.postIdFromKey(hit.objectKey);
    const range = activity.monthRange(new Date());
    if (!monthPostsReady(groupId, range)) {
        const item = communityList().find(entry => entry.id === String(groupId || '').replace(/\D/g, ''));
        if (item && item.token) {
            try { await loadMonthPosts(item.token, groupId, range); } catch (error) {}
        }
    }
    const postInMonth = !!(postId && monthHasPost(groupId, range, postId));
    const step = activity.activityAction(hit, postInMonth);
    if (step === 'skip') return;
    const account = accountId(hit.vkId);
    if (!account) return;
    if (step === 'remove') {
        await db.removeActivity(account, hit.kind, hit.objectKey, groupId);
        return;
    }
    const saved = await db.recordActivity(account, hit.kind, hit.objectKey, activity.POINTS[hit.kind] || 0, groupId);
    if (saved) await db.getUser(account);
}

async function attachFaces(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const accounts = [...new Set(list.map(row => String(row.user_id)))];
    const faces = new Map();
    let cached = [];
    try { cached = await db.listVkProfiles(accounts); } catch (error) { cached = []; }
    const freshUntil = Date.now() - 12 * 60 * 60 * 1000;
    const need = [];
    for (const account of accounts) {
        const hit = cached.find(item => String(item.user_id) === account);
        if (hit && new Date(hit.updated_at).getTime() > freshUntil) {
            faces.set(account, { name: hit.name, photo: hit.photo || '' });
        } else {
            const vkId = account.replace(/^-/, '');
            if (/^\d+$/.test(vkId)) need.push(vkId);
        }
    }
    const token = String(process.env.VK_GROUP_TOKEN || '').trim();
    if (need.length && token) {
        try {
            const users = await call(token, 'users.get', {
                user_ids: need.slice(0, 100).join(','),
                fields: 'photo_100,photo_200',
                lang: '0'
            });
            const save = [];
            for (const user of (Array.isArray(users) ? users : [])) {
                const face = activity.faceOf(user);
                if (!face) continue;
                faces.set(face.userId, face);
                save.push(face);
            }
            if (save.length) await db.saveVkProfiles(save);
        } catch (error) {}
    }
    return list.map(row => activity.present(row, faces.get(String(row.user_id))));
}

async function sendRating(token, peerId, account, groupId) {
    const range = activity.monthRange(new Date());
    let rows = [];
    try {
        rows = await attachFaces((await monthActivity(groupId, range, 50, { sync: true })).rows);
    } catch (error) {}
    await sendText(token, peerId, activity.formatRating(rows, account, range), ratingKeyboard());
}

function ratingKeyboard() {
    return asBoard([
        [textButton('Магазин', { a: 'shop' }, 'primary'), textButton('Ученики', { a: 'honor' }, 'secondary')],
        [textButton('← Меню', { a: 'pay_back' }, 'secondary')]
    ]);
}

function shopKeyboard(items) {
    const rows = (items || []).slice(0, 6).map(item => [
        textButton(fitLabel(`${item.title} · ${item.price}`), { a: 'shop_buy', id: item.id }, 'primary')
    ]);
    rows.push([textButton('Промокод 15%', { a: 'promo' }, 'primary')]);
    rows.push([textButton('На кредиты', { a: 'shop_credit' }, 'positive')]);
    rows.push([textButton('← Меню', { a: 'pay_back' }, 'secondary')]);
    return asBoard(rows);
}

async function sealPreviousMonth(groupId) {
    const range = activity.previousMonth(new Date());
    const id = String(groupId || '').replace(/\D/g, '');
    if (!id || !(range.end instanceof Date) || range.end.getTime() > Date.now()) return null;
    const day = range.start.toISOString().slice(0, 10);
    const key = `vk_month_${id}_${day}`;
    if (await wallMarked(key)) return null;
    if (await shop.monthSealed(id, day)) {
        await wallFinish(key);
        return null;
    }
    if (!await reconcileClosedMonth(id, range)) return null;
    const rows = await attachFaces((await monthActivity(id, range, 200)).rows);
    if (!rows.length) return null;
    const closed = await shop.closeMonth(id, range, rows);
    if (closed && closed.closed) {
        await wallFinish(key);
        db.note('sys', `ВК ${id}: месяц закрыт, бонусы и десятка учеников сохранены`).catch(() => {});
    }
    return closed;
}

async function sendShop(token, peerId, account, groupId) {
    try { await sealPreviousMonth(groupId); } catch (error) {}
    const current = activity.monthRange(new Date());
    let free = 0;
    let items = [];
    try {
        free = await shop.bonusBalance(account, groupId, current.start);
        items = await shop.listItems(groupId, true);
    } catch (error) {}
    const lines = [
        `Магазин · ${communityTitle(groupId)}`,
        `Бонусы: ${free}. Это баллы закрытых месяцев. Текущий рейтинг здесь не тратится.`,
        '10 бонусов = 1 кредит. Заявка ждёт подтверждения, бот сам кредиты не добавляет.',
        ''
    ];
    if (!items.length) lines.push('Товаров пока нет. Можно оставить заявку на кредиты.');
    items.slice(0, 6).forEach(item => {
        const left = Number(item.stock) < 0 ? '' : `, осталось ${item.stock}`;
        lines.push(`${item.title} — ${item.price} б.${left}`);
        if (item.body) lines.push(String(item.body).slice(0, 180));
    });
    await sendText(token, peerId, lines.join('\n').slice(0, 3500), shopKeyboard(items));
}

async function sendHonor(token, peerId, groupId) {
    let rows = [];
    try { await sealPreviousMonth(groupId); } catch (error) {}
    try { rows = await shop.listHonor(groupId); } catch (error) {}
    const lines = [`Ученики · ${communityTitle(groupId)}`, 'Первые десять мест закрытых месяцев.', ''];
    if (!rows.length) lines.push('Прошлых месяцев в списке пока нет.');
    let month = '';
    rows.forEach(row => {
        if (row.at !== month) {
            month = row.at;
            lines.push(month);
        }
        lines.push(`${row.place}. ${row.name} — ${row.points} б.`);
    });
    await sendText(token, peerId, lines.join('\n').slice(0, 3500), ratingKeyboard());
}

async function holdShop(token, peerId, account, text, action, payload, groupId) {
    const key = String(account);
    if (action === 'shop') {
        pendingShop.delete(key);
        await sendShop(token, peerId, account, groupId);
        return true;
    }
    if (action === 'honor') {
        pendingShop.delete(key);
        await sendHonor(token, peerId, groupId);
        return true;
    }
    if (action === 'shop_buy') {
        pendingShop.delete(key);
        const result = await shop.buyItem(account, groupId, payload && payload.id);
        const line = result.ok
            ? `Заказ принят: ${result.title}. Списано ${result.bonuses} б. Его видно в админке.`
            : (result.error || 'Заказ не оформился.');
        await sendText(token, peerId, line, ratingKeyboard());
        return true;
    }
    if (action === 'promo' || action === 'promo_pkg' || action === 'promo_buy') {
        pendingShop.delete(key);
        if (action === 'promo_pkg') {
            const result = await promo.buyPersonal(account, groupId, payload && payload.id);
            const line = result.ok
                ? `Промокод ${result.code}. Пакет «${result.title}». К оплате ${result.pay} ₽. Напишите код, когда будете пополнять кредиты.${result.already ? '' : ` Списано ${result.bonuses} б.`}`
                : (result.error || 'Промокод не оформился.');
            await sendText(token, peerId, line, ratingKeyboard());
            return true;
        }
        if (action === 'promo_buy') {
            const result = await promo.buyListed(account, groupId, payload && payload.id);
            const line = result.ok
                ? `Промокод ${result.code}. Напишите его при оплате пакета.${result.already ? '' : ` Списано ${result.bonuses} б.`}`
                : (result.error || 'Промокод не оформился.');
            await sendText(token, peerId, line, ratingKeyboard());
            return true;
        }
        let view = { mine: null, offers: [], sale: [], bought: [] };
        try { view = await promo.shopView(account, groupId); } catch (error) {}
        if (view.mine && view.mine.status === 'open' && view.mine.usesLeft > 0) {
            await sendText(token, peerId, `Ваш промокод ${view.mine.code}. Пакет «${view.mine.title}». Напишите его при оплате кредитов.`, ratingKeyboard());
            return true;
        }
        if (view.mine) {
            await sendText(token, peerId, 'Промокод из магазина уже использован.', ratingKeyboard());
            return true;
        }
        const lines = ['Промокод 15% на один пакет. Из магазина он выдаётся один раз.'];
        (view.bought || []).forEach(item => lines.push(`${item.code} — ${item.title}${item.status === 'open' ? '' : ', уже использован'}`));
        const rows = (view.offers || []).slice(0, 4).map(item => [
            textButton(fitLabel(`${item.credits} кр · ${item.bonuses} б.`), { a: 'promo_pkg', id: item.packageId }, 'primary')
        ]);
        (view.sale || []).slice(0, 3).forEach(item => {
            lines.push(`${item.title} — ${item.price} б.`);
            rows.push([textButton(fitLabel(`Код · ${item.price} б.`), { a: 'promo_buy', id: item.id }, 'positive')]);
        });
        rows.push([textButton('← Меню', { a: 'pay_back' }, 'secondary')]);
        await sendText(token, peerId, lines.join('\n').slice(0, 3500), asBoard(rows));
        return true;
    }
    if (action === 'shop_credit') {
        pendingShop.set(key, { groupId: String(groupId || '').replace(/\D/g, '') });
        await sendText(token, peerId, 'Напишите, сколько бонусов обменять. 10 бонусов = 1 кредит. «← Меню» возвращает меню.', menuBackKeyboard());
        return true;
    }
    const pending = pendingShop.get(key);
    if (!pending) return false;
    if (action) {
        pendingShop.delete(key);
        return false;
    }
    const amount = Math.round(Number(String(text || '').replace(/\s/g, '')));
    if (!amount) {
        await sendText(token, peerId, 'Напишите целое число бонусов или нажмите «← Меню».', menuBackKeyboard());
        return true;
    }
    const result = await shop.askCredits(account, pending.groupId || groupId, amount);
    pendingShop.delete(key);
    const line = result.ok
        ? `Заявка на ${result.credits} кр. принята. Списано ${result.spend} б. Осталось без списания: ${result.left}. Кредиты придут после подтверждения.`
        : (result.error || 'Заявка не оформилась.');
    await sendText(token, peerId, line, ratingKeyboard());
    return true;
}

const wallDone = new Set();
const wallPending = new Set();
const ratingWarned = new Set();
let ratingTimer = null;

async function wallMarked(key) {
    if (wallDone.has(key)) return true;
    try {
        const saved = await db.getSettings([key]);
        if (saved && saved[key]) {
            wallDone.add(key);
            return true;
        }
    } catch (error) {}
    return false;
}

async function wallFinish(key) {
    wallDone.add(key);
    try { await db.setSetting(key, { at: new Date().toISOString() }); } catch (error) {}
}

function communityCommentAttempts(groupId, fields) {
    const id = String(groupId || '').replace(/\D/g, '');
    const base = {
        owner_id: String(-Number(id)),
        post_id: String(fields.postId),
        message: String(fields.message || '').slice(0, 1500),
        guid: String(fields.guid || `c${id}`).slice(0, 32)
    };
    const modes = fields.replyTo ? [['1', true], ['1', false], [id, true]] : [['1', false], [id, false]];
    return modes.filter(mode => mode[0]).map(mode => {
        const item = Object.assign({ from_group: mode[0] }, base);
        if (mode[1]) item.reply_to_comment = String(fields.replyTo);
        return item;
    });
}

const wallAccessHint = new Set();

async function commentAsCommunity(token, groupId, fields) {
    const attempts = communityCommentAttempts(groupId, fields);
    let last = null;
    for (const params of attempts) {
        try {
            return await call(token, 'wall.createComment', params);
        } catch (error) {
            last = error;
        }
    }
    throw last;
}

function wallAccessLine(groupId, code) {
    if (code !== 15 || wallAccessHint.has(String(groupId))) return '';
    wallAccessHint.add(String(groupId));
    return ' В ключе сообщества нужно право «Стена», а в настройках сообщества — комментарии от имени сообщества.';
}

async function lessonPin(groupId) {
    if (!lesson.isClub(groupId)) return null;
    try {
        const pack = await db.getSettings([lesson.pinKey(groupId)]);
        const saved = pack[lesson.pinKey(groupId)];
        if (saved && saved.postId) return saved;
    } catch (error) {}
    return null;
}

let lessonChain = Promise.resolve();

function queueLesson(job) {
    lessonChain = lessonChain.then(job, job);
}

function lessonWriters(groupToken) {
    const list = [];
    const add = value => {
        const token = String(value || '').trim();
        if (token && !list.includes(token)) list.push(token);
    };
    add(groupToken);
    const user = String(process.env.VK_AUDIT_TOKEN || '').trim();
    if (user && !user.startsWith('vk1.')) add(user);
    return list;
}

async function callLesson(tokens, method, params) {
    let last = null;
    for (const token of tokens) {
        try { return await call(token, method, params); }
        catch (error) {
            last = error;
            const code = Number(error && error.code);
            if (code !== 27 && code !== 15 && code !== 1051) throw error;
        }
    }
    throw last || new Error(method);
}

async function uploadWallPhoto(tokens, groupId, buffer, file) {
    const photo = file && file.buffer
        ? file
        : { buffer, filename: 'lesson-cover.jpg', type: 'image/jpeg' };
    let last = null;
    for (const token of tokens) {
        try {
            const server = await call(token, 'photos.getWallUploadServer', { group_id: String(groupId) });
            const uploaded = await postFile(server.upload_url, 'photo', {
                buffer: photo.buffer,
                filename: photo.filename,
                type: photo.type
            });
            const saved = await call(token, 'photos.saveWallPhoto', {
                group_id: String(groupId),
                photo: uploaded.photo,
                server: String(uploaded.server),
                hash: uploaded.hash
            });
            const list = Array.isArray(saved) ? saved : [saved];
            const attachment = photoAttachment(list[0]);
            if (!attachment) throw new Error('vk wall photo');
            return attachment;
        } catch (error) {
            last = error;
            const code = Number(error && error.code);
            if (code !== 27 && code !== 15 && code !== 1051) throw error;
        }
    }
    throw last || new Error('vk wall photo');
}

async function readLessonPost(groupId, postId) {
    const posts = `-${String(groupId).replace(/\D/g, '')}_${postId}`;
    const tokens = lessonWriters('').concat([audit.readerToken()]).filter(Boolean);
    for (const token of tokens) {
        try {
            const pack = await call(token, 'wall.getById', { posts });
            const list = Array.isArray(pack) ? pack : ((pack && pack.items) || []);
            if (list[0]) return list[0];
        } catch (error) {}
    }
    return null;
}

function postHasPicture(post) {
    return ((post && post.attachments) || []).some(item => item && (item.type === 'photo' || item.type === 'doc'));
}

async function findLessonPost(token, groupId) {
    const owner = String(-Number(groupId));
    let wall;
    try {
        wall = await call(token, 'wall.get', { owner_id: owner, count: '15', filter: 'owner' });
    } catch (error) {
        wall = await call(token, 'wall.get', { owner_id: owner, count: '15' });
    }
    const items = (wall && wall.items) || [];
    return items.find(item => lesson.isOwnPost(item && item.text)) || null;
}

async function ensureLessonPin(token, groupId) {
    if (!lesson.isClub(groupId) || !token) return;
    const key = lesson.pinKey(groupId);
    let saved = {};
    try {
        const pack = await db.getSettings([key]);
        saved = pack[key] && typeof pack[key] === 'object' ? pack[key] : {};
    } catch (error) {
        saved = {};
    }
    const oldUrl = saved.oldUrl || lesson.postUrl(groupId, lesson.PIN_POST_ID);
    const writers = lessonWriters(token);
    let postId = saved.published ? Number(saved.postId) : 0;
    if (!postId) {
        try {
            const existing = await findLessonPost(token, groupId);
            if (existing && existing.id) postId = Number(existing.id);
        } catch (error) {}
    }
    if (!postId) {
        try {
            let attachment = '';
            try {
                attachment = await uploadWallPhoto(writers, groupId, await lesson.paintCover());
            } catch (error) {
                const code = Number(error && error.code);
                console.error(`ВК ${groupId}: обложка не загрузилась${code ? ` (${code})` : ''}. Запись выйдет без картинки.`);
            }
            const params = {
                owner_id: String(-Number(groupId)),
                from_group: '1',
                close_comments: '0',
                message: lesson.postText(oldUrl)
            };
            if (attachment) params.attachments = attachment;
            const posted = await call(token, 'wall.post', params);
            postId = Number(posted && (posted.post_id || posted.postId));
        } catch (error) {
            const code = Number(error && error.code);
            console.error(`ВК ${groupId}: новый закреп не опубликован${code ? ` (${code})` : ''}.${wallAccessLine(groupId, code)}`);
            return;
        }
    }
    if (!postId) {
        console.error(`ВК ${groupId}: новый закреп не опубликован.`);
        return;
    }
    const url = lesson.postUrl(groupId, postId);
    const view = await readLessonPost(groupId, postId);
    if (!view || !postHasPicture(view)) {
        try {
            const attachment = await uploadWallPhoto(writers, groupId, await lesson.paintCover());
            await callLesson(writers, 'wall.edit', {
                owner_id: String(-Number(groupId)),
                post_id: String(postId),
                message: String((view && view.text) || lesson.postText(oldUrl)),
                attachments: attachment
            });
            console.log(`ВК ${groupId}: обложка добавлена к записи ${url}`);
        } catch (error) {
            const code = Number(error && error.code);
            console.error(`ВК ${groupId}: обложку ключ сообщества поставить не может${code ? ` (${code})` : ''}. Откройте ${url} и добавьте картинку через «Редактировать».`);
        }
    }
    let pinned = Number(view && view.is_pinned) === 1;
    if (!pinned) {
        try {
            await callLesson(writers, 'wall.pin', { owner_id: String(-Number(groupId)), post_id: String(postId) });
            pinned = true;
        } catch (error) {
            const code = Number(error && error.code);
            console.error(`ВК ${groupId}: запись не закрепилась${code ? ` (${code})` : ''}. Откройте ${url} и нажмите «Закрепить».`);
        }
    }
    try {
        await db.setSetting(key, {
            postId,
            url,
            published: true,
            oldPostId: Number(saved.oldPostId) || lesson.PIN_POST_ID,
            oldUrl,
            oldText: saved.oldText || ''
        });
    } catch (error) {}
    const line = pinned
        ? `ВК ${groupId}: пост уроков закреплён ${url}`
        : `ВК ${groupId}: пост уроков опубликован ${url}. Закрепите его вручную.`;
    db.note('sys', line).catch(() => {});
    console.log(line);
    watchLessonPin(token, groupId);
}

const LESSON_READ_PAUSE_MS = 15 * 60 * 1000;
let lessonReadPauseMs = LESSON_READ_PAUSE_MS;
const lessonTokenPause = new Map();

function setLessonReadPauseMs(ms) {
    const next = Number(ms);
    lessonReadPauseMs = Number.isFinite(next) && next >= 0 ? next : LESSON_READ_PAUSE_MS;
}

function readTokenOf(item) {
    if (item && typeof item === 'object') return { token: String(item.token || '').trim(), type: String(item.type || 'неизвестный') };
    return { token: String(item || '').trim(), type: 'неизвестный' };
}

function tokenPauseKey(groupId, token, method) {
    return String(groupId || '').replace(/\D/g, '') + '\n' + String(token || '') + '\n' + String(method || '');
}

function sweepReadPause() {
    const now = Date.now();
    for (const [key, until] of lessonTokenPause) {
        if (until <= now) lessonTokenPause.delete(key);
    }
}

function tokenPaused(groupId, token, method) {
    const key = tokenPauseKey(groupId, token, method);
    const until = lessonTokenPause.get(key) || 0;
    if (!until) return false;
    if (until <= Date.now()) {
        lessonTokenPause.delete(key);
        return false;
    }
    return true;
}

function pauseReadToken(groupId, token, method) {
    sweepReadPause();
    lessonTokenPause.set(tokenPauseKey(groupId, token, method), Date.now() + lessonReadPauseMs);
}

function lessonReadPauseCount() {
    sweepReadPause();
    return lessonTokenPause.size;
}

function lessonReadPauseLeft(groupId, token, method) {
    const until = lessonTokenPause.get(tokenPauseKey(groupId, token, method)) || 0;
    return Math.max(0, until - Date.now());
}

function lessonWatchTimerCount() {
    return lessonWatchTimer.size;
}

function clearTokenPause(groupId) {
    const prefix = String(groupId || '').replace(/\D/g, '') + '\n';
    for (const key of lessonTokenPause.keys()) {
        if (key.startsWith(prefix)) lessonTokenPause.delete(key);
    }
}

function nextTokenPause(groupId, list, method) {
    let soonest = 0;
    list.forEach(item => {
        const until = lessonTokenPause.get(tokenPauseKey(groupId, item.token, method)) || 0;
        if (until > Date.now() && (!soonest || until < soonest)) soonest = until;
    });
    return soonest;
}

function authReadCode(error) {
    const code = Number(error && error.code);
    return code === 5 || code === 15 || code === 27 || code === 28;
}

function noteReadPause(groupId, error) {
    const code = Number(error && error.code);
    const method = error && error.vkMethod ? error.vkMethod : 'wall';
    const type = error && error.vkTokenType ? error.vkTokenType : 'неизвестный';
    const stage = error && error.vkStage ? error.vkStage : 'чтение';
    console.error('ВК ' + groupId + ': этап ' + stage + ', метод ' + method + ', тип ключа ' + type + (code ? ', код ' + code : '') + '. Пауза этого метода.');
}

function tagReadError(error, method, stage, type) {
    const tagged = error && typeof error === 'object' ? error : new Error('vk read');
    tagged.vkMethod = method;
    tagged.vkStage = stage;
    tagged.vkTokenType = type;
    return tagged;
}

async function commentReadTokens(groupToken) {
    const list = [];
    const add = (value, type) => {
        const token = String(value || '').trim();
        if (!token || list.some(item => item.token === token)) return;
        list.push({ token, type });
    };
    audit.readerTokens().forEach(token => add(token, 'читатель'));
    try { add(await audit.serviceToken(), 'сервисный'); } catch (error) {}
    add(groupToken, 'сообщество');
    return list;
}

async function readWithTokens(tokens, groupId, method, stage, attempts) {
    const list = (Array.isArray(tokens) ? tokens : []).map(readTokenOf).filter(item => item.token);
    let last = null;
    for (const item of list) {
        if (tokenPaused(groupId, item.token, method)) continue;
        for (const params of attempts) {
            try {
                return await call(item.token, method, params);
            } catch (error) {
                last = tagReadError(error, method, stage, item.type);
                if (authReadCode(error)) {
                    pauseReadToken(groupId, item.token, method);
                    noteReadPause(groupId, last);
                    break;
                }
            }
        }
    }
    if (list.length && list.every(item => tokenPaused(groupId, item.token, method))) {
        const error = last && typeof last === 'object' ? last : new Error('vk read paused');
        error.paused = true;
        error.until = nextTokenPause(groupId, list, method);
        throw error;
    }
    throw last || new Error(method);
}

async function readPostComments(tokens, groupId, postId) {
    return readWithTokens(tokens, groupId, 'wall.getComments', 'комментарии', [{
        owner_id: String(-Number(groupId)),
        post_id: String(postId),
        count: '30',
        sort: 'desc',
        thread_items_count: '10'
    }]);
}

async function readCommunityWall(tokens, groupId) {
    const owner = String(-Number(groupId));
    return readWithTokens(tokens, groupId, 'wall.get', 'стена', [
        { owner_id: owner, count: '10', filter: 'owner' },
        { owner_id: owner, count: '10' }
    ]);
}

async function rememberPinPost(groupId, postId, saved) {
    const key = lesson.pinKey(groupId);
    const prior = saved && typeof saved === 'object' ? saved : {};
    if (Number(prior.postId) === Number(postId)) return;
    try {
        await db.setSetting(key, {
            ...prior,
            postId: Number(postId),
            url: lesson.postUrl(groupId, postId),
            published: true
        });
    } catch (error) {}
}

async function loadLessonComments(token, groupId) {
    const tokens = await commentReadTokens(token);
    const saved = await lessonPin(groupId);
    let postId = Number(saved && saved.postId) || 0;
    let last = null;
    if (postId) {
        try { return { postId, pack: await readPostComments(tokens, groupId, postId) }; }
        catch (error) { last = error; }
    }
    let wall = null;
    try { wall = await readCommunityWall(tokens, groupId); }
    catch (error) { last = last || error; }
    const live = lesson.commentPostId(saved, wall && wall.items);
    if (live && live !== postId) {
        await rememberPinPost(groupId, live, saved);
        try { return { postId: live, pack: await readPostComments(tokens, groupId, live) }; }
        catch (error) { last = error; }
    }
    throw last || new Error('comments');
}

async function answerFreshLessonComments(token, groupId, postId, pack) {
    const comments = pack || await readPostComments(await commentReadTokens(token), groupId, postId);
    const items = (comments && comments.items) || [];
    const flat = [];
    items.forEach(comment => {
        flat.push(comment);
        ((comment.thread && comment.thread.items) || []).forEach(reply => flat.push(reply));
    });
    const since = Math.floor(Date.now() / 1000) - 3 * 60 * 60;
    const fresh = flat.filter(comment => {
        const fromId = Number(comment && comment.from_id);
        const text = String(comment && comment.text || '').trim();
        const replyTo = Number(comment && comment.reply_to_comment || 0);
        if (!comment.id || !text || Number(comment.date || 0) < since) return false;
        if (fromId > 0) return true;
        return fromId < 0 && !(replyTo > 0);
    }).sort((a, b) => Number(a.date) - Number(b.date)).slice(-8);
    for (const comment of fresh) {
        const replyTo = Number(comment.reply_to_comment || 0);
        await answerLessonPost(token, groupId, {
            fromId: Number(comment.from_id),
            postId: Number(comment.post_id) || Number(postId),
            commentId: Number(comment.id),
            replyTo: replyTo > 0 ? replyTo : 0,
            text: String(comment.text || '').trim()
        });
    }
}

const lessonWatch = new Set();
const lessonWatchTimer = new Map();
let lessonReadFail = 0;

function armLessonWatch(id, fn, ms) {
    const prev = lessonWatchTimer.get(id);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(fn, Math.max(0, ms));
    if (timer.unref) timer.unref();
    lessonWatchTimer.set(id, timer);
}

function stopLessonWatch(groupId) {
    const id = String(groupId);
    const timer = lessonWatchTimer.get(id);
    if (timer) clearTimeout(timer);
    lessonWatchTimer.delete(id);
    lessonWatch.delete(id);
    clearTokenPause(id);
}

function watchLessonPin(token, groupId, options) {
    const id = String(groupId);
    if (!lesson.isClub(id) || lessonWatch.has(id)) return;
    lessonWatch.add(id);
    const poll = options && Number(options.pollMs) > 0 ? Number(options.pollMs) : 20000;
    const first = options && Number(options.firstDelayMs) >= 0 ? Number(options.firstDelayMs) : 8000;
    const tick = async () => {
        let wait = poll;
        try {
            const found = await loadLessonComments(token, id);
            if (found && found.postId) await answerFreshLessonComments(token, id, found.postId, found.pack);
        } catch (error) {
            if (error && error.paused && error.until > Date.now()) {
                wait = error.until - Date.now();
            } else if (!authReadCode(error)) {
                const now = Date.now();
                if (now - lessonReadFail > 5 * 60 * 1000) {
                    lessonReadFail = now;
                    const kind = error && typeof error.code === 'string' && error.code ? 'сеть' : 'чтение';
                    console.error('ВК ' + id + ': этап закреп, тип ' + kind + '. Наблюдатель продолжит опрос.');
                }
            }
        }
        if (lessonWatch.has(id)) armLessonWatch(id, tick, wait);
    };
    armLessonWatch(id, tick, first);
}

const lessonSent = [];

function rememberLessonSent(groupId, text) {
    lessonSent.push(`${groupId}\n${String(text || '').trim()}`);
    if (lessonSent.length > 40) lessonSent.shift();
}

function wasLessonSent(groupId, text) {
    return lessonSent.includes(`${groupId}\n${String(text || '').trim()}`);
}

function ownLessonReply(groupId, comment) {
    if (Number(comment && comment.fromId) >= 0) return false;
    const text = String(comment && comment.text || '');
    if (Number(comment && comment.replyTo) > 0) return true;
    if (wasLessonSent(groupId, text)) return true;
    if (/https?:\/\/vk\.(?:com|ru)\/@neuroyaga-/i.test(text)) return true;
    if (text.startsWith('Навигация по урокам') || text.startsWith('Сейчас не получилось разобрать')) return true;
    return lesson.isOwnPost(text);
}

async function sendLessonComment(token, groupId, comment, message) {
    rememberLessonSent(groupId, message);
    await commentAsCommunity(token, groupId, {
        postId: comment.postId,
        replyTo: comment.commentId,
        message,
        guid: `lreply-${groupId}-${comment.commentId}`
    });
}

async function writeLessonComment(token, groupId, comment, key) {
    const question = lesson.questionText(comment.text);
    try {
        let memory = [];
        try { memory = await db.listLessonMemory(groupId, comment.postId, comment.fromId); } catch (error) { memory = []; }
        let text = '';
        if (gigaPlugin) {
            try {
                const result = await gigaPlugin.processRequest({
                    prompt: lesson.lessonPrompt(question, memory),
                    modelKey: 'giga-pro'
                });
                text = lesson.plain(result && result.text);
            } catch (error) {
                console.error(`ВК ${groupId}: свой урок в комментарии не собрался.`);
            }
        }
        if (!text) text = lesson.fallbackText();
        await sendLessonComment(token, groupId, comment, lesson.withLessons(text));
        try {
            await db.rememberLesson(groupId, comment.postId, comment.fromId, 'user', question);
            await db.rememberLesson(groupId, comment.postId, comment.fromId, 'bot', text);
        } catch (error) {}
        await wallFinish(key);
    } catch (error) {
        const code = Number(error && error.code);
        console.error(`ВК ${groupId}: ответ на закреп уроков не отправился${code ? ` (${code})` : ''}.${wallAccessLine(groupId, code)}`);
    } finally {
        wallPending.delete(key);
    }
}

async function answerLessonPost(token, groupId, comment) {
    const key = `vk_creply_${groupId}_${comment.commentId}`;
    if (wallPending.has(key) || await wallMarked(key)) return;
    if (ownLessonReply(groupId, comment)) return;
    const question = lesson.questionText(comment.text);
    const route = question ? lesson.lessonRoute(question) : { kind: 'skip' };
    if (!question || route.kind === 'skip') {
        console.log(`ВК ${groupId}: комментарий ${comment.commentId} пропущен.`);
        await wallFinish(key);
        return;
    }
    console.log(`ВК ${groupId}: комментарий ${comment.commentId} — ответ нейросети.`);
    wallPending.add(key);
    queueLesson(() => writeLessonComment(token, groupId, comment, key));
}

async function handleCommunityWall(token, update, groupId) {
    if (!auditHere(groupId)) return;
    const post = activity.readWallPost(update, groupId);
    if (post && lesson.isOwnPost(post.text)) return;
    if (post && club.looksLikeLesson(post.text)) {
        const key = `vk_lesson_${groupId}_${post.postId}`;
        if (wallPending.has(key) || await wallMarked(key)) return;
        wallPending.add(key);
        try {
            await commentAsCommunity(token, groupId, {
                postId: post.postId,
                message: club.lessonNote(),
                guid: `lesson-${groupId}-${post.postId}`
            });
            await wallFinish(key);
        } catch (error) {
            const code = Number(error && error.code);
            console.error(`ВК ${groupId}: комментарий к уроку не отправился${code ? ` (${code})` : ''}.${wallAccessLine(groupId, code)}`);
        } finally {
            wallPending.delete(key);
        }
        return;
    }
    const comment = activity.readWallComment(update, groupId);
    if (update && update.type === 'wall_reply_new' && !comment) {
        const reason = activity.wallCommentIssue(update, groupId) || 'неизвестный вид';
        console.log(`ВК ${groupId}: комментарий пришёл, но разобрать его не удалось (${reason}).`);
    }
    if (!comment || comment.text.startsWith('Навигация по урокам')) return;
    if (isBananaCommunity(groupId)) return;
    if (lesson.isClub(groupId)) {
        const pin = await lessonPin(groupId);
        if (pin && String(comment.postId) === String(pin.postId)) {
            console.log(`ВК ${groupId}: комментарий ${comment.commentId} пришёл в закреп.`);
            await answerLessonPost(token, groupId, comment);
            return;
        }
    }
    if (comment.fromId < 0) return;
    const answer = club.commentAnswer(comment.text);
    if (!answer) return;
    const key = `vk_creply_${groupId}_${comment.commentId}`;
    if (wallPending.has(key) || await wallMarked(key)) return;
    wallPending.add(key);
    try {
        await commentAsCommunity(token, groupId, {
            postId: comment.postId,
            replyTo: comment.commentId,
            message: answer.text,
            guid: `reply-${groupId}-${comment.commentId}`
        });
        await wallFinish(key);
    } catch (error) {
        const code = Number(error && error.code);
        console.error(`ВК ${groupId}: ответ на комментарий не отправился${code ? ` (${code})` : ''}.${wallAccessLine(groupId, code)}`);
    } finally {
        wallPending.delete(key);
    }
}

async function publishWeeklyRatings(now) {
    const moment = now instanceof Date ? now : new Date();
    if (!activity.shouldPublishMonth(moment)) return;
    const prev = activity.previousMonth(moment);
    const day = prev.start.toISOString().slice(0, 10);
    for (const item of communityList()) {
        const key = `vk_month_${item.id}_${day}`;
        if (wallDone.has(key)) continue;
        try {
            const saved = await db.getSettings([key]);
            if (saved && saved[key]) {
                wallDone.add(key);
                continue;
            }
            if (await shop.monthSealed(item.id, day)) {
                await wallFinish(key);
                continue;
            }
            if (!await reconcileClosedMonth(item.id, prev)) continue;
            const rows = await attachFaces((await monthActivity(item.id, prev, 200)).rows);
            if (!rows.length) continue;
            await shop.closeMonth(item.id, prev, rows);
            await wallFinish(key);
            db.note('sys', `ВК ${item.id}: месяц закрыт, бонусы и десятка учеников сохранены`).catch(() => {});
        } catch (error) {
            if (ratingWarned.has(key)) continue;
            ratingWarned.add(key);
            const code = Number(error && error.code);
            console.error(`ВК ${item.id}: месяц не закрылся${code ? ` (${code})` : ''}.`);
        }
    }
}

async function prepareCover(buffer) {
    const file = await fileForVk(buffer);
    const meta = await sharp(file.buffer, { failOn: 'none' }).metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    if (width >= 500 && height >= 200 && (file.type === 'image/jpeg' || file.type === 'image/png')) return file;
    const jpeg = await sharp(file.buffer, { failOn: 'none', limitInputPixels: false }).rotate().resize({
        width: Math.max(width, 900),
        height: Math.max(height, 500),
        fit: 'inside',
        withoutEnlargement: false
    }).flatten({ background: '#ffffff' }).jpeg({ quality: 90, progressive: false }).toBuffer();
    return { buffer: jpeg, filename: 'neuroyaga.jpg', type: 'image/jpeg' };
}

async function templateImage(image) {
    const packed = share.imagePayload(image);
    if (packed.bytes) return packed.bytes;
    if (!packed.photoUrl) return null;
    const res = await axios.get(packed.photoUrl, {
        responseType: 'arraybuffer',
        timeout: 20000,
        maxContentLength: 8 * 1024 * 1024,
        maxBodyLength: 8 * 1024 * 1024
    });
    const bytes = Buffer.from(res.data || []);
    return bytes.length ? bytes : null;
}

async function templateCoverFile(image) {
    const bytes = await templateImage(image);
    if (!bytes || !bytes.length) return null;
    return prepareCover(bytes);
}

async function publishPrize(groupId, range, winners) {
    const id = String(groupId || '').replace(/\D/g, '');
    const item = communityList().find(entry => entry.id === id);
    const list = (Array.isArray(winners) ? winners : []).filter(row => row && row.name).slice(0, 3);
    if (!item || !item.token || !list.length || !range || !(range.start instanceof Date)) return false;
    const key = `vk_prize_${id}_${range.start.toISOString().slice(0, 10)}`;
    const saved = await db.getSettings([key]);
    if (saved && saved[key]) return false;
    await call(item.token, 'wall.post', {
        owner_id: String(-Number(id)),
        from_group: '1',
        message: activity.prizePost(list, range)
    });
    await db.setSetting(key, { at: new Date().toISOString(), count: list.length });
    db.note('sys', `ВК ${id}: пост о призах месяца`).catch(() => {});
    return true;
}

function watchWeeklyRating() {
    if (ratingTimer) return;
    const tick = () => {
        publishWeeklyRatings(new Date()).catch(() => {});
    };
    ratingTimer = setInterval(tick, 30 * 60 * 1000);
    if (ratingTimer.unref) ratingTimer.unref();
    tick();
}

function surveyKeyboard() {
    return JSON.stringify({
        one_time: false,
        buttons: [
            [textButton('Да', { a: 'survey', y: 1 }, 'positive'), textButton('Нет', { a: 'survey', y: 0 }, 'secondary')],
            [textButton('← Меню', { a: 'pay_back' }, 'secondary')]
        ]
    });
}

function surveyHolds(action, busy) {
    const state = busy || {};
    if (state.audit || state.club || state.admin || state.pay || state.move) return false;
    if (action && action !== 'survey' && action !== 'hello') return false;
    return true;
}

async function holdDonutSurvey(token, peerId, account, text, action, payload, groupId) {
    if (!auditHere(groupId)) return false;
    const key = String(account);
    if (!surveyHolds(action, {
        audit: pendingAudit.has(key),
        club: pendingClub.has(key),
        admin: pendingAdmin.has(key),
        pay: pendingPay.has(key),
        move: pendingMove.has(key)
    })) return false;
    let survey = null;
    try { survey = await db.getDonutSurvey(account, groupId); } catch (error) { return false; }
    if (!survey) return false;
    const answer = donut.parseAnswer(text, payload);
    if (!answer) {
        try {
            if (survey.step === 0) await sendText(token, peerId, donut.welcomeText(), surveyKeyboard());
            await sendText(token, peerId, donut.prompt(survey.step), surveyKeyboard());
        } catch (error) {}
        return true;
    }
    pendingJob.delete(key);
    pendingAudit.delete(key);
    pendingClub.delete(key);
    pendingAdmin.delete(key);
    const gaps = survey.gaps.slice();
    if (answer === 'no') gaps.push(survey.step);
    const next = survey.step + 1;
    try {
        if (next >= donut.QUESTIONS.length) {
            await db.clearDonutSurvey(account, groupId);
            const board = mainMenu(peerId, groupId);
            await sendParts(token, peerId, donut.resultText(gaps), board, board);
            return true;
        }
        await db.saveDonutSurvey(account, groupId, next, gaps);
    } catch (error) {
        await sendText(token, peerId, 'Не сохранила ответ. Нажмите «Да» или «Нет» ещё раз.', surveyKeyboard());
        return true;
    }
    await sendText(token, peerId, donut.prompt(next), surveyKeyboard());
    return true;
}

async function handleDonutJoin(token, update, groupId) {
    if (!auditHere(groupId)) return;
    const hit = donut.readDonutEvent(update);
    if (!hit) return;
    try { await db.recordDonut(groupId, hit.userId, hit.kind, hit.amount); } catch (error) {}
    if (hit.kind !== 'create') return;
    const account = accountId(hit.userId);
    if (!account) return;
    let existing = null;
    try { existing = await db.getDonutSurvey(account, groupId); } catch (error) { return; }
    if (existing) return;
    try {
        await db.ensureUser(account, `vk:${hit.userId}`);
        await db.rememberCommunity(account, groupId);
        await db.saveDonutSurvey(account, groupId, 0, []);
        await sendText(token, hit.userId, donut.welcomeText(), surveyKeyboard());
        await sendText(token, hit.userId, donut.prompt(0), surveyKeyboard());
    } catch (error) {
        const code = Number(error && error.code);
        console.error(`ВК ${groupId}: опрос доната не доставлен${code ? ` (${code})` : ''}.`);
    }
}

function memberFace(item) {
    if (!item || typeof item !== 'object') return null;
    const id = Number(item.id);
    if (!Number.isInteger(id) || id <= 0) return null;
    const name = [item.first_name, item.last_name].map(part => String(part || '').trim()).filter(Boolean).join(' ');
    const photo = String(item.photo_100 || item.photo_200 || '');
    return { id, name: name || `ВК ${id}`, photo: /^https:\/\//i.test(photo) ? photo : '' };
}

async function collectDonors(token, groupId) {
    const items = [];
    let total = 0;
    let offset = 0;
    for (let page = 0; page < 3; page++) {
        const pack = await call(token, 'groups.getMembers', {
            group_id: String(groupId),
            filter: 'donut',
            fields: 'photo_100',
            count: '1000',
            offset: String(offset)
        });
        total = Number(pack && pack.count) || total;
        const chunk = Array.isArray(pack && pack.items) ? pack.items : [];
        chunk.forEach(item => {
            if (typeof item === 'number') items.push({ id: item, name: `ВК ${item}`, photo: '' });
            else {
                const face = memberFace(item);
                if (face) items.push(face);
            }
        });
        offset += chunk.length;
        if (!chunk.length || offset >= total) break;
    }
    return { total: total || items.length, items };
}

async function checkCommunityToken(token, groupId) {
    const wanted = String(groupId || '').replace(/\D/g, '');
    const key = String(token || '').replace(/\s+/g, '');
    if (!wanted || key.length < 20 || key.length > 2000) {
        const error = new Error('Нужен номер сообщества и ключ из его настроек.');
        error.public = true;
        throw error;
    }
    const info = await call(key, 'groups.getById', { fields: 'description,status' });
    const group = info && (info.groups ? info.groups[0] : (Array.isArray(info) ? info[0] : null));
    const id = group && String(group.id || '').replace(/\D/g, '');
    if (!id || id !== wanted) {
        const error = new Error('Ключ не от этого сообщества.');
        error.public = true;
        throw error;
    }
    return {
        id,
        name: String(group.name || '').trim().slice(0, 120),
        description: String(group.description || group.status || '').replace(/\s+/g, ' ').trim().slice(0, 500)
    };
}

async function communityDonut(groupId) {
    const id = String(groupId || '').replace(/\D/g, '');
    const item = communityList().find(entry => entry.id === id);
    const status = communityStatus().find(entry => entry.id === id) || null;
    if (!item) return { id, name: '', members: 0, donors: [], donorTotal: 0, donorError: 'Сообщество не подключено.', status };
    let name = item.name || (status && status.name) || '';
    let members = 0;
    try {
        const info = await call(item.token, 'groups.getById', { group_id: id, fields: 'members_count' });
        const group = info && (info.groups ? info.groups[0] : (Array.isArray(info) ? info[0] : null));
        if (group) {
            name = String(group.name || name);
            members = Number(group.members_count) || 0;
        }
    } catch (error) {}
    let donors = [];
    let donorTotal = 0;
    let donorError = '';
    try {
        const pack = await collectDonors(item.token, id);
        donors = pack.items;
        donorTotal = pack.total;
    } catch (error) {
        donorError = 'Список донов сейчас не открылся.';
    }
    const range = activity.monthRange(new Date());
    let weekPeople = 0;
    let weekPoints = 0;
    try {
        const rows = (await monthActivity(id, range)).rows;
        weekPeople = rows.length;
        weekPoints = rows.reduce((sum, row) => sum + (Number(row.points) || 0), 0);
    } catch (error) {}
    return {
        id, name, members, donors, donorTotal, donorError, status,
        week: range.label, weekPeople, weekPoints
    };
}

async function handleUpdate(token, update, groupId) {
    try { rememberLivePost(update, groupId); } catch (error) {}
    try { await noteActivity(update, groupId); } catch (error) {}
    try { await handleCommunityWall(token, update, groupId); } catch (error) {}
    try { await handleDonutJoin(token, update, groupId); } catch (error) {}
    const event = readEvent(update);
    if (event) {
        if (keepsQuiet(groupId, event.peerId)) return;
        if (await maintenance.isOn()) {
            await sendText(token, event.peerId, maintenance.NOTICE, mainMenu(event.peerId, groupId));
            return;
        }
        return handleEvent(token, event, groupId);
    }
    const incoming = readIncoming(update);
    if (!incoming || keepsQuiet(groupId, incoming.peerId)) return;
    if (await maintenance.isOn()) {
        await sendText(token, incoming.peerId, maintenance.NOTICE, mainMenu(incoming.peerId, groupId));
        return;
    }
    const account = accountId(incoming.fromId);
    if (!account) return;
    await db.ensureUser(account, `vk:${incoming.fromId}`);
    try { await db.rememberCommunity(account, groupId); } catch (error) {}
    await reply(token, incoming.peerId, account, incoming.text, incoming.payload, groupId, incoming.photos, incoming.voice, incoming);
}

async function noticeGroup(accountIdValue, groupId) {
    const explicit = String(groupId || '').replace(/\D/g, '');
    if (explicit && explicit !== '0') return explicit;
    try {
        return await db.communityOf(accountIdValue);
    } catch (e) {
        return '';
    }
}

async function sendSavedLink(accountIdValue, workId, mime, groupId) {
    const id = Number(accountIdValue);
    const kind = String(mime || '');
    if (!Number.isInteger(id) || id >= 0 || !workSaved(workId)) return false;
    if (kind.startsWith('audio/')) return false;
    if (!kind.startsWith('video/')) return false;
    const peerId = -id;
    const home = await noticeGroup(id, groupId);
    const targets = communitiesForNotice(communityList(), home);
    const text = kind.startsWith('video/') ? READY_VIDEO : READY_ONE;
    const tracks = [{ id: workId, label: 'Скачать файл' }];
    for (const item of targets) {
        try {
            const keyboard = fileFallbackKeyboard(id, peerId, item.id, tracks);
            if (!String(keyboard || '').includes('/api/works/' + String(Number(workId)) + '/file?ft=')) return false;
            await sendText(item.token, peerId, text, keyboard);
            return true;
        } catch (e) {
            if (!maySwitchSender(e, home)) return false;
        }
    }
    return false;
}

async function sendToUser(accountIdValue, buffer, mime, caption, groupId, budgetMs) {
    const id = Number(accountIdValue);
    if (!Number.isInteger(id) || id >= 0 || !buffer) return false;
    if (String(mime || '').startsWith('audio/')) return false;
    const peerId = -id;
    const home = await noticeGroup(id, groupId);
    const targets = communitiesForNotice(communityList(), home);
    const deadline = Date.now() + (Number(budgetMs) > 0 ? Number(budgetMs) : FILE_SEND_MS);
    for (const item of targets) {
        try {
            const kind = String(mime || '');
            if (kind.startsWith('image/')) {
                await sendImage(item.token, peerId, buffer, caption || 'Файл из кабинета.');
            } else if (kind.startsWith('video/')) {
                await sendMedia(item.token, peerId, buffer, 'video', caption || 'Видео из кабинета.', deadline);
            } else {
                await sendText(item.token, peerId, caption || 'Файл готов в кабинете.', mainMenu(peerId, item.id));
            }
            return true;
        } catch (e) {
            const code = e && e.code != null && e.code !== '' ? e.code : '';
            const message = e && e.message ? e.message : '';
            if (!(e && e.logged)) console.error(`ВК ${item.id}: файл в чат не ушёл: [${code}] ${message}`);
            if (!maySwitchSender(e, home)) return sendUncertain(e) ? 'unknown' : false;
        }
    }
    return false;
}

async function askTopup(accountIdValue, groupId) {
    const id = Number(accountIdValue);
    if (!Number.isInteger(id) || id >= 0) return null;
    const home = await noticeGroup(id, groupId);
    const targets = communitiesForNotice(communityList(), home);
    for (const item of targets) {
        try {
            await sendText(item.token, -id, 'Выберите пакет внизу. Другие кнопки скрыты. «Назад» возвращает меню.', payKeyboard());
            return chatReturnUrl(item.id);
        } catch (e) {
            console.error(`ВК ${item.id}: пополнение в чат не ушло.`);
            if (home) return null;
        }
    }
    return null;
}

async function notify(accountIdValue, message, groupId) {
    const id = Number(accountIdValue);
    if (!Number.isInteger(id) || id >= 0) return false;
    const home = await noticeGroup(id, groupId);
    const targets = communitiesForNotice(communityList(), home);
    if (home && !targets.length) {
        console.error(`ВК ${home}: уведомление не отправлено, это сообщество не подключено.`);
        return false;
    }
    for (const item of targets) {
        try {
            await sendText(item.token, -id, message, mainMenu(-id, item.id));
            return true;
        } catch (e) {
            console.error(`ВК ${item.id}: уведомление не ушло.`);
            if (home) return false;
        }
    }
    return false;
}

async function tokenNote(token) {
    const parts = [];
    try {
        const perm = await call(token, 'groups.getTokenPermissions', {});
        const names = ((perm && perm.permissions) || []).filter(item => item.setting).map(item => item.name);
        if (names.length) parts.push(names.join(', '));
    } catch (e) {}
    try {
        const info = await call(token, 'groups.getById', {});
        const group = info && (info.groups ? info.groups[0] : (Array.isArray(info) ? info[0] : null));
        if (group && group.id) parts.push(`ключ от сообщества ${group.id}${group.name ? ` «${group.name}»` : ''}`);
    } catch (e) {}
    return parts.join('. ');
}

const linkState = new Map();

function markCommunity(groupId, online, hint, extra) {
    const id = String(groupId);
    const prev = linkState.get(id) || {};
    linkState.set(id, Object.assign({}, prev, extra || {}, {
        online: !!online,
        hint: hint == null ? String(prev.hint || '') : String(hint || '')
    }));
}

function communityStatus() {
    const primary = String(process.env.VK_GROUP_ID || '').replace(/\D/g, '');
    return communityList().map(item => {
        const state = linkState.get(item.id) || { online: false, hint: 'Подключаюсь.' };
        const extra = item.id !== primary;
        return {
            id: item.id,
            name: item.name || '',
            online: !!state.online,
            hint: state.hint || '',
            events: state.events || '',
            audit: extra,
            club: extra
        };
    });
}

async function poll(token, groupId) {
    let online = false;
    let failLogged = false;
    for (;;) {
        try {
            let server = await call(token, 'groups.getLongPollServer', { group_id: groupId });
            if (!online) {
                online = true;
                markCommunity(groupId, true, '');
                console.log(`ВК ${groupId} подключён, жду сообщения сообщества.`);
                db.note('sys', `ВК ${groupId} подключён`).catch(() => {});
                await enableButtons(token, groupId);
                await enableActivity(token, groupId);
                watchCommunityActivity(token, groupId);
            }
            for (;;) {
                let res;
                try {
                    res = await axios.get(server.server, {
                        params: { act: 'a_check', key: server.key, ts: server.ts, wait: 25 },
                        timeout: 35000
                    });
                } catch (error) {
                    await new Promise(r => setTimeout(r, 3000));
                    break;
                }
                const data = res.data || {};
                if (data.failed === 1 && data.ts) {
                    server.ts = data.ts;
                    continue;
                }
                if (data.failed) break;
                if (data.ts) server.ts = data.ts;
                const updates = Array.isArray(data.updates) ? data.updates : [];
                for (const update of updates) {
                    try {
                        await communityContext.run({ groupId }, () => handleUpdate(token, update, groupId));
                    } catch (error) {
                        const code = Number(error && error.code);
                        console.error(`ВК: сообщение не обработано${code ? ` (${code})` : ''}.`);
                    }
                }
            }
        } catch (error) {
            online = false;
            const code = Number(error && error.code);
            const hint = connectHint(error);
            markCommunity(groupId, false, hint);
            if (!failLogged) {
                failLogged = true;
                const about = await tokenNote(token);
                const full = about ? `${hint} На сервере сейчас: ${about}.` : hint;
                markCommunity(groupId, false, full);
                console.error(`ВК ${groupId} не подключился${code ? ` (${code})` : ''}. ${full} Telegram работает как прежде.`);
                db.note('sys', `ВК ${groupId} не подключился. ${full}`).catch(() => {});
            }
            await new Promise(r => setTimeout(r, 15000));
        }
    }
}

let resolvedCommunities = null;

function communitiesFromEnv() {
    const out = [];
    const seen = new Set();
    function add(idRaw, tokenRaw) {
        const id = String(idRaw || '').replace(/\D/g, '');
        const token = String(tokenRaw || '').trim();
        if (!id || !token || seen.has(id)) return;
        seen.add(id);
        out.push({ id, token });
    }
    add(process.env.VK_GROUP_ID, process.env.VK_GROUP_TOKEN);
    add(process.env.VK_GROUP_ID_2, process.env.VK_GROUP_TOKEN_2);
    add(process.env.VK_GROUP_ID_3, process.env.VK_GROUP_TOKEN_3);
    return out;
}

function communityList() {
    return resolvedCommunities || communitiesFromEnv();
}

async function communityFromToken(token, fallbackId) {
    try {
        const info = await call(token, 'groups.getById', {});
        const group = info && (info.groups ? info.groups[0] : (Array.isArray(info) ? info[0] : null));
        const id = group && String(group.id || '').replace(/\D/g, '');
        if (id) return { id, name: String(group.name || '').trim() };
    } catch (e) {}
    return { id: String(fallbackId || '').replace(/\D/g, ''), name: '' };
}

function adminHomes() {
    const configuredHome = String(process.env.VK_GROUP_ID || '').replace(/\D/g, '');
    const configuredClub = String(process.env.VK_GROUP_ID_2 || '').replace(/\D/g, '');
    const bananaId = String(process.env.VK_GROUP_ID_3 || '').replace(/\D/g, '');
    const linesId = configuredHome && configuredHome !== '214554778' ? configuredHome : '230706467';
    let clubId = configuredClub && configuredClub !== linesId ? configuredClub : '214554778';
    if (clubId === linesId) clubId = '214554778';
    const live = new Map(communityStatus().map(item => [item.id, item]));
    const homes = [
        { id: linesId, title: 'Точки и Линии' },
        { id: clubId, title: 'НейроЯга' }
    ];
    if (bananaId && bananaId !== linesId && bananaId !== clubId) homes.push({ id: bananaId, title: 'бананаПапа' });
    else if (!bananaId && linesId !== '233239057' && clubId !== '233239057') homes.push({ id: '233239057', title: 'бананаПапа' });
    const seen = new Set();
    return homes.filter(home => {
        if (!home.id || seen.has(home.id)) return false;
        seen.add(home.id);
        return true;
    }).map(home => {
        const state = live.get(home.id) || {};
        const clubHome = home.title === 'НейроЯга';
        return {
            id: home.id,
            title: home.title,
            name: state.name || home.title,
            online: !!state.online,
            hint: state.hint || (state.online ? '' : 'Нет связи. Проверьте ключ этого сообщества.'),
            events: state.events || '',
            audit: clubHome,
            club: clubHome
        };
    });
}

function communityId(value) {
    const id = String(value || '').replace(/\D/g, '');
    if (id) return id;
    const list = communityList();
    return list[0] ? list[0].id : '';
}

async function startVk() {
    const raw = communitiesFromEnv();
    const next = [];
    const seen = new Set();
    for (const item of raw) {
        const found = await communityFromToken(item.token, item.id);
        const id = found && found.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        next.push({ id, token: item.token, name: found.name || '' });
    }
    resolvedCommunities = next;
    const names = next.map(item => item.id).join(', ');
    db.note('sys', names ? `ВК сообщества: ${names}` : 'ВК сообщества не заданы').catch(() => {});
    watchWeeklyRating();
    for (const item of next) {
        poll(item.token, item.id).catch(() => {});
        ensureLessonPin(item.token, item.id).catch(() => {
            console.error(`ВК ${item.id}: закреп уроков не подготовлен.`);
        });
        ensureCommunityWidget(item.id).catch(() => {});
    }
}

function widgetSettingKey(groupId) {
    return `vk_widget_${String(groupId || '').replace(/\D/g, '')}`;
}

async function ensureCommunityWidget(groupId) {
    const id = String(groupId || '').replace(/\D/g, '');
    if (!id) return;
    try {
        const widget = require('./vk-widget');
        const saved = await db.getSettings([widgetSettingKey(id)]);
        const packed = saved[widgetSettingKey(id)];
        const token = packed && typeof packed === 'object' ? String(packed.token || '') : '';
        if (token.length < 20) {
            console.log(`ВК ${id}: кнопки страницы ставит разрешение из приложения. Откройте приложение на компьютере: «Настройки» → «Поставить на страницу».`);
            return;
        }
        const ids = {};
        for (const name of ['chat', 'rate', 'shop']) {
            ids[name] = await widget.uploadCover(token, await widget.defaultCover(name));
        }
        await widget.publishCover(token, widget.coverWidgetCode(id, ids));
        console.log(`ВК ${id}: кнопки сообщества обновлены.`);
    } catch (error) {
        const code = Number(error && error.vkCode);
        if (code === 15 || code === 27 || code === 28) {
            await db.setSetting(widgetSettingKey(id), { token: '' }).catch(() => {});
        }
        const mark = code ? ` Код ${code}.` : '';
        console.error(`ВК ${id}: кнопки сообщества не обновлены.${mark} ${error && error.message ? error.message : ''}`.trim());
    }
}

module.exports = {
    reply,
    accountId, readIncoming, completePhotos, readEvent, isGreeting, menuAction, mainMenu, cabinetLink, worksOpenUrl, worksOpenKeyboard, workFileUrl, fileFallbackKeyboard, confirmedSaves, appCabinetUrl, payKeyboard, payLockKeyboard, menuBackKeyboard, supportLockKeyboard, payLinkKeyboard, emailOk, createPayment, sectionKeyboard, modelKeyboard, choiceKeyboard, nextChoice, modelNeedsChoice, connectHint, keepsQuiet, startVk, ensureCommunityWidget, notify, sendToUser, sendSavedLink, deliveryRandomId, maySwitchSender, sendUncertain, sendDoc, sendMedia, askTopup, setTelegramNotify, attachFaces, fileForVk, mediaFile, messagePhoto, uploadPhotoField, samePicture, photoAttachment, postFile, uploadFactsOf, formatFacts, uploadNote, communityList, communityId, communityTitle, isBananaCommunity, clubGroupId, communityStatus, adminHomes, communityDonut, checkCommunityToken, monthActivity, setRatingHidden, publishPrize, prepareCover, templateCoverFile, communityCommentAttempts, communitiesForNotice, surveyHolds, modeHolds, spareKeyboard, keepPhotos, joinPhotoBurst, place, here, closedHint, sendHelp, sendParts, WALL_RECOUNT_MS, runJob, deliverAudioTracks, musicDeliveryText, watchLessonPin, stopLessonWatch, setLessonReadPauseMs, loadLessonComments, lessonReadPauseCount, lessonReadPauseLeft, lessonWatchTimerCount
};
