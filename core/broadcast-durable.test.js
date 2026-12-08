const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const layer = require('./broadcast-durable');

test('адрес рассылки принимается только для локальной gen_charge_test', () => {
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@127.0.0.1:5432/gen_charge_test'), true);
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@127.0.0.1:5432/gen_charge_other'), false);
    assert.equal(layer.localChargeUrl('postgres://gencharge:gencharge@example.com:5432/gen_charge_test'), false);
    assert.equal(layer.CONFIRM_MS, 15 * 60 * 1000);
    assert.equal(layer.KEEP_RUN_MS, 90 * 24 * 60 * 60 * 1000);
    assert.equal(layer.KEEP_REQUEST_MS, 180 * 24 * 60 * 60 * 1000);
    assert.equal(layer.JOURNAL_MAX, 200);
});

test('устойчивая рассылка не подключена к рабочему пути и не хранит секреты', () => {
    const sql = fs.readFileSync(layer.SQL_PATH, 'utf8');
    assert.equal(/prompt|token|secret|upload_url|signed/i.test(sql), false);
    assert.match(sql, /broadcast_run_one_active/);
    assert.match(sql, /not_started/);
    const root = __dirname;
    assert.equal(fs.readFileSync(path.join(root, '../ui_modules/webapp_server.js'), 'utf8').includes('broadcast-durable'), false);
    assert.equal(fs.readFileSync(path.join(root, 'broadcast-jobs.js'), 'utf8').includes('broadcast_run'), false);
    assert.equal(fs.readFileSync(path.join(root, 'db.js'), 'utf8').includes('broadcast_run'), false);
});
