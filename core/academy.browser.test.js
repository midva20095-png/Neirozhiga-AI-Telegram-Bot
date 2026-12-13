'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const chrome = ['/usr/local/bin/google-chrome', '/usr/bin/google-chrome'].find(item => fs.existsSync(item));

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
  const html = fs.readFileSync(path.join(__dirname, '../academy/content.html'), 'utf8');
  const srcdoc = html.replace('<!--NY_ACADEMY_BOOT-->', snippet).replace('</body>', `<script>
var nyApp = document.getElementById('app');
var nyActive = document.querySelector('.nav button.active');
parent.postMessage({
  type: 'ny-probe',
  app: nyApp ? nyApp.innerText.slice(0, 160) : '',
  active: nyActive ? nyActive.textContent : '',
  sync: (document.getElementById('academy-sync') || {}).textContent || '',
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
    assert.equal(report.err, '');
    assert.match(report.app, /ЗНАНИЯ/);
    assert.equal(report.active, 'Главная');
    assert.match(report.sync, /Прогресс загружен с сервера/);
  } finally {
    child.kill('SIGKILL');
    server.close();
  }
});
