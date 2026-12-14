'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/google-chrome'].find(item => item && fs.existsSync(item));

function freePort() {
  return new Promise(resolve => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function wsConnect(wsUrl) {
  const url = new URL(wsUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(url.port), url.hostname);
    const key = crypto.randomBytes(16).toString('base64');
    let buffer = Buffer.alloc(0);
    let open = false;
    const queue = [];
    const pending = new Map();
    let nextId = 1;
    socket.on('error', reject);
    socket.write([
      `GET ${url.pathname}${url.search} HTTP/1.1`,
      `Host: ${url.host}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
      '\r\n'
    ].join('\r\n'));
    function send(method, params) {
      const id = nextId++;
      const payload = Buffer.from(JSON.stringify({ id, method, params }));
      const mask = crypto.randomBytes(4);
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i] ^ mask[i % 4];
      let header;
      if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
      else {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0xfe;
        header.writeUInt16BE(payload.length, 2);
      }
      socket.write(Buffer.concat([header, mask, masked]));
      return new Promise((done, fail) => pending.set(id, { done, fail }));
    }
    function takeFrames() {
      while (buffer.length >= 2) {
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        if (buffer.length < offset + length) return;
        const opcode = buffer[0] & 0x0f;
        const payload = buffer.subarray(offset, offset + length);
        buffer = buffer.subarray(offset + length);
        if (opcode !== 1) continue;
        let message;
        try { message = JSON.parse(payload.toString()); } catch (error) { continue; }
        if (message.id && pending.has(message.id)) {
          const waiter = pending.get(message.id);
          pending.delete(message.id);
          if (message.error) waiter.fail(new Error(JSON.stringify(message.error)));
          else waiter.done(message.result);
        }
      }
    }
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!open) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        open = true;
        buffer = buffer.subarray(end + 4);
        resolve({ send, socket });
      }
      takeFrames();
    });
  });
}

// Runs inside the same CSP and sandbox as the VK cabinet. No service calls.
function dashboardProbe() {
  try {
    const find = selector => document.querySelector(selector);
    const click = selector => find(selector).click();
    const eq = (v, expected, name) => {
      if (v !== expected) throw Error(name + ' got ' + v + ' expected ' + expected);
    };
    const stress = { ...debtExample, income:100, drop:90, living:10, mortgage:0,
      consumer:0, other:0, cards:0, newpay:0, rise:0 };
    eq(debtMath(stress).stress, 0, 'cash balance');
    eq(debtMath(stress).deficitCover, null, 'no phantom deficit');
    eq(debtMath({...stress, income:0}).pdn, null, 'zero income');
    eq(debtMath({...stress, rise:1, reserve:80}).deficitCover,80,'real deficit');
    const savings = { principal:0.1, monthly:0.2, rate:0, months:12, inflation:0 };
    eq(savingsMath(savings).interest,0,'zero rate');
    eq(savingsMath({...savings,principal:100,monthly:10,months:2,rate:12}).balance,122.11,'month end');
    eq(savingsMath({...savings,months:1.5}),null,'partial month');
    eq(insuranceMath(0.1,0.2,5,0,'conditional',true).total,0.2,'decimal insurance');
    eq(insuranceMath(100,10,200,100,'conditional',true).payout,0,'threshold equality');
    eq(insuranceMath(100,10,60,20,'absolute',true).own,40,'deductible and limit');
    eq(insuranceMath(100,10,500,0,'conditional',false).total,110,'excluded event');
    const estimate = { hours:10, rate:25, margin:20, reserve:10, capacity:5, direct:5 };
    eq(estimateMath(estimate).price,350,'quoted price');
    eq(estimateMath({...estimate,capacity:1e-320}),null,'duration overflow');
    eq(estimateMath({...estimate,margin:100}),null,'unreachable margin');
    const price = {price:200,rate:20,other:100,target:50,discount:25};
    eq(priceMath(price).discountedMargin,20,'discount');
    eq(priceThreshold(price,50),187.5,'threshold');
    eq(priceMath({...price,rate:100}),null,'commission');
    const ads = {clicks:100,leads:20,paid:10,returns:2,price:100,variable:50,loss:25,budget:160,fixed:30};
    eq(campaignMath(ads).net,160,'returns');
    eq(campaignThreshold(ads),5,'orders round up');
    eq(campaignMath({...ads,returns:11}),null,'invalid funnel');
    eq(contrastMath('#ffffff','#000000'),21,'black and white');
    eq(contrastMath('#777777','#ffffff')<4.5,true,'no rounding before comparison');
    eq(contrastMath('invalid','#ffffff'),null,'invalid color');
    eq(lab92Math('economy',{price:10,model:5,other:2,fixed:10,orders:6}).breakEven,4,'break even');
    const queue = {rpm:60,tpm:90000,tokens:2000,reserve:80,incoming:80,minutes:5,initial:0};
    eq(lab92Math('queue',queue).backlog,220,'queue');
    const slo = {total:100,bad:1,target:99,extra:0,window:0,windowBad:0};
    eq(lab92Math('slo',slo).met,true,'SLO at boundary');
    eq(lab92Math('slo',{...slo,extra:1}).met,false,'SLO exceeded');
    click('.nav [data-page=tools]');
    const keys = Array.from(document.querySelectorAll('[data-tool]'), b => b.dataset.tool);
    eq(keys.length,14,'number of tools');
    eq(find('[data-calc]'),null,'no unwanted fields in directory');
    for (const key of keys) {
      click('[data-tool="'+key+'"]');
      eq(find('[data-lab]').dataset.lab,key,'detail');
      eq(lessons.some(l => l.id===find('[data-lesson]').dataset.lesson),true,'lesson '+key);
      if (key==='profit') eq(find('#profit').textContent,rub(450),'profit');
      if (key==='ads') {
        eq(find('#cpa').textContent,'CPA '+rub(250),'CPA');
        find('#leads').value='0';
        find('#leads').dispatchEvent(new Event('input',{bubbles:true}));
        eq(find('#cpa').textContent,'CPA —','no leads');
      }
      if (key==='grid') eq(find('[data-grid38-result]').textContent.includes('Колонок: 2'),true,'grid');
      if (key==='form') {
        click('[data-formlab-action=send]');
        click('[data-formlab-action=send]');
        eq(find('[data-formlab-count]').textContent,'1','no duplicate');
      }
      if (key==='estimate') renderEstimate();
      eq(/NaN|Infinity|undefined/.test(find('.desk-lab').innerText),false,key);
      click('[data-tools-back]');
    }
    click('.nav [data-page=catalog]');
    click('[data-chunk="1"]');
    const id = find('[data-lesson]').dataset.lesson;
    click('[data-lesson]');
    click('[data-return]');
    eq(find('[data-lesson]').dataset.lesson,id,'return to page');
    click('.nav [data-page=home]');
    return 'ok';
  } catch (e) { return e.message + ' ' + e.stack; }
}


test('student text keeps lesson boundaries and omits production notes', async () => {
  const html = (await require('../academy/page').build()).toString('utf8');
  const lessons = JSON.parse(html.split('const lessons=')[1].split(';\nconst FACULTY_ART=')[0]);
  assert.equal(lessons.length, 262);
  for (const item of lessons) {
    assert.doesNotMatch(item.scope || '', /редакция \d|версия 1\.0|поисковым выдержкам|не загрузил|не открыл|проверен[аоы]? 12\.12/iu, item.id);
  }
  assert.doesNotMatch(html, /редакци[ия] 96|при подготовке урока|в момент подготовки урока|в момент подготовки не открылась|в актуальных поисковых выдержках|политика действующей кафедры|архитектура самой кафедры|только в этом браузере, без аккаунта/iu);
  assert.ok(lessons.some(l => l.scope?.includes('налоговую или юридическую консультацию')));
  assert.ok(lessons.some(l => l.scope?.includes('структуру ответа')));
  assert.ok(html.includes('Несохранённые изменения этой вкладки будут потеряны'));
});

test('full academy opens in Chromium from the cabinet srcdoc', { timeout: 60000, skip: chrome ? false : 'нет google-chrome' }, async () => {
  const host = fs.readFileSync(path.join(__dirname, '../academy/host.js'), 'utf8');
  const marker = "return '<script>window.__academyBoot=' + boot + '";
  const at = host.indexOf(marker);
  assert.ok(at > 0);
  const end = host.indexOf("';", at + marker.length);
  const expr = host.slice(at + 'return '.length, end + 1);
  const boot = JSON.stringify({ state: { done: {}, saved: {}, checks: {}, answers: {} }, revision: 0 })
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const snippet = new Function('boot', 'return ' + expr)(boot);
  assert.equal(snippet.endsWith('</script>'), true);
  const html = (await require('../academy/page').build()).toString('utf8');
  const srcdoc = html.replace('<!--NY_ACADEMY_BOOT-->', snippet).replace('</body>', `<script>
var nyApp = document.getElementById('app');
var nyActive = document.querySelector('.nav button.active');
parent.postMessage({
  type: 'ny-probe',
  app: nyApp ? nyApp.innerText.slice(0, 160) : '',
  active: nyActive ? nyActive.textContent : '',
  sync: (document.getElementById('academy-sync') || {}).textContent || '',
  probe: (${dashboardProbe.toString()})(),
  err: window.__nyErr || ''
}, '*');
</script></body>`).replace('<body>', `<body><script>
window.addEventListener('error', function (event) {
  window.__nyErr = (window.__nyErr ? window.__nyErr + ' | ' : '') + (event.message || 'error');
});
</script>`);
  const parent = `<!doctype html><meta charset="utf-8"><title>waiting</title>
<iframe id="frame" title="Кафедра" sandbox="allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox"></iframe>
<script>
window.addEventListener('message', function (event) {
  if (!event.data || event.data.type !== 'ny-probe') return;
  document.documentElement.dataset.probe = JSON.stringify(event.data);
});
fetch('/academy').then(function (response) { return response.text(); }).then(function (html) {
  document.getElementById('frame').srcdoc = html;
});
</script>`;
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(req.url === '/academy' ? srcdoc : parent);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const debugPort = await freePort();
  const profile = fs.mkdtempSync('/tmp/academy-chrome-');
  const child = spawn(chrome, [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--remote-allow-origins=*',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${port}/`
  ], { stdio: 'ignore' });
  try {
    let page = null;
    const started = Date.now();
    while (!page && Date.now() - started < 15000) {
      page = await new Promise(resolve => {
        const req = http.get(`http://127.0.0.1:${debugPort}/json/list`, res => {
          let body = '';
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => {
            try {
              const list = JSON.parse(body);
              resolve(list.find(item => item.type === 'page' && item.webSocketDebuggerUrl) || null);
            } catch (error) { resolve(null); }
          });
        });
        req.on('error', () => resolve(null));
      });
      if (!page) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(page, 'Chromium не открыл страницу');
    const ws = await wsConnect(page.webSocketDebuggerUrl);
    await ws.send('Runtime.enable');
    let report = null;
    while (Date.now() - started < 40000) {
      const value = await Promise.race([
        ws.send('Runtime.evaluate', {
          expression: 'document.documentElement.dataset.probe || ""',
          returnByValue: true
        }),
        new Promise(resolve => setTimeout(() => resolve(null), 5000))
      ]);
      if (value && value.result && value.result.value) {
        report = JSON.parse(value.result.value);
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    ws.socket.end();
    assert.ok(report, 'Полная Кафедра не прислала результат из srcdoc');
    assert.equal(report.probe, 'ok');
    assert.equal(report.err, '');
    assert.match(report.app, /обучение|урок/iu);
    assert.equal(report.active, 'Главная');
    assert.equal(report.sync, 'Прогресс загружен');
  } finally {
    child.kill('SIGKILL');
    server.close();
  }
});
