'use strict';

const crypto = require('crypto');

const HOLD_MS = 24 * 60 * 60 * 1000;
const attempts = new Map();

function cleanAttempt(value) {
    const text = String(value || '').trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text) ? text : '';
}

function sweep(now) {
    const at = Number(now) || Date.now();
    for (const [key, row] of attempts) {
        if (at - row.at > HOLD_MS) attempts.delete(key);
    }
}

// Один и тот же attemptId — один ключ ЮKassa. Новый attemptId — новая покупка.
// Пустой идентификатор не привязывается к пользователю и пакету.
function keyFor(attemptId, now) {
    sweep(now);
    const id = cleanAttempt(attemptId);
    if (!id) return crypto.randomUUID();
    const found = attempts.get(id);
    if (found) return found.key;
    const key = crypto.randomUUID();
    attempts.set(id, { key, at: Number(now) || Date.now() });
    return key;
}

module.exports = { cleanAttempt, keyFor, HOLD_MS };
