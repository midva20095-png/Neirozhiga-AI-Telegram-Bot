require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jobs = require('./broadcast-jobs');

function memory(extra) {
  const notes = [];
  const states = [];
  const store = { value: null };
  const sent = [];
  const book = jobs.createBroadcast(Object.assign({
    listIds: async () => ['10', '2', '-3'],
    send: async (id) => { sent.push(String(id)); return true; },
    note: (line) => { notes.push(line); },
    readState: async () => store.value,
    writeState: async (value) => { store.value = value; states.push(JSON.parse(JSON.stringify(value))); },
    sleep: async () => {},
    gapMs: 0,
    now: () => 1_700_000_000_000
  }, extra || {}));
  return { book, notes, states, store, sent };
}

test('получатели сортируются по числовому id', () => {
  assert.deepEqual(jobs.sortIds(['10', '2', '-3', '2']), ['-3', '2', '2', '10']);
});

test('повтор только для 429 и ошибки 6, и только один раз', () => {
  const slow = new Error('часто');
  slow.code = 429;
  slow.retryAfter = 3;
  assert.deepEqual(jobs.deliveryPlan(slow, false), { retry: true, waitMs: 3000 });
  assert.deepEqual(jobs.deliveryPlan(slow, true), { retry: false });
  const vk = new Error('часто');
  vk.code = 6;
  assert.deepEqual(jobs.deliveryPlan(vk, false), { retry: true, waitMs: 1000 });
  const blocked = new Error('блок');
  blocked.code = 403;
  assert.deepEqual(jobs.deliveryPlan(blocked, false), { retry: false });
  const denied = new Error('нельзя');
  denied.code = 901;
  assert.deepEqual(jobs.deliveryPlan(denied, false), { retry: false });
});

test('вторая рассылка при живой задаче получает 409', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const box = memory({
    send: async () => { await gate; return true; }
  });
  const first = await box.book.start({ text: 'раз', platform: 'tg', who: '7' });
  const second = await box.book.start({ text: 'два', platform: 'tg', who: '7' });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'busy');
  assert.equal(second.body.job.jobId, first.body.jobId);
  release();
  await box.book.wait(first.body.jobId);
});

test('остановка проверяется между отправками и не обрывает текущую', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const sent = [];
  let started = 0;
  const box = memory({
    listIds: async () => ['1', '2', '3'],
    send: async (id) => {
      started += 1;
      sent.push(String(id));
      if (started === 1) await gate;
      return true;
    }
  });
  const out = await box.book.start({ text: 'стоп', platform: 'tg', who: '7' });
  assert.equal(started, 1);
  const stopped = box.book.stop(out.body.jobId);
  assert.equal(stopped.status, 'running');
  release();
  await box.book.wait(out.body.jobId);
  assert.deepEqual(sent, ['1']);
  assert.equal(box.book.get(out.body.jobId).status, 'stopped');
  assert.equal(box.book.get(out.body.jobId).sent, 1);
});

test('429 с retry_after ждёт и не считает ошибкой получателя', async () => {
  const waits = [];
  let attempts = 0;
  const box = memory({
    listIds: async () => ['5'],
    sleep: async (ms) => { waits.push(ms); },
    send: async () => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error('429');
        error.code = 429;
        error.retryAfter = 2;
        throw error;
      }
      return true;
    }
  });
  const out = await box.book.start({ text: 'лимит', platform: 'tg', who: '7' });
  await box.book.wait(out.body.jobId);
  const job = box.book.get(out.body.jobId);
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [2000]);
  assert.equal(job.sent, 1);
  assert.equal(job.failed, 0);
  assert.equal(job.status, 'done');
});

