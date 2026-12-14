'use strict';
require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const neon = require('./neon');
const ledger = require('./neon-ledger');
const provider = require('../ai_plugins/neon');
const catalog = require('./catalog');
const gen = require('./generate');
const fx = {day:'2026-12-15',asOf:'2026-12-15',rate:'83.4818'};
const xml = '<ValCurs Date="15.12.2026"><Valute><CharCode>USD</CharCode><Nominal>1</Nominal><Value>83,4818</Value></Valute></ValCurs>';
const chunk = (text,finishReason) => ({candidates:[{content:{parts:[{thought:true,text:'hidden'},{text}]},finishReason}]});
const data = x => 'data: '+JSON.stringify(x)+'\r\n\r\n';
const usage = {promptTokenCount:1000,candidatesTokenCount:400,thinkingTokenCount:100,totalTokenCount:1500};
const stream = data(chunk('Ответ '))+data(chunk('готов','STOP'))+data({credits_consumed:0.84,usageMetadata:usage})+'data: [DONE]\n\n';

test('Neon · дата ЦБ меняется по Москве, курс относится к дате запроса', async t=>{
    assert.equal(neon.dayAt(Date.parse('2026-12-14T21:01:00Z')),fx.day);
    assert.deepEqual(neon.parseCbr(xml,fx.day),fx);
    for (const day of ['2026-12-14','2027-01-01']) assert.throws(()=>neon.parseCbr(xml,day));
    assert.throws(()=>neon.parseCbr(xml.replace('USD','EUR'),fx.day));
    const get=t.mock.method(require('axios'),'get',async url=>{
        assert.match(url,/XML_daily.asp\?date_req=16\/12\/2026$/);
        return {data:xml};
    });
    const rate=()=>neon.exchange('2026-12-16');
    await Promise.all([rate(),rate()]);
    assert.equal((await rate()).asOf,fx.day);
    assert.equal(get.mock.calls.length,1);
    get.mock.mockImplementation(async()=>{throw new Error('offline');});
    await assert.rejects(neon.exchange('2026-12-17'),/ЦБ/);
});
test('Neon · 0,01 Kie → 2 искры, 1 Kie → 126, списание округляется вверх один раз',()=>{
    for (const [n,expected] of [[0.01,2],[1,126],['0.001',1],[0.84,106],[2,251]]) {
        assert.equal(neon.price({credits_consumed:n,usageMetadata:usage},fx).amount,expected);
    }
    for (const n of [0,undefined,null,'',false,NaN,Infinity,-1,'-2','foo']) assert.throws(()=>neon.price({credits_consumed:n},fx));
});
test('Neon · тарификация по полным счётчикам с кэшем и рассуждениями без дублирования',()=>{
    const calc = delta=>neon.price({usageMetadata:{...usage,...delta}},fx);
    assert.equal(calc({}).amount,106);
    assert.equal(calc({cachedContentTokenCount:500}).facts.microKieCredits,726000);
    assert.equal(calc({cachedContentTokenCount:500}).amount,91);
    assert.throws(()=>calc({cachedContentTokenCount:1001}));
    assert.throws(()=>calc({totalTokenCount:1400}));
    assert.throws(()=>calc({promptTokenCount:5000,totalTokenCount:5500}));
});
test('Neon · поток завершается до оплаты, служебные мысли скрыты, ошибки с HTTP 200 отклоняются',()=>{
    assert.equal(provider.parse(stream).text,'Ответ готов');
    assert.equal(provider.parse(stream).credits_consumed,0.84);
    assert.ok(provider.parse({...chunk('код','MAX_TOKENS'),credits_consumed:0.5}).limited);
    for(const body of [stream.split('[DONE]')[0],data(chunk('фрагмент'))+data({code:402})+'data: [DONE]', '{"code":401}',chunk('','STOP'),chunk('текст','SAFETY')]) assert.throws(()=>provider.parse(body));
});
test('Neon · до 5 кр., до 1800 токенов, короткий бюджет, предел текста и целые эмодзи при доставке',()=>{
    assert.equal(neon.budget('Вопрос',[],100,fx).maxOutputTokens,1800);
    assert.ok(neon.budget('и'.repeat(4000),[],20,fx).hold<=500);
    assert.ok(neon.budget('текст',[],1,fx).maxOutputTokens<800);
    assert.throws(()=>neon.budget('текст',[],0.1,fx));
    assert.throws(()=>neon.budget('текст',[{at:Date.now(),question:'первый',answer:'я'.repeat(1500)}],0.7,fx),/историей/);
    assert.throws(()=>neon.question('а'.repeat(4001)));
    assert.throws(()=>neon.question('🟢'.repeat(4000)));
    const long='а'.repeat(3399)+'🚀'.repeat(3700);
    const pieces=neon.parts(long);
    assert.equal(pieces.join(''),long);
    for (const p of pieces) assert.ok(p.length<=3400 && p.isWellFormed());
});
test('Neon · в памяти 3 последних пары, старые и слишком объёмные данные ограничены',()=>{
    const now=Date.now();
    const pair={at:now,question:'Привет',answer:'Мир'};
    assert.deepEqual(neon.memory([{...pair,at:now-86400001},pair]),[pair]);
    assert.equal(neon.memory([pair,pair,pair,pair]).length,3);
    const [kept]=neon.memory([pair,{...pair,answer:'🙂'.repeat(2000)}]);
    assert.ok(Buffer.byteLength(kept.answer)<=3600 && kept.answer.endsWith('…'));
});
test('Neon · запрос к Kie с памятью, лимитом рассуждений и без инструментов',async ()=>{
    const axios={post:async(url,body,options)=>{
        assert.equal(url,'https://api.kie.ai/gemini/v1/models/gemini-4-neon:streamGenerateContent');
        assert.equal(options.headers.Authorization,'Bearer test');
        assert.deepEqual(body.contents.map(p=>p.role),['user','model','user']);
        assert.equal(body.generationConfig.maxOutputTokens,888);
        assert.equal(body.generationConfig.thinkingConfig.includeThoughts,false);
        assert.ok(body.stream && !body.tools);
        return {status:200,data:stream};
    }};
    assert.equal((await provider.request(axios,'https://api.kie.ai','test','Продолжи',{maxOutputTokens:888,turns:[{question:'а',answer:'б'}]})).text,'Ответ готов');
});
test('Neon · каталог и запрет обхода цены фиксированными шаблонами',async t=>{
    t.mock.method(require('./db'),'getUser',async()=>({balance:20}));
    await assert.rejects(gen.prepare({userId:1,modelKey:neon.key,hasText:true}),/недоступна/);
    await catalog.load({getSettings:async()=>({models:{[neon.key]:{enabled:true,cost:0}}})});
    t.after(()=>catalog.load({getSettings:async()=>({})}));
    for (const audience of ['tg','vk']) {
        const model=catalog.getModel(neon.key,{audience});
        assert.equal(catalog.priceLabel(model),'до 5 кр');
        await assert.rejects(gen.prepare({userId:1,modelKey:model.key,hasText:true,audience,charge:0}),/только в чате/);
        await assert.rejects(gen.prepare({userId:1,modelKey:model.key,hasText:true,audience,hasImage:true}),/без фото/);
    }
});

