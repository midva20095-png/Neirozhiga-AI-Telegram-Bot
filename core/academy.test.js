'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const A=require('./academy');const catalog=require('../academy/catalog.json');
const id=Object.keys(catalog)[0];const complete=()=>({done:{[id]:true},saved:{},checks:{[id]:Object.fromEntries(Array.from({length:catalog[id].checks},(_,i)=>[i,true]))},answers:{[id]:Object.fromEntries(catalog[id].correct.map((v,i)=>[i,v]))}});
// Mock PostgreSQL protocol only, NOT proof of actual isolation at the SQL engine.
function fakePool(){const data=new Map();let lock=Promise.resolve();const pool={data,blocked:new Set(),async query(q,p=[]){if(q.includes('CREATE TABLE'))return {rows:[]};if(q.includes('SELECT blocked'))return {rows:[{blocked:pool.blocked.has(p[0])}]};if(q.includes('SELECT progress'))return {rows:data.has(p[0])?[structuredClone(data.get(p[0]))]:[]};throw Error(q);},async connect(){let release,copy,closed=false;return {async query(q,p=[]){if(q==='BEGIN'){const previous=lock;lock=new Promise(r=>release=r);await previous;copy=structuredClone(data);return {rows:[]};}if(q==='ROLLBACK'||q==='COMMIT'){if(q==='COMMIT'){data.clear();for(const [k,v] of copy)data.set(k,v);}if(!closed){closed=true;release();}return {rows:[]};}if(q.startsWith('INSERT')){if(!copy.has(p[0]))copy.set(p[0],{progress:JSON.parse(p[1]),revision:0});return {rows:[]};}if(q.startsWith('SELECT'))return {rows:[structuredClone(copy.get(p[0]))]};if(q.startsWith('UPDATE')){const row={progress:JSON.parse(p[1]),revision:copy.get(p[0]).revision+1};copy.set(p[0],row);return {rows:[structuredClone(row)]};}throw Error(q);},release(){if(!closed&&release){closed=true;release();}}};}};return pool;}
const memberMock=(response=1)=>{let calls=[];return {calls,vk:{clubGroupId:()=> '214554778',communityList:()=>[{id:'214554778',token:'fake-club-key'},{id:'999',token:'wrong-key'}]},axios:{async post(url,body,opt){calls.push({url,body:new URLSearchParams(body),opt});return {data:{response}};}}};};
test('catalog has 262 stable lessons, correct answers and check boundaries',()=>{assert.equal(Object.keys(catalog).length,262);for(const x of Object.values(catalog)){assert.equal(x.answers.length,x.correct.length);assert.ok(x.correct.every((v,i)=>v>=0&&v<x.answers[i]));assert.ok(x.checks>0);}});
test('valid completion canonical',()=>assert.deepEqual(A.canonical(complete()),complete()));
test('forged completion rejected',()=>assert.throws(()=>A.canonical({...A.empty(),done:{[id]:true}}),/lesson_incomplete/));
test('unknown lesson rejected',()=>assert.throws(()=>A.canonical({...A.empty(),saved:{made_up:true}}),/unknown_lesson/));
test('invalid index and answer rejected',()=>{assert.throws(()=>A.canonical({...A.empty(),checks:{[id]:{'-1':true}}}),/invalid_index/);assert.throws(()=>A.canonical({...A.empty(),answers:{[id]:{0:999}}}),/invalid_answer/);});
test('no foreign XP or user id accepted',()=>assert.throws(()=>A.canonical({...A.empty(),xp:999999}),/invalid_progress/));
test('explicit false favorite normalized',()=>assert.deepEqual(A.canonical({...A.empty(),saved:{[id]:false}}),A.empty()));
test('database read empty and persistent across adapter instances',async()=>{const p=fakePool();assert.equal((await A.read(p,'-1')).revision,0);assert.equal((await A.save(p,'-1',0,complete())).revision,1);assert.deepEqual((await A.read(p,'-1')).state,complete());});
test('separate accounts',async()=>{const p=fakePool();await A.save(p,'-1',0,complete());assert.deepEqual((await A.read(p,'-2')).state,A.empty());});
test('same payload after lost response is idempotent',async()=>{const p=fakePool();await A.save(p,'-1',0,complete());assert.equal((await A.save(p,'-1',0,complete())).revision,1);});
test('stale revision does not overwrite new version',async()=>{const p=fakePool();await A.save(p,'-1',0,complete());assert.equal((await A.save(p,'-1',0,{...A.empty(),saved:{[id]:true}})).conflict,true);assert.deepEqual((await A.read(p,'-1')).state,complete());});
test('concurrent writes with same revision produce one winner (mock lock)',async()=>{const p=fakePool();const a=complete(),b={...A.empty(),saved:{[id]:true}};const results=await Promise.all([A.save(p,'-1',0,a),A.save(p,'-1',0,b)]);assert.equal(results.filter(r=>r.conflict).length,1);assert.equal((await A.read(p,'-1')).revision,1);});
test('invalid write rolled back',async()=>{const p=fakePool();await assert.rejects(A.save(p,'-1',0,{...A.empty(),done:{[id]:true}}),/lesson_incomplete/);assert.equal(p.data.size,0);});
test('reset requires current revision and clears progress',async()=>{const p=fakePool();await A.save(p,'-1',0,complete());assert.equal((await A.save(p,'-1',0,A.empty())).conflict,true);assert.equal((await A.save(p,'-1',1,A.empty())).revision,2);assert.deepEqual((await A.read(p,'-1')).state,A.empty());});
test('completed lesson may be reviewed without losing XP',async()=>{const p=fakePool();await A.save(p,'-1',0,complete());const next=complete();next.answers[id][0]=(next.answers[id][0]+1)%catalog[id].answers[0];assert.equal((await A.save(p,'-1',1,next)).revision,2);});
test('VK membership uses existing club and positive VK id; cached and coalesced',async()=>{const m=memberMock();let now=0;const member=A.createMembership(m.vk,m.axios,()=>now);assert.deepEqual(await Promise.all([member('-123'),member('-123')]),[true,true]);assert.equal(m.calls.length,1);assert.equal(m.calls[0].body.get('group_id'),'214554778');assert.equal(m.calls[0].body.get('user_id'),'123');assert.equal(m.calls[0].body.get('access_token'),'fake-club-key');assert.equal(m.calls[0].body.get('v'),'5.199');await member('-123');assert.equal(m.calls.length,1);now=60001;await member('-123');assert.equal(m.calls.length,2);});
test('nonmember denied',async()=>{const m=memberMock(0);assert.equal(await A.createMembership(m.vk,m.axios)('-123'),false);});
test('VK error or wrong token config is not membership',async()=>{const m=memberMock(2);await assert.rejects(A.createMembership(m.vk,m.axios)('-123'),/membership_unavailable/);await assert.rejects(A.createMembership({...m.vk,communityList:()=>[]},m.axios)('-123'),/membership_unavailable/);});
function harness(pool,member=1){const routes=new Map(),m=memberMock(member),app={get(url,...f){routes.set('GET '+url,f);},post(url,...f){routes.set('POST '+url,f);}};const auth=(req,res,next)=>{if(!req.userId)return res.status(401).json({error:'auth_required'});next();};A.mount(app,{db:{pool},vk:m.vk,axios:m.axios,requireUser:auth});async function run(method,route,userId,body){let result;const r={code:200,headers:{},status(n){this.code=n;return this;},json(value){result={status:this.code,value,headers:this.headers};},set(k,v){this.headers[k]=v;return this;},type(){return this;},end(page){this.json({bytes:page.length});}};const steps=routes.get(method+' '+route);const req={userId,body,path:route};let index=0;function dispatch(){const fn=steps[index++];if(!fn)return Promise.resolve();return new Promise((resolve,reject)=>{let continued=false,settled=false;const finish=()=>{if(!settled){settled=true;resolve();}};try{const out=fn(req,r,()=>{continued=true;Promise.resolve(dispatch()).then(finish,reject);});Promise.resolve(out).then(()=>{if(!continued)finish();},reject);}catch(error){reject(error);}});}await dispatch();return result;}return {run,m};}
test('routes enforce auth, VK identity, subscriber, blocked and private content',async()=>{const p=fakePool();let h=harness(p);assert.equal((await h.run('GET','/api/academy/content',null)).status,401);assert.equal((await h.run('GET','/api/academy/content','123')).status,403);p.blocked.add('-4');assert.equal((await h.run('GET','/api/academy/content','-4')).status,403);assert.equal((await harness(p,0).run('GET','/api/academy/content','-1')).status,403);const ok=await h.run('GET','/api/academy/content','-1');assert.equal(ok.status,200);assert.equal(ok.headers['Cache-Control'],'no-store');assert.ok(ok.value.bytes>10e6);});
test('routes use verified user, never body account and return revision conflict',async()=>{const h=harness(fakePool());assert.equal((await h.run('POST','/api/academy/progress','-1',{revision:0,state:complete(),user_id:'-2'})).status,400);assert.equal((await h.run('POST','/api/academy/progress','-1',{revision:0,state:complete()})).value.revision,1);assert.equal((await h.run('GET','/api/academy/progress','-2')).value.revision,0);assert.equal((await h.run('POST','/api/academy/progress','-1',{revision:0,state:A.empty()})).status,409);});

