require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jobs = require('./broadcast-jobs');

function guard(req, res, next) {
  if (req.headers.authorization !== 'Bearer test-token') return res.status(401).json({ error: 'unauthorized' });
  req.admin = { sub: '5' };
  next();
}

function appWith(book) {
  const app = express();
  app.use(express.json());
  jobs.attachBroadcast(app, { book, requireAdmin: guard, who: () => '5' });
  return app;
}

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function call(server, method, path, options) {
  const opts = options || {};
  const payload = opts.body ? JSON.stringify(opts.body) : '';
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      path,
      method,
      headers: Object.assign({
        'content-type': 'application/json'
      }, opts.token ? { authorization: 'Bearer ' + opts.token } : {}, payload ? { 'content-length': Buffer.byteLength(payload) } : {})
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (error) { json = null; }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', (error) => {
      if (opts.ignoreError) resolve({ dropped: true, error });
      else reject(error);
    });
    if (payload) req.write(payload);
    req.end();
    if (opts.socket) opts.socket(req);
  });
}

test('повторный POST с тем же номером не шлёт второй раз, а confirm без метки отклоняется', async () => {
  const sent = [];
  const store = { value: null };
  const box = jobs.createBroadcast({
    listIds: async () => ['1'],
    send: async (id) => { sent.push(String(id)); return true; },
    readState: async () => store.value,
    writeState: async (value) => { store.value = value; },
    sleep: async () => {},
    gapMs: 0
  });
  const server = await listen(appWith(box));
  try {
    const first = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'привет', platform: 'tg', requestId: 'http-request-1' }
    });
    assert.equal(first.status, 200);
    await box.wait(first.json.jobId);
    const replay = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'привет', platform: 'tg', requestId: 'http-request-1' }
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.jobId, first.json.jobId);
    const bare = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'привет', platform: 'tg', confirm: true, requestId: 'http-request-2' }
    });
    assert.equal(bare.status, 400);
    assert.equal(bare.json.error, 'Подтверждение не принято');
    const challenge = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'привет', platform: 'tg', requestId: 'http-request-3' }
    });
    assert.equal(challenge.status, 409);
    assert.equal(challenge.json.error, 'repeat');
    const once = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'привет', platform: 'tg', requestId: 'http-request-4', confirmToken: challenge.json.confirmToken }
    });
    assert.equal(once.status, 200);
    await box.wait(once.json.jobId);
    const twice = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'привет', platform: 'tg', requestId: 'http-request-5', confirmToken: challenge.json.confirmToken }
    });
    assert.equal(twice.status, 400);
    const other = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'другой', platform: 'tg', requestId: 'http-request-6' }
    });
    assert.equal(other.status, 200);
    await box.wait(other.json.jobId);
    assert.deepEqual(sent, ['1', '1', '1']);
  } finally {
    server.close();
  }
});

test('без токена рассылка отвечает 401', async () => {
  const box = jobs.createBroadcast({
    listIds: async () => ['1'],
    send: async () => true,
    sleep: async () => {},
    gapMs: 0
  });
  const server = await listen(appWith(box));
  try {
    const res = await call(server, 'POST', '/api/admin/broadcast', { body: { text: 'привет', platform: 'tg' } });
    assert.equal(res.status, 401);
    const active = await call(server, 'GET', '/api/admin/broadcast/active');
    assert.equal(active.status, 401);
  } finally {
    server.close();
  }
});

test('второй запуск при активной задаче отвечает 409, остановка доходит', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const sent = [];
  const box = jobs.createBroadcast({
    listIds: async () => ['1', '2', '3'],
    send: async (id) => {
      sent.push(String(id));
      if (sent.length === 1) await gate;
      return true;
    },
    sleep: async () => {},
    gapMs: 0
  });
  const server = await listen(appWith(box));
  try {
    const first = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'раз', platform: 'tg' }
    });
    assert.equal(first.status, 200);
    const second = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'два', platform: 'tg' }
    });
    assert.equal(second.status, 409);
    assert.equal(second.json.error, 'busy');
    const stop = await call(server, 'POST', '/api/admin/broadcast/' + first.json.jobId + '/stop', { token: 'test-token' });
    assert.equal(stop.status, 200);
    release();
    await box.wait(first.json.jobId);
    const view = await call(server, 'GET', '/api/admin/broadcast/' + first.json.jobId, { token: 'test-token' });
    assert.equal(view.json.status, 'stopped');
    assert.deepEqual(sent, ['1']);
  } finally {
    server.close();
  }
});

test('два одновременных POST не запускают две рассылки', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const sends = new Map();
  const box = jobs.createBroadcast({
    readState: async () => { await new Promise((resolve) => setTimeout(resolve, 40)); return null; },
    listIds: async () => { await new Promise((resolve) => setTimeout(resolve, 40)); return ['1', '2']; },
    writeState: async () => {},
    send: async (id) => {
      sends.set(String(id), (sends.get(String(id)) || 0) + 1);
      await gate;
      return true;
    },
    sleep: async () => {},
    gapMs: 0
  });
  const server = await listen(appWith(box));
  try {
    const body = { text: 'раз', platform: 'tg' };
    const [first, second] = await Promise.all([
      call(server, 'POST', '/api/admin/broadcast', { token: 'test-token', body }),
      call(server, 'POST', '/api/admin/broadcast', { token: 'test-token', body: { text: 'два', platform: 'tg' } })
    ]);
    const codes = [first.status, second.status].sort();
    assert.deepEqual(codes, [200, 409]);
    const busy = first.status === 409 ? first : second;
    assert.equal(busy.json.error, 'busy');
    assert.equal(busy.json.job.status, 'запускается');
    release();
    await box.wait();
    assert.equal(sends.get('1'), 1);
    assert.equal(sends.get('2'), 1);
  } finally {
    server.close();
  }
});

test('закрытие соединения клиента не прерывает рассылку', async () => {
  const sent = [];
  let opened = false;
  const box = jobs.createBroadcast({
    listIds: async () => ['1', '2', '3'],
    writeState: async () => {
      opened = true;
      await new Promise((resolve) => setTimeout(resolve, 40));
    },
    send: async (id) => { sent.push(String(id)); return true; },
    sleep: async () => {},
    gapMs: 0
  });
  const server = await listen(appWith(box));
  try {
    const dropped = await call(server, 'POST', '/api/admin/broadcast', {
      token: 'test-token',
      body: { text: 'мимо', platform: 'tg' },
      ignoreError: true,
      socket: (req) => {
        const timer = setInterval(() => {
          if (opened) {
            clearInterval(timer);
            req.destroy();
          }
        }, 5);
      }
    });
    assert.equal(dropped.dropped, true);
    const deadline = Date.now() + 1000;
    while (sent.length < 3 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await box.wait();
    assert.deepEqual(sent, ['1', '2', '3']);
    assert.equal(box.get(box.jobs.keys().next().value).status, 'done');
  } finally {
    server.close();
  }
});