test('ошибка ВК 6 ждёт секунду и повторяет один раз, 403 и 901 без повтора', async () => {
  const waits = [];
  const attempts = { '6': 0, '403': 0, '901': 0 };
  const box = memory({
    listIds: async () => ['-6', '-403', '-901'],
    sleep: async (ms) => { waits.push(ms); },
    send: async (id) => {
      const code = String(id).replace('-', '');
      attempts[code] += 1;
      if (code === '6' && attempts[code] === 1) {
        const error = new Error('6');
        error.code = 6;
        throw error;
      }
      if (code === '403' || code === '901') {
        const error = new Error(code);
        error.code = Number(code);
        throw error;
      }
      return true;
    }
  });
  const out = await box.book.start({ text: 'вк', platform: 'vk', who: '7' });
  await box.book.wait(out.body.jobId);
  const job = box.book.get(out.body.jobId);
  assert.equal(attempts['6'], 2);
  assert.equal(attempts['403'], 1);
  assert.equal(attempts['901'], 1);
  assert.deepEqual(waits, [1000]);
  assert.equal(job.sent, 1);
  assert.equal(job.failed, 2);
});

test('состояние пишется каждые 50 отправок и в конце, в журнал только старт и итог', async () => {
  const ids = [];
  for (let i = 1; i <= 60; i += 1) ids.push(String(i));
  const box = memory({ listIds: async () => ids });
  const out = await box.book.start({ text: 'пачка', platform: 'tg', who: '7' });
  await box.book.wait(out.body.jobId);
  const running = box.states.filter((item) => item.status === 'running' && item.offset === 50);
  assert.equal(running.length, 1);
  const last = box.states[box.states.length - 1];
  assert.equal(last.status, 'done');
  assert.equal(last.offset, 60);
  assert.equal(last.sent, 60);
  assert.equal(box.notes.length, 2);
  assert.match(box.notes[0], /старт/);
  assert.match(box.notes[1], /итог/);
});

test('после перезапуска состояние читается из settings и продолжение идёт со смещения', async () => {
  const saved = {
    jobId: 'old',
    status: 'running',
    platform: 'tg',
    subscribers: false,
    total: 5,
    sent: 2,
    failed: 0,
    offset: 2,
    textHash: jobs.textHash('ещё'),
    audienceHash: jobs.audienceHash(['4', '1', '5', '2', '3']),
    text: 'ещё',
    who: '7',
    startedAt: 10,
    finishedAt: null
  };
  const sent = [];
  const box = memory({
    listIds: async () => ['4', '1', '5', '2', '3'],
    send: async (id) => { sent.push(String(id)); return true; }
  });
  box.store.value = saved;
  const view = await box.book.active();
  assert.equal(view.status, 'interrupted');
  assert.equal(view.sent, 2);
  assert.equal(view.total, 5);
  const resumed = await box.book.resume({ who: '7' });
  assert.equal(resumed.status, 200);
  await box.book.wait(resumed.body.jobId);
  assert.deepEqual(sent, ['3', '4', '5']);
  const missing = memory({
    listIds: async () => ['4', '1', '5', '2', '3'],
    send: async (id) => { sent.push('missing-' + id); return true; }
  });
  const without = Object.assign({}, saved);
  delete without.audienceHash;
  missing.store.value = without;
  const refused = await missing.book.resume({ who: '7' });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'Список получателей не подтверждён');
  assert.equal(sent.some((id) => String(id).startsWith('missing-')), false);
  const changed = memory({
    listIds: async () => ['9', '1', '5', '2', '3'],
    send: async () => { sent.push('changed'); return true; }
  });
  changed.store.value = saved;
  const moved = await changed.book.resume({ who: '7' });
  assert.equal(moved.status, 409);
  assert.equal(sent.includes('changed'), false);
  const job = box.book.get(resumed.body.jobId);
  assert.equal(job.status, 'done');
  assert.equal(job.sent, 5);
  assert.equal(job.offset, 5);
  assert.equal(box.notes.length, 1);
  assert.match(box.notes[0], /итог/);
});

