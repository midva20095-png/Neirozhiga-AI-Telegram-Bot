'use strict';
require('../core/test-secrets');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const catalog = require('../core/catalog');
const input = require('../core/bratukha_input');
const banana = require('../core/nano-banana-3');
const plugin = require('./bratukha_plugin');
const gen = require('../core/generate');
const db = require('../core/db');

const spec = catalog.getModel('nano-banana-3');
const prompt = 'Замени надпись на «Лето»';
const prices = [
    ['cheap_1k','cheap','1K',4,12], ['cheap_2k','cheap','2K',4,12], ['cheap_4k','cheap','4K',4,12],
    ['normal_1k','normal','1K',4,12], ['normal_2k','normal','2K',5,15],
    ['normal_4k','normal','4K',8,24], ['normal_8k','normal','8K',20,60]
];

test('семь цен ×3, старые модели и режимы не меняются', () => {
    assert.equal(spec.site,true);
    const vkSpec = catalog.getModel(spec.key,{audience:'vk'});
    assert.equal(vkSpec.provider,'bratukha');
    assert.deepEqual(vkSpec.qualities,spec.qualities);
    assert.equal(spec.provider,'bratukha');
    assert.equal(catalog.priceLabel(spec),'от 12 кр');
    assert.equal(catalog.quote(spec,{}),12);
    assert.equal(plugin.BRATUKHA_MODELS.find(m=>m.slug===spec.key).price,4);
    assert.deepEqual(spec.qualities.map(q=>q.id), prices.map(p=>p[0]));
    for (const [quality,mode,size,rubles,credits] of prices) {
        assert.equal(catalog.quote(spec,{quality}),credits);
        assert.equal(catalog.quote(vkSpec,{quality}),credits);
        assert.equal(credits,3*rubles);
        assert.deepEqual(input.siteModes(spec,quality),[null]);
        for (const aspect of spec.aspects) {
            const req = input.buildSiteInput(spec,{prompt,quality,aspect});
            assert.deepEqual(req,{tool:spec.key,max_price:rubles,input:{
                mode, prompt, image_size:size, aspect_ratio:aspect, ...(mode==='normal'?{background:'auto'}:{})
            }});
        }
    }
    const old = catalog.getModel('nano-banana');
    assert.equal(catalog.quote(old,{quality:'cheap'}),3);
    assert.equal(catalog.quote(old,{}),6);
    assert.equal(catalog.getModel('nanobanana').provider,'google');
    assert.equal(catalog.getModel('kie-banana-21',{includeDisabled:true}).provider,'kie');
    assert.equal(input.buildSiteInput(old,{prompt,aspect:'16:9'}).input.image_size,'16:9');
});

test('фото, прозрачность, размер и границы запроса проверяются до платного вызова',async t=>{
    const imageUrls = Array.from({length:14},(_,i)=>'https://cdn.example.com/'+i+'.webp?sig=abc');
    const item = input.buildSiteInput(spec,{prompt, quality:'normal_4k',tune:{background:'transparent'},imageUrls});
    assert.deepEqual(item.input.image_urls,imageUrls);
    assert.equal(item.input.background,'transparent');
    assert.equal(item.input.aspect_ratio,'auto');
    assert.equal(item.max_price,8);
    assert.equal(banana.build({prompt:'😀'.repeat(20000)}).input.prompt.length,40000);
    assert.throws(()=>banana.build({prompt,imageUrls:[...imageUrls,imageUrls[0]]}),{code:'user'});
    assert.throws(()=>banana.build({prompt,imageUrls:['https://cdn.example.com/input.gif']}),{code:'user'});
    const debit=t.mock.method(db,'beginGenCharge',async()=>{ throw new Error('unexpected debit'); });
    for (const args of [{prompt:'  Я '},{prompt:'a'.repeat(20001)},{quality:'cheap_8k'},
        {quality:'normal_8k',tune:{background:'transparent'}},{quality:'cheap_2k',tune:{background:'opaque'}},
        {aspectRatio:'99:1'},{fileBuffers:Array(15).fill(Buffer.from('a'))},{tune:{mode:'normal'}}]) {
        await assert.rejects(gen.run({userId:13,prompt,model:spec,plugin,...args}),{code:'user'});
    }
    assert.equal(debit.mock.callCount(),0);
});

