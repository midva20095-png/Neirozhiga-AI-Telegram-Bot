'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { initialize, transient, onIdleError } = require('./database-start');

test('startup retries only temporary connection failures, then proceeds once', async () => {
  const delays = [], reports = [];
  let attempts = 0;
  await initialize(async () => {
    if (++attempts === 1) throw Error('Connection terminated due to connection timeout');
    if (attempts < 8) throw Object.assign(Error('private'), {code:'57P03'});
  }, async ms => { delays.push(ms); }, msg => reports.push(msg));
  assert.deepEqual(delays,[1000,2000,4000,8000,16000,30000,30000]);
  assert.equal(attempts,8);
  assert.equal(reports.some(s => s.includes('private')),false);
});
test('schema failures and invalid credentials are not retried', async () => {
  for (const code of ['28P01','42P01','42601']) {
    const err = Object.assign(Error('startup'),{code});
    await assert.rejects(initialize(async () => { throw err; }, () => assert.fail()),err);
  }
  for (const code of ['08006','57P01','ECONNREFUSED','ECONNRESET']) assert.ok(transient({code}));
});
test('the real idle pool has an error listener and does not log connection details', t => {
  const pool = require('./db').pool;
  assert.ok(pool.listeners('error').includes(onIdleError));
  const messages = [];
  t.mock.method(console,'warn', msg => messages.push(msg));
  pool.emit('error', Object.assign(Error('private'),{code:'57P01'}));
  assert.equal(messages.length,1);
  assert.match(messages[0],/57P01/);
  assert.doesNotMatch(messages[0],/private/);
});