test('all 262 complete lessons fit request limit',()=>{const value=A.empty();for(const [id,l] of Object.entries(catalog)){value.done[id]=value.saved[id]=true;value.checks[id]=Object.fromEntries(Array.from({length:l.checks},(_,i)=>[i,true]));value.answers[id]=Object.fromEntries(l.correct.map((v,i)=>[i,v]));}assert.equal(Object.keys(A.canonical(value).done).length,262);assert.ok(Buffer.byteLength(JSON.stringify(value))<256*1024);});

test('migration does not touch existing tables or reference users', () => {
  const sql = A.migrationSql();
  assert.equal(sql.includes('REFERENCES'), false);
  assert.equal(sql.includes('users'), false);
  assert.equal(sql.includes('CREATE TABLE IF NOT EXISTS academy_progress'), true);
  const db = fs.readFileSync(require('node:path').join(__dirname, 'db.js'), 'utf8');
  const bot = fs.readFileSync(require('node:path').join(__dirname, 'bot.js'), 'utf8');
  const index = fs.readFileSync(require('node:path').join(__dirname, '../index.js'), 'utf8');
  const page = fs.readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8');
  assert.equal(db.includes("require('./academy')"), false);
  assert.equal(bot.includes('academy'), false);
  assert.equal(index.includes('academy'), false);
  assert.equal(page.includes('data-ny-academy'), false);
});

