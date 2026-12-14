require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const { localTestUrl, adoptTestUrl, assertConnectedTestDatabase } = require('./test-db-guard');

const liveUrl = process.env.GEN_CHARGE_DATABASE_URL || '';
if (localTestUrl(liveUrl)) adoptTestUrl(liveUrl);
const db = require('./db');

let turn = Promise.resolve();
function serial(run) {
  const next = turn.then(run, run);
  turn = next.then(() => {}, () => {});
  return next;
}

function harness() {
  const committed = { users: new Map(), payments: new Map(), history: [] };
  const pending = new Map();
  const queries = [];
  const fail = { update: 0, history: 0 };

  function wake(id) {
    const waiters = pending.get(id) || [];
    pending.delete(id);
    waiters.forEach((resolve) => resolve());
  }

  function makeClient() {
    let tx = null;
    return {
      async query(sql, params) {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        queries.push(text);
        if (text === 'BEGIN') {
          tx = { payments: new Map(), history: [], balances: new Map(), owned: new Set() };
          return { rows: [] };
        }
        if (text === 'COMMIT') {
          for (const [id, row] of tx.payments) committed.payments.set(id, row);
          for (const [id, balance] of tx.balances) committed.users.get(id).balance = balance;
          committed.history.push(...tx.history);
          const owned = [...tx.owned];
          tx = null;
          owned.forEach(wake);
          return { rows: [] };
        }
        if (text === 'ROLLBACK') {
          const owned = tx ? [...tx.owned] : [];
          tx = null;
          owned.forEach(wake);
          return { rows: [] };
        }
        if (text.includes('statement_timeout')) return { rows: [] };

        if (text.startsWith('SELECT * FROM users')) {
          const id = String(params[0]);
          const user = committed.users.get(id);
          return { rows: user ? [{ user_id: id, balance: user.balance }] : [] };
        }
        if (text.includes('INSERT INTO users')) {
          const id = String(params[0]);
          if (!committed.users.has(id)) committed.users.set(id, { balance: 0 });
          return { rows: [] };
        }
        if (text.includes('INSERT INTO yookassa_payment')) {
          const id = String(params[0]);
          if (committed.payments.has(id)) return { rows: [] };
          if (pending.has(id)) {
            await new Promise((resolve) => pending.get(id).push(resolve));
            if (committed.payments.has(id)) return { rows: [] };
          }
          const row = { userId: String(params[1]), credits: Number(params[2]) };
          if (!tx) {
            committed.payments.set(id, row);
            return { rows: [{ payment_id: id }] };
          }
          pending.set(id, []);
          tx.payments.set(id, row);
          tx.owned.add(id);
          return { rows: [{ payment_id: id }] };
        }
        if (text.includes('WITH updated') && text.includes('GREATEST')) {
          if (fail.history > 0) {
            fail.history -= 1;
            throw new Error('history down');
          }
          const id = String(params[1]);
          const user = committed.users.get(id);
          if (!user) return { rows: [] };
          user.balance = Math.max(0, user.balance + Number(params[0]));
          committed.history.push({
            user_id: id,
            delta: Number(params[0]),
            balance: user.balance,
            reason: params[2]
          });
          return { rows: [{ balance: user.balance }] };
        }
        if (text.includes('WITH updated') && text.includes('balance -')) {
          if (fail.history > 0) {
            fail.history -= 1;
            throw new Error('history down');
          }
          const amt = Number(params[0]);
          const id = String(params[1]);
          const user = committed.users.get(id);
          if (!user || user.balance < amt) return { rows: [] };
          user.balance -= amt;
          committed.history.push({
            user_id: id,
            delta: -amt,
            balance: user.balance,
            reason: params[2]
          });
          return { rows: [{ balance: user.balance }] };
        }
        if (text.includes('SET balance = balance +')) {
          if (fail.update > 0) {
            fail.update -= 1;
            throw new Error('update down');
          }
          const id = String(params[1]);
          const user = tx ? null : committed.users.get(id);
          const known = tx ? committed.users.has(id) : !!user;
          if (!known) return { rows: [] };
          const current = tx && tx.balances.has(id) ? tx.balances.get(id) : committed.users.get(id).balance;
          const next = current + Number(params[0]);
          if (tx) tx.balances.set(id, next);
          else committed.users.get(id).balance = next;
          return { rows: [{ balance: next }] };
        }
        if (text.includes('INSERT INTO history')) {
          if (fail.history > 0) {
            fail.history -= 1;
            throw new Error('history down');
          }
          const row = {
            user_id: String(params[0]),
            delta: Number(params[1]),
            balance: Number(params[2]),
            reason: params[3]
          };
          if (tx) tx.history.push(row);
          else committed.history.push(row);
          return { rows: [] };
        }
        if (text.includes('DELETE FROM yookassa_payment')) {
          committed.payments.delete(String(params[0]));
          return { rows: [] };
        }
        throw new Error('sql: ' + text);
      },
      release() {}
    };
  }

  return { committed, queries, fail, connect: async () => makeClient(), autocommit: () => makeClient() };
}

