'use strict';

const neon = require('../core/neon');
function unavailable() { throw neon.fail('Ответ не получен целиком. Кредиты не списаны. Попробуйте ещё раз.'); }
function parse(body) {
    const candidate = body?.candidates?.[0];
    if (body?.error || body?.candidates?.length!==1 || !['STOP','MAX_TOKENS'].includes(candidate?.finishReason)) unavailable();
    const content = candidate.content;
    if (content?.role!=='model' || !Array.isArray(content.parts)) unavailable();
    const text = content.parts.filter(p=>!p.thought && typeof p.text==='string').map(p=>p.text).join('').trim();
    if (!text) unavailable();
    // Preserve signed model parts for the next Google request. Only visible text reaches the chat.
    return {type:'text',text,limited:candidate.finishReason==='MAX_TOKENS',
        modelContent:content,usageMetadata:body.usageMetadata};
}
async function request(client, prompt, plan) {
    if (!plan) unavailable();
    const turns = plan.turns.slice();
    const user = text => ({role:'user',parts:[{text}]});
    const httpOptions = timeout => ({timeout,retryOptions:{attempts:1}});
    try {
        for (;;) {
            const contents = turns.flatMap(turn=>[user(turn.question),turn.modelContent]);
            contents.push(user(prompt));
            const model = neon.key;
            const count = await client.models.countTokens({model,contents,config:{httpOptions:httpOptions(8000)}});
            const maxOutputTokens = neon.budget(count.totalTokens,plan.hold,plan.fx);
            if (maxOutputTokens) {
                const response = await client.models.generateContent({model,contents,config:{
                    maxOutputTokens,thinkingConfig:{thinkingLevel:'LOW',includeThoughts:false},
                    httpOptions:httpOptions(95000)
                }});
                return {...parse(response),maxOutputTokens,turns};
            }
            if (!turns.length) throw neon.fail('Сократите запрос или пополните баланс. Не хватает на вопрос и короткий ответ. Списания не было.');
            if (turns.length===1) throw neon.fail('Недостаточно кредитов на вопрос с историей. Пополните баланс или нажмите «Новый диалог». Списания не было.');
            turns.shift();
        }
    } catch (error) {
        if (error.code==='user') throw error;
        unavailable();
    }
}
module.exports={parse,request};
