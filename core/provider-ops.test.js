const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const layer = require('./provider-ops');

test('адрес сверки принимается только для локальной gen_charge_test', () => {
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@127.0.0.1:5432/gen_charge_test'), true);
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@localhost:5432/gen_charge_test'), true);
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@127.0.0.1:5432/gen_charge_other'), false);
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@127.0.0.1.evil:5432/gen_charge_test'), false);
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@example.com:5432/gen_charge_test'), false);
    assert.equal(layer.localChargeUrl(''), false);
});

test('таблицы сверки не хранят секреты, промпты и подписанные адреса', () => {
    const sql = fs.readFileSync(layer.SQL_PATH, 'utf8');
    assert.equal(/prompt|token|secret|upload_url|signed/i.test(sql), false);
    assert.match(sql, /provider_generation/);
    assert.match(sql, /provider_attempt/);
    assert.match(sql, /provider_result/);
    assert.match(sql, /provider_recovery_lease/);
    assert.match(sql, /provider_attempt_external_uidx/);
    const server = fs.readFileSync(require('path').join(__dirname, 'db.js'), 'utf8');
    assert.equal(server.includes('provider_generation'), false);
    const generate = fs.readFileSync(require('path').join(__dirname, 'generate.js'), 'utf8');
    assert.equal(generate.includes('provider-ops'), false);
});