async function withFake(run) {
  return serial(async () => {
    const box = harness();
    const query = db.pool.query.bind(db.pool);
    const connect = db.pool.connect.bind(db.pool);
    db.pool.query = (sql, params) => box.autocommit().query(sql, params);
    db.pool.connect = box.connect;
    try {
      await run(box);
    } finally {
      db.pool.query = query;
      db.pool.connect = connect;
    }
  });
}

function pay(id) {
  return { paymentId: id, userId: '42', credits: 100 };
}

test('creditPayment пишет захват, баланс и history одним коммитом', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 0 });
    const out = await db.creditPayment(pay('pay-1'));
    assert.deepEqual(out, { fresh: true, balance: 100 });
    assert.deepEqual(box.queries.map((sql) => sql.slice(0, 6)), [
      'BEGIN',
      'SET LO',
      'INSERT',
      'UPDATE',
      'INSERT',
      'COMMIT'
    ]);
    assert.match(box.queries[2], /yookassa_payment/);
    assert.match(box.queries[4], /INSERT INTO history/);
    assert.match(box.queries[1], /statement_timeout = 8000/);
    assert.equal(box.committed.users.get('42').balance, 100);
    assert.equal(box.committed.history.length, 1);
    assert.equal(box.committed.history[0].reason, 'Пополнение ЮKassa');
    assert.equal(box.committed.payments.size, 1);
  });
});

test('повторный платёж идемпотентен', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 0 });
    const first = await db.creditPayment(pay('pay-1'));
    const second = await db.creditPayment(pay('pay-1'));
    assert.equal(first.fresh, true);
    assert.deepEqual(second, { fresh: false });
    assert.equal(box.committed.users.get('42').balance, 100);
    assert.equal(box.committed.history.length, 1);
  });
});

test('сбой UPDATE после захвата откатывает платёж, повтор начисляет один раз', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 0 });
    box.fail.update = 1;
    await assert.rejects(() => db.creditPayment(pay('pay-1')), /update down/);
    assert.equal(box.committed.users.get('42').balance, 0);
    assert.equal(box.committed.payments.size, 0);
    assert.equal(box.committed.history.length, 0);
    assert.equal(box.queries.at(-1), 'ROLLBACK');
    const retry = await db.creditPayment(pay('pay-1'));
    assert.deepEqual(retry, { fresh: true, balance: 100 });
    assert.equal(box.committed.history.length, 1);
  });
});

test('сбой history откатывает баланс, повтор начисляет один раз', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 0 });
    box.fail.history = 1;
    await assert.rejects(() => db.creditPayment(pay('pay-1')), /history down/);
    assert.equal(box.committed.users.get('42').balance, 0);
    assert.equal(box.committed.payments.size, 0);
    assert.equal(box.committed.history.length, 0);
    const retry = await db.creditPayment(pay('pay-1'));
    assert.equal(retry.fresh, true);
    assert.equal(box.committed.users.get('42').balance, 100);
    assert.equal(box.committed.history.length, 1);
  });
});