test('тот же текст и платформа в течение 10 минут просят подтверждение', async () => {
  let clock = 1_700_000_000_000;
  const box = memory({
    listIds: async () => ['1'],
    now: () => clock
  });
  const first = await box.book.start({ text: 'повтор', platform: 'vk', who: '7' });
  await box.book.wait(first.body.jobId);
  clock += 5 * 60 * 1000;
  const again = await box.book.start({ text: 'повтор', platform: 'vk', who: '7' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'repeat');
  assert.equal(again.body.needConfirm, true);
  assert.equal(typeof again.body.confirmToken, 'string');
  const denied = await box.book.start({ text: 'повтор', platform: 'vk', confirm: true, who: '7' });
  assert.equal(denied.status, 400);
  assert.equal(denied.body.error, 'Подтверждение не принято');
  const wrong = await box.book.start({
    text: 'чужой',
    platform: 'vk',
    confirmToken: again.body.confirmToken,
    requestId: 'confirm-wrong-1',
    who: '7'
  });
  assert.equal(wrong.status, 400);
  const confirmed = await box.book.start({
    text: 'повтор',
    platform: 'vk',
    confirmToken: again.body.confirmToken,
    requestId: 'confirm-once-1',
    who: '7'
  });
  assert.equal(confirmed.status, 200);
  await box.book.wait(confirmed.body.jobId);
  const reused = await box.book.start({
    text: 'повтор',
    platform: 'vk',
    confirmToken: again.body.confirmToken,
    requestId: 'confirm-once-2',
    who: '7'
  });
  assert.equal(reused.status, 400);
  assert.equal(reused.body.error, 'Подтверждение не принято');
  const other = await box.book.start({ text: 'повтор', platform: 'tg', who: '7' });
  assert.equal(other.status, 200);
  await box.book.wait(other.body.jobId);
  const fresh = await box.book.start({ text: 'другой текст', platform: 'vk', who: '7' });
  assert.equal(fresh.status, 200);
  await box.book.wait(fresh.body.jobId);
});

test('один и тот же номер запроса не запускает рассылку второй раз', async () => {
  const box = memory({ listIds: async () => ['1'] });
  const first = await box.book.start({ text: 'раз', platform: 'tg', requestId: 'request-id-1', who: '7' });
  assert.equal(first.status, 200);
  await box.book.wait(first.body.jobId);
  const again = await box.book.start({ text: 'раз', platform: 'tg', requestId: 'request-id-1', who: '7' });
  assert.equal(again.status, 200);
  assert.equal(again.body.jobId, first.body.jobId);
  assert.equal(box.sent.length, 1);
  assert.equal(box.notes.length, 2);
});

test('два одновременных запроса с одним номером шлют один раз', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const sent = [];
  const box = memory({
    listIds: async () => ['1'],
    send: async (id) => { sent.push(String(id)); await gate; return true; }
  });
  const [first, second] = await Promise.all([
    box.book.start({ text: 'раз', platform: 'tg', requestId: 'request-id-2', who: '7' }),
    box.book.start({ text: 'раз', platform: 'tg', requestId: 'request-id-2', who: '7' })
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.jobId, first.body.jobId);
  release();
  await box.book.wait(first.body.jobId);
  assert.deepEqual(sent, ['1']);
});

test('номер запроса старше 10 минут не мешает новой рассылке', async () => {
  let clock = 1_700_000_000_000;
  const box = memory({ listIds: async () => ['1'], now: () => clock });
  const first = await box.book.start({ text: 'раз', platform: 'tg', requestId: 'request-old-1', who: '7' });
  await box.book.wait(first.body.jobId);
  clock += 10 * 60 * 1000 + 1;
  const again = await box.book.start({ text: 'другой', platform: 'tg', requestId: 'request-old-1', who: '7' });
  assert.equal(again.status, 200);
  assert.notEqual(again.body.jobId, first.body.jobId);
  assert.equal(box.sent.length, 2);
});

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function countSends() {
  const sends = new Map();
  return {
    sends,
    async hit(id, gate) {
      sends.set(String(id), (sends.get(String(id)) || 0) + 1);
      if (gate) await gate;
      return true;
    },
    per() {
      const out = {};
      for (const [id, n] of sends) out[id] = n;
      return out;
    }
  };
}

test('два одновременных start занимают одно место и шлют по одному разу', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const counter = countSends();
  const book = jobs.createBroadcast({
    readState: async () => { await delay(30); return null; },
    listIds: async () => { await delay(30); return ['1', '2']; },
    writeState: async () => {},
    note: () => {},
    send: (id) => counter.hit(id, gate),
    sleep: async () => {},
    gapMs: 0
  });
  const [first, second] = await Promise.all([
    book.start({ text: 'раз', platform: 'tg', who: '7' }),
    book.start({ text: 'два', platform: 'tg', who: '7' })
  ]);
  const codes = [first.status, second.status].sort();
  assert.deepEqual(codes, [200, 409]);
  const busy = first.status === 409 ? first : second;
  assert.equal(busy.body.error, 'busy');
  assert.equal(busy.body.job.status, 'запускается');
  release();
  await book.wait(first.body.jobId || second.body.jobId);
  assert.deepEqual(counter.per(), { '1': 1, '2': 1 });
});

