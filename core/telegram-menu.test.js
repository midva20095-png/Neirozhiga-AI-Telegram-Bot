'use strict';
// Drive the production Telegraf middleware with local updates. No polling, providers or live DB.
require('./test-secrets');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Telegram } = require('telegraf');
const db = require('./db');
const catalog = require('./catalog');
const gen = require('./generate');
const lock = require('./telegram-lock');
const auth = require('./auth');
const channel = require('./channel');
const transfer = require('./transfer');
const menu = require('./telegram-menu');

let bot, seq = 0, editError, failedSave = false, subscribed = true, maintenance = false;
const calls = [], forbidden = [], current = new Map(), writes = [];
const actor = {id: 100001, is_bot:false, first_name:'Test'};
const self = {id: 900001, is_bot:true, username:'local_test_bot', first_name:'Bot'};
const chat = {id: actor.id, type:'private'};
const settings = {models: Object.fromEntries(catalog.BASE_MODELS.map(m => [m.key, {enabled:true}]))};
const unexpected = name => async () => { forbidden.push(name); throw new Error('unexpected ' + name); };
const noop = async () => {};
const backups = [];
function replace(obj, name, fn) {
    const original = obj[name];
    backups.push(() => { obj[name] = original; });
    obj[name] = fn;
}
before(async () => {
    replace(Telegram.prototype,'callApi',async (method,payload = {}) => {
        if (method === 'getMe') return self;
        if (!['sendMessage','editMessageText','answerCallbackQuery','setChatMenuButton','deleteMessage','editMessageReplyMarkup','sendDocument'].includes(method))
            return unexpected(method)();
        calls.push({method,...payload});
        if (method === 'editMessageText' && editError) throw new Error(editError);
        return {message_id:++seq,chat,from:self,text:payload.text};
    });
    replace(lock,'createTelegramLock', () => ({hold:noop,shutdown:noop}));
    replace(channel,'subscribed',async () => ({ok:subscribed}));
    replace(transfer,'resumePending',noop);
    replace(db.pool,'query',unexpected('SQL'));
    for (const name of ['initDB','touchUser','ensureUser','note','startGenRefundRecovery']) replace(db,name,noop);
    replace(db,'isBlocked',async () => false);
    replace(db,'getSettings',async () => ({...settings,maintenance:{on:maintenance}}));
    replace(db,'getCurrentModel',async id => current.get(id) || 'flash');
    replace(db,'getUserBalance',async () => 123);
    replace(db,'setCurrentModel',async (id,key) => {
        if (failedSave) return false;
        writes.push(key); current.set(id,key); return true;
    });
    for (const name of ['createTicket','debitBalance','creditPayment']) replace(db,name,unexpected(name));
    for (const name of ['prepare','run']) replace(gen,name,unexpected(name));
    replace(require('axios'),'post',unexpected('network'));
    const app = {locals:{},get(){},post(){}};
    const listeners = ['SIGINT','SIGTERM'].map(name => [name, process.listeners(name)]);
    await require('./bot').startBot(app);
    for (const [name,old] of listeners) {
        for (const handler of process.listeners(name)) if (!old.includes(handler)) process.off(name,handler);
    }
    bot = app.locals.bot;
    bot.catch(error => { throw error; });
});
after(() => {
    for (const restore of backups.reverse()) restore();
    assert.deepEqual(forbidden,[]);
});

async function update(text, callback = false, from = actor) {
    calls.length = 0;
    const base = {message_id:++seq, chat:{...chat,id:from.id}, date:1700000000};
    const u = {update_id:++seq};
    if (callback) {
        u.callback_query = {id:String(seq), data:text,from,chat_instance:'test',message:{...base,from:self,text:'menu'}};
    } else {
        u.message = {...base,from,text};
        if (text.startsWith('/')) u.message.entities = [{type:'bot_command', offset:0, length:text.split(' ')[0].length}];
    }
    await bot.handleUpdate(u);
    if (callback) assert.equal(calls.filter(c => c.method === 'answerCallbackQuery').length,1,text);
    assert.deepEqual(forbidden,[],text);
    return calls.filter(c => ['sendMessage','editMessageText'].includes(c.method));
}
const press = id => update(id,true);
const inline = msg => msg.reply_markup.inline_keyboard.flat();
const ids = msg => inline(msg).map(b => b.callback_data).filter(Boolean);
const picked = msg => ids(msg).filter(id => id.startsWith('set_model_'));