test('два параллельных creditPayment начисляют один раз', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 0 });
    const [first, second] = await Promise.all([
      db.creditPayment(pay('pay-1')),
      db.creditPayment(pay('pay-1'))
    ]);
    const fresh = [first, second].filter((row) => row.fresh);
    assert.equal(fresh.length, 1);
    assert.equal(box.committed.users.get('42').balance, 100);
    assert.equal(box.committed.history.length, 1);
    assert.equal(box.committed.payments.size, 1);
  });
});

test('ожидающий вызов получает fresh:false только после отката первого и тогда начисляет сам', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 0 });
    box.fail.update = 1;
    const settled = await Promise.allSettled([
      db.creditPayment(pay('pay-1')),
      db.creditPayment(pay('pay-1'))
    ]);
    const rejected = settled.filter((row) => row.status === 'rejected');
    const fulfilled = settled.filter((row) => row.status === 'fulfilled');
    assert.equal(rejected.length, 1);
    assert.equal(fulfilled.length, 1);
    assert.equal(fulfilled[0].value.fresh, true);
    assert.equal(fulfilled[0].value.balance, 100);
    assert.equal(box.committed.history.length, 1);
  });
});

test('пользователь не найден откатывает захват', async () => {
  await withFake(async (box) => {
    await assert.rejects(
      () => db.creditPayment(pay('pay-1')),
      (error) => error.code === 'no_user'
    );
    assert.equal(box.committed.payments.size, 0);
    assert.equal(box.committed.history.length, 0);
    assert.equal(box.queries.at(-1), 'ROLLBACK');
  });
});

test('updateBalance не оставляет баланс без history', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 10 });
    box.queries.length = 0;
    const balance = await db.updateBalance('42', 5, 'Админ');
    assert.equal(balance, 15);
    const writes = box.queries.filter((sql) => sql.includes('WITH updated'));
    assert.equal(writes.length, 1);
    assert.match(writes[0], /UPDATE users/);
    assert.match(writes[0], /INSERT INTO history/);
    assert.equal(box.queries.filter((sql) => sql.startsWith('INSERT INTO history')).length, 0);
    box.fail.history = 1;
    const failed = await db.updateBalance('42', 5, 'Админ');
    assert.equal(failed, null);
    assert.equal(box.committed.users.get('42').balance, 15);
    assert.equal(box.committed.history.length, 1);
  });
});

test('debitBalance атомарен и не списывает без history', async () => {
  await withFake(async (box) => {
    box.committed.users.set('42', { balance: 10 });
    const poor = await db.debitBalance('42', 40, 'Генерация · тест');
    assert.deepEqual(poor, { ok: false, error: 'balance' });
    assert.equal(box.committed.users.get('42').balance, 10);
    assert.equal(box.committed.history.length, 0);
    box.queries.length = 0;
    const ok = await db.debitBalance('42', 4, 'Генерация · тест');
    assert.deepEqual(ok, { ok: true, balance: 6 });
    const writes = box.queries.filter((sql) => sql.includes('WITH updated'));
    assert.equal(writes.length, 1);
    assert.match(writes[0], /balance >= \$1/);
    assert.match(writes[0], /INSERT INTO history/);
    box.fail.history = 1;
    const failed = await db.debitBalance('42', 4, 'Генерация · тест');
    assert.deepEqual(failed, { ok: false, error: 'balance' });
    assert.equal(box.committed.users.get('42').balance, 6);
    assert.equal(box.committed.history.length, 1);
  });
});

const live = localTestUrl(liveUrl);

