'use strict';
require('./test-secrets');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const db = require('./db');
const catalog = require('./catalog');
const vk = require('./vk');
const gen = require('./generate');
const { key } = require('./nano-banana-3');

function buttons(board) {
    const rows = JSON.parse(board).buttons;
    assert.ok(rows.length <= 10);
    return rows.flat().map(({action}) => {
        assert.ok(action.label.length <= 40);
        return { label: action.label, ...JSON.parse(action.payload) };
    });
}

test('ВК · все модели доступны по страницам, новая в начале, выключатель ВК независим', async () => {
    for (const group of Object.keys(catalog.GROUPS)) {
        const expected = catalog.modelsByGroup(group, 'vk').map(m => m.key);
        const found = [];
        let page = 0;
        for (;;) {
            const items = buttons(vk.modelKeyboard(group, key, page));
            if (!page && group === 'image') {
                assert.equal(items[0].m, key);
                assert.match(items[0].label, /^● .*Nano Banana 3 · от 12 кр/);
            }
            const keys = items.filter(i => i.m).map(i => i.m);
            assert.ok(keys.length <= 9);
            found.push(...keys);
            assert.ok(items.some(i => i.a === 'models'));
            if (page) assert.ok(items.some(i => i.g === group && i.page === page - 1));
            const next = items.find(i => i.g === group && i.page === page + 1);
            if (!next) break;
            assert.equal(vk.menuAction('', next), 'group');
            assert.ok(++page < expected.length);
        }
        assert.deepEqual(found.sort(), expected.sort());
    }
    const store = {setSetting: async () => {}};
    try {
        await catalog.saveVkModels(store, {[key]:{enabled:false}});
        assert.ok(!buttons(vk.modelKeyboard('image')).some(i => i.m === key));
        assert.equal(catalog.getModel(key, {audience:'vk'}), null);
        assert.ok(catalog.getModel(key));
    } finally {
        await catalog.saveVkModels(store, {});
    }
});

function fixture(t, peer) {
    let selected = '';
    const messages = [], runs = [], uploads = [], edits = [];
    const image = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    t.mock.method(db, 'getVkMode', async () => '');
    t.mock.method(db, 'getCurrentModel', async () => selected);
    t.mock.method(db, 'setCurrentModel', async (_, model) => { selected = model; return true; });
    t.mock.method(axios, 'post', async (url, data) => {
        if (url === 'https://upload.invalid/file') {
            uploads.push(data.getBuffer());
            return {status:200, data:{file:'original'}};
        }
        const params = Object.fromEntries(new URLSearchParams(data));
        if (url.endsWith('/messages.getById')) {
            const id = Number(params.message_ids);
            return {data:{response:{items:[{conversation_message_id:id+100}]}}};
        }
        if (url.endsWith('/messages.edit')) {
            edits.push({params, sent:messages.length});
            return {data:{response:1}};
        }
        if (url.endsWith('/messages.send')) {
            messages.push(params);
            return {data:{response:messages.length}};
        }
        if (url.endsWith('/docs.getMessagesUploadServer')) return {data:{response:{upload_url:'https://upload.invalid/file'}}};
        if (url.endsWith('/docs.save')) return {data:{response:{doc:{owner_id:1,id:2}}}};
        assert.fail(url);
    });
    const prepare = t.mock.method(gen, 'prepare', async opt => {
        const model = catalog.getModel(opt.modelKey, {audience:opt.audience});
        return {model, price:catalog.quote(model, opt)};
    });
    t.mock.method(gen, 'run', async opt => {
        runs.push(opt);
        return {type:'image', buffer:image, cost:catalog.quote(opt.model, opt), balance:50};
    });
    const last = () => messages.at(-1);
    const menu = () => buttons(last().keyboard);
    const say = (payload, text = '', group = '123') => vk.reply('test', peer, -peer, text, payload, group, []);
    const pick = value => {
        const button = menu().find(b => b.value === value);
        assert.ok(button, value);
        return say(button);
    };
    const start = async () => {
        await say({g:'image'});
        await say(menu().find(b => b.m === key));
        assert.equal(selected, key);
        await say(null, 'Сделай зимний пейзаж');
    };
    return {start, say, pick, last, menu, runs, prepare, uploads, image, messages, edits};
}

