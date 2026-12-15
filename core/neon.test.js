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
const chunk = (text,finishReason) => ({candidates:[{content:{role:'model',parts:[{text,thoughtSignature:'c2ln'}]},finishReason}]});
const usage = {promptTokenCount:1000,candidatesTokenCount:400,thoughtsTokenCount:100,totalTokenCount:1500};
const response = {...chunk('Ответ готов','STOP'),usageMetadata:{promptTokenCount:105,candidatesTokenCount:201,thoughtsTokenCount:60,totalTokenCount:366}};
const tiny = {...chunk('Да','STOP'),usageMetadata:{promptTokenCount:5,candidatesTokenCount:3,totalTokenCount:8}};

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
test('Neon · тариф Google Standard, ×3 и округление всей суммы вверх до искры',()=>{
    const calc = (promptTokenCount,candidatesTokenCount,thoughtsTokenCount=0,cachedContentTokenCount=0) =>
        neon.price({usageMetadata:{promptTokenCount,candidatesTokenCount,thoughtsTokenCount,cachedContentTokenCount,
            totalTokenCount:promptTokenCount+candidatesTokenCount+thoughtsTokenCount}},fx);
    for (const [n,m,expected] of [[1,1,1],[5,3,2],[100,100,46],[1000,500,263],[1000,1000,451]]) {
        assert.equal(calc(n,m).amount,expected);
    }
    assert.equal(calc(1000,400,100).amount,263);
    assert.equal(calc(1000,400,100,500).facts.nanoUsd,9075000);
    assert.equal(calc(1000,400,100,500).amount,228);
    assert.equal(calc(1000,400,100,1000).amount,192);
    assert.equal(neon.price({usageMetadata:usage},{...fx,rate:'100'}).amount,315);
    assert.equal(neon.price({usageMetadata:{promptTokenCount:5000,candidatesTokenCount:1,totalTokenCount:5001}},fx).amount,377);
});
test('Neon · неполные и противоречивые данные Google не допускают списаний',()=>{
    for (const delta of [{promptTokenCount:0},{cachedContentTokenCount:1001},{totalTokenCount:1400},
            {candidatesTokenCount:null},{thoughtsTokenCount:-1},{thoughtsTokenCount:undefined},
            {promptTokenCount:'1000'},{toolUsePromptTokenCount:3},{totalTokenCount:NaN}]) {
        assert.throws(()=>neon.price({usageMetadata:{...usage,...delta}},fx));
    }
    assert.throws(()=>neon.price({},fx));
    assert.throws(()=>neon.price({usageMetadata:usage},{rate:0}));
});
test('Neon · служебные данные скрыты, заблокированные и пустые ответы отклоняются',()=>{
    const body=chunk('Ответ готов','STOP');
    body.candidates[0].content.parts.unshift({thought:true,text:'hidden'});
    assert.equal(provider.parse(body).text,'Ответ готов');
    assert.deepEqual(provider.parse(body).modelContent,body.candidates[0].content);
    assert.ok(provider.parse(chunk('код','MAX_TOKENS')).limited);
    for(const value of [{error:{code:401}},chunk('','STOP'),chunk('текст','SAFETY'),chunk('фрагмент')]) assert.throws(()=>provider.parse(value));
});
test('Neon · до 5 кр., до 1800 токенов, короткий бюджет, предел текста и целые эмодзи при доставке',()=>{
    assert.equal(neon.reservation([],100,fx).hold,500);
    assert.equal(neon.reservation([],1.11,fx).hold,111);
    assert.throws(()=>neon.reservation([],0,fx));
    assert.equal(neon.budget(1000,500,fx),1127);
    assert.equal(neon.budget(5,500,{...fx,rate:10}),1800);
    assert.equal(neon.budget(8000,500,fx),0);
    assert.equal(neon.budget(5,10,fx),0);
    for (const rate of ['83.4818','99.991','110','55.5555']) {
        for(let hold=1;hold<=500;hold+=3) for(const count of [1,200,4000,7000]){
            const limit=neon.budget(count,hold,{rate});
            if (!limit) continue;
            assert.ok(limit>=256 && limit<=1800);
            const usageMetadata={promptTokenCount:count,candidatesTokenCount:limit-100,thoughtsTokenCount:100,totalTokenCount:count+limit};
            assert.ok(neon.price({usageMetadata},{rate}).amount<=hold);
        }
    }
    assert.throws(()=>neon.question('а'.repeat(4001)));
    assert.throws(()=>neon.question('🟢'.repeat(4000)));
    const long='а'.repeat(3399)+'🚀'.repeat(3700);
    const pieces=neon.parts(long);
    assert.equal(pieces.join(''),long);
    for (const p of pieces) assert.ok(p.length<=3400 && p.isWellFormed());
});
test('Neon · сохраняются до 3 целых пар за 24 часа, без обрезки подписанных ответов',()=>{
    const now=Date.now();
    const pair={at:now,question:'Привет',modelContent:chunk('🙂'.repeat(2000),'STOP').candidates[0].content};
    assert.deepEqual(neon.memory([{...pair,at:now-86400001},pair]),[pair]);
    assert.deepEqual(neon.memory([{...pair,question:'раньше'},pair,pair,pair]),[pair,pair,pair]);
});
function mockGoogle(t, generate, count=()=>12) {
    process.env.GEMINI_API_KEY='local-test';
    t.after(()=>{delete process.env.GEMINI_API_KEY;});
    const calls=[];
    t.mock.method(globalThis,'fetch',async(url,init)=>{
        const body=JSON.parse(init.body);
        calls.push({url,body,key:new Headers(init.headers).get('x-goog-api-key')});
        if (url.endsWith(':countTokens')) return json({totalTokens:count(body.contents)});
        return generate(body.contents);
    });
    return calls;
}
const json = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const plugin=require('../ai_plugins/google_gemini_plugin');
const ask=plan=>plugin.processRequest({prompt:'Продолжи',modelKey:neon.key,plan});
test('Neon · SDK Google, история с подписью, одинаковый подсчёт и генерация, без инструментов',async t=>{
    const pair={question:'Вопрос',modelContent:chunk('Ответ','STOP').candidates[0].content};
    const calls=mockGoogle(t,()=>json(chunk('Да','STOP')),contents=>contents.length>3?9000:1000);
    const answer=await ask({turns:[{...pair,question:'старый'},pair],hold:500,fx});
    assert.equal(answer.text,'Да');
    assert.deepEqual(answer.turns,[pair]);
    const api='https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:';
    assert.deepEqual(calls.map(c=>c.url),[api+'countTokens',api+'countTokens',api+'generateContent']);
    assert.ok(calls.every(c=>c.key==='local-test'));
    const body=calls.at(-1).body;
    assert.deepEqual(body.contents,calls[1].body.contents);
    assert.deepEqual(body.contents.map(c=>c.role),['user','model','user']);
    assert.deepEqual(body.contents[1],pair.modelContent);
    assert.deepEqual(body.generationConfig,{maxOutputTokens:1127,thinkingConfig:{thinkingLevel:'LOW',includeThoughts:false}});
    assert.equal(body.tools,undefined);
});
test('Neon · при нехватке средств и сбое подсчёта нет генерации, при 503 нет автоповтора',async t=>{
    const calls=mockGoogle(t,()=>json({error:{code:503,message:'unavailable'}},503),contents=>contents.length>1?9000:contents[0].parts[0].text==='сломано'?undefined:12);
    const plan={turns:[],hold:500,fx};
    await assert.rejects(ask({...plan,hold:2}),/Сократите/);
    await assert.rejects(ask({...plan,turns:[{question:'Вопрос',modelContent:chunk('Ответ','STOP').candidates[0].content}]}),/историей/);
    await assert.rejects(plugin.processRequest({modelKey:neon.key,prompt:'сломано',plan}),/подтвердить/);
    assert.ok(calls.every(c=>c.url.endsWith(':countTokens')));
    await assert.rejects(ask(plan),/не получен/);
    assert.equal(calls.filter(c=>c.url.endsWith(':generateContent')).length,1);
});
test('Neon · каталог и запрет обхода цены фиксированными шаблонами',async t=>{
    t.mock.method(require('./db'),'getUser',async()=>({balance:20}));
    await assert.rejects(gen.prepare({userId:1,modelKey:neon.key,hasText:true}),/недоступна/);
    await catalog.load({getSettings:async()=>({models:{[neon.key]:{enabled:true,cost:0}}})});
    t.after(()=>catalog.load({getSettings:async()=>({})}));
    for (const audience of ['tg','vk']) {
        const model=catalog.getModel(neon.key,{audience});
        assert.equal(model.provider,'google');
        assert.equal(catalog.priceLabel(model),'до 5 кр');
        await assert.rejects(gen.prepare({userId:1,modelKey:model.key,hasText:true,audience,charge:0}),/только в чате/);
        await assert.rejects(gen.prepare({userId:1,modelKey:model.key,hasText:true,audience,hasImage:true}),/без фото/);
    }
});