test('/start даёт одно сообщение и подписанный кабинет, а /menu возвращает клавиатуру',async () => {
    for (const name of ['/start','/menu','/cancel']) {
        const result = await update(name);
        assert.equal(result.length,1);
        assert.match(result[0].text,/123 кр/);
        assert.match(result[0].text,/Чат Flash/);
        const rows = result[0].reply_markup.keyboard;
        assert.equal(rows.length,4);
        const token = new URL(rows[3][0].web_app.url).hash.split('=')[1];
        assert.equal(auth.verifyUserToken(token),String(actor.id));
        assert.equal(calls.some(c => c.method === 'setChatMenuButton'),name === '/start');
    }
});

test('все задачи доступны одним нажатием, навигация не меняет модель',async () => {
    const old = writes.length;
    for (const label of menu.TASKS) {
        const result = await update(label);
        assert.equal(result.length,1,label);
        assert.ok(picked(result[0]).length > 0);
        assert.ok(ids(result[0]).includes('nav_menu'));
    }
    const textChoices = picked((await update('💬 Текст'))[0]);
    assert.equal(textChoices.length,catalog.listModels().filter(m => m.kind === 'text').length);
    for (const id of ['models_text','models_text_pro','models_free','models_cheap']) {
        const [msg] = await press(id);
        assert.deepEqual(picked(msg),textChoices);
        assert.equal(msg.method,'editMessageText');
    }
    for (const id of ['nav_menu','action_choose_ai','models_home','noop_current']) {
        const [msg] = await press(id);
        assert.ok(ids(msg).includes('models_text'));
        assert.equal(msg.parse_mode,undefined);
    }
    assert.equal(writes.length,old);
});

test('старые подписи открывают меню, кабинет не нужен для смены модели',async () => {
    const user = {...actor,id:actor.id+1};
    const old = writes.length;
    const labels = ['✨ Модель','🤖 Модель','🤖 Выбрать модель ИИ','🤖 Сменить модель','🤖 Модели',
        '💳 Мой баланс','💳 Баланс','💰 Пополнить','💰 Пополнить баланс','➕ Пополнить',
        '↔️ Перенос','Перенос','Во ВК','📢 Канал','Канал','Ещё боты','Еще боты','Сайт','ВК','Макс',
        '↗️ На сайт','На сайт','↙️ С сайта','С сайта','💬 Поддержка','ℹ Справка','ℹ️ Справка','❓ Справка','Ещё'];
    for (const [index,label] of labels.entries()) {
        const messages = await update(label,false,user);
        assert.equal(messages.length,index ? 1 : 2,label);
        if (!index) assert.ok(messages[0].reply_markup.keyboard);
    }
    assert.equal(writes.length,old);
});

test('выбор сохраняется один раз, подтверждение остаётся в том же сообщении',async () => {
    const old = writes.length;
    const [confirmed] = await press('set_model_pro');
    assert.equal(confirmed.method,'editMessageText');
    assert.equal(writes.length,old+1);
    assert.equal(writes.at(-1),'pro');
    assert.match(confirmed.text,/Чат Pro/);
    const [again] = await press(ids(confirmed)[0]);
    assert.match(inline(again).find(b => b.callback_data === 'set_model_pro').text,/✅/);
    assert.equal(writes.length,old+1);
    failedSave = true;
    try {
        assert.deepEqual(await press('set_model_flash'),[]);
        assert.match(calls[0].text,/Не удалось/);
    } finally { failedSave = false; }
    await press('set_model_missing');
    assert.equal(writes.length,old+1);
});

test('переходы по старым сообщениям дают запасной ответ, повтор экрана не дублирует его',async () => {
    try {
        editError = 'Bad Request: message can not be edited';
        assert.deepEqual((await press('models_image')).map(c => c.method),['editMessageText','sendMessage']);
        editError = 'Bad Request: message is not modified';
        assert.deepEqual((await press('models_image')).map(c => c.method),['editMessageText']);
    } finally { editError = null; }
});