function mockProvider(t, outcome) {
    t.mock.method(console,'log',()=>{});
    t.mock.method(console,'error',()=>{});
    const secret=process.env.BRATUKHA_API_KEY;
    process.env.BRATUKHA_API_KEY='test-only';
    t.after(()=>{if (secret == null) delete process.env.BRATUKHA_API_KEY; else process.env.BRATUKHA_API_KEY=secret;});
    const ops=[],uploads=[],polls=[];
    const image=Buffer.alloc(60);
    image.set([137,80,78,71,13,10,26,10]);
    t.mock.method(axios,'post',async (url,body,options)=>{
        if (url.endsWith('/uploads')) {
            uploads.push(body);
            return {data:{url:'https://cdn.example.com/in-'+uploads.length+'.png'}};
        }
        assert.ok(url.endsWith('/operations'));
        ops.push({body,options});
        if (outcome==='lost') throw new Error('lost response');
        return {data:{id:'op-1',status:'queued'}};
    });
    t.mock.method(axios,'get',async url=>{
        if (url==='https://cdn.example.com/final.png') return {data:image,headers:{'content-type':'image/png'}};
        assert.ok(url.endsWith('/operations/op-1'));
        polls.push(url);
        if (outcome==='failed') return {data:{status:'failed',error_message:'Отказ'}};
        if (polls.length===1) return {data:{status:'processing'}};
        return {data:{status:'completed',result:{type:'image',urls:['https://cdn.example.com/final.png']}}};
    });
    return {ops,uploads,polls,image};
}

test('реальный плагин с тестовым транспортом загружает 14 фото, создаёт один заказ и опрашивает его',async t=>{
    const {ops,uploads,polls,image}=mockProvider(t);
    const stages=[];
    const result=await plugin.processRequest({spec,prompt,quality:'normal_4k',aspectRatio:'21:9',
        onStage: stage => stages.push(stage),
        tune:{background:'transparent'},fileBuffers:Array(14).fill(image),pauseMs:0});
    assert.deepEqual(stages,['upload','queued','generating','download']);
    assert.equal(uploads.length,14);
    assert.equal(ops.length,1);
    assert.equal(polls.length,2);
    const {body,options}=ops[0];
    assert.equal(options.maxRedirects,0);
    assert.match(options.headers['Idempotency-Key'],/^[0-9a-f-]{36}$/);
    assert.deepEqual(body,{tool:'nano-banana-3',max_price:8,input:{mode:'normal',prompt,
        image_urls:uploads.map((u,i)=>'https://cdn.example.com/in-'+(i+1)+'.png'),
        aspect_ratio:'21:9',image_size:'4K',background:'transparent'}});
    assert.deepEqual(result.buffer,image);
});

for (const audience of ['tg','vk']) test(audience+' · на всех семи тарифах расчёт, списание и предел закупки совпадают с выбранным режимом',async t=>{
    const {ops}=mockProvider(t);
    const debits=[];
    t.mock.method(db,'getUser',async()=>({balance:100}));
    t.mock.method(db,'beginGenCharge',async row=>{
        debits.push(row);
        return {ok:true,created:true,balance:100-row.amount};
    });
    t.mock.method(db,'markGenSucceeded',async()=>({status:'succeeded'}));
    t.mock.method(db,'recordGeneration',async()=>{});
    t.mock.method(db,'saveWork',async()=>1);
    for (const [quality,mode,size,rubles,credits] of prices) {
        const args={userId:audience==='vk'?-5:5,audience,modelKey:spec.key,hasText:true,quality};
        const prepared=await gen.prepare(args);
        assert.equal(prepared.plugin,plugin);
        assert.equal(prepared.price,credits);
        const stages=[];
        const result=await gen.run({...args,prompt,model:prepared.model,keepModel:true,
            onStage: stage => { stages.push(stage); throw new Error('unavailable chat'); },
            plugin:{processRequest:ctx=>plugin.processRequest({...ctx,pauseMs:0})}});
        assert.equal(stages[0],'queued');
        assert.equal(stages.at(-1),'download');
        assert.equal(result.cost,credits);
        assert.equal(result.balance,100-credits);
        assert.equal(debits.at(-1).amount,credits);
        assert.equal(ops.at(-1).options.headers['Idempotency-Key'],debits.at(-1).id);
        assert.equal(ops.at(-1).body.max_price,rubles);
        assert.equal(ops.at(-1).body.input.image_size,size);
        assert.equal(ops.at(-1).body.input.mode,mode);
    }
    assert.equal(debits.length,7);
    assert.equal(ops.length,7);
    assert.equal(new Set(debits.map(d=>d.id)).size,7);
});

for (const outcome of ['failed','lost']) {
    test('возврат без повторного платного запроса при сбое '+outcome,async t=>{
        const {ops}=mockProvider(t,outcome);
        let balance=100;
        t.mock.method(db,'beginGenCharge',async ({amount})=>({ok:true,created:true,balance:balance-=amount}));
        t.mock.method(db,'markGenRefundDue',async()=>({status:'refund_due'}));
        const refund=t.mock.method(db,'refundGenCharge',async()=>{balance+=60;return {ok:true};});
        await assert.rejects(gen.run({userId:13,prompt,quality:'normal_8k',model:spec,
            plugin:{processRequest:ctx=>plugin.processRequest({...ctx,pauseMs:0})}}));
        assert.equal(ops.length,1);
        assert.equal(ops[0].body.max_price,20);
        assert.equal(refund.mock.callCount(),1);
        assert.equal(balance,100);
    });
}
