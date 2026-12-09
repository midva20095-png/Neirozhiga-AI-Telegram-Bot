require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./admin-core');

test('esc кодирует апостроф и угловые скобки', () => {
  assert.equal(core.esc(`<a href="x" title='y'>&`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
  assert.equal(core.numId('42'), 42);
  assert.equal(core.numId('-15'), -15);
  assert.equal(core.numId('12abc'), null);
  assert.equal(core.numId('1.5'), null);
});

test('вкладка и место восстанавливаются из сессии и хеша', () => {
  const tg = core.restorePlace({ tokenOk: true, place: 'tg', hash: '#journal' });
  assert.equal(tg.mode, 'cabinet');
  assert.equal(tg.tab, 'journal');
  const noAssist = core.restorePlace({ tokenOk: true, place: 'tg', hash: '#assist' });
  assert.equal(noAssist.tab, 'stats');
  const shared = core.restorePlace({ tokenOk: true, place: 'vk', home: 'shared', hash: '#assist' });
  assert.equal(shared.mode, 'cabinet');
  assert.equal(shared.tab, 'assist');
  const banana = core.restorePlace({ tokenOk: true, place: 'vk', home: '233239057', homes: [{ id: '233239057' }], hash: '#donut' });
  assert.equal(banana.mode, 'cabinet');
  assert.equal(banana.tab, 'home');
  const bananaUsers = core.restorePlace({ tokenOk: true, place: 'vk', home: '233239057', homes: [{ id: '233239057' }], hash: '#users' });
  assert.equal(bananaUsers.tab, 'users');
  const home = core.restorePlace({ tokenOk: true, place: 'vk', home: '15', homes: [{ id: 15 }], hash: '#shop' });
  assert.equal(home.mode, 'cabinet');
  assert.equal(home.home, '15');
  assert.equal(home.tab, 'shop');
  const missing = core.restorePlace({ tokenOk: true, place: 'vk', home: '15', homes: [], hash: '#shop' });
  assert.equal(missing.mode, 'communities');
  const door = core.restorePlace({ tokenOk: true, door: 'tg', place: 'vk', hash: '#users' });
  assert.deepEqual(door, { mode: 'door-param', door: 'tg' });
  const anon = core.restorePlace({ tokenOk: false, place: 'tg' });
  assert.equal(anon.mode, 'door');
});

test('уход с несохранённой формы просит подтверждение', () => {
  assert.equal(core.guardDirty(true).warn, true);
  assert.equal(core.guardDirty(false).warn, false);
});

test('строка журнала без токена, пароля и текста личного сообщения', () => {
  const line = core.adminLine(
    { sub: 'password' },
    'баланс',
    '15',
    'password=secretvalue token=abc bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig'
  );
  assert.match(line, /^админ пароль · баланс · 15/);
  assert.equal(line.includes('secretvalue'), false);
  assert.equal(line.includes('eyJhbGci'), false);
  assert.equal(core.adminWho({ sub: '5943987954' }), '5943987954');
  assert.equal(core.adminWho({ sub: 'not-an-id' }), 'пароль');
});

test('в разметке админки нет onclick со строковым id из API', () => {
  const html = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
  assert.match(html, /admin-core\.js/);
  assert.match(html, /esc\(health\.error/);
  const banned = [
    'onclick="enterCommunity(',
    'onclick="clearDrop(',
    'onclick="dropAssist(',
    'onclick="wipeAssist(',
    'onclick="openSetup(',
    'onclick="setAssist(',
    'onclick="setCourse(',
    'onclick="grantRate(',
    'onclick="hideRate(',
    'onclick="closePromo(',
    'onclick="hideShopItem(',
    'onclick="shopOrder(',
    'onclick="editTpl(',
    'onclick="toggleTpl(',
    'onclick="delTpl(',
    'onclick="tplChannel('
  ];
  banned.forEach((piece) => assert.equal(html.includes(piece), false, piece));
});