test('ВК · подтверждение одноразовое, устаревшие кнопки и чужое сообщество не запускают запрос', async t => {
    const f = fixture(t, 1001);
    await f.start();
    assert.equal(f.menu().filter(b => /^cheap_|^normal_/.test(b.value)).length, 7);
    const old = f.menu()[0];
    await f.pick('normal_4k');
    assert.equal(f.menu().filter(b => b.value.includes(':') || b.value === 'auto').length, 11);
    await f.say(old);
    await f.say({s:'1:1'});
    await f.pick('16:9');
    await f.pick('transparent');
    assert.match(f.last().message, /24 кр\./);
    const run = f.menu().find(b => b.value === 'run');
    await f.say(run, '', '456');
    assert.equal(f.prepare.mock.callCount(), 0);
    await Promise.all([f.say(run), f.say(run)]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.prepare.mock.callCount(), 1);
    assert.equal(f.prepare.mock.calls[0].arguments[0].audience, 'vk');
    assert.equal(f.runs.length, 1);
    assert.equal(f.runs[0].model.key, key);
    assert.equal(f.runs[0].quality, 'normal_4k');
    assert.equal(f.runs[0].aspectRatio, '16:9');
    assert.deepEqual(f.runs[0].tune, {background:'transparent'});
    assert.equal(f.uploads.length, 1);
    assert.ok(f.uploads[0].includes(f.image));
    assert.equal(f.last().attachment, 'doc1_2');
    const initial = f.messages.findIndex(m=>m.message?.includes('Около 0%'));
    assert.ok(initial >= 0);
    assert.equal(f.edits.length,1);
    assert.equal(f.edits[0].sent,f.messages.length);
    assert.equal(f.edits[0].params.cmid,String(initial+101));
    assert.match(f.edits[0].params.message,/Готово · 100%/);
    assert.equal(f.edits[0].params.keyboard,undefined);
});

test('ВК · 8K без прозрачности, возврат, отмена и смена цены до запуска', async t => {
    const f = fixture(t, 1002);
    await f.start();
    await f.pick('normal_8k');
    await f.pick('auto');
    assert.ok(!f.menu().some(b => b.value === 'transparent'));
    await f.pick('opaque');
    assert.match(f.last().message, /60 кр\./);
    const old = f.menu().find(b => b.value === 'run');
    await f.pick('back');
    await f.pick('auto');
    await f.pick('cancel');
    await f.say(old);
    assert.equal(f.prepare.mock.callCount(), 0);
    await f.start();
    await f.pick('cheap_4k');
    await f.pick('1:1');
    assert.match(f.last().message, /12 кр\./);
    f.prepare.mock.mockImplementation(async () => ({price:13,model:catalog.getModel(key)}));
    await f.pick('run');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(f.last().message, /Цена изменилась/);
    assert.equal(f.runs.length, 0);
});

test('ВК · при новом ошибочном запросе старое подтверждение недействительно', async t => {
    const f = fixture(t, 1003);
    await f.start();
    await f.pick('cheap_1k');
    await f.pick('auto');
    const run = f.menu().find(b => b.value === 'run');
    await f.say(null, 'А');
    assert.match(f.last().message, /от 3 до/);
    await f.say(run);
    assert.equal(f.prepare.mock.callCount(), 0);
});

test('ВК · ожидание редактируется на месте, при ошибке шкала останавливается до 100%', async t => {
    const f = fixture(t, 1004);
    let tick;
    t.mock.method(global, 'setInterval', callback => { tick = callback; return {}; });
    gen.run.mock.mockImplementation(async job => {
        job.onStage('queued');
        tick();
        await new Promise(resolve => setImmediate(resolve));
        throw Object.assign(new Error('Не удалось создать картинку'), {code:'user'});
    });
    await f.start();
    await f.pick('cheap_2k');
    await f.pick('auto');
    await f.pick('run');
    for (let i=0; i<3; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.edits.length,2);
    assert.equal(f.edits[0].params.cmid,f.edits[1].params.cmid);
    assert.match(f.edits[0].params.message,/Запрос в очереди/);
    assert.equal(f.edits[1].params.message,'Генерация остановлена.');
    assert.equal(f.messages.filter(m=>m.message?.includes('Около')).length,1);
    assert.equal(f.uploads.length,0);
});