test('баланс, пополнение, перенос и отмена сохраняют прежние действия',async () => {
    const [balance] = await update('💳 Баланс');
    assert.deepEqual(ids(balance),['nav_topup','nav_transfer','nav_menu']);
    for (const id of ['action_buy_credits','nav_topup']) {
        const [packs] = await press(id);
        assert.ok(ids(packs).includes('nav_balance'));
        const pack = ids(packs).find(i => i.startsWith('buy_pkg_'));
        assert.ok(pack);
        const [email] = await press(pack);
        assert.ok(ids(email).includes('cancel_topup'));
        await press('cancel_topup');
    }
    assert.deepEqual(ids((await press('nav_balance'))[0]),ids(balance));
    const [transfer] = await press('nav_transfer');
    for (const id of ['transfer_start','pull_start','vk_move_start']) {
        assert.ok(ids(transfer).includes(id));
        const [form] = await press(id);
        assert.deepEqual(ids(form),['transfer_cancel']);
        await press('transfer_cancel');
    }
});

test('поддержка в чате, ссылки и возврат работают без отправки оператору',async () => {
    for (const label of ['❓ Помощь','/help']) {
        const [help] = await update(label);
        assert.ok(ids(help).includes('nav_write'));
        assert.ok(inline(help).some(b => b.web_app?.url.endsWith('&go=help')));
    }
    const [more] = await press('nav_more');
    assert.equal(inline(more).filter(b => b.url).length,4);
    assert.ok(ids(more).includes('nav_help'));
    assert.ok(ids((await press('nav_help'))[0]).includes('nav_more'));
    assert.ok(ids((await press('nav_support'))[0]).includes('nav_write'));
    assert.deepEqual(ids((await press('nav_write'))[0]),['cancel_support']);
    await press('cancel_support');
});

test('подписка и обслуживание проверяются до новой навигации',async () => {
    const old = writes.length;
    subscribed = false;
    try { assert.ok(ids((await update('💬 Текст'))[0]).includes('sub_check')); }
    finally { subscribed = true; }
    maintenance = true;
    try { assert.match((await press('set_model_flash'))[0].text,/обновление/); }
    finally { maintenance = false; }
    assert.equal(writes.length,old);
});

test('после поддержки, оплаты или переноса обычный вопрос получает только выбранная модель',async t => {
    const requests = [];
    const {prepare, run} = gen;
    t.after(() => { gen.prepare = prepare; gen.run = run; });
    gen.prepare = async ({modelKey}) => ({model:catalog.getModel(modelKey)});
    gen.run = async ({model,prompt}) => {
        requests.push([model.key,prompt]);
        return {type:'text',text:'Тестовый ответ',balance:123,cost:0};
    };
    const [packs] = await press('nav_topup');
    const pack = ids(packs).find(i => i.startsWith('buy_pkg_'));
    const paths = [['nav_write','flash'], [pack,'kie-deepseek'], ['pull_start','giga-lite']];
    for (const [action,key] of paths) {
        const n = requests.length;
        await press(action);
        await update('💬 Текст');
        await press('set_model_' + key);
        assert.equal(requests.length,n);
        await update('Как написать письмо?');
        assert.equal(requests.length,n+1);
        assert.deepEqual(requests.at(-1),[key,'Как написать письмо?']);
    }
});

test('список видео листается в том же сообщении, в режиме по тексту нет обязательных фото',async () => {
    const [video] = await update('🎬 Видео');
    const filter = ids(video).find(i => i.endsWith(':prompt'));
    const [first] = await press(filter);
    const [second] = await press(ids(first).find(i => i.endsWith(':1:prompt')));
    assert.equal(second.method,'editMessageText');
    assert.ok(picked(second).every(i => catalog.getModel(i.slice(10)).image !== 'required'));
    assert.ok(picked(second).every(i => !picked(first).includes(i)));
    const [again] = await press(ids(second).find(i => i.endsWith(':0:prompt')));
    assert.deepEqual(picked(again),picked(first));
});

function optionButton(msg, label) {
    const b = inline(msg).find(item => item.text.includes(label));
    assert.ok(b, label + ' missing in ' + inline(msg).map(i => i.text).join(' / '));
    assert.ok(Buffer.byteLength(b.callback_data) <= 64);
    return b.callback_data;
}

