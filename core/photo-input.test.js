'use strict';
require('./test-secrets');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const photos = require('./photo-input');
const catalog = require('./catalog');
const { buildSiteInput } = require('./bratukha_input');
const gen = require('./generate');
const db = require('./db');
const urls = ['https://cdn.example.com/one.jpg', 'https://cdn.example.com/two.png'];

test('Все многокадровые режимы сайта передают оба снимка по порядку', () => {
    const pairs = [];
    for (const model of catalog.listModels({includeDisabled:true})) {
        if (!model.site || photos.limit(model) < 2) continue;
        const {input} = buildSiteInput(model, {
            prompt:'Перенеси персонажа в лес', imageUrl:urls[0], imageUrls:urls,
            quality:model.quality, duration:model.durations?.[0], aspect:'16:9'
        });
        const sent = input.image_urls || input.input_urls || input.scenes_image_urls ||
            [input.first_frame_url || input.image_url || input.image, input.last_frame_url ||
                input.end_image_url || input.tail_image_url || input.last_image];
        assert.deepEqual(sent, urls, model.key);
        pairs.push(model.key);
    }
    for (const key of ['nano-banana-3','wan-2-7-image','kling-2-1-pro','grok-video-480',
        'wan-3-0-prime-720','pika-720','pruna-ai-p-video-2-pro','seedance-1-0']) {
        assert.ok(pairs.includes(key), key);
    }
});

test('Неполный набор и неподходящий режим не начинают оплату и не вызывают поставщика',async t=>{
    const debit = t.mock.method(db,'beginGenCharge',async()=>assert.fail('списание'));
    const request = t.mock.fn(async()=>assert.fail('операция'));
    const b = Buffer.alloc(90,1);
    for (const [key,fileBuffers] of [
        ['nano-banana-3',[b,null]],['nano-banana-3',Array(15).fill(b)],
        ['kling-2-1-standard',[b,b]],['sora-2',[b,b]],['wan-2-2-avatar',[b,b]],
        ['pika-720',Array(6).fill(b)],['flash',Array(7).fill(b)],['grok-image',Array(6).fill(b)]
    ]) {
        const model = catalog.getModel(key,{includeDisabled:true});
        await assert.rejects(gen.run({userId:'78',model,plugin:{processRequest:request},fileBuffers,
            prompt:'Тест'}),e=>e.code==='user' && e.message.includes('не списаны'),key);
        assert.equal(gen.isBusy('78'),false);
    }
    assert.equal(request.mock.callCount(),0);
    assert.equal(debit.mock.callCount(),0);
});
