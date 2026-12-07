const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('заявка магазина больше не начисляет отдельным запросом', () => {
    const src = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const start = src.indexOf("if (action === 'credit')");
    const block = src.slice(start, src.indexOf('Неизвестное действие', start));
    assert.match(block, /shop\.takeCreditOrder/);
    assert.match(block, /taken\.balance/);
    assert.doesNotMatch(block, /updateBalance|reopenOrder/);
});

test('postgres: обмен бонусов начисляет один раз', { skip: process.env.SHOP_DATABASE_URL ? false : 'нет SHOP_DATABASE_URL' }, () => {
    const result = spawnSync(process.execPath, ['core/shop-credit.live.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, DATABASE_URL: process.env.SHOP_DATABASE_URL },
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
});