test('одновременные start и resume не шлют дважды', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const counter = countSends();
  const saved = {
    jobId: 'old', status: 'running', platform: 'tg', subscribers: false,
    total: 2, sent: 0, failed: 0, offset: 0, text: 'ещё',
    textHash: jobs.textHash('ещё'), audienceHash: jobs.audienceHash(['1', '2']), who: '7', startedAt: 10, finishedAt: null
  };
  const book = jobs.createBroadcast({
    readState: async () => { await delay(30); return saved; },
    listIds: async () => { await delay(30); return ['1', '2']; },
    writeState: async () => {},
    note: () => {},
    send: (id) => counter.hit(id, gate),
    sleep: async () => {},
    gapMs: 0
  });
  const [started, resumed] = await Promise.all([
    book.start({ text: 'новая', platform: 'tg', who: '7' }),
    book.resume({ who: '7' })
  ]);
  const codes = [started.status, resumed.status].sort();
  assert.deepEqual(codes, [200, 409]);
  release();
  await book.wait();
  assert.deepEqual(counter.per(), { '1': 1, '2': 1 });
});

test('ошибка списка получателей освобождает резервацию', async () => {
  let fail = true;
  const counter = countSends();
  const book = jobs.createBroadcast({
    readState: async () => null,
    listIds: async () => {
      if (fail) throw new Error('список');
      return ['1'];
    },
    writeState: async () => {},
    note: () => {},
    send: (id) => counter.hit(id),
    sleep: async () => {},
    gapMs: 0
  });
  const failed = await book.start({ text: 'сбой', platform: 'tg', who: '7' });
  assert.equal(failed.status, 500);
  assert.equal((await book.active()).status, 'idle');
  fail = false;
  const next = await book.start({ text: 'снова', platform: 'tg', who: '7' });
  assert.equal(next.status, 200);
  await book.wait(next.body.jobId);
  assert.deepEqual(counter.per(), { '1': 1 });
});

test('ошибка записи состояния освобождает резервацию', async () => {
  let fail = true;
  const counter = countSends();
  const book = jobs.createBroadcast({
    readState: async () => null,
    listIds: async () => ['1'],
    writeState: async () => { if (fail) throw new Error('settings'); },
    note: () => {},
    send: (id) => counter.hit(id),
    sleep: async () => {},
    gapMs: 0
  });
  const failed = await book.start({ text: 'сбой', platform: 'tg', who: '7' });
  assert.equal(failed.status, 500);
  assert.equal((await book.active()).status, 'idle');
  fail = false;
  const next = await book.start({ text: 'снова', platform: 'tg', who: '7' });
  assert.equal(next.status, 200);
  await book.wait(next.body.jobId);
  assert.deepEqual(counter.per(), { '1': 1 });
});