async function liveReset() {
  await db.pool.query('DROP TRIGGER IF EXISTS fail_update ON users');
  await db.pool.query('DROP TRIGGER IF EXISTS fail_history ON history');
  await db.pool.query('TRUNCATE history, yookassa_payment, users');
  await db.pool.query('ALTER SEQUENCE fail_update_seq RESTART WITH 1');
  await db.pool.query('ALTER SEQUENCE fail_history_seq RESTART WITH 1');
  await db.pool.query('INSERT INTO users (user_id, balance) VALUES (42, 0)');
}

test('postgres: схемы шага 1a и конкурентный вебхук', { skip: live ? false : 'нет локального GEN_CHARGE_DATABASE_URL на gen_charge_test' }, async () => {
  await serial(async () => {
  let opened = false;
  try {
  await assertConnectedTestDatabase(db.pool);
  opened = true;
  await db.pool.query('DROP TABLE IF EXISTS history, yookassa_payment, users CASCADE');
  await db.pool.query('DROP SEQUENCE IF EXISTS fail_update_seq, fail_history_seq');
  await db.pool.query(`
    CREATE TABLE users (
      user_id BIGINT PRIMARY KEY,
      balance INTEGER NOT NULL DEFAULT 0,
      balance_sparks SMALLINT NOT NULL DEFAULT 0,
      current_model TEXT DEFAULT 'flash',
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await db.pool.query(`
    CREATE TABLE history (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      delta INTEGER NOT NULL,
      balance INTEGER NOT NULL,
      balance_sparks SMALLINT NOT NULL DEFAULT 0,
      reason TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await db.pool.query(`
    CREATE TABLE yookassa_payment (
      payment_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      credits INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await db.pool.query('CREATE SEQUENCE fail_update_seq');
  await db.pool.query('CREATE SEQUENCE fail_history_seq');
  await db.pool.query(`
    CREATE OR REPLACE FUNCTION fail_update_once() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('fail_update_seq') = 1 THEN
        RAISE EXCEPTION 'update down';
      END IF;
      RETURN NEW;
    END $$
  `);
  await db.pool.query(`
    CREATE OR REPLACE FUNCTION fail_history_once() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('fail_history_seq') = 1 THEN
        RAISE EXCEPTION 'history down';
      END IF;
      RETURN NEW;
    END $$
  `);

  await liveReset();
  await db.pool.query('CREATE TRIGGER fail_update BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION fail_update_once()');
  await assert.rejects(() => db.creditPayment(pay('pay-update')), /update down/);
  await db.pool.query('DROP TRIGGER fail_update ON users');
  const afterUpdateFail = await db.pool.query('SELECT balance FROM users WHERE user_id = 42');
  const paymentsAfterUpdate = await db.pool.query('SELECT COUNT(*)::int AS n FROM yookassa_payment');
  assert.equal(Number(afterUpdateFail.rows[0].balance), 0);
  assert.equal(paymentsAfterUpdate.rows[0].n, 0);
  const retryUpdate = await db.creditPayment(pay('pay-update'));
  assert.equal(retryUpdate.fresh, true);
  assert.equal(retryUpdate.balance, 100);

  await liveReset();
  await db.pool.query('CREATE TRIGGER fail_history BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION fail_history_once()');
  await assert.rejects(() => db.creditPayment(pay('pay-history')), /history down/);
  await db.pool.query('DROP TRIGGER fail_history ON history');
  const afterHistoryFail = await db.pool.query("SELECT balance FROM users WHERE user_id = 42");
  const paymentsAfterHistory = await db.pool.query('SELECT COUNT(*)::int AS n FROM yookassa_payment');
  const historyAfterFail = await db.pool.query('SELECT COUNT(*)::int AS n FROM history');
  assert.equal(Number(afterHistoryFail.rows[0].balance), 0);
  assert.equal(paymentsAfterHistory.rows[0].n, 0);
  assert.equal(historyAfterFail.rows[0].n, 0);
  const retryHistory = await db.creditPayment(pay('pay-history'));
  assert.equal(retryHistory.balance, 100);
  const historyRows = await db.pool.query("SELECT COUNT(*)::int AS n FROM history WHERE reason = 'Пополнение ЮKassa'");
  assert.equal(historyRows.rows[0].n, 1);

  await liveReset();
  const [first, second] = await Promise.all([
    db.creditPayment(pay('pay-race')),
    db.creditPayment(pay('pay-race'))
  ]);
  const credited = [first, second].filter((row) => row.fresh);
  assert.equal(credited.length, 1);
  const raceBalance = await db.pool.query('SELECT balance FROM users WHERE user_id = 42');
  const raceHistory = await db.pool.query('SELECT COUNT(*)::int AS n FROM history');
  assert.equal(Number(raceBalance.rows[0].balance), 100);
  assert.equal(raceHistory.rows[0].n, 1);
  const again = await db.creditPayment(pay('pay-race'));
  assert.equal(again.fresh, false);
  const still = await db.pool.query('SELECT balance FROM users WHERE user_id = 42');
  assert.equal(Number(still.rows[0].balance), 100);

  await liveReset();
  const { Client } = require('pg');
  const holder = new Client({ connectionString: process.env.DATABASE_URL });
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(
      `INSERT INTO yookassa_payment (payment_id, user_id, credits) VALUES ('pay-hold', '42', 100)`
    );
    let finished = false;
    const waiting = db.creditPayment(pay('pay-hold')).then((row) => {
      finished = true;
      return row;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(finished, false);
    const mid = await db.pool.query('SELECT balance FROM users WHERE user_id = 42');
    assert.equal(Number(mid.rows[0].balance), 0);
    await holder.query('COMMIT');
    const held = await waiting;
    assert.equal(held.fresh, false);
    const afterHold = await db.pool.query('SELECT balance FROM users WHERE user_id = 42');
    assert.equal(Number(afterHold.rows[0].balance), 0);
  } finally {
    try { await holder.query('ROLLBACK'); } catch (err) {}
    await holder.end();
  }

  await liveReset();
  await db.pool.query('CREATE TRIGGER fail_history BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION fail_history_once()');
  const partial = await db.updateBalance('42', 5, 'Админ');
  assert.equal(partial, null);
  await db.pool.query('DROP TRIGGER fail_history ON history');
  const untouched = await db.pool.query('SELECT balance FROM users WHERE user_id = 42');
  const partialHistory = await db.pool.query('SELECT COUNT(*)::int AS n FROM history');
  assert.equal(Number(untouched.rows[0].balance), 0);
  assert.equal(partialHistory.rows[0].n, 0);
  const added = await db.updateBalance('42', 5, 'Админ');
  assert.equal(added, 5);

  await db.pool.query('UPDATE users SET balance = 10 WHERE user_id = 42');
  await db.pool.query('DELETE FROM history');
  const poor = await db.debitBalance('42', 40, 'Генерация · тест');
  assert.deepEqual(poor, { ok: false, error: 'balance' });
  await db.pool.query('ALTER SEQUENCE fail_history_seq RESTART WITH 1');
  await db.pool.query('CREATE TRIGGER fail_history BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION fail_history_once()');
  const debitFail = await db.debitBalance('42', 4, 'Генерация · тест');
  assert.deepEqual(debitFail, { ok: false, error: 'balance' });
  await db.pool.query('DROP TRIGGER fail_history ON history');
  const kept = await db.pool.query('SELECT balance FROM users WHERE user_id = 42');
  assert.equal(Number(kept.rows[0].balance), 10);
  const spent = await db.debitBalance('42', 4, 'Генерация · тест');
  assert.deepEqual(spent, { ok: true, balance: 6 });
  } finally {
    if (opened) await db.pool.query('DROP TABLE IF EXISTS history, yookassa_payment, users CASCADE');
    await db.pool.end();
  }
  });
});
