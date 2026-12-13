'use strict';
require('./test-secrets');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { once } = require('node:events');
const auth = require('./auth');
const academy = require('./academy');
const { startWebApp } = require('../ui_modules/webapp_server');
const { withAcademy } = require('../academy/cabinet');

const plain = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const host = fs.readFileSync(path.join(__dirname, '../academy/host.js'), 'utf8');

async function start(t, enabled) {
  const previous = process.env.ACADEMY_ENABLED;
  process.env.ACADEMY_ENABLED = enabled ? '1' : '0';
  t.after(async () => {
    if (previous == null) delete process.env.ACADEMY_ENABLED;
    else process.env.ACADEMY_ENABLED = previous;
    await academy.closePools();
  });
  const server = startWebApp({ listen: false }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test('Кабинет из переписки ВК использует один модуль для всех трёх сообществ', async t => {
  const base = await start(t, true);
  const tk = auth.signUserId('-42');
  const door = await (await fetch(base + '/vk.html')).text();
  const script = door.match(/<script>([\s\S]+?)<\/script>/)[1];
  for (const id of ['214554778', '230706467', '233239057']) {
    let url;
    const search = '?tk=' + tk + '&vk_group_id=' + id + '&goal=hist';
    vm.runInNewContext(script, { URLSearchParams, location: { search, hash: '', replace(v) { url = new URL(v, base); } } });
    assert.equal(url.searchParams.get('tk'), tk);
    assert.equal(url.searchParams.get('vk_group_id'), id);
    assert.equal(url.hash, '#hist');
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    assert.equal((await res.text()) === withAcademy(plain), true);
  }
});

test('Подписанный запуск VK и ссылка из чата открывают тот же кабинет', async t => {
  const base = await start(t, true);
  const previous = process.env.VK_APP_SECRET;
  t.after(() => {
    if (previous == null) delete process.env.VK_APP_SECRET;
    else process.env.VK_APP_SECRET = previous;
  });
  process.env.VK_APP_SECRET = crypto.randomBytes(32).toString('hex');
  const q = 'vk_app_id=54901511&vk_group_id=214554778&vk_user_id=42';
  const sign = crypto.createHmac('sha256', process.env.VK_APP_SECRET).update(q).digest('base64url');
  const res = await fetch(base + '/?v=25&' + q + '&sign=' + sign);
  assert.equal((await res.text()) === withAcademy(plain), true);
});

test('Без ВК, по ссылке Telegram и без верной подписи страница остаётся исходной', async t => {
  const base = await start(t, true);
  for (const query of ['', '?tk=' + auth.signUserId(42), '?vk_group_id=214554778',
    '?tk=-42.invalid', '?vk_user_id=42&vk_app_id=54901511&sign=invalid']) {
    const res = await fetch(base + '/' + query);
    assert.equal(res.status, 200);
    assert.equal((await res.text()) === plain, true);
  }
});

test('При выключенной Кафедре даже подписанная ссылка ВК отдаёт исходную страницу', async t => {
  const base = await start(t, false);
  const res = await fetch(base + '/?tk=' + auth.signUserId('-42'));
  assert.equal((await res.text()) === plain, true);
});

test('Одна кнопка после перерисовок. Окно по ссылке из чата работает без __nyApi', () => {
  for (const api of [undefined, 'https://example.test']) {
    const listeners = {};
    const requests = [];
    const parts = { 'iframe': {}, '[role=status]': {}, '[data-academy-retry]': {},
      '[data-academy-close]': { focus() {} } };
    const ctx = {
      viewCab: () => '<div>Кабинет</div>',
      window: { __nyApi: api, addEventListener() {}, removeEventListener() {} },
      isVk: () => true, me: { user_id: '-42' }, authHeaders: () => ({ 'X-User-Token': 'test' }),
      AbortController, setTimeout, clearTimeout,
      document: {
        addEventListener(k, fn) { listeners[k] = fn; }, body: { append() {} },
        createElement() { return { style: {}, setAttribute() {}, remove() {}, querySelector: k => parts[k] }; }
      },
      fetch(url, options) {
        requests.push([url, options.headers['X-User-Token']]);
        return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('closed'))));
      }
    };
    vm.runInNewContext(host, ctx);
    for (let i = 0; i < 3; i++) assert.equal(ctx.viewCab().split('data-ny-academy').length, 2);
    assert.deepEqual(requests, []);
    const click = () => listeners.click({ preventDefault() {}, target: { closest: () => ({ focus() {} }) } });
    click();
    click();
    assert.deepEqual(requests, [['/api/academy/content', 'test'], ['/api/academy/progress', 'test']]);
    parts['[data-academy-close]'].onclick();
    ctx.me = { user_id: '42' };
    assert.doesNotMatch(ctx.viewCab(), /data-ny-academy/);
    ctx.me = { user_id: '-42', blocked: true };
    assert.doesNotMatch(ctx.viewCab(), /data-ny-academy/);
    ctx.me = null;
    assert.doesNotMatch(ctx.viewCab(), /data-ny-academy/);
  }
});
