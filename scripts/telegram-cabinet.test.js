// Standalone Chromium integration test, reusing the network stubs from miniapp-layout.
// CHROME_PATH=/path/to/chromium node --test scripts/telegram-cabinet.test.js
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {openPage,loadPlaywright,TG_BASE} = require('./miniapp-layout');
const publicDir = path.resolve(__dirname,'../public');
const base = {publicDir, html:path.join(publicDir,'index.html'), audience:'tg', model:'nano-banana', tg:TG_BASE};
const visibleTabs = p => p.locator('#tabs button:visible').evaluateAll(bs=>bs.map(b=>b.dataset.t));
const classic = ['gen','models','tpl','hist','top','help'];
const styled = ['gen','tpl','hist','cab'];
const visible = async (p,sel) => p.locator(sel).first().waitFor({state:'visible'});
const click = (p, id) => p.locator('#tabs button[data-t="'+id+'"]').click();
async function fits(p, label) {
  const metrics = await p.evaluate(() => {
    const bar = document.querySelector('#tabs');
    const input = document.querySelector('#prompt, #supmsg');
    const top = document.querySelector('.top');
    return [document.documentElement.scrollWidth <= innerWidth + 1, top.scrollWidth <= top.offsetWidth+1,
      bar.scrollWidth <= bar.clientWidth+1, !input || input.getBoundingClientRect().bottom <=
      (bar.offsetHeight ? bar.getBoundingClientRect().top : innerHeight) + 1];
  });
  assert.deepEqual(metrics,[true,true,true,true],label);
}
test('Telegram theme works with the existing cabinet and can be turned off', {timeout:90000,skip:!process.env.CHROME_PATH},async t=>{
  const browser = await loadPlaywright().chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  t.after(()=>browser.close());
  async function open(extra={}) {
    const {page:p}=await openPage(browser,{...base,...extra});
    p.setDefaultTimeout(3500);
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    t.after(()=>assert.deepEqual(errors,[]));
    return p;
  }
  const p = await open();
  const posts = [];
  p.on('request',r=>{ if (r.method()==='POST') posts.push(new URL(r.url()).pathname); });
  assert.deepEqual(await visibleTabs(p),styled);
  assert.equal(await p.locator('#bal').innerText(),'1250 кр');
  for (const [width,height] of [[320,568],[360,720],[390,780],[768,1024],[1280,800]]) {
    await p.setViewportSize({width,height});
    await p.evaluate(h=>window.__tgSet({viewportHeight:h,viewportStableHeight:h}),height);
    for (const id of ['gen','tpl','hist','cab']) {
      await click(p,id);
      assert.equal(await p.locator('#tabs [aria-current=page]').getAttribute('data-t'),id);
      await fits(p,id+' '+width);
    }
  }
  for(const cover of ['main','ai','design']) for(const wall of ['night','orbit','dusk']) {
    await p.click('[data-ny-option=cover][value='+cover+']');
    await p.click('[data-ny-option=wall][value='+wall+']');
    assert.equal(await p.locator('html').getAttribute('data-ny-cover'),cover);
    assert.equal(await p.locator('html').getAttribute('data-ny-wall'),wall);
    assert.equal(await p.locator('[data-ny-option][aria-pressed=true]').count(),2);
  }
  await p.reload();
  await visible(p,'.ny-home');
  assert.equal(await p.locator('html').getAttribute('data-ny-cover'),'design');
  assert.equal(await p.locator('html').getAttribute('data-ny-wall'),'dusk');
  await p.evaluate(()=>paintSupportBadge(true));
  await visible(p,'.ny-help.ny-unread');
  await p.click('.ny-help');
  await visible(p,'#supmsg');
  await fits(p,'support');
  await p.click('.ny-wallet');
  await visible(p,'#topbal');
  await click(p,'cab');
  await p.click('[data-ny-link=models]');
  await visible(p,'[data-model]');
  await click(p,'gen');
  await p.fill('#prompt','Вечерние огни');
  await p.click('[data-ny-link=tpl]');
  await p.click('[data-tpl="1"]');
  await visible(p,'#goTpl');
  await click(p,'gen');
  assert.equal(await p.inputValue('#prompt'),'Вечерние огни');
  for (const id of ['text','image','video','music']) {
    await p.click('[data-quick='+id+']');
    await visible(p,'#modelsheet');
    assert.equal(await p.evaluate(()=>chatSheetChip),id);
    await p.click('#sheetclose');
  }
  await click(p,'cab');
  await p.click('.ny-classic');
  assert.deepEqual(await visibleTabs(p),classic);
  await p.reload();
  await visible(p,'.ny-palette');
  assert.deepEqual(await visibleTabs(p),classic);
  await p.click('.ny-palette');
  assert.deepEqual(await visibleTabs(p),styled);
  assert.deepEqual(posts,[]);
  await p.route('**/api/set-model',r=>r.fulfill({json:{success:true,model:r.request().postDataJSON().model}}));
  await p.click('#chatwelcome');
  await p.locator('[data-pick="flash"]').first().click();
  await p.waitForSelector('#modelsheet',{state:'hidden'});
  assert.equal(await p.evaluate(()=>me.current_model),'flash');
  await p.click('#chatmodel');
  await p.locator('[data-pick="nano-banana"]').first().click();
  await p.waitForSelector('#modelsheet',{state:'hidden'});
  assert.deepEqual(posts,['/api/set-model','/api/set-model']);
  await p.fill('#prompt','Обложка студии');
  await p.setInputFiles('#genfile',path.join(publicDir,'cover.jpg'));
  await visible(p,'[data-unchat]');
  assert.deepEqual(posts,['/api/set-model','/api/set-model']);
  await p.click('[data-unchat]');
  // Intercept even the explicit send. This test must never contact a provider.
  await p.route('**/api/generate',r=>r.fulfill({status:400,json:{error:'Тестовый отказ'}}));
  await p.click('#go');
  await visible(p,'[data-chatretry]');
  await p.click('[data-chatretry]');
  assert.equal(await p.inputValue('#prompt'),'Обложка студии');
  assert.equal(posts.filter(s=>s==='/api/generate').length,1);
  for (const file of ['telegram.js','telegram.css']) {
    const match = '**/cabinet/' + file;
    await p.route(match, r=>r.abort());
    await p.reload();
    await visible(p,'#chatwelcome');
    assert.deepEqual(await visibleTabs(p),classic);
    assert.equal(await p.locator('.ny-wallet').count(),0);
    await p.unroute(match);
  }
  await p.context().close();

  const hist=await open({search:'#hist',history:true,tg:{...TG_BASE, platform:'android'}});
  await visible(hist,'.gallery [data-workid]');
  await click(hist,'gen');
  await visible(hist,'.chatfeed [data-workid]');
  await hist.focus('#prompt');
  await hist.setViewportSize({width:390,height:470});
  await hist.evaluate(()=>window.__tgSet({viewportHeight:470}));
  await hist.waitForSelector('html.tg-keys',{state:'attached'});
  await fits(hist,'keyboard');
  await hist.context().close();
  for(const [search,selector] of [['#help','#supmsg'],['#tpl=1','#goTpl'],['?classic=1','#prompt']]) {
    const other=await open({search});
    await visible(other,selector);
    assert.deepEqual(await visibleTabs(other),styled);
    await other.context().close();
  }
  for (const options of [{search:'?cabinet=classic'}, {search:'?tk=501.sig',tg:{platform:'unknown'}},
    {audience:'vk',tg:null,search:'?vk_user_id=77&tk=-77.sig'}]) {
    const plain=await open(options);
    assert.equal(await plain.evaluate(()=>window.nyCabinet || null),null);
    assert.equal(await plain.locator('script[src*="/cabinet/"]').count(),0);
    if (options.audience !== 'vk') assert.deepEqual(await visibleTabs(plain),classic);
    await plain.context().close();
  }
});