test('остановка во время запуска отменяет рассылку без отправок', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const counter = countSends();
  const book = jobs.createBroadcast({
    readState: () => gate,
    listIds: async () => ['1', '2'],
    writeState: async () => {},
    note: () => {},
    send: (id) => counter.hit(id),
    sleep: async () => {},
    gapMs: 0
  });
  const pending = book.start({ text: 'ещё не', platform: 'tg', who: '7' });
  await delay(15);
  const view = await book.active();
  assert.equal(view.status, 'запускается');
  const stopped = book.stop(view.jobId);
  assert.equal(stopped.status, 'запускается');
  release();
  const out = await pending;
  assert.equal(out.body.error, 'stopped');
  assert.deepEqual(counter.per(), {});
  assert.equal((await book.active()).status, 'idle');
  const next = await book.start({ text: 'после', platform: 'tg', who: '7' });
  assert.equal(next.status, 200);
  await book.wait(next.body.jobId);
  assert.deepEqual(counter.per(), { '1': 1, '2': 1 });
});

test('ошибка чтения состояния освобождает резервацию и отвечает 500', async () => {
  let fail = true;
  const book = jobs.createBroadcast({
    readState: async () => {
      if (fail) throw new Error('settings');
      return null;
    },
    listIds: async () => ['1'],
    writeState: async () => {},
    note: () => {},
    send: async () => true,
    sleep: async () => {},
    gapMs: 0
  });
  const failed = await book.start({ text: 'сбой', platform: 'tg', who: '7' });
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error, 'Рассылка не запустилась');
  fail = false;
  assert.equal((await book.active()).status, 'idle');
  const again = await book.start({ text: 'снова', platform: 'tg', who: '7' });
  assert.equal(again.status, 200);
  await book.wait(again.body.jobId);
  assert.equal(book.get(again.body.jobId).status, 'done');
});

test('остановка после заметки о старте удаляет задачу', async () => {
  let releaseNote;
  const gate = new Promise((resolve) => { releaseNote = resolve; });
  const counter = countSends();
  const book = jobs.createBroadcast({
    readState: async () => null,
    listIds: async () => ['1', '2'],
    writeState: async () => {},
    note: () => gate,
    send: (id) => counter.hit(id),
    sleep: async () => {},
    gapMs: 0
  });
  const pending = book.start({ text: 'старт', platform: 'tg', who: '7' });
  await delay(20);
  const running = [...book.jobs.values()][0];
  assert.equal(running.status, 'running');
  book.stop(running.id);
  releaseNote();
  const out = await pending;
  assert.equal(out.body.error, 'stopped');
  assert.equal(book.jobs.has(running.id), false);
  assert.deepEqual(counter.per(), {});
  assert.equal((await book.active()).status, 'idle');
});

test('готовые задачи старше 30 минут удаляются', async () => {
  let clock = 1_700_000_000_000;
  const box = memory({ now: () => clock, gapMs: 0 });
  const started = await box.book.start({ text: 'старая', platform: 'tg', who: '7' });
  await box.book.wait(started.body.jobId);
  const job = box.book.jobs.get(started.body.jobId);
  job.finishedAt = clock - jobs.KEEP_MS - 1;
  assert.equal(box.book.get(started.body.jobId), null);
  assert.equal(box.book.jobs.has(started.body.jobId), false);
});

test('ошибка записи аренды освобождает резервацию', async () => {
  let fail = true;
  const lease = {
    async capture() {
      if (fail) throw new Error('lease');
      return true;
    },
    async renew() { return true; },
    async release() {}
  };
  const book = jobs.createBroadcast({
    lease,
    readState: async () => null,
    listIds: async () => ['1'],
    writeState: async () => {},
    note: () => {},
    send: async () => true,
    sleep: async () => {},
    gapMs: 0
  });
  const failed = await book.start({ text: 'сбой', platform: 'tg', who: '7' });
  assert.equal(failed.status, 500);
  assert.equal((await book.active()).status, 'idle');
  fail = false;
  const next = await book.start({ text: 'снова', platform: 'tg', who: '7' });
  assert.equal(next.status, 200);
  await book.wait(next.body.jobId);
});

