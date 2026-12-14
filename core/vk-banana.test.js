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

function fixture(t, peer, opts = {}) {
    let selected = '';
    const messages = [], runs = [], uploads = [], edits = [];
    const image = opts.image || Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    t.mock.method(db, 'getVkMode', async () => '');
    t.mock.method(db, 'getCurrentModel', async () => selected);
    t.mock.method(db, 'setCurrentModel', async (_, model) => { selected = model; return true; });
    t.mock.method(axios, 'post', async (url, data) => {
        if (url === 'https://upload.invalid/file') {
            uploads.push(data.getBuffer());
            if (opts.rejectDoc) return {status:200, data:{error:'upload rejected'}};
            return {status:200, data:{file:'original'}};
        }
        if (url === 'https://upload.invalid/photo') {
            uploads.push(data.getBuffer());
            if (opts.rejectPhoto) return {status:200, data:{error:'upload rejected'}};
            return {status:200, data:{photo:'[{"id":1}]', server:1, hash:'hash'}};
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
            if (params.attachment && opts.uncertain) throw new Error('socket hang up');
            return {data:{response:messages.length}};
        }
        if (url.endsWith('/photos.getMessagesUploadServer')) return {data:{response:{upload_url:'https://upload.invalid/photo'}}};
        if (url.endsWith('/photos.saveMessagesPhoto')) return {data:{response:[{owner_id:-1,id:55}]}};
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
        return {type:'image', buffer:image, cost:catalog.quote(opt.model, opt), balance:50, workId:opts.workId};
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

async function sampleImage() {
    return require('sharp')({create:{width:120, height:80, channels:4, background:{r:90,g:50,b:100,alpha:0.5}}}).png().toBuffer();
}

for (const mode of ['original','refused','uncertain','both-refused']) {
    test('ВК · Nano Banana 3 без сохранённого оригинала · ' + mode, async t => {
        const f = fixture(t,1010,{image:await sampleImage(), workId:null,
            rejectDoc:mode==='refused' || mode==='both-refused',
            rejectPhoto:mode==='both-refused', uncertain:mode==='uncertain'});
        t.mock.method(global,'setTimeout',callback=>setImmediate(callback));
        await vk.runJob('test',1010,-1010,{modelKey:key,quality:'normal_4k',confirmedPrice:24,
            prompt:'Горное озеро',groupId:'123'});
        assert.equal(f.runs.length,1);
        assert.ok(f.uploads[0].includes('name="file"'));
        assert.ok(f.uploads[0].includes(f.image));
        assert.equal(f.uploads.filter(body=>body.includes('name="file"')).length,1);
        assert.ok(f.messages.every(m=>!m.keyboard?.includes('Скачать оригинал')));
        const sent = f.messages.filter(m=>m.attachment);
        assert.equal(sent.length,mode==='both-refused'?0:1);
        if (mode==='refused') {
            assert.equal(f.uploads.length,2);
            assert.equal(sent[0].attachment,'photo-1_55');
            assert.match(sent[0].message,/копию/);
        } else if (mode!=='both-refused') {
            assert.equal(f.uploads.length,1);
            assert.equal(sent[0].attachment,'doc1_2');
        }
        assert.equal(f.edits.some(e=>e.params.message.includes('100%')),mode==='original'||mode==='refused');
    });
}

test('ВК · подтверждение одноразовое, устаревшие кнопки и чужое сообщество не запускают запрос', async t => {
    const f = fixture(t, 1001, {image: await sampleImage(), workId:502, rejectDoc:true});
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
    for (let i=0; !f.edits.length && i<100; i++) await new Promise(resolve => setTimeout(resolve,10));
    assert.equal(f.prepare.mock.callCount(), 1);
    assert.equal(f.prepare.mock.calls[0].arguments[0].audience, 'vk');
    assert.equal(f.runs.length, 1);
    assert.equal(f.runs[0].model.key, key);
    assert.equal(f.runs[0].quality, 'normal_4k');
    assert.equal(f.runs[0].aspectRatio, '16:9');
    assert.deepEqual(f.runs[0].tune, {background:'transparent'});
    assert.equal(f.uploads.length, 1);
    assert.ok(f.uploads[0].includes('name="photo"'));
    assert.ok(f.uploads[0].includes('image/jpeg'));
    assert.equal(f.last().attachment, 'photo-1_55');
    const original = JSON.parse(f.last().keyboard).buttons[0][0].action;
    assert.equal(original.label, 'Скачать оригинал');
    const url = new URL(original.link);
    assert.equal(url.pathname,'/api/works/502/file');
    assert.equal(require('./auth').verifyFileToken(url.searchParams.get('ft'),502),'-1001');
    assert.equal(require('./auth').verifyFileToken(url.searchParams.get('ft'),503),null);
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

for (const mode of ['doc','reject','uncertain']) {
    test('ВК · резервная доставка Nano Banana 3 без второй генерации · ' + mode, async t => {
        const f = fixture(t,1005,{image:await sampleImage(),workId:812,
            rejectPhoto:mode!=='uncertain',rejectDoc:mode==='reject',uncertain:mode==='uncertain'});
        t.mock.method(global,'setTimeout',callback=>setImmediate(callback));
        await vk.runJob('test',1005,-1005,{modelKey:key,quality:'cheap_4k',confirmedPrice:12,
            prompt:'Осенний лес',groupId:'123'});
        assert.equal(f.runs.length,1);
        if (mode==='doc') {
            assert.equal(f.last().attachment,'doc1_2');
            assert.ok(f.uploads.at(-1).includes(f.image));
        } else {
            assert.ok(!f.last().attachment);
            assert.match(f.last().keyboard,/Скачать оригинал/);
            assert.ok(f.edits.every(e=>!e.params.message.includes('100%')));
        }
        if (mode==='uncertain') {
            assert.equal(f.uploads.length,1);
            assert.equal(f.messages.filter(m=>m.attachment).length,1);
        }
    });
}

async function waitDelivery(f) {
    for (let i=0; !f.edits.length && i<100; i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(f.edits.length);
}

function photoClock(t) {
    const real = global.setTimeout;
    let next;
    t.mock.method(global, 'setTimeout', (fn, ms, ...args) => {
        if (ms !== 1600) return real(fn, ms, ...args);
        next = fn;
        return {};
    });
    return () => next();
}

test('ВК · две разные картинки одного размера и заголовка доходят до запуска в исходном порядке', async t => {
    const f = fixture(t, 1101, {image:await sampleImage(),workId:9});
    const flush = photoClock(t);
    const a = Buffer.alloc(100,1), b = Buffer.from(a);
    b[98] = 2;
    const urls = ['https://cdn.example/1.jpg','https://cdn.example/2.png'];
    t.mock.method(axios,'get',async url => ({data:url === urls[0] ? a : b}));
    await f.say({m:key});
    await vk.reply('test',1101,-1101,'Нарисуй вместе',null,'123',urls);
    await flush();
    assert.match(f.last().message,/Прикреплено фото · 2/);
    await f.pick('cheap_1k');
    await f.pick('auto');
    assert.match(f.last().message,/Прикреплено фото · 2/);
    await f.pick('run');
    await waitDelivery(f);
    assert.equal(f.runs.length,1);
    assert.deepEqual(f.runs[0].fileBuffers,[a,b]);
});

test('ВК · второй снимок в открытом выборе пересобирает подтверждение, старое отменяется',async t => {
    const f = fixture(t,1102,{image:await sampleImage(),workId:10});
    const flush = photoClock(t);
    t.mock.method(axios,'get',async url=>({data:Buffer.alloc(120,Number(url.at(-1)))}));
    await f.say({m:key});
    await vk.reply('test',1102,-1102,'Первый кадр',null,'123',['https://cdn.example/1']);
    await flush();
    await f.pick('cheap_2k');
    await f.pick('auto');
    const old = f.menu().find(x=>x.value==='run');
    await vk.reply('test',1102,-1102,'',null,'123',['https://cdn.example/2']);
    await f.say(old);
    await flush();
    assert.match(f.last().message,/Прикреплено фото · 2/);
    await f.say(old);
    assert.equal(f.runs.length,0);
    await f.pick('run');
    await waitDelivery(f);
    assert.deepEqual(f.runs[0].fileBuffers.map(b=>b[0]),[1,2]);
});

test('ВК · нет запуска с частью набора при ошибке загрузки или при превышении лимита', async t => {
    const f = fixture(t,1103);
    const flush = photoClock(t);
    const get = t.mock.method(axios,'get',async url => {
        if (url.endsWith('2')) throw new Error('download rejected');
        return {data:Buffer.alloc(100,2)};
    });
    await f.say({m:key});
    await vk.reply('test',1103,-1103,'Совместить фото',null,'123',['https://cdn.example/1','https://cdn.example/2']);
    await flush();
    assert.match(f.last().message,/1 из 2/);
    assert.equal(get.mock.callCount(),3);
    await f.say(null,'Совместить фото');
    assert.match(f.last().message,/заново/);
    await vk.reply('test',1103,-1103,'Фотографии',null,'123',Array(15).fill('https://cdn.example/3'));
    await flush();
    assert.match(f.last().message,/не больше 14/);
    assert.equal(f.prepare.mock.callCount(),0);
    assert.equal(f.runs.length,0);
});

test('ВК · неполное событие с id=0 восстанавливается по номеру сообщения в диалоге',async t=>{
    const first = {type:'photo',photo:{sizes:[{url:'https://cdn.example/one.jpg',width:100,height:80}]}};
    const second = {type:'doc',doc:{ext:'png',url:'https://cdn.example/two.png'}};
    const msg = {from_id:1104,peer_id:1104,id:0,conversation_message_id:52,attachments:[first]};
    const incoming = vk.readIncoming({type:'message_new',object:{message:msg}});
    const post = t.mock.method(axios,'post',async()=>({data:{response:{items:[{...msg,attachments:[first,second]}]}}}));
    assert.deepEqual(await vk.completePhotos('test',incoming),['https://cdn.example/one.jpg','https://cdn.example/two.png']);
    assert.match(post.mock.calls[0].arguments[0],/getByConversationMessageId$/);
    const body = new URLSearchParams(post.mock.calls[0].arguments[1]);
    assert.equal(body.get('peer_id'),'1104');
    assert.equal(body.get('conversation_message_ids'),'52');
});
