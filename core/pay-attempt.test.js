'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pay = require('./pay-attempt');

test('одна попытка покупки держит ключ, новая попытка получает другой', () => {
    const now = Date.parse('2026-12-10T00:00:00Z');
    const one = '11111111-1111-4111-8111-111111111111';
    const two = '22222222-2222-4222-8222-222222222222';
    const first = pay.keyFor(one, now);
    assert.equal(pay.keyFor(one, now + 1000), first);
    assert.notEqual(pay.keyFor(two, now + 1000), first);
    assert.notEqual(pay.keyFor('', now), pay.keyFor('', now));
    assert.equal(pay.cleanAttempt('user-1-pack-3'), '');
    assert.equal(pay.cleanAttempt('attempt-1'), '');
    assert.equal(pay.keyFor('user-1-pack-3', now) !== pay.keyFor('user-1-pack-3', now), true);
});

test('ключ попытки забывается через сутки и не блокирует такую же покупку позже', () => {
    const now = Date.parse('2026-12-10T00:00:00Z');
    const id = '33333333-3333-4333-8333-333333333333';
    const first = pay.keyFor(id, now);
    const later = pay.keyFor(id, now + pay.HOLD_MS + 1);
    assert.notEqual(later, first);
});
