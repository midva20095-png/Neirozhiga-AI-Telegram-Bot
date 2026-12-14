'use strict';

const { setTimeout: wait } = require('node:timers/promises');

// Only initialization is retried. A failed payment, debit or generation is never replayed here.
const temporary = new Set([
  '57P01', '57P02', '57P03', '53300', 'ECONNRESET', 'ECONNREFUSED',
  'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH'
]);
function transient(err) {
  if (!err) return false;
  if (temporary.has(err.code) || /^08[A-Z0-9]{3}$/.test(err.code || '')) return true;
  return /^(Connection terminated (unexpectedly|due to connection timeout)|timeout exceeded when trying to connect)$/i.test(err.message || '');
}
function errorCode(err) {
  return /^[A-Z0-9_]{3,20}$/.test(err?.code || '') ? err.code : 'DISCONNECTED';
}
function onIdleError(err) {
  // node-postgres already removes the failed idle client. Do not end the pool.
  console.warn('[db] Соединение в пуле закрыто, код ' + errorCode(err));
}
async function initialize(init, sleep = wait, report = console.warn) {
  let delay = 1000;
  for (;;) {
    try {
      await init();
      return;
    } catch (err) {
      if (!transient(err)) throw err;
      report('[db] База недоступна (' + errorCode(err) + '), повтор через ' + delay / 1000 + ' с');
      await sleep(delay);
      delay = Math.min(delay * 2, 30000);
    }
  }
}
module.exports = { initialize, onIdleError, transient, errorCode };
