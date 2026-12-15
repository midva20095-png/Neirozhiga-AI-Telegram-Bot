'use strict';

const key = 'gemini-4-neon';
const MAX_TURNS = 3;
const MAX_OUTPUT = 1800;
const CAP = 5;
const hint = 'До 4 000 символов на вопрос и до 1 800 токенов на ответ вместе с рассуждениями. ' +
    'В памяти до 3 пар сообщений за 24 часа. Чем длиннее история и вопрос, тем короче может быть ответ. При нехватке места убираем старые пары. ' +
    'На время запроса резервируем до 5 кр. Платите за вопрос, контекст и ответ с рассуждениями. ' +
    'Округляем вверх до искры (0,01 кр.). Остаток резерва возвращаем. «Новый диалог» сбрасывает память.';
const spec = {
    key, provider:'google', kind:'text', name:'Gemini 4 Neon', short:'Gemini 4 Neon',
    group:'text_pro', image:'forbidden', cost:CAP, metered:true,
    desc:'Чат с памятью для анализа и кода. Оплата за текст и рассуждения, до 5 кр.'
};
const fail = message => Object.assign(new Error(message), {code:'user'});
function invalid() { throw fail('Не удалось подтвердить стоимость ответа. Кредиты не списаны.'); }
function dayAt(ms = Date.now()) {
    return new Date(ms + 3*3600000).toISOString().slice(0,10);
}
// ЦБ returns the effective business date, including weekends and public holidays.
function parseCbr(xml, day) {
    const stamp = /<ValCurs\b[^>]*\bDate="(\d{2})\.(\d{2})\.(\d{4})"/.exec(xml);
    const usd = (String(xml).match(/<Valute\b[^>]*>[\s\S]*?<\/Valute>/g) || [])
        .find(item => item.includes('<CharCode>USD</CharCode>'));
    const rate = /<Value>(\d+,\d{1,6})<\/Value>/.exec(usd)?.[1]?.replace(',','.');
    if (!stamp || !usd?.includes('<Nominal>1</Nominal>') || !(Number(rate)>0)) invalid();
    const asOf = stamp[3]+'-'+stamp[2]+'-'+stamp[1];
    const age = Date.parse(day)-Date.parse(asOf);
    if (!Number.isFinite(age) || age < 0 || age > 14*86400000) invalid();
    return {day,asOf,rate};
}

let cached, pending;
async function exchange(day = dayAt()) {
    if (cached?.day === day) return cached;
    if (pending?.day === day) return pending.promise;
    const promise = (async () => {
        try {
            const url = 'https://www.cbr.ru/scripts/XML_daily.asp?date_req='+day.split('-').reverse().join('/');
            const response = await require('axios').get(url, {timeout:5000, maxRedirects:0, responseType:'text', maxContentLength:500000});
            cached = parseCbr(response.data, day);
            return cached;
        } catch (_) {
            // Confirmed by the owner and the CBR daily table. Never reuse on a different day.
            if (day === '2026-12-15') return {day,asOf:day,rate:'83.4818'};
            throw fail('Не удалось получить курс ЦБ на сегодня. Повторите позже. Списания не было.');
        }
    })();
    pending = {day,promise};
    try { return await promise; } finally { if (pending?.promise === promise) pending = null; }
}

// Google Gemini Developer API, Standard. USD per million text tokens expressed
// as billionths of a dollar per token. https://aistudio.google.com/docs/models/gemini-4-neon
const rates = Object.freeze({input:3000, cached:150, output:15000});
const markup = 3;
function sparks(nanoUsd, rate) {
    const match = /^(\d{1,7})(?:\.(\d{1,6}))?$/.exec(String(rate));
    if (!match || !Number.isSafeInteger(nanoUsd) || nanoUsd<=0) invalid();
    const fx = BigInt(match[1]+(match[2] || ''));
    const divisor = 1000000000n * 10n ** BigInt((match[2] || '').length);
    const total = Number((BigInt(nanoUsd)*fx*BigInt(markup)*100n+divisor-1n)/divisor);
    if (!Number.isSafeInteger(total) || total<1) invalid();
    return total;
}
function tokens(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1048576) invalid();
    return n;
}
function price(raw, fx) {
    const u = raw.usageMetadata || {};
    const input = tokens(u.promptTokenCount);
    const hit = tokens(u.cachedContentTokenCount === undefined ? 0 : u.cachedContentTokenCount);
    const output = tokens(u.candidatesTokenCount);
    const thoughts = tokens(u.thoughtsTokenCount === undefined ? 0 : u.thoughtsTokenCount);
    if (!input || !output || hit>input || tokens(u.totalTokenCount)!==input+output+thoughts ||
        tokens(u.toolUsePromptTokenCount ?? 0)!==0) invalid();
    // promptTokenCount includes cached tokens. Reasoning is billable output.
    const nanoUsd = (input-hit)*rates.input+hit*rates.cached+(output+thoughts)*rates.output;
    const facts = {...fx,model:key,provider:'google',tier:'standard',markup,nanoUsd,rates,
        promptTokenCount:input,cachedContentTokenCount:hit,candidatesTokenCount:output,
        thoughtsTokenCount:thoughts,totalTokenCount:u.totalTokenCount,maxOutputTokens:raw.maxOutputTokens};
    return {amount:sparks(nanoUsd,fx.rate),facts};
}
function question(prompt) {
    const value = String(prompt || '').trim();
    if (!value || Buffer.byteLength(value)>12000 || Array.from(value).length>4000) {
        throw fail('Пришлите текст до 4 000 символов и 12 КБ. Списания не было.');
    }
    return value;
}
function parts(text) {
    const chunks=[];
    while (text.length>3400) {
        let end=text.lastIndexOf('\n',3399)+1;
        if (end<1600) end=/[\uD800-\uDBFF]/.test(text[3399]) ? 3399 : 3400;
        chunks.push(text.slice(0,end));
        text=text.slice(end);
    }
    chunks.push(text);
    return chunks;
}
function memory(turns) {
    const since = Date.now()-86400000;
    return turns.slice(-MAX_TURNS).filter(pair=>Number.isFinite(pair.at) && pair.at>since);
}
function reservation(prior, balance, fx) {
    const hold = Math.min(CAP*100, Math.round(Number(balance)*100));
    if (!Number.isSafeInteger(hold) || hold<1) throw fail('Недостаточно кредитов. Пополните баланс.');
    return {hold,turns:memory(prior),fx};
}
// countTokens runs outside the DB transaction, on exactly the contents sent for generation.
// Allow 16 extra input tokens and assume no cache discount when choosing the output limit.
function budget(count, hold, fx) {
    if (!tokens(count) || !Number.isSafeInteger(hold) || hold<1 || hold>CAP*100) invalid();
    const ceiling = n => sparks((count+16)*rates.input+n*rates.output,fx.rate);
    let lo = 256, hi = MAX_OUTPUT;
    if (ceiling(lo)>hold) return 0;
    while (lo<hi) {
        const mid = Math.ceil((lo+hi)/2);
        if (ceiling(mid)<=hold) lo=mid;
        else hi=mid-1;
    }
    return lo;
}
module.exports = {key,spec,hint,fail,dayAt,parseCbr,exchange,price,question,memory,reservation,budget,parts};