test('Nano Banana 3 — от кнопки в картинках до отправки файла, только после подтверждения', async t => {
    const runs = [];
    let tick, statusId;
    t.mock.method(global, 'setInterval', callback => { tick = callback; return {}; });
    const {prepare, run} = gen;
    t.after(() => { gen.prepare = prepare; gen.run = run; });
    gen.prepare = async args => {
        const model = catalog.getModel(args.modelKey);
        return {model,price:catalog.quote(model, args)};
    };
    gen.run = async job => {
        runs.push(job);
        statusId = seq;
        job.onStage('queued');
        tick();
        await new Promise(resolve => setImmediate(resolve));
        return {model:job.model.key,type:'image',buffer:Buffer.from('89504e470d0a1a0a0000000d49484452','hex'),cost:24,balance:99};
    };
    const [menu] = await update('🖼 Картинки');
    assert.equal(picked(menu)[0],'set_model_nano-banana-3');
    assert.match(inline(menu)[0].text,/Nano Banana 3 · от 12 кр/);
    await press(picked(menu)[0]);
    const [list] = await update('Нарисуй сову');
    assert.equal(inline(list).length,8);
    assert.equal(runs.length,0);
    const normal = optionButton(list,'Обычный 4K · 24 кр');
    const [ratios] = await press(normal);
    assert.equal(inline(ratios).length,13);
    await press('brat_ratio_1:1');
    await press(normal);
    assert.equal(runs.length,0);
    const [bg] = await press(optionButton(ratios,'4:5'));
    const [check] = await press(optionButton(bg,'Прозрачный PNG'));
    assert.match(check.text,/4:5/);
    assert.equal(runs.length,0);
    const confirm = optionButton(check,'Создать · 24 кр');
    await press(confirm);
    assert.equal(runs.length,1);
    assert.equal(runs[0].quality,'normal_4k');
    assert.equal(runs[0].aspectRatio,'4:5');
    assert.deepEqual(runs[0].tune,{background:'transparent'});
    const output = calls.find(c=>c.method==='sendDocument');
    assert.equal(output.document.filename,'nano-banana-3.png');
    const start = calls.filter(c=>c.method==='sendMessage' && c.text.includes('Около'));
    assert.equal(start.length,1);
    assert.match(start[0].text,/Nano Banana 3.*\n.*0%/);
    const edits = calls.filter(c=>c.method==='editMessageText' && c.message_id===statusId);
    assert.equal(edits.length,2);
    assert.match(edits[0].text,/Запрос в очереди/);
    assert.match(edits[1].text,/100%/);
    assert.ok(calls.indexOf(edits[0]) < calls.indexOf(output));
    assert.ok(calls.indexOf(edits[1]) > calls.indexOf(output));
    await press(confirm);
    assert.equal(runs.length,1);
});

test('Nano Banana 3 — возврат, 8K без прозрачности, отмена и защита от старой цены',async t=>{
    await press('set_model_nano-banana-3');
    const [tiny] = await update('Я');
    assert.match(tiny.text,/от 3 до/);
    const [list] = await update('Нарисуй льва');
    const [format] = await press(optionButton(list,'Обычный 8K · 60 кр'));
    const [bg] = await press(optionButton(format,'Авто'));
    assert.ok(!inline(bg).some(b=>b.text.includes('Прозрачный')));
    const [check] = await press(optionButton(bg,'Сплошной'));
    const old = optionButton(check,'Создать · 60 кр');
    const [back] = await press(optionButton(check,'Назад'));
    assert.ok(optionButton(back,'Сплошной'));
    await press(optionButton(back,'Отмена'));
    await press(old);
    const [newList] = await update('Нарисуй небо');
    const [ratio] = await press(optionButton(newList,'Эконом 4K · 12 кр'));
    const [newCheck] = await press(optionButton(ratio,'Авто'));
    await press(old);
    const previous = gen.prepare;
    t.after(()=>{gen.prepare=previous;});
    gen.prepare=async()=>({price:13,model:catalog.getModel('nano-banana-3')});
    const [reply]=await press(optionButton(newCheck,'Создать · 12 кр'));
    assert.match(reply.text,/Цена изменилась/);
});

