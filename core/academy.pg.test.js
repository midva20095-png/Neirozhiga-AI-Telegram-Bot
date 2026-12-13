'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { Pool } = require('pg');
const A = require('./academy');
const catalog = require('../academy/catalog.json');
const { liveSkip, assertConnectedTestDatabase } = require('./test-db-guard');

const lessonId = Object.keys(catalog)[0];
const lesson = catalog[lessonId];

function complete() {
  return {
    done: { [lessonId]: true },
    saved: {},
    checks: { [lessonId]: Object.fromEntries(Array.from({ length: lesson.checks }, (_, i) => [i, true])) },
    answers: { [lessonId]: Object.fromEntries(lesson.correct.map((value, index) => [index, value])) }
  };
}

function favorite() {
  return { ...A.empty(), saved: { [lessonId]: true } };
}

function percentile(values, ratio) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1)];
}

function makePool(max, statementTimeout) {
  return new Pool({
    connectionString: process.env.GEN_CHARGE_DATABASE_URL,
    max,
    connectionTimeoutMillis: 2000,
    statement_timeout: statementTimeout,
    query_timeout: statementTimeout,
    ssl: false
  });
}

test('local PostgreSQL acceptance and academy load beside the main pool', { timeout: 60000, skip: liveSkip() }, async () => {
  const admin = makePool(4, 8000);
  const seen = await admin.query('SELECT current_database() AS name, inet_server_addr()::text AS addr');
  assertConnectedTestDatabase({ query: async () => seen });
  await admin.query('DROP TABLE IF EXISTS academy_progress');
  await admin.query('DROP TABLE IF EXISTS users');
  await admin.query('CREATE TABLE users (user_id BIGINT PRIMARY KEY, blocked BOOLEAN NOT NULL DEFAULT FALSE)');
  await admin.query('INSERT INTO users(user_id, blocked) VALUES (-1, FALSE), (-2, FALSE)');

  const locker = await admin.connect();
  await locker.query('BEGIN');
  await locker.query('LOCK TABLE users IN ACCESS EXCLUSIVE MODE');
  const started = Date.now();
  const migrator = await admin.connect();
  try {
    await migrator.query('BEGIN');
    await migrator.query("SET LOCAL lock_timeout = '2s'");
    await migrator.query("SET LOCAL statement_timeout = '5s'");
    await migrator.query(A.migrationSql());
    await migrator.query('COMMIT');
  } finally {
    migrator.release();
  }
  const migrationMs = Date.now() - started;
  await locker.query('ROLLBACK');
  locker.release();
  assert.ok(migrationMs < 1000, `миграция ждала блокировку users: ${migrationMs} мс`);

  const again = Date.now();
  await admin.query(A.migrationSql());
  const secondMs = Date.now() - again;
  const foreign = await admin.query(`SELECT conname FROM pg_constraint WHERE conrelid = 'academy_progress'::regclass AND contype = 'f'`);
  assert.equal(foreign.rowCount, 0);
  const columns = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'academy_progress' ORDER BY ordinal_position`);
  assert.deepEqual(columns.rows.map(row => row.column_name), ['user_id', 'progress', 'revision', 'updated_at']);

  const academy = makePool(2, 3000);
  await assert.rejects(A.save(academy, '-1', 0, { ...A.empty(), done: { [lessonId]: true } }), /lesson_incomplete/);
  const partial = await academy.query('SELECT user_id FROM academy_progress');
  assert.equal(partial.rowCount, 0);

  const first = await A.save(academy, '-1', 0, complete());
  assert.equal(first.revision, 1);
  const lost = await A.save(academy, '-1', 0, complete());
  assert.equal(lost.revision, 1);
  assert.equal(lost.conflict, undefined);
  const stale = await A.save(academy, '-1', 0, favorite());
  assert.equal(stale.conflict, true);
  assert.equal((await A.read(academy, '-1')).revision, 1);
  const pair = await Promise.all([
    A.save(academy, '-2', 0, complete()),
    A.save(academy, '-2', 0, favorite())
  ]);
  assert.equal(pair.filter(item => item.conflict).length, 1);
  const winner = await A.read(academy, '-2');
  assert.equal(winner.revision, 1);
  assert.equal((await A.read(academy, '-1')).revision, 1);
  assert.notDeepEqual((await A.read(academy, '-1')).state, A.empty());

  await academy.end();
  const restarted = makePool(2, 3000);
  const afterRestart = await A.read(restarted, '-1');
  assert.equal(afterRestart.revision, 1);
  assert.deepEqual(afterRestart.state.done, { [lessonId]: true });

  const main = makePool(10, 3000);
  const holdPool = makePool(2, 8000);
  const baseline = [];
  for (let i = 0; i < 30; i += 1) {
    const mark = Date.now();
    await main.query('SELECT 1 AS bot');
    baseline.push(Date.now() - mark);
  }
  const holdStarted = Date.now();
  const held = Promise.all([0, 1].map(() => holdPool.query('SELECT pg_sleep(1.2)')));
  const during = [];
  while (Date.now() - holdStarted < 900) {
    const mark = Date.now();
    await main.query('SELECT 1 AS bot');
    during.push(Date.now() - mark);
  }
  await held;
  const academyWait = Date.now() - holdStarted;
  await holdPool.end();

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.get('/api/bot-ping', async (req, res) => {
    const mark = Date.now();
    await main.query('SELECT 1 AS bot');
    res.json({ ms: Date.now() - mark });
  });
  A.mount(app, {
    pool: restarted,
    migrate: true,
    vk: { clubGroupId: () => '214554778', communityList: () => [{ id: '214554778', token: 'local' }] },
    axios: { async post() { return { data: { response: 1 } }; } },
    requireUser: (req, res, next) => { req.userId = req.headers['x-test-user']; next(); }
  });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {

  async function ping() {
    const mark = Date.now();
    const response = await fetch(`http://127.0.0.1:${port}/api/bot-ping`);
    const body = await response.json();
    return { status: response.status, total: Date.now() - mark, db: body.ms };
  }
  const quiet = [];
  for (let i = 0; i < 20; i += 1) quiet.push(await ping());

  const readers = Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const req = http.get({
      host: '127.0.0.1',
      port,
      path: '/api/academy/content',
      headers: { 'x-test-user': '-1' }
    }, resolve);
    req.on('error', reject);
  }));
  const responses = await Promise.all(readers);
  const overflow = await fetch(`http://127.0.0.1:${port}/api/academy/content`, { headers: { 'x-test-user': '-1' } });
  const busy = [];
  for (let i = 0; i < 20; i += 1) busy.push(await ping());
  responses.forEach(response => response.destroy());

  const streamPings = [];
  let stopStream = false;
  const streaming = (async () => {
    while (!stopStream) streamPings.push(await ping());
  })();
  const downloaded = await fetch(`http://127.0.0.1:${port}/api/academy/content`, { headers: { 'x-test-user': '-1' } });
  const contentBytes = Buffer.byteLength(await downloaded.arrayBuffer());
  stopStream = true;
  await streaming;

  const burstPings = [];
  let stopPings = false;
  const pinging = (async () => {
    while (!stopPings) burstPings.push(await ping());
  })();
  const burstMark = Date.now();
  const saves = await Promise.all(Array.from({ length: 12 }, () => fetch(`http://127.0.0.1:${port}/api/academy/progress`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-user': '-1' },
    body: JSON.stringify({ revision: 1, state: favorite() })
  }).then(response => response.status)));
  const burstMs = Date.now() - burstMark;
  stopPings = true;
  await pinging;

  const report = {
    migration_ms: migrationMs,
    migration_again_ms: secondMs,
    baseline_p95_ms: percentile(baseline, 0.95),
    during_academy_sleep_p95_ms: percentile(during, 0.95),
    during_academy_sleep_max_ms: Math.max(...during),
    academy_pool_hold_ms: academyWait,
    bot_pings_during_sleep: during.length,
    quiet_http_p95_ms: percentile(quiet.map(item => item.total), 0.95),
    content_open_http_p95_ms: percentile(busy.map(item => item.total), 0.95),
    content_statuses: responses.map(response => response.statusCode),
    content_overflow: overflow.status,
    content_download_bytes: contentBytes,
    bot_during_download_p95_ms: streamPings.length ? percentile(streamPings.map(item => item.total), 0.95) : null,
    save_burst_ms: burstMs,
    save_statuses: saves,
    bot_during_saves_p95_ms: burstPings.length ? percentile(burstPings.map(item => item.total), 0.95) : null
  };
  console.log('ACADEMY_LOAD ' + JSON.stringify(report));

  assert.equal(overflow.status, 503);
  assert.deepEqual(responses.map(response => response.statusCode), [200, 200, 200, 200]);
  assert.ok(report.during_academy_sleep_p95_ms < 100, JSON.stringify(report));
  assert.ok(report.during_academy_sleep_p95_ms * 5 < report.academy_pool_hold_ms, JSON.stringify(report));
  assert.ok(report.content_open_http_p95_ms < 150, JSON.stringify(report));
  assert.ok(report.bot_during_saves_p95_ms < 150, JSON.stringify(report));
  assert.ok(saves.includes(200));
  assert.equal(saves.every(status => status === 200 || status === 503), true);
  const stored = await A.read(restarted, '-1');
  assert.equal(stored.revision, 2);
  assert.equal(stored.state.saved[lessonId], true);
  assert.equal((await A.read(restarted, '-2')).revision, 1);
  const left = await restarted.query('SELECT COUNT(*)::int AS n FROM academy_progress');
  assert.equal(left.rows[0].n, 2);
  assert.ok(contentBytes > 10e6);
  assert.equal(quiet.every(item => item.status === 200) && busy.every(item => item.status === 200) && streamPings.every(item => item.status === 200) && burstPings.every(item => item.status === 200), true);
  assert.ok(report.bot_during_download_p95_ms < 250, JSON.stringify(report));
} finally {
  await admin.query('DROP TABLE IF EXISTS academy_progress').catch(() => {});
  await admin.query('DROP TABLE IF EXISTS users').catch(() => {});
  server.close();
  await restarted.end();
  await main.end();
  await admin.end();
  await A.closePools();
}
});