test('boot script closes before the rest of the academy page', () => {
  const host = fs.readFileSync(require('node:path').join(__dirname, '../academy/host.js'), 'utf8');
  const marker = "return '<script>window.__academyBoot=' + boot + '";
  const at = host.indexOf(marker);
  assert.ok(at > 0);
  const end = host.indexOf("';", at + marker.length);
  const expr = host.slice(at + 'return '.length, end + 1);
  const boot = JSON.stringify({ state: A.empty(), revision: 0 });
  const snippet = new Function('boot', 'return ' + expr)(boot);
  const page = snippet + '<main id="app"></main>';
  const close = page.toLowerCase().indexOf('</script>');
  assert.ok(close > 0);
  assert.ok(page.indexOf('<main') > close);
  assert.equal(snippet.includes('<\\/script>'), false);
});

test('ninth academy request is refused before the database', async () => {
  const http = require('node:http');
  const express = require('express');
  let entered = 0;
  let open;
  const blocked = new Promise(resolve => { open = resolve; });
  const pool = {
    async query(q) {
      if (String(q).includes('SELECT blocked')) {
        entered += 1;
        await blocked;
        return { rows: [{ blocked: true }] };
      }
      return { rows: [] };
    },
    async connect() { throw new Error('save should not start'); }
  };
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  A.mount(app, {
    pool,
    vk: memberMock().vk,
    axios: memberMock().axios,
    requireUser: (req, res, next) => { req.userId = '-7'; next(); }
  });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const body = JSON.stringify({ revision: 0, state: A.empty() });
  async function post() {
    const response = await fetch(`http://127.0.0.1:${port}/api/academy/progress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
      body
    });
    return response.status;
  }
  try {
    const finished = [];
    const pending = Promise.all(Array.from({ length: 9 }, async () => {
      const status = await post();
      finished.push(status);
      return status;
    }));
    // Reaching the eighth handler and receiving the ninth response are separate events.
    const started = Date.now();
    while (entered < 8 || finished.length === 0) {
      if (Date.now() - started > 3000) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(entered, 8);
    assert.deepEqual(finished, [503]);
    open();
    const statuses = await pending;
    assert.equal(statuses.filter(status => status === 503).length, 1);
    assert.equal(statuses.filter(status => status === 403).length, 8);
  } finally {
    open();
    server.close();
  }
});

test('chunked academy body stops at 256 KB before the shared parser', async () => {
  require('./test-secrets');
  const http = require('node:http');
  const { startWebApp } = require('../ui_modules/webapp_server');
  const previous = process.env.ACADEMY_ENABLED;
  process.env.ACADEMY_ENABLED = '1';
  const app = startWebApp({ listen: false });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  function send(path, chunks) {
    return new Promise(resolve => {
      const req = http.request({
        host: '127.0.0.1', port, path, method: 'POST',
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' }
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      for (const chunk of chunks) req.write(chunk);
      req.end();
    });
  }
  const tooBig = await send('/api/academy/progress', [Buffer.alloc(200 * 1024, 0x61), Buffer.alloc(80 * 1024, 0x61)]);
  const slash = await send('/api/academy/progress/', [Buffer.alloc(200 * 1024, 0x61), Buffer.alloc(80 * 1024, 0x61)]);
  const upper = await send('/API/Academy/Progress', [Buffer.alloc(200 * 1024, 0x61), Buffer.alloc(80 * 1024, 0x61)]);
  const small = await send('/api/academy/progress', [Buffer.from('{"revision":0}')]);
  const slashSmall = await send('/api/academy/Progress/', [Buffer.from('{"revision":0}')]);
  const other = await send('/api/vk/session', [Buffer.from('{"launch":1}')]);
  assert.equal(tooBig, 413);
  assert.equal(slash, 413);
  assert.equal(upper, 413);
  assert.equal(small, 401);
  assert.equal(slashSmall, 401);
  assert.notEqual(other, 413);
  server.close();
  if (previous == null) delete process.env.ACADEMY_ENABLED;
  else process.env.ACADEMY_ENABLED = previous;
  await A.closePools();
});

test('disabled academy is absent from the running app and an enabled mount stays inside the web app', async () => {
  require('./test-secrets');
  const { startWebApp } = require('../ui_modules/webapp_server');
  function paths(app) {
    return (app._router && app._router.stack || []).filter(layer => layer.route).map(layer => Object.keys(layer.route.methods)[0] + ' ' + layer.route.path);
  }
  const previous = process.env.ACADEMY_ENABLED;
  delete process.env.ACADEMY_ENABLED;
  const off = startWebApp({ listen: false });
  assert.equal(paths(off).some(item => item.includes('/api/academy')), false);
  process.env.ACADEMY_ENABLED = '1';
  const on = startWebApp({ listen: false });
  const list = paths(on);
  assert.equal(list.includes('get /api/academy/content'), true);
  assert.equal(list.includes('get /api/academy/progress'), true);
  assert.equal(list.includes('post /api/academy/progress'), true);
  assert.equal(list.includes('get /api/me'), true);
  assert.equal(list.includes('post /api/vk/pay'), true);
  if (previous == null) delete process.env.ACADEMY_ENABLED;
  else process.env.ACADEMY_ENABLED = previous;
  await A.closePools();
});

test('ninth academy request does not reach PostgreSQL or VK', async () => {
  const http = require('node:http');
  const express = require('express');
  let sql = 0;
  let vk = 0;
  let releaseVk;
  const vkHold = new Promise(resolve => { releaseVk = resolve; });
  const pool = {
    async query() {
      sql += 1;
      return { rows: [{ blocked: false }] };
    },
    async connect() { throw new Error('save should not start'); }
  };
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  A.mount(app, {
    pool,
    vk: memberMock().vk,
    axios: { async post() { vk += 1; await vkHold; return { data: { response: 0 } }; } },
    requireUser: (req, res, next) => { req.userId = req.headers['x-test-user']; next(); }
  });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const body = JSON.stringify({ revision: 0, state: A.empty() });
  const finished = [];
  try {
    const pending = Promise.all(Array.from({ length: 9 }, (_, index) => fetch(`http://127.0.0.1:${port}/api/academy/progress`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        'x-test-user': String(-(index + 1))
      },
      body
    }).then(response => { finished.push(response.status); return response.status; })));
    const started = Date.now();
    while (sql < 8 || vk < 8 || finished.length === 0) {
      if (Date.now() - started > 3000) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(sql, 8);
    assert.equal(vk, 8);
    assert.deepEqual(finished, [503]);
    releaseVk();
    const statuses = await pending;
    assert.equal(statuses.filter(status => status === 503).length, 1);
    assert.equal(statuses.filter(status => status === 403).length, 8);
    assert.equal(vk, 8);
  } finally {
    releaseVk();
    server.close();
  }
});

