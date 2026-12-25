const crypto = require('crypto');
const db = require('./db');
const catalog = require('./catalog');
const siteInput = require('./bratukha_input');
const banana3 = require('./nano-banana-3');
const works = require('./works');
const photoInput = require('./photo-input');
const neon = require('./neon');
const bratukhaText = require('./bratukha-text');
const textMemory = require('./text-memory');
const ledger = require('./neon-ledger');

let googlePlugin = null;
try { googlePlugin = require('../ai_plugins/google_gemini_plugin'); } catch (e) {}
let bratukhaPlugin = null;
try { bratukhaPlugin = require('../ai_plugins/bratukha_plugin'); } catch (e) {}
let gigaPlugin = null;
try { gigaPlugin = require('../ai_plugins/gigachat_plugin'); } catch (e) {}
let kiePlugin = null;
try { kiePlugin = require('../ai_plugins/kie_plugin'); } catch (e) {}

const PLUGINS = { google: googlePlugin, bratukha: bratukhaPlugin, giga: gigaPlugin, kie: kiePlugin };

function getPlugin(model) {
    return PLUGINS[model.provider] || null;
}

// Пользователи, у которых уже выполняется генерация (единый замок для бота и веба).
const busy = new Set();

function isBusy(userId) {
    return busy.has(String(userId));
}

class GenError extends Error {
    constructor(message, code) {
        super(message);
        this.code = code || 'error';
    }
}

const { userMessage, QUIET_ERROR } = require('./user_message');
const PAY_UNCONFIRMED = 'Не получилось. Состояние оплаты не подтверждено.';
const REFUND_UNCONFIRMED = 'Не получилось. Возврат кредитов не подтверждён.';

function payUnconfirmed() {
    throw new GenError(PAY_UNCONFIRMED, 'pay_unconfirmed');
}

function refundUnconfirmed() {
    throw new GenError(REFUND_UNCONFIRMED, 'refund_unconfirmed');
}

async function settleProviderFailure(chargeId) {
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const marked = await db.markGenRefundDue(chargeId);
            if (marked && marked.status === 'succeeded') return 'blocked';
            if (marked && (marked.status === 'refund_due' || marked.status === 'refunded')) {
                const paid = await db.refundGenCharge(chargeId);
                if (paid && (paid.ok || paid.already || paid.status === 'refunded')) return 'refunded';
            }
        }
    } catch (error) {}
    if (typeof db.scheduleGenMark === 'function') db.scheduleGenMark(chargeId, 'refund_due');
    return 'pending';
}

async function settleSuccess(chargeId) {
    try {
        const marked = await db.markGenSucceeded(chargeId);
        if (marked && marked.status === 'succeeded') return;
    } catch (error) {}
    if (typeof db.scheduleGenMark === 'function') db.scheduleGenMark(chargeId, 'succeeded');
}

// Общая проверка перед генерацией: возвращает подготовленные данные либо кидает GenError.
function limitMessage(slot) {
    if (slot.limit === 0) return 'Эта бесплатная модель сейчас без доступных генераций. Лимит можно изменить в админке.';
    return `Лимит бесплатной модели на сегодня исчерпан: ${slot.used}/${slot.limit}. Завтра по Москве счётчик обнулится.`;
}

async function prepare({ userId, modelKey, hasImage, hasText, charge, strict, duration, quality, audioSeconds, audience }) {
    const id = String(userId);
    const user = await db.getUser(id);
    if (user.blocked) throw new GenError('Аккаунт в чёрном списке', 'blocked');
    const place = audience === 'vk' ? 'vk' : 'tg';

    let model = catalog.getModel(modelKey, { audience: place });
    if (!model && !strict && modelKey !== banana3.key && modelKey !== neon.key) model = catalog.getModel(catalog.defaultModelKey(place), { audience: place });
    if (!model) throw new GenError('Модель недоступна', 'no_model');
    const plugin = getPlugin(model);
    if (!plugin || !plugin.processRequest) throw new GenError('Модель временно недоступна', 'no_plugin');

    if (model.key === banana3.key) {
        banana3.option(quality);
        if (!hasText) throw new GenError('Добавьте описание к изображению.', 'need_text');
    }
    if (model.image === 'required' && !hasImage) throw new GenError('Для этой модели нужно прикрепить изображение', 'need_image');
    if (model.image === 'forbidden' && hasImage) throw new GenError('Эта модель работает только по тексту, без фото', 'no_image');
    if (model.audio && !hasImage) throw new GenError('Для говорящего фото прикрепите фото и голосовое сообщение', 'need_image');
    if (model.audio && !(Number(audioSeconds) > 0)) throw new GenError('Прикрепите голосовое сообщение вместе с фото.', 'need_audio');
    if (model.image !== 'required' && !model.audio && !hasText && !hasImage) throw new GenError('Введите текст запроса', 'need_text');

    if (model.provider === 'giga') {
        const lim = await db.peekGiga(id, model.key, model.limit);
        if (!lim.ok) throw new GenError(limitMessage(lim), 'limit');
    }

    if (model.metered && charge != null) throw new GenError('Эта модель доступна только в чате.', 'user');
    const price = Number.isFinite(Number(charge))
        ? Math.max(0, Math.round(Number(charge)))
        : catalog.quote(model, { duration, quality, seconds: audioSeconds });
    if (Number(user.balance) < price) {
        throw new GenError(`Недостаточно кредитов. На балансе ${user.balance}, нужно ${price}. Пополните баланс.`, 'no_credits');
    }

    return { user, model, plugin, price };
}