function albumTest(t, id) {
    const real = global.setTimeout;
    let flush;
    t.mock.method(global,'setTimeout',(fn,ms,...args)=>{
        if(ms!==1200) return real(fn,ms,...args);
        flush=fn;
        return {};
    });
    const from = {...actor,id};
    const post = async (n,body)=>bot.handleUpdate({update_id:++seq,message:{
        message_id:n,chat:{...chat,id},date:1700000000,from,...body
    }});
    const photo = (n,caption='')=>post(n,{photo:[{file_id:'small'}, {file_id:String(n)}],media_group_id:'album',caption});
    const doc = n=>post(n,{document:{file_name:'b.png',mime_type:'image/png',file_id:String(n)},media_group_id:'album'});
    t.mock.method(Telegram.prototype,'getFileLink',async id=>new URL('https://test.invalid/'+id));
    const last=()=>calls.filter(c=>['sendMessage','editMessageText'].includes(c.method)).at(-1);
    return {photo,doc,flush:()=>flush(),from,last};
}

test('Telegram · подпись после альбома ждёт медленный файл, порядок определяется message_id',async t=>{
    const f=albumTest(t,1201);
    current.set(f.from.id,'nano-banana-3');
    let resume;
    const slow=new Promise(resolve=>{resume=resolve});
    t.mock.method(require('axios'),'get',async url=>{
        if (url.endsWith('/1')) await slow;
        return {data:Buffer.alloc(80,Number(url.at(-1)))};
    });
    const runs=[];
    t.mock.method(gen,'prepare',async args=>({price:12,model:catalog.getModel(args.modelKey)}));
    t.mock.method(gen,'run',async job=>{
        runs.push(job);
        return {model:job.model.key,type:'image',buffer:Buffer.from('89504e470d0a1a0a0000000d49484452','hex'),cost:12,balance:80};
    });
    await f.doc(2);
    await f.photo(1);
    const stale=f.flush();
    await update('Соедини их',false,f.from);
    resume();
    await stale;
    await f.flush();
    assert.match(f.last().text,/Прикреплено фото · 2/);
    for(const label of ['Эконом 1K','Авто','Создать · 12 кр']){
        await update(optionButton(f.last(),label),true,f.from);
    }
    assert.equal(runs.length,1);
    assert.equal(runs[0].prompt,'Соедини их');
    assert.deepEqual(runs[0].fileBuffers.map(b=>b[0]),[1,2]);
});

test('Telegram · у других моделей не теряется нескачавшийся кадр, запуск блокируется',async t=>{
    const f=albumTest(t,1202);
    current.set(f.from.id,'nanobanana');
    t.mock.method(require('axios'),'get',async url=>{
        if (url.endsWith('/2')) throw new Error('download');
        return {data:Buffer.alloc(80,1)};
    });
    await f.photo(1,'Собери вместе');
    await f.photo(2);
    await f.flush();
    assert.match(f.last().text,/1 из 2/);
    assert.match(f.last().text,/не списаны/);
});

test('Telegram · Gemini 4 Neon, длинный ответ, одна квитанция и новый диалог',async t=>{
    const from={...actor,id:99901};
    const key='gemini-4-neon';
    const model=catalog.getModel(key);
    const selected=(await update('set_model_'+key,true,from)).at(-1);
    assert.match(selected.text,/1 800 токенов/);
    const answer='Я'.repeat(7390);
    const run=t.mock.method(gen,'run',async opt=>{
        assert.equal(opt.room,'tg:99901:0');
        assert.ok(opt.requestId);
        return {type:'text',model:key,text:answer,cost:0.13,balance:4.87};
    });
    t.mock.method(gen,'prepare',async()=>({model,price:0.01}));
    const received=await update('Напиши текст',false,from);
    assert.equal(run.mock.calls.length,1);
    const chunks=received.slice(-3);
    assert.ok(chunks.every(c=>c.text.length<=3400));
    assert.equal(chunks.map(c=>c.text).join('').split('\n\n')[0],answer);
    assert.equal(chunks.filter(c=>/Списано/.test(c.text)).length,1);
    assert.equal(chunks.at(-1).reply_markup.inline_keyboard[0][0].callback_data,'neon_reset');
    const reset=t.mock.method(require('./neon-ledger'),'reset',noop);
    await update('neon_reset',true,from);
    assert.deepEqual(reset.mock.calls[0].arguments.slice(1),[from.id,'tg:99901:0']);
    await update('а'.repeat(4001),false,from);
    assert.equal(run.mock.calls.length,1);
});