const guard = require('./test-db-guard');
async function setupDatabase(t) {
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
    return {db,pool};
}

test('Neon · локальная PostgreSQL, два запуска, сброс, повтор, возврат, история и целые кредиты', {skip:guard.liveSkip()},async t=>{
    const {db,pool}=await setupDatabase(t);
    const {randomUUID}=require('node:crypto');
    const calls=[];
    let generate=()=>json(response);
    mockGoogle(t,contents=>{calls.push(contents);return generate();});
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
    generate=()=>json(tiny);
    await request('one',{userId:'-1501',audience:'vk'});
    assert.equal(calls[4].length,1);
    assert.equal(await db.getUserBalance(-1501),0.98);
    generate=()=>json({error:{code:403}});
    const count=(await db.listHistory(uid)).length;
    await assert.rejects(request('fail'),/не получен/);
    assert.equal(await db.getUserBalance(uid),4.76);
    assert.equal((await db.listHistory(uid)).length,count);
    generate=()=>json(chunk('Без данных о расходе','STOP'));
    await assert.rejects(request('incomplete'),/подтвердить/);
    assert.equal(await db.getUserBalance(uid),4.76);
    assert.equal((await db.listHistory(uid)).length,count);
    generate=()=>json(tiny);
    const small=await request('small');
    assert.equal(small.cost,0.02);
    assert.equal(small.balance,4.74);
    assert.equal((await db.listHistory(uid))[0].delta,-0.02);
    const {id}= (await pool.query('SELECT id FROM neon_charge WHERE user_id=1501 AND paid=2')).rows[0];
    await ledger.settle(pool,id,null);
    assert.equal(await db.getUserBalance(uid),4.74);
    // Reset while provider work is pending. The original context must stay deleted.
    generate=async()=>{
        assert.ok(await db.getUserBalance(uid)<4.74);
        await ledger.reset(pool,uid,room);
        return json(response);
    };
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

test('Neon · HTTP кабинетов, две учётные записи, изоляция, подписанная история и сброс', {skip:guard.liveSkip()},async t=>{
    const {db,pool}=await setupDatabase(t);
    const auth=require('./auth');
    const {startWebApp}=require('../ui_modules/webapp_server');
    const http=globalThis.fetch;
    const calls=[];
    mockGoogle(t,contents=>{calls.push(contents);return json(response);});
    const server=await new Promise(resolve=>{
        const s=startWebApp({listen:false}).listen(0,'127.0.0.1',()=>resolve(s));
    });
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const api='http://127.0.0.1:'+server.address().port+'/api/';
    async function post(uid,path,body={}) {
        const r=await http(api+path,{method:'POST',headers:{'x-user-token':auth.signUserId(uid),
            'content-type':'application/json'},body:JSON.stringify(body)});
        return {status:r.status,data:await r.json()};
    }
    const send=(uid,i)=>post(uid,'generate',{model:neon.key,requestId:'neon-integration-'+i,
        prompt:'Вопрос '+uid+' '+i,charge:0,room:'untrusted',maxOutputTokens:99999});
    for (const uid of ['6101','-6101']) {
        await db.ensureUser(uid);
        await db.updateBalance(uid,10,'Тест');
        const first=await send(uid,1);
        assert.equal(first.status,200);
        assert.equal(first.data.cost,1.06);
        assert.equal(first.data.balance,8.94);
        assert.ok(!JSON.stringify(first.data).includes('c2ln'));
        assert.equal((await send(uid,1)).status,400);
        assert.equal(calls.at(-1).length,1);
    }
    assert.equal((await send('6101',2)).status,200);
    assert.equal(calls[2][0].parts[0].text,'Вопрос 6101 1');
    assert.deepEqual(calls[2][1],response.candidates[0].content);
    assert.equal((await post('6101','neon/reset')).status,200);
    assert.equal((await send('-6101',2)).status,200);
    assert.equal(calls[3][0].parts[0].text,'Вопрос -6101 1');
    assert.equal((await send('6101',3)).status,200);
    assert.equal(calls[4].length,1);
    assert.equal((await send('-6101',3)).status,200);
    assert.equal(calls[5].length,5);
    for(const uid of ['6101','-6101']) {
        assert.equal(await db.getUserBalance(uid),6.82);
        const bad=await post(uid,'generate',{model:neon.key,prompt:'А'.repeat(4001)});
        assert.equal(bad.status,400);
        assert.match(bad.data.error,/4 000/);
        const photo=await post(uid,'generate',{model:neon.key,prompt:'Фото',photos:['one','two']});
        assert.equal(photo.status,400);
        assert.match(photo.data.error,/без фото/);
        assert.equal(await db.getUserBalance(uid),6.82);
    }
    assert.equal(calls.length,6);
    const charges=(await pool.query('SELECT paid,facts FROM neon_charge')).rows;
    assert.equal(charges.length,6);
    assert.ok(charges.every(c=>c.paid===106 && c.facts.provider==='google' &&
        c.facts.maxOutputTokens<=1800 && !JSON.stringify(c.facts).includes('Вопрос')));
});
