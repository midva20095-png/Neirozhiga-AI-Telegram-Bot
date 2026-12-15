'use strict';

const neon = require('../core/neon');
function unavailable() { throw neon.fail('Ответ не получен целиком. Кредиты не списаны. Попробуйте ещё раз.'); }
function parse(body) {
    let text = '', last, finish;
    function accept(item) {
        if (!item || item.error || (item.code != null && Number(item.code)!==200)) unavailable();
        if (item.candidates?.length>1) unavailable();
        const candidate = item.candidates?.[0];
        if (candidate?.finishReason) {
            if (!['STOP','MAX_TOKENS'].includes(candidate.finishReason)) unavailable();
            finish = candidate.finishReason;
        }
        for (const part of candidate?.content?.parts || []) {
            if (!part.thought && typeof part.text === 'string') text += part.text;
        }
        last = item;
    }
    if (typeof body !== 'string') accept(body);
    else if (body.trimStart().startsWith('{')) accept(JSON.parse(body));
    else {
        let done = false;
        for (const line of body.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (done) unavailable();
            if (data === '[DONE]') done = true;
            else accept(JSON.parse(data));
        }
        if (!done) unavailable();
    }
    if (!text.trim()) unavailable();
    return {type:'text',text:text.trim(),limited:finish==='MAX_TOKENS',
        usageMetadata:last.usageMetadata,credits_consumed:last.credits_consumed};
}
async function request(axios, api, token, prompt, plan) {
    if (!Number.isSafeInteger(plan?.maxOutputTokens) || plan.maxOutputTokens<1 ||
        plan.maxOutputTokens>neon.MAX_OUTPUT || !Array.isArray(plan.turns)) unavailable();
    const part = (role,text) => ({role,parts:[{text}]});
    const contents = plan.turns.flatMap(turn=>[part('user',turn.question),part('model',turn.answer)]);
    contents.push(part('user',prompt));
    try {
        const response = await axios.post(api+'/gemini/v1/models/gemini-4-neon:streamGenerateContent',{
            stream:true,contents,generationConfig:{
                maxOutputTokens:plan.maxOutputTokens,thinkingConfig:{thinkingLevel:'low',includeThoughts:false}
            }
        },{headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
            timeout:90000,signal:AbortSignal.timeout(95000),responseType:'text',maxRedirects:0,maxContentLength:2097152});
        if (response.status!==200) unavailable();
        return parse(response.data);
    } catch (_) { unavailable(); }
}
module.exports={parse,request};