const guard = require('./test-db-guard');
test('Neon · локальная PostgreSQL, два запуска, сброс, повтор, возврат, история и целые кредиты', {skip:guard.liveSkip()},async t=>{
    guard.adoptTestUrl(process.env.GEN_CHARGE_DATABASE_URL);
    const db = require('./db');
    const {randomUUID} = require('node:crypto');
    const {Pool}=require('pg');
    const schema='neon_'+randomUUID().replaceAll('-','');
    const pool=new Pool({connectionString:process.env.GEN_CHARGE_DATABASE_URL,ssl:false,options:'-c search_path='+schema});
    await guard.assertConnectedTestDatabase(pool);
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{await pool.query('DROP SCHEMA '+schema+' CASCADE'); await pool.end();});
    t.mock.method(db.pool,'query',pool.query.bind(pool));
    t.mock.method(db.pool,'connect',pool.connect.bind(pool));
    await db.initDB();
    await db.initDB();
    t.mock.method(neon,'exchange',async()=>fx);
    process.env.KIE_API_KEY='local-test';
    const calls=[];
    const post=t.mock.method(require('axios'),'post',async (url,body)=>{
        assert.ok(url.endsWith('gemini-4-neon:streamGenerateContent'));
        calls.push(body.contents);
        return {status:200,data:stream};
    });
    const uid='1501',room='app:0';
    const request=(requestId,opts={})=>gen.generateForWeb({userId:uid,modelKey:neon.key,room,requestId,prompt:'Вопрос',...opts});
    await db.ensureUser(uid);
    await db.updateBalance(uid,10,'Тест');
    const first=await request('one');
    assert.equal(first.text,'Ответ готов');
    assert.equal(first.cost,1.06);
    assert.equal(first.balance,8.94);
    assert.equal((await db.getUser(uid)).spent,1.06);
    await assert.rejects(request('one'),/уже принят/);
    assert.equal(calls.length,1);
    await request('two',{prompt:'Продолжи'});
    assert.deepEqual(calls[1].map(c=>c.parts[0].text),['Вопрос','Ответ готов','Продолжи']);
    assert.equal(await db.getUserBalance(uid),7.88);
    assert.equal((await db.adminClient(uid)).user.spent,2.12);
    assert.equal((await db.getStats('tg')).balance_total,7.88);
    assert.equal((await db.getAnalytics('tg','','7')).models[0].credits,2.12);
    await ledger.reset(pool,uid,room);
    await request('three');
    assert.equal(calls[2].length,1);
    await request('four',{room:'tg:1501:0'});
    assert.equal(calls[3].length,1);
    assert.equal((await db.creditPayment({userId:uid,paymentId:'payment-test',credits:2})).balance,7.76);
    const booked=await db.beginGenCharge({id:randomUUID(),userId:uid,amount:2,reason:'Генерация · Тест'});
    assert.equal(booked.balance,5.76);
    assert.equal((await db.listHistory(uid))[0].balance,5.76);
    await db.ensureUser('-1501');
    assert.equal((await require('./bridge').moveCredits(db,{fromId:uid,toId:-1501,amount:1})).balance,4.76);
    await request('one',{userId:'-1501',audience:'vk'});
    assert.equal(calls[4].length,1);
    assert.ok(await db.getUserBalance(-1501)>=0);
    post.mock.mockImplementation(async()=>({status:200,data:'{"code":402}'}));
    const count=(await db.listHistory(uid)).length;
    await assert.rejects(request('fail'),/не получен/);
    assert.equal(await db.getUserBalance(uid),4.76);
    assert.equal((await db.listHistory(uid)).length,count);
    post.mock.mockImplementation(async()=>({status:200,data:{...chunk('Да','STOP'),credits_consumed:0.01}}));
    const small=await request('small');
    assert.equal(small.cost,0.02);
    assert.equal(small.balance,4.74);
    assert.equal((await db.listHistory(uid))[0].delta,-0.02);
    const {id}= (await pool.query('SELECT id FROM neon_charge WHERE paid=2')).rows[0];
    await ledger.settle(pool,id,null);
    assert.equal(await db.getUserBalance(uid),4.74);
    // Reset while provider work is pending. The original context must stay deleted.
    post.mock.mockImplementation(async()=>{
        assert.ok(await db.getUserBalance(uid)<4.74);
        await ledger.reset(pool,uid,room);
        return {status:200,data:stream};
    });
    await request('reset');
    assert.equal((await pool.query('SELECT * FROM neon_memory WHERE user_id=$1 AND room=$2',[uid,room])).rowCount,0);
    assert.equal(await db.getUserBalance(uid),3.68);
    await pool.query("INSERT INTO neon_charge(id,user_id,held,facts,created_at) VALUES ('abandoned',$1,20,'{}',now()-interval '6 minutes')",[uid]);
    await assert.rejects(request('blocked'),/уже принят/);
    await ledger.sweep(pool);
    await ledger.sweep(pool);
    assert.equal(await db.getUserBalance(uid),3.88);
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM neon_charge WHERE paid IS NULL')).rows[0].n,'0');
});

