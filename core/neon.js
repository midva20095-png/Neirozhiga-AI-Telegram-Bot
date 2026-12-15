'use strict';

const key = 'gemini-4-neon';
const MAX_TURNS = 3;
const MAX_OUTPUT = 1800;
const CAP = 5;
const hint = 'До 4 000 символов на вопрос и до 1 800 токенов на ответ вместе с рассуждениями. ' +
    'В памяти до 3 пар сообщений за 24 часа. Длинную историю сокращаем. ' +
    'На время запроса резервируем до 5 кр. Платите за вопрос, контекст и ответ с рассуждениями. ' +
    'Округляем вверх до искры (0,01 кр.). Остаток резерва возвращаем. «Новый диалог» сбрасывает память.';
const spec = {
    key, provider:'kie', kind:'text', name:'Gemini 4 Neon', short:'Gemini 4 Neon',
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

// Exact decimals, no intermediate ruble rounding. 1 Kie credit = $0.005.
// https://kie.ai/gemini-4-neon • https://docs.kie.ai/market/gemini/gemini-4-neon
function decimal(value) {
    if (!['string','number'].includes(typeof value)) invalid();
    const match = /^(\d{1,7})(?:\.(\d{1,12}))?$/.exec(String(value));
    if (!match) invalid();
    const scale = 10n ** BigInt((match[2] || '').length);
    return [BigInt(match[1])*scale+BigInt(match[2] || '0'), scale];
}
function sparks([credits, unit], rate) {
    const [fx, scale] = decimal(rate);
    if (credits <= 0n || fx <= 0n) invalid();
    const divisor = unit*scale*200n;
    const total = Number((credits*fx*3n*100n + divisor-1n)/divisor);
    if (!Number.isSafeInteger(total)) invalid();
    return total;
}
function tokens(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1048576) invalid();
    return n;
}
function price(raw, fx) {
    const u = raw.usageMetadata || {};
    const reported = raw.credits_consumed == null ? null : decimal(raw.credits_consumed);
    const facts = {...fx,model:key,provider:spec.provider,markup:3,usdPerKie:'0.005'};
    for (const k of ['promptTokenCount','cachedContentTokenCount','candidatesTokenCount','thinkingTokenCount','thoughtsTokenCount','totalTokenCount']) {
        if (Number.isSafeInteger(u[k])) facts[k] = u[k];
    }
    // The final debit already includes cache discounts and reasoning. Never add them twice.
    if (reported && reported[0] > 0n) {
        facts.kieCredits = String(raw.credits_consumed);
        return {amount:sparks(reported,fx.rate),facts};
    }
    const input = tokens(u.promptTokenCount);
    const hit = tokens(u.cachedContentTokenCount ?? 0);
    const output = tokens(u.candidatesTokenCount);
    const thinking = tokens(u.thinkingTokenCount ?? u.thoughtsTokenCount ?? 0);
    if (!input || !output || hit>input || tokens(u.totalTokenCount)!==input+output+thinking ||
        tokens(u.toolUsePromptTokenCount ?? 0)!==0 ||
        (u.thinkingTokenCount!=null && u.thoughtsTokenCount!=null && u.thoughtsTokenCount!==thinking) ||
        (input>=4096 && u.cachedContentTokenCount == null)) invalid();
    const micro = (input-hit)*240+hit*12+(output+thinking)*1200;
    facts.microKieCredits = micro;
    return {amount:sparks([BigInt(micro),1000000n],fx.rate),facts};
}
function question(prompt) {
    const value = String(prompt || '').trim();
    if (!value || Buffer.byteLength(value)>12000 || Array.from(value).length>4000) {
        throw fail('Пришлите текст до 4 000 символов и 12 КБ. Списания не было.');
    }
    return value;
}
function excerpt(text,limit) {
    if (Buffer.byteLength(text)<=limit) return text;
    let used=3, out='';
    for (const char of text) {
        used+=Buffer.byteLength(char);
        if (used>limit) break;
        out+=char;
    }
    return out+'…';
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
    let bytes = 0;
    const kept = [];
    for (const pair of turns.slice(-MAX_TURNS).reverse()) {
        if (!Number.isFinite(pair.at) || pair.at <= Date.now()-86400000) break;
        bytes += Buffer.byteLength(pair.question)+Buffer.byteLength(pair.answer);
        if (bytes>6000) {
            // Retain the topic of an oversized latest pair without splitting a Unicode character.
            if (!kept.length) kept.unshift({question:excerpt(pair.question,2400),answer:excerpt(pair.answer,3600),at:pair.at});
            break;
        }
        kept.unshift(pair);
    }
    return kept;
}
function budget(prompt, prior, balance, fx) {
    const limit = Math.min(CAP*100, Math.round(Number(balance)*100));
    if (!Number.isSafeInteger(limit) || limit<1) throw fail('Недостаточно кредитов. Пополните баланс.');
    const turns = memory(prior);
    // Conservative UTF-8 estimate, framing allowance and 0.01 Kie credit rounding margin.
    // The actual debit is always bounded by the reservation, even if the estimate is exceeded.
    for (;;) {
        const bytes = turns.reduce((n,p)=>n+Buffer.byteLength(p.question)+Buffer.byteLength(p.answer),Buffer.byteLength(prompt));
        const ceiling = n => sparks([BigInt((bytes+128)*240+n*1200+10000),1000000n],fx.rate);
        if (ceiling(256)<=limit) {
            let lo = 256, hi = MAX_OUTPUT;
            while (lo<hi) {
                const mid = Math.ceil((lo+hi)/2);
                if (ceiling(mid)<=limit) lo=mid;
                else hi=mid-1;
            }
            return {turns,maxOutputTokens:lo,hold:ceiling(lo)};
        }
        if (limit===CAP*100 && turns.length<=1) throw fail(turns.length
            ? 'Вопрос вместе с историей превышает лимит 5 кр. Сократите текст или нажмите «Новый диалог». Списания не было.'
            : 'Вопрос превышает лимит 5 кр. Сократите текст. Списания не было.');
        if (!turns.length) throw fail('Сократите запрос или пополните баланс. Не хватает на вопрос и короткий ответ. Списания не было.');
        if (turns.length===1) throw fail('Недостаточно кредитов на вопрос с историей. Пополните баланс или нажмите «Новый диалог». Списания не было.');
        turns.shift();
    }
}
module.exports = {key,spec,MAX_OUTPUT,hint,fail,dayAt,parseCbr,exchange,price,question,memory,budget,parts};
