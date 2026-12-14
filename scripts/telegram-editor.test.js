'use strict';
// Real cabinet, isolated API and Telegram stubs. No live credentials or providers.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {openPage,loadPlaywright,TG_BASE} = require('./miniapp-layout');
const publicDir = path.resolve(__dirname,'../public');
const options = {timeout:60000,skip:!process.env.CHROME_PATH};
async function start(t,extra={}) {
  const browser = await loadPlaywright().chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const {page:p} = await openPage(browser,{publicDir,html:path.join(publicDir,'index.html'),
    audience:'tg',model:'nano-banana',tg:TG_BASE,history:true,...extra});
  const errors=[],posts=[];
  p.setDefaultTimeout(4000);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{ if(r.method()==='POST') posts.push(new URL(r.url()).pathname); });
  t.after(()=>assert.deepEqual(errors,[]));
  const tab = id=>p.click('#tabs [data-t="'+id+'"]');
  const ready = async()=>{ await p.waitForFunction(()=>!!window.nyCabinet?.editor); await p.waitForSelector('#prompt'); };
  const reload = async()=>{await p.reload();await ready();};
  await ready();
  return {p,tab,reload,posts,browser};
}
test('Telegram drafts survive reload, stay per account and keep new prompts when switching works',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  const msg='Неоновый лес\n<img src=x onerror=alert(1)> 🌙';
  await p.fill('#prompt',msg);
  await p.click('#chatgear');
  await p.click('[data-asp="4:5"]');
  await reload();
  assert.equal(await p.inputValue('#prompt'),msg);
  assert.equal(await p.evaluate(()=>pickedAspect),'4:5');
  await p.click('.ny-fresh');
  assert.equal(await p.inputValue('#prompt'),'');
  await p.fill('#prompt','Вторая идея');
  await tab('hist');
  assert.equal(await p.locator('.ny-resume').count(),2);
  assert.equal(await p.locator('.ny-drafts img').count(),0);
  await p.locator('.gallery .ny-edit').first().click();
  assert.match(await p.inputValue('#prompt'),/Запрос номер 1/);
  await tab('hist');
  assert.equal(await p.locator('.ny-resume').count(),3);
  await p.locator('.ny-resume').last().click();
  assert.equal(await p.inputValue('#prompt'),msg);
  await tab('hist');
  const del=p.locator('.ny-remove').last();
  await del.click();
  assert.equal(await p.locator('.ny-resume').count(),3);
  await del.click();
  assert.equal(await p.locator('.ny-resume').count(),2);
  const account = '**/api/me';
  await p.route(account,r=>r.fulfill({json:{user_id:502,current_model:'flash',balance:50,history:[]}}));
  await reload();
  assert.equal(await p.inputValue('#prompt'),'');
  await tab('hist');
  assert.equal(await p.locator('.ny-drafts').count(),0);
  await p.unroute(account);
  await reload();
  assert.equal(await p.inputValue('#prompt'),msg);
  for(const [width,height] of [[320,568],[390,780],[768,1024]]) {
    await p.setViewportSize({width,height});
    await p.evaluate(h=>window.__tgSet({viewportHeight:h,viewportStableHeight:h}),height);
    for (const section of ['hist','gen','cab']) {
      await tab(section);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,section);
    }
  }
  await p.click('.ny-data summary');
  await p.click('.ny-data .ny-remove');
  await p.click('.ny-data .ny-remove');
  await reload();
  assert.equal(await p.inputValue('#prompt'),'');
  await tab('hist');
  assert.equal(await p.locator('.ny-resume').count(),0);
  assert.deepEqual(posts,[]);
});
test('Reopen by model name and template without sending, spending or reusing files',options,async t=>{
  const {p,tab,reload,posts}=await start(t,{tg:{...TG_BASE,platform:'android'}});
  const works=[
    {id:1,kind:'image',model:'Чат Flash',prompt:'Длинная строка '.repeat(25).slice(0,280)},
    {id:2,kind:'image',model:'unavailable',prompt:'Идея'},
    {id:3,kind:'image',template_id:1,model:'nano-banana',prompt:'Только заголовок'},
    {id:4,kind:'image',template_id:991,model:'nano-banana',prompt:'Удалённый шаблон'}
  ];
  await p.route('**/api/works',r=>r.fulfill({json:{works}}));
  await reload();
  await tab('hist');
  const edit = id=>p.click('[data-workid="'+id+'"] .ny-edit');
  await edit(1);
  assert.equal(await p.inputValue('#prompt'),works[0].prompt);
  assert.match(await p.innerText('.ny-draft-line'),/280/);
  assert.equal(await p.evaluate(()=>me.current_model),'flash');
  await tab('hist'); await edit(2);
  assert.match(await p.innerText('.ny-draft-line'),/недоступна/);
  await tab('hist'); await edit(4);
  assert.match(await p.innerText('.ny-editor-note'),/недоступен/);
  await edit(3);
  await p.waitForSelector('#goTpl');
  await tab('gen');
  assert.equal(await p.inputValue('#prompt'),'Идея');
  assert.equal(await p.innerText('#bal'),'1250 кр');
  assert.deepEqual(posts,[]);
});
test('Only an explicit send generates. Full prompt for a new work is restored without a second charge',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  const text='Точная первая строка\n'+('Дальний план   и отражение света. '.repeat(12)).trim();
  const works=[{id:93,kind:'image',model:'Nano Banana',prompt:text.replace(/\s+/g,' ').slice(0,280)}];
  await p.route('**/api/works',r=>r.fulfill({json:{works}}));
  await p.route('**/api/generate',r=>r.fulfill({json:{type:'image',text:'Готово',workId:93,cost:6,balance:1244,modelName:'Nano Banana'}}));
  await p.fill('#prompt',text);
  await p.setInputFiles('#genfile',path.join(publicDir,'cover.jpg'));
  await p.waitForSelector('[data-unchat]');
  await tab('hist');
  await p.locator('.ny-edit').first().click();
  await p.waitForSelector('.ny-editor-note');
  assert.match(await p.innerText('.ny-editor-note'),/вложения/i);
  await tab('gen');
  assert.deepEqual(posts,[]);
  await p.click('#go');
  await p.waitForFunction(()=>!busy && me.balance===1244);
  await reload();
  assert.equal(await p.inputValue('#prompt'),'');
  await tab('hist');
  await p.locator('.ny-edit').first().click();
  assert.equal(await p.inputValue('#prompt'),text);
  assert.equal(await p.locator('[data-unchat]').count(),0);
  assert.match(await p.innerText('.ny-draft-line'),/файлы/);
  const storage = await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('nyEditor.')).map(k=>localStorage.getItem(k)).join(''));
  assert.doesNotMatch(storage,/base64|data:image|data:audio/);
  assert.deepEqual(posts,['/api/generate']);
});
test('Denied storage and a failed request leave unsent text editable',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  await p.addInitScript(()=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,val) {
      if(key.startsWith('nyEditor.')) throw new DOMException('Quota','QuotaExceededError');
      return set.call(this,key,val);
    };
  });
  await reload();
  await p.route('**/api/generate',r=>r.fulfill({status:400,json:{error:'Проверка отказа'}}));
  await p.fill('#prompt','Первая попытка');
  assert.match(await p.innerText('.ny-draft-line'),/Не удалось/);
  await p.click('.ny-fresh');
  assert.equal(await p.inputValue('#prompt'),'Первая попытка');
  await p.click('#go');
  await p.waitForSelector('[data-chatretry]');
  assert.equal(await p.inputValue('#prompt'),'Первая попытка');
  await tab('hist');
  assert.equal(await p.locator('.ny-resume').count(),1);
  assert.equal(posts.filter(path=>path==='/api/generate').length,1);
});
test('Reopening during a long job resumes the same job, only a failed job restores the unsent text',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  const text='Небо и облака\n'+('Сумерки в туманном лесу. '.repeat(15)).trim();
  const works=[{id:77,kind:'image',model:'Nano Banana',prompt:text.replace(/\s+/g,' ').slice(0,280)}];
  let status='processing',jobId='preview-a';
  const job=()=>({jobId,kind:'image',modelName:'Nano Banana',startedAt:Date.now(),expectedMs:4000,status});
  await p.route('**/api/works',r=>r.fulfill({json:{works}}));
  await p.route('**/api/generate',r=>r.fulfill({status:202,json:job()}));
  await p.route('**/api/generate/preview-*',r=>r.fulfill({json:{...job(),...(status==='done'?
    {prompt:text,type:'image',workId:77,balance:1244,cost:6}:{error:status==='error'?'Отказ':''})}}));
  const send=async value=>{
    await p.fill('#prompt',value);
    await p.click('#go');
    await p.waitForFunction(id=>Object.keys(localStorage).some(k=>k.startsWith('nyEditor.v1.501.') &&
      JSON.parse(localStorage.getItem(k) || '{}')?.jobId===id),jobId);
  };
  await send(text);
  status='done';
  await reload();
  await p.waitForFunction(()=>!readGenStore() && !busy && last?.workId===77);
  assert.equal(await p.inputValue('#prompt'),'');
  await tab('hist');
  assert.equal(await p.locator('.ny-resume').count(),0);
  await p.locator('.ny-edit').first().click();
  assert.equal(await p.inputValue('#prompt'),text);
  assert.deepEqual(posts,['/api/generate']);
  jobId='preview-b';status='processing';
  await send('Второй запрос');
  status='error';
  await reload();
  await p.waitForFunction(()=>!readGenStore() && !busy && last?.error==='Отказ');
  assert.equal(await p.inputValue('#prompt'),'Второй запрос');
  assert.deepEqual(posts,['/api/generate','/api/generate']);
});
test('Two Telegram windows sharing one origin can type, park, reload and delete independently', options,async t=>{
  const {p,browser,posts}=await start(t);
  const {page:q}=await openPage(browser,{context:p.context(),publicDir,html:path.join(publicDir,'index.html'),
    audience:'tg',model:'nano-banana',tg:TG_BASE,history:true});
  q.setDefaultTimeout(4500);
  q.on('request',r=>{if (r.method()==='POST') posts.push(new URL(r.url()).pathname);});
  await q.waitForFunction(()=>!!window.nyCabinet?.editor);
  const pages=[p,q];
  const openList=async page=>{await page.click('#tabs [data-t="hist"]');await page.waitForSelector('.ny-drafts')};
  const labels=page=>page.locator('.ny-resume span').allTextContents();
  await Promise.all(pages.map((page,i)=>page.fill('#prompt','Окно '+i)));
  await Promise.all(pages.map(async(page,i)=>{
    await page.reload();
    await page.waitForFunction(()=>!!window.nyCabinet?.editor);
    assert.equal(await page.inputValue('#prompt'),'Окно '+i);
  }));
  await Promise.all(pages.map(page=>page.click('.ny-fresh')));
  await Promise.all(pages.map(openList));
  for(const page of pages)assert.deepEqual((await labels(page)).sort(),['Окно 0','Окно 1']);
  const del=p.locator('.ny-draft').filter({hasText:'Окно 0'}).locator('.ny-remove');
  await del.click();await del.click();
  await q.waitForFunction(()=>document.querySelectorAll('.ny-resume').length===1);
  assert.deepEqual(await labels(q),['Окно 1']);
  await q.click('.ny-resume');
  assert.equal(await q.inputValue('#prompt'),'Окно 1');
  await q.fill('#prompt','Заменён только второй');
  await q.click('.ny-fresh');
  await p.reload();await openList(p);
  assert.deepEqual(await labels(p),['Заменён только второй']);
  assert.deepEqual(posts,[]);
});
test('Opening an existing work never replaces the original text when either storage write fails',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  for(const failAt of [1,2]){
    const msg='Сохранить мою идею '+failAt;
    await p.fill('#prompt',msg);
    await tab('hist');
    await p.evaluate(n=>{
      let writes=0;
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        if(this===localStorage && k.startsWith('nyEditor.') && ++writes===n)
          throw new DOMException('Full','QuotaExceededError');
        return set.call(this,k,v);
      };
    },failAt);
    await p.locator('.gallery .ny-edit').first().click();
    assert.match(await p.innerText('.ny-editor-note'),/Не удалось сохранить/);
    await tab('gen');
    assert.equal(await p.inputValue('#prompt'),msg);
    await reload();
    assert.equal(await p.inputValue('#prompt'),msg);
    await tab('hist');
    assert.deepEqual(await p.locator('.ny-resume span').allTextContents(),[msg]);
    await tab('gen');
  }
  assert.deepEqual(posts,[]);
});
test('An attachment reminder survives editing, multiple restarts and parking without retaining a file',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  await p.fill('#prompt','Вариант с фото');
  await p.setInputFiles('#genfile',path.join(publicDir,'cover.jpg'));
  await p.waitForSelector('[data-unchat]');
  for(let i=0;i<3;i++){
    await reload();
    assert.equal(await p.locator('[data-unchat]').count(),0);
    assert.match(await p.innerText('.ny-draft-line'),/Прикрепите файлы заново/);
    await p.fill('#prompt','Правка '+i);
    assert.match(await p.innerText('.ny-draft-line'),/Прикрепите файлы заново/);
  }
  await p.click('.ny-fresh');
  await tab('hist');await p.click('.ny-resume');
  assert.match(await p.innerText('.ny-draft-line'),/Прикрепите файлы заново/);
  await p.setInputFiles('#genfile',path.join(publicDir,'cover.jpg'));
  await p.waitForSelector('[data-unchat]');
  assert.doesNotMatch(await p.innerText('.ny-draft-line'),/Прикрепите файлы заново/);
  await p.click('[data-unchat]');
  await reload();
  assert.doesNotMatch(await p.innerText('.ny-draft-line'),/Прикрепите файлы заново/);
  assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(localStorage)),/data:image|data:audio|base64/);
  assert.deepEqual(posts,[]);
});
test('Old active and saved drafts, settings and account ownership survive an upgrade',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  await p.evaluate(()=>{
    const old={model:'nano-banana',aspect:'4:5',text:'Старая идея',updated:100,files:true};
    localStorage.setItem('nyEditor.v1.501.active',JSON.stringify(old));
    localStorage.setItem('nyEditor.v1.501.saved',JSON.stringify([{...old,text:'Архив один'},{...old,text:'Архив два'}]));
    localStorage.setItem('nyEditor.v1.502.saved',JSON.stringify([{...old,text:'Чужая идея'}]));
  });
  for(let i=0;i<2;i++){
    await reload();
    assert.equal(await p.inputValue('#prompt'),'Старая идея');
    assert.equal(await p.evaluate(()=>pickedAspect),'4:5');
    assert.match(await p.innerText('.ny-draft-line'),/Прикрепите файлы заново/);
    await tab('hist');
    assert.deepEqual((await p.locator('.ny-resume span').allTextContents()).sort(),['Архив два','Архив один','Старая идея']);
  }
  assert.match(await p.evaluate(()=>localStorage.getItem('nyEditor.v1.502.saved')),/Чужая идея/);
  assert.deepEqual(posts,[]);
});
test('A full draft list allows swapping and never evicts a draft to open a work',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  const texts=Array.from({length:13},(_,i)=>'Идея '+(i+1));
  for(const text of texts){
    await p.fill('#prompt',text);
    await p.click('.ny-fresh');
  }
  assert.equal(await p.inputValue('#prompt'),texts[12]);
  await tab('hist');
  await p.locator('.gallery .ny-edit').first().click();
  assert.match(await p.innerText('.ny-editor-note'),/освободить место/);
  await p.click('.ny-drafts summary');
  await p.locator('.ny-resume').last().click();
  assert.equal(await p.inputValue('#prompt'),texts[0]);
  await reload();await tab('hist');
  assert.deepEqual((await p.locator('.ny-resume span').allTextContents()).sort(),texts.sort());
  assert.deepEqual(posts,[]);
});
test('Interrupted legacy import keeps the original copy and does not duplicate rows on retry',options,async t=>{
  const {p,tab,reload,posts}=await start(t);
  await p.evaluate(()=>{
    const v={model:'flash',text:'Активный'};
    localStorage.setItem('nyEditor.v1.501.active',JSON.stringify(v));
    localStorage.setItem('nyEditor.v1.501.saved',JSON.stringify([{...v,text:'Первый'},{...v,text:'Второй'}]));
  });
  await p.addInitScript(()=>{
    if(sessionStorage.getItem('already-blocked')) return;
    sessionStorage.setItem('already-blocked','1');
    const set=Storage.prototype.setItem;
    let count=0;
    Storage.prototype.setItem=function(k,v){
      if(k.includes('.draft.') && ++count>=2) throw new DOMException('Full','QuotaExceededError');
      return set.call(this,k,v);
    };
  });
  await reload();
  assert.equal(await p.inputValue('#prompt'),'Активный');
  assert.match(await p.innerText('.ny-draft-line'),/Не удалось/);
  assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('nyEditor.v1.501.saved')).length),2);
  await reload();
  assert.equal(await p.inputValue('#prompt'),'Активный');
  await tab('hist');
  assert.deepEqual((await p.locator('.ny-resume span').allTextContents()).sort(),['Активный','Второй','Первый']);
  assert.deepEqual(posts,[]);
});
test('Clearing a draft inherited by a second window preserves the first window’s text',options,async t=>{
  const {p,browser,reload}=await start(t);
  await p.fill('#prompt','Важный запрос');
  const {page:q}=await openPage(browser,{context:p.context(),publicDir,html:path.join(publicDir,'index.html'),
    audience:'tg',model:'nano-banana',tg:TG_BASE,history:true});
  await q.waitForFunction(()=>!!window.nyCabinet?.editor);
  assert.equal(await q.inputValue('#prompt'),'Важный запрос');
  await q.fill('#prompt','');
  await q.fill('#prompt','Отдельный запрос');
  await reload();
  assert.equal(await p.inputValue('#prompt'),'Важный запрос');
  await p.click('#tabs [data-t="hist"]');
  assert.deepEqual((await p.locator('.ny-resume span').allTextContents()).sort(),['Важный запрос','Отдельный запрос']);
});
