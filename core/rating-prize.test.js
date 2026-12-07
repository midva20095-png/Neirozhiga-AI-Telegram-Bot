const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('отметка месяца ставится только после начисления', () => {
    const src = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const start = src.indexOf("'/api/admin/vk/rating-bonus'");
    const block = src.slice(start, src.indexOf("'/api/admin/vk/shop'", start));
    const guard = block.indexOf('if (run.count > 0)');
    const mark = block.indexOf('db.setSetting');
    assert.ok(guard > 0);
    assert.ok(mark > guard);
    assert.equal(block.includes('updateBalance'), false);
    assert.match(block, /already: !body\.again/);
});

test('postgres: приз рейтинга одному победителю один раз', { skip: process.env.RATING_DATABASE_URL ? false : 'нет RATING_DATABASE_URL' }, () => {
    const result = spawnSync(process.execPath, ['core/rating-prize.live.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, DATABASE_URL: process.env.RATING_DATABASE_URL },
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
});