// Выполняет генерацию: держит замок, списывает кредиты и фиксирует статистику.
async function run({ userId, room, requestId, prompt, model, plugin, fileBuffer, fileBuffers, mimeType, mimeTypes, aspectRatio, duration, quality, audioBuffer, audioMime, audioSeconds, charge, reason, keepModel, workLabel, templateId, groupId, exactPrompt, tune, onStage }) {
    const id = String(userId);
    if (busy.has(id)) throw new GenError('Дождитесь завершения предыдущей генерации', 'busy');
    const files = fileBuffers?.length ? fileBuffers : (fileBuffer ? [fileBuffer] : []);
    const invalid = photoInput.problem(model, files.length);
    if (invalid) throw new GenError(invalid, 'user');
    const present = files.filter(b => Buffer.isBuffer(b) && b.length).length;
    if (present !== files.length) throw new GenError(photoInput.missing(present, files.length), 'user');
    if (files.length === 1) fileBuffer = files[0];
    if (files.length > 1 && !mimeTypes) {
        mimeTypes = files.map(b => works.sniffMime('image', b) || mimeType || 'image/jpeg');
    }
    busy.add(id);
    let consumed = false;
    try {
        if (model.provider === 'giga') {
            const slot = await db.consumeGiga(id, model.key, model.limit);
            if (!slot.ok) throw new GenError(limitMessage(slot), 'limit');
            consumed = !slot.unlimited;
        }

        let cost = Number.isFinite(Number(charge))
            ? Math.max(0, Math.round(Number(charge)))
            : catalog.quote(model, { duration, quality, seconds: audioSeconds });
        const why = reason || `Генерация · ${model.name}`;
        let result, balance = null;
        if (model.key === neon.key) {
            if (!room || charge != null || templateId || audioBuffer) throw new GenError('Эта модель доступна только в текстовом чате.', 'user');
            ({result,cost,balance} = await ledger.run(db.pool,{uid:id,room,requestId,prompt,reason:why,plugin,model}));
        } else if (bratukhaText.has(model.key)) {
            if (!room || charge != null || templateId || audioBuffer) throw new GenError('Эта модель доступна только в текстовом чате.', 'user');
            ({result,cost,balance} = await ledger.runBratukha(db.pool,{uid:id,room,requestId,prompt,reason:why,plugin,model,fileBuffer,fileBuffers,mimeType,mimeTypes}));
        } else {
            if (model.key === 'suno') siteInput.assertSunoText(prompt, siteInput.sunoMode(quality));
            if (model.key === 'qwen3-tts' || model.key === 'qwen3-tts-flash') siteInput.assertVoiceText(prompt, model.key);
            if (model.key === banana3.key) {
                banana3.validate({ prompt, quality, aspect: aspectRatio, tune, count: fileBuffers?.length || (fileBuffer ? 1 : 0) });
            }
            const cleanTune = siteInput.assertTune(model.key, quality, tune, prompt);
            let chargeId = null;
            if (cost > 0) {
                chargeId = crypto.randomUUID();
                const args = { id: chargeId, userId: id, amount: cost, reason: why };
                let charge = await db.beginGenCharge(args);
                if (charge && charge.code === 'rolled_back') charge = await db.beginGenCharge(args);
                if (!charge) payUnconfirmed();
                if (charge.code === 'no_credits') throw new GenError('Недостаточно кредитов. Пополните баланс.', 'no_credits');
                if (!charge.ok || charge.code === 'uncertain' || charge.code === 'mismatch' || !charge.created) payUnconfirmed();
                balance = charge.balance;
            }

            try {
                const history = model.kind === 'text' && room ? await textMemory.load(db.pool, id, room) : [];
                result = await plugin.processRequest({
                    prompt,
                    fileBuffer: fileBuffer || null,
                    fileBuffers: fileBuffers && fileBuffers.length > 1 ? fileBuffers : undefined,
                    mimeType: mimeType || 'image/jpeg',
                    mimeTypes,
                    modelKey: model.key,
                    exactPrompt: !!exactPrompt,
                    aspectRatio,
                    duration,
                    quality,
                    tune: cleanTune,
                    audioBuffer: audioBuffer || null,
                    audioMime: audioMime || 'audio/ogg',
                    history,
                    ...(model.key === banana3.key ? { operationKey: chargeId } : {}),
                    ...(model.provider === 'bratukha' && onStage ? { onStage } : {}),
                    spec: model
                });
            } catch (error) {
                if (cost > 0 && chargeId) {
                    const settled = await settleProviderFailure(chargeId);
                    if (settled !== 'refunded') refundUnconfirmed();
                }
                throw error;
            }
            consumed = false;
            if (cost > 0 && chargeId) await settleSuccess(chargeId);

            if (balance === null) {
                try { balance = await db.updateBalance(id, 0, why); } catch (err) { balance = null; }
            }
            try { await db.recordGeneration(id, cost); } catch (err) { console.error('gen stats'); }
            if (model.kind === 'text' && room && result && result.type === 'text') {
                try { await textMemory.remember(db.pool, id, room, prompt, result.text); } catch (_) {}
            }
        }
        if (Number(id) < 0 && String(groupId || '').replace(/\D/g, '')) {
            try {
                const activity = require('./activity');
                await db.recordActivity(id, 'bot', `bot:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, activity.POINTS.bot, groupId);
            } catch (err) {}
        }
        if (!keepModel) {
            try { await db.setCurrentModel(id, model.key); } catch (err) { console.error('gen model'); }
        }
        const shown = workLabel != null ? workLabel : prompt;
        const saved = [];
        const kept = new Map();
        let workId = null;
        try {
            workId = await db.saveWork(id, { kind: result.type, model: model.name, prompt: shown, buffer: result.buffer, templateId }) || null;
        } catch (err) {
            console.error('Не удалось сохранить работу:', err.message);
            workId = null;
        }
        saved.push(workId);
        if (workId && Buffer.isBuffer(result.buffer) && result.buffer.length) kept.set(result.buffer, workId);
        if (result.type === 'audio' && Array.isArray(result.extra)) {
            for (const buf of result.extra) {
                if (Buffer.isBuffer(buf) && buf.length && kept.has(buf)) {
                    saved.push(kept.get(buf));
                    continue;
                }
                let extraId = null;
                if (Buffer.isBuffer(buf) && buf.length) {
                    try {
                        extraId = await db.saveWork(id, { kind: 'audio', model: model.name, prompt: shown, buffer: buf, templateId }) || null;
                    } catch (err) {
                        console.error('Не удалось сохранить работу:', err.message);
                        extraId = null;
                    }
                }
                if (extraId && Buffer.isBuffer(buf)) kept.set(buf, extraId);
                saved.push(extraId);
            }
        }

        return {
            type: result.type || 'text',
            text: result.text || '',
            buffer: result.buffer || null,
            extra: result.extra || null,
            cost,
            balance,
            model: model.key,
            modelName: model.name,
            workId,
            saved
        };
    } catch (e) {
        if (consumed) {
            try { await db.releaseGiga(id, model.key); } catch (err) {}
        }
        throw e;
    } finally {
        busy.delete(id);
    }
}

// Удобная обёртка для веба: data: URL вместо бинарника.
async function generateForWeb({ userId, room, requestId, prompt, modelKey, fileBuffer, fileBuffers, mimeType, mimeTypes, aspectRatio, duration, quality, audioBuffer, audioMime, audioSeconds, charge, reason, keepModel, strict, workLabel, templateId, audience, groupId, exactPrompt, tune }) {
    const many = Array.isArray(fileBuffers) && fileBuffers.length > 1;
    const { model, plugin } = await prepare({
        userId,
        modelKey,
        hasImage: !!((fileBuffer && fileBuffer.length) || (fileBuffers && fileBuffers.length)),
        hasText: !!(prompt && String(prompt).trim()),
        charge,
        strict,
        duration,
        quality,
        audioSeconds,
        audience
    });
    const out = await run({
        userId, room, requestId, prompt, model, plugin,
        fileBuffer: many ? null : (fileBuffers?.[0] || fileBuffer),
        fileBuffers: many ? fileBuffers : undefined,
        mimeType, mimeTypes, aspectRatio, duration, quality,
        audioBuffer, audioMime, audioSeconds,
        charge, reason, keepModel, workLabel, templateId, groupId, exactPrompt, tune
    });
    if (workLabel && out.type === 'image') out.text = 'Изображение готово';
    else if (workLabel && out.type === 'video') out.text = 'Видео готово';
    else if (workLabel && out.type === 'audio') out.text = 'Аудио готово';
    else if (workLabel && prompt) {
        const clean = String(out.text || '').split(String(prompt)).join('').trim();
        out.text = clean || 'Готово';
    }
    const heard = out.type === 'audio' ? works.audioMime(out.buffer) : '';
    const mime = heard || (out.type === 'video' ? 'video/mp4' : out.type === 'audio' ? '' : 'image/png');
    if (out.buffer && mime) out.media = `data:${mime};base64,${out.buffer.toString('base64')}`;
    if (out.extra && out.extra.length && out.type === 'audio') {
        out.more = out.extra.filter(Boolean).map(buf => {
            const part = works.audioMime(buf);
            return part ? `data:${part};base64,${buf.toString('base64')}` : '';
        }).filter(Boolean);
    }
    delete out.buffer;
    delete out.extra;
    return out;
}

module.exports = { prepare, run, generateForWeb, getPlugin, isBusy, GenError, userMessage, QUIET_ERROR };
