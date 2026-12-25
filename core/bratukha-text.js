'use strict';

// Оплата текстовых моделей Братухи по документации Братухи:
// рубли за 1 млн входных и выходных токенов, без наценки.
// Округление вверх до искры. 1 искра = 0,01 кр. = 1 копейка. Курса ЦБ нет.

const neon = require('./neon');

const MAX_OUTPUT = 1800;
const VISION = new Set(['gemini-3.8-flash', 'gpt-5.6-terra', 'gpt-6-luna', 'qwen3.5-9b', 'seed-2.0-mini']);

function sparksRaw(units) {
    if (!Number.isSafeInteger(units) || units < 0 || units > 1e15) throw neon.fail('Не удалось подтвердить стоимость ответа. Кредиты не списаны.');
    return Math.ceil(units * 100 / 1_000_000) || 0;
}

function capOf(inp, out) {
    const sparks = sparksRaw((12000 + 128) * inp + MAX_OUTPUT * out);
    return Math.max(5, Math.ceil(sparks / 100));
}

function spec(name, inp, out, images) {
    const cap = capOf(inp, out);
    return {
        name,
        desc: 'Оплата по факту, от 0,01 кр. ' + (images ? 'Фото и документы.' : 'Документы, без фото.'),
        input: inp,
        output: out,
        cap,
        images: !!images
    };
}

const MODELS = {
    'claude-fable-5.2': spec('Claude Fable 5.2', 1000, 5000, false),
    'claude-fable-5.1': spec('Claude Fable 5.1', 1200, 6000, false),
    'gemini-4-carbon': spec('Gemini 4 Carbon', 320, 1600, false),
    'gemini-4-argon': spec('Gemini 4 Argon', 320, 1600, false),
    'gemini-3.8-flash': spec('Gemini 3.8 Flash', 90, 450, true),
    'gpt-5.6-terra': spec('GPT 5.6 Terra', 240, 1480, true),
    'qwen3.8-max': spec('Qwen3.8 Max', 200, 600, false),
    'gemini-3.1-flash-lite-preview': spec('Gemini 3.1 Flash Lite', 50, 250, false),
    'gpt-6-luna': spec('GPT 6 Luna', 15, 60, true),
    'claude-haiku-5-5': spec('Claude Haiku 5.5', 16, 80, false),
    'minimax-m3.1-flash': spec('MiniMax M3.1 Flash', 35, 120, false),
    'qwen3.5-9b': spec('Qwen3.5 9B', 10, 30, true),
    'seed-2.0-mini': spec('Seed 2.0 Mini', 20, 80, true)
};

function has(key) {
    return Object.prototype.hasOwnProperty.call(MODELS, key);
}

function modelOf(key) {
    const specRow = MODELS[key];
    if (!specRow) throw neon.fail('Эта модель выключена. Кредиты не списаны.');
    return specRow;
}

function hint(key) {
    const row = modelOf(key);
    return 'До 4 000 символов на вопрос и до 1 800 токенов на ответ. ' +
        'В памяти до 3 пар сообщений за 24 часа. Длинную историю сокращаем. ' +
        'На время запроса резервируем до ' + row.cap + ' кр. Платите за вопрос, контекст и ответ. ' +
        'Округляем вверх до искры (0,01 кр.). Остаток резерва возвращаем. «Новый чат» сбрасывает память.';
}

function question(prompt) {
    return neon.question(prompt);
}

function tokens(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1048576) throw neon.fail('Не удалось подтвердить стоимость ответа. Кредиты не списаны.');
    return n;
}

function budget(prompt, prior, balance, key, extra) {
    const row = modelOf(key);
    const cap = row.cap * 100;
    const limit = Math.min(cap, Math.round(Number(balance) * 100));
    if (!Number.isSafeInteger(limit) || limit < 1) throw neon.fail('Недостаточно кредитов. Пополните баланс.');
    const add = extra == null ? 0 : extra;
    if (!Number.isSafeInteger(add) || add < 0) throw neon.fail('Не удалось подтвердить стоимость ответа. Кредиты не списаны.');
    const turns = neon.memory(prior);
    const ceiling = (count) => {
        const payload = turns.reduce((n, pair) => n + Buffer.byteLength(pair.question) + Buffer.byteLength(pair.answer), Buffer.byteLength(prompt)) + 128 + add;
        return sparksRaw(payload * row.input + count * row.output);
    };
    for (;;) {
        if (ceiling(256) <= limit) {
            let lo = 256, hi = MAX_OUTPUT;
            while (lo < hi) {
                const mid = Math.ceil((lo + hi) / 2);
                if (ceiling(mid) <= limit) lo = mid;
                else hi = mid - 1;
            }
            return { turns, maxOutputTokens: lo, hold: ceiling(lo) };
        }
        if (limit === cap && turns.length <= 1) {
            throw neon.fail((turns.length ? 'Вопрос вместе с историей превышает лимит ' : 'Вопрос превышает лимит ')
                + row.cap + ' кр. Сократите текст' + (turns.length ? ' или начните новый чат.' : '.')
                + ' Списания не было.');
        }
        if (!turns.length) throw neon.fail('Сократите запрос или пополните баланс. Не хватает на вопрос и короткий ответ. Списания не было.');
        if (turns.length === 1) throw neon.fail('Недостаточно кредитов на вопрос с историей. Пополните баланс или начните новый чат. Списания не было.');
        turns.shift();
    }
}

function price(raw, key) {
    const row = modelOf(key);
    const usage = (raw && raw.usage) || {};
    const prompt = tokens(usage.prompt_tokens);
    const output = tokens(usage.completion_tokens);
    const total = usage.total_tokens;
    const reasoning = (usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens) || 0;
    if (!prompt || !output || !Number.isSafeInteger(reasoning) || reasoning < 0 || reasoning > output
        || (total != null && tokens(total) !== prompt + output)) {
        throw neon.fail('Не удалось подтвердить стоимость ответа. Кредиты не списаны.');
    }
    const amount = sparksRaw(prompt * row.input + output * row.output);
    if (amount <= 0) throw neon.fail('Не удалось подтвердить стоимость ответа. Кредиты не списаны.');
    return {
        amount,
        facts: {
            model: key, provider: 'bratukha', markup: 1, currency: 'RUB',
            inputRubPer1M: row.input, outputRubPer1M: row.output,
            prompt_tokens: prompt, completion_tokens: output
        }
    };
}

module.exports = { MODELS, VISION, MAX_OUTPUT, has, hint, question, budget, price, sparksRaw };
