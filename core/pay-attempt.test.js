'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pay = require('./pay-attempt');

test('одна попытка покупки держит ключ, новая попытка получает другой', () => {
    const one = '11111111-1111-4111-8111-111111111111';
    const two = '22222222-2222-4222-8222-222222222222';
    const first = pay.keyFor(one);
    assert.equal(pay.keyFor(one), first);
    assert.deepEqual([pay.keyFor(one), pay.keyFor(one)], [first, first]);
    assert.notEqual(pay.keyFor(two), first);
    assert.notEqual(pay.keyFor(''), pay.keyFor(''));
    assert.equal(pay.cleanAttempt('user-1-pack-3'), '');
    assert.equal(pay.cleanAttempt('attempt-1'), '');
    assert.notEqual(pay.keyFor('user-1-pack-3'), pay.keyFor('user-1-pack-3'));
});

test('перезапуск процесса не меняет ключ той же попытки', () => {
    const id = '33333333-3333-4333-8333-333333333333';
    const first = pay.keyFor(id);
    delete require.cache[require.resolve('./pay-attempt')];
    const again = require('./pay-attempt');
    assert.equal(again.keyFor(id), first);
    assert.equal(again.keyFor(id), again.stableKey(id));
});
