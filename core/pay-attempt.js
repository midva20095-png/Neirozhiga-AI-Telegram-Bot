'use strict';

const crypto = require('crypto');

function cleanAttempt(value) {
    const text = String(value || '').trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text) ? text : '';
}

// Ключ вычисляется из идентификатора попытки и не хранится в памяти.
// Перезапуск процесса, повтор и одновременные вызовы дают тот же ключ.
// Пустой или чужой идентификатор каждый раз новый и ни к кому не привязан.
function stableKey(id) {
    const bytes = Buffer.from(crypto.createHash('sha256').update('yookassa-attempt-v1:' + id).digest().subarray(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

function keyFor(attemptId) {
    const id = cleanAttempt(attemptId);
    if (!id) return crypto.randomUUID();
    return stableKey(id);
}

module.exports = { cleanAttempt, keyFor, stableKey };