test('closing the academy aborts every in-flight request', async () => {
  const vm = require('node:vm');
  const host = fs.readFileSync(require('node:path').join(__dirname, '../academy/host.js'), 'utf8');
  const signals = [];
  const parts = {
    '[data-academy-close]': { onclick: null, focus() {} },
    '[role=status]': { textContent: '', after() {} },
    '[data-academy-retry]': { hidden: true, onclick: null },
    iframe: { hidden: true, srcdoc: '', contentWindow: {} }
  };
  const root = {
    style: {},
    removed: false,
    setAttribute() {},
    append() {},
    remove() { root.removed = true; },
    querySelector(sel) { return parts[sel]; }
  };
  const listeners = {};
  const windowListeners = {};
  let created = 0;
  const sandbox = {
    AbortController,
    setTimeout,
    clearTimeout,
    Promise,
    JSON,
    Number,
    String,
    Object,
    Error,
    console,
    fetch(url, opts) {
      signals.push(opts.signal);
      return new Promise((resolve, reject) => {
        const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (opts.signal.aborted) fail();
        else opts.signal.addEventListener('abort', fail, { once: true });
      });
    },
    authHeaders() { return { 'X-User-Token': 'tok' }; },
    me: { user_id: -5, blocked: false },
    isVk() { return true; },
    document: {
      body: { append() {} },
      addEventListener(type, fn) { listeners[type] = fn; },
      createElement() {
        created += 1;
        if (created === 1) return root;
        return { style: {}, textContent: '', type: '', onclick: null, remove() {}, focus() {}, setAttribute() {} };
      }
    },
    window: {
      __nyApi: 'http://127.0.0.1',
      addEventListener(type, fn) { windowListeners[type] = fn; },
      removeEventListener(type) { delete windowListeners[type]; }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(host, sandbox);
  listeners.click({ preventDefault() {}, target: { closest() { return { focus() {} }; } } });
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  windowListeners.message({
    source: parts.iframe.contentWindow,
    origin: 'null',
    data: { type: 'ny-academy-save', id: 1, revision: 0, state: { done: {}, saved: {}, checks: {}, answers: {} } }
  });
  assert.equal(signals.length, 3);
  parts['[data-academy-close]'].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signals.every(signal => signal.aborted), true);
  assert.equal(root.removed, true);
});

test('closing the academy aborts a download after the headers arrived', async () => {
  const vm = require('node:vm');
  const host = fs.readFileSync(require('node:path').join(__dirname, '../academy/host.js'), 'utf8');
  const signals = [];
  let reads = 0;
  const parts = {
    '[data-academy-close]': { onclick: null, focus() {} },
    '[role=status]': { textContent: '', after() {} },
    '[data-academy-retry]': { hidden: true, onclick: null },
    iframe: { hidden: true, srcdoc: '', contentWindow: {} }
  };
  const root = {
    style: {}, removed: false, setAttribute() {}, append() {},
    remove() { root.removed = true; },
    querySelector(sel) { return parts[sel]; }
  };
  const listeners = {};
  let created = 0;
  const sandbox = {
    AbortController, setTimeout, clearTimeout, Promise, JSON, Number, String, Object, Error, console,
    fetch(url, opts) {
      signals.push(opts.signal);
      const wait = () => new Promise((resolve, reject) => {
        reads += 1;
        const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (opts.signal.aborted) fail();
        else opts.signal.addEventListener('abort', fail, { once: true });
      });
      return Promise.resolve({ ok: true, text: wait, json: wait });
    },
    authHeaders() { return { 'X-User-Token': 'tok' }; },
    me: { user_id: -5, blocked: false },
    isVk() { return true; },
    document: {
      body: { append() {} },
      addEventListener(type, fn) { listeners[type] = fn; },
      createElement() {
        created += 1;
        if (created === 1) return root;
        return { style: {}, textContent: '', type: '', onclick: null, remove() {}, focus() {}, setAttribute() {} };
      }
    },
    window: { __nyApi: 'http://127.0.0.1', addEventListener() {}, removeEventListener() {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(host, sandbox);
  listeners.click({ preventDefault() {}, target: { closest() { return { focus() {} }; } } });
  const started = Date.now();
  while (reads < 1) {
    if (Date.now() - started > 1000) break;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(reads, 1);
  assert.equal(signals.every(signal => signal.aborted), false);
  parts['[data-academy-close]'].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signals.length, 2);
  assert.equal(signals.every(signal => signal.aborted), true);
  assert.equal(root.removed, true);
});

test('academy limit starts before requireUser and frees a dropped client', async () => {
  const http = require('node:http');
  const express = require('express');
  let checks = 0;
  let releaseHold;
  const hold = new Promise(resolve => { releaseHold = resolve; });
  const pool = {
    async query() { return { rows: [{ blocked: true }] }; },
    async connect() { throw new Error('save should not start'); }
  };
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  A.mount(app, {
    pool,
    vk: memberMock().vk,
    axios: memberMock().axios,
    async requireUser(req, res, next) {
      checks += 1;
      await hold;
      if (req.destroyed || res.writableEnded) return;
      req.userId = '-7';
      next();
    }
  });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const body = JSON.stringify({ revision: 0, state: A.empty() });
  const sockets = [];
  const statuses = [];
  function post() {
    return new Promise(resolve => {
      const req = http.request({
        host: '127.0.0.1', port, path: '/api/academy/progress', method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }
      }, res => {
        res.resume();
        res.on('end', () => { req.done = true; statuses.push(res.statusCode); resolve(res.statusCode); });
      });
      req.on('error', () => { req.done = true; resolve(0); });
      req.end(body);
      sockets.push(req);
    });
  }
  try {
    const first = Promise.all(Array.from({ length: 9 }, post));
    const started = Date.now();
    while (checks < 8 || !statuses.includes(503)) {
      if (Date.now() - started > 1000) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(checks, 8);
    assert.equal(statuses.includes(503), true);
    sockets.find(socket => !socket.done).destroy();
    let retry;
    const retryStarted = Date.now();
    while (checks < 9) {
      if (Date.now() - retryStarted > 1000) break;
      retry = post();
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(checks, 9);
    releaseHold();
    await Promise.race([
      Promise.allSettled([retry, first]),
      new Promise(resolve => setTimeout(resolve, 1000))
    ]);
  } finally {
    releaseHold();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close();
  }
});
