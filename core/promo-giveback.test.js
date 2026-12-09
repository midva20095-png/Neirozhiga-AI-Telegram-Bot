require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { liveSkip, liveChildEnv } = require('./test-db-guard');
const promo = require('./promo');

test('пустой номер промокода не открывает транзакцию', async () => {
    await promo.giveBack(0, '-7');
    await promo.giveBack('нет', '-7');
});

test('postgres: возврат промокода возвращает использование и допуск вместе', { skip: liveSkip() }, () => {
    const result = spawnSync(process.execPath, ['core/promo-giveback.live.js'], {
        cwd: path.join(__dirname, '..'),
        env: liveChildEnv(),
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
});