test('два процесса: живая аренда даёт 409, после снятия и после срока можно занять', async () => {
  const shared = jobs.memoryLease();
  let clock = 5_000;
  const counter = countSends();
  function book() {
    return jobs.createBroadcast({
      lease: shared,
      now: () => clock,
      readState: async () => null,
      listIds: async () => ['1'],
      writeState: async () => {},
      note: () => {},
      send: (id) => counter.hit(id),
      sleep: async () => {},
      gapMs: 0,
      renewMs: 0
    });
  }
  const second = book();
  let releaseSend;
  const gate = new Promise((resolve) => { releaseSend = resolve; });
  const held = jobs.createBroadcast({
    lease: shared,
    now: () => clock,
    readState: async () => null,
    listIds: async () => ['1'],
    writeState: async () => {},
    note: () => {},
    send: async () => { await gate; return true; },
    sleep: async () => {},
    gapMs: 0,
    renewMs: 0
  });
  const started = await held.start({ text: 'держу', platform: 'tg', who: '7' });
  assert.equal(started.status, 200);
  const busy = await second.start({ text: 'чужая', platform: 'tg', who: '8' });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error, 'busy');
  clock += jobs.LEASE_MS + 1;
  const first = book();
  const afterExpiry = await first.start({ text: 'срок', platform: 'tg', who: '9' });
  assert.equal(afterExpiry.status, 200);
  releaseSend();
  await held.wait(started.body.jobId);
  await first.wait(afterExpiry.body.jobId);
  const released = jobs.memoryLease();
  const ownerBook = jobs.createBroadcast({
    lease: released,
    now: () => 10,
    readState: async () => null,
    listIds: async () => ['1'],
    writeState: async () => {},
    note: () => {},
    send: async () => true,
    sleep: async () => {},
    gapMs: 0,
    renewMs: 0
  });
  const other = jobs.createBroadcast({
    lease: released,
    now: () => 10,
    readState: async () => null,
    listIds: async () => ['2'],
    writeState: async () => {},
    note: () => {},
    send: async () => true,
    sleep: async () => {},
    gapMs: 0,
    renewMs: 0
  });
  const mine = await ownerBook.start({ text: 'моя', platform: 'tg', who: '1' });
  await ownerBook.wait(mine.body.jobId);
  const yours = await other.start({ text: 'твоя', platform: 'tg', who: '2' });
  assert.equal(yours.status, 200);
  await other.wait(yours.body.jobId);
});

test('сбой или отказ продления аренды останавливает рассылку', async () => {
  async function run(renew) {
    const sent = [];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const book = jobs.createBroadcast({
      lease: {
        async capture() { return true; },
        renew,
        async release() {}
      },
      listIds: async () => ['1', '2', '3'],
      writeState: async () => {},
      note: () => {},
      send: async (id) => {
        sent.push(String(id));
        if (sent.length === 1) await gate;
        return true;
      },
      sleep: async () => {},
      gapMs: 0,
      renewMs: 20
    });
    const started = await book.start({ text: 'аренда', platform: 'tg', who: '7' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    release();
    await book.wait(started.body.jobId);
    assert.deepEqual(sent, ['1']);
    assert.equal(book.get(started.body.jobId).status, 'stopped');
  }
  await run(async () => { throw new Error('lease'); });
  await run(async () => false);
});

test('postgres: аренда рассылки берётся условным обновлением', { skip: require('./test-db-guard').liveSkip() }, () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, ['core/broadcast-lease.live.js'], {
    cwd: path.join(__dirname, '..'),
    env: require('./test-db-guard').liveChildEnv(),
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('кнопки отправки включаются, если сервер ответил без ok', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/admin.html'), 'utf8');
  const fn = html.slice(html.indexOf('async function sendBroadcast'), html.indexOf('async function stopBroadcast'));
  const bad = fn.slice(fn.indexOf('if (!d || !d.ok)'));
  assert.match(bad, /button\.disabled = false/);
  assert.match(bad, /\|\| 'Ошибка'/);
});