test('ВК · выбор, целый ответ в нескольких сообщениях, сброс только своего диалога',async t=>{
    const vk=require('./vk'),db=require('./db');
    const messages=[];
    t.mock.method(require('axios'),'post',async(url,params)=>{
        assert.ok(url.endsWith('/messages.send'));
        messages.push(Object.fromEntries(new URLSearchParams(params)));
        return {data:{response:messages.length}};
    });
    await catalog.load({getSettings:async()=>({models:{[neon.key]:{enabled:true}}})});
    t.after(()=>catalog.load({getSettings:async()=>({})}));
    t.mock.method(db,'getVkMode',async()=>'');
    t.mock.method(db,'setCurrentModel',async()=>true);
    t.mock.method(db,'getCurrentModel',async()=>neon.key);
    t.mock.method(gen,'prepare',async()=>({model:neon.spec}));
    const run=t.mock.method(gen,'run',async opts=>({type:'text',model:neon.key,text:'Ф'.repeat(7777),cost:0.03,balance:2.97}));
    const reset=t.mock.method(ledger,'reset',async()=>{});
    const reply=(text,payload={})=>vk.reply('test',45,-45,text,payload,'123',[],null,{cmid:91});
    await reply('',{m:neon.key});
    assert.match(messages.at(-1).message,/4 000 символов/);
    await reply('Сделай разбор');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(run.mock.calls.length,1);
    assert.equal(run.mock.calls[0].arguments[0].room,'vk:123:45');
    assert.equal(run.mock.calls[0].arguments[0].requestId,'c91');
    const answer=messages.slice(-3).map(m=>m.message).join('');
    assert.equal(answer.split('\n\n')[0],'Ф'.repeat(7777));
    assert.equal(answer.match(/Списано/g).length,1);
    await reply('Новый диалог',{a:'neon_reset'});
    assert.deepEqual(reset.mock.calls[0].arguments.slice(1),[-45,'vk:123:45']);
    assert.equal(run.mock.calls.length,1);
});
