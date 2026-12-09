require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('./catalog');

function read(...parts) {
    return fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
}

test('приветственного бонуса нет в боте, во ВК, в базе и в настройках админки', () => {
    for (const file of [['core', 'bot.js'], ['core', 'vk.js'], ['core', 'db.js'], ['public', 'admin.html']]) {
        const text = read(...file);
        assert.equal(text.includes('start_bonus'), false, file.join('/'));
        assert.equal(text.includes('ensureUserBonus'), false, file.join('/'));
        assert.equal(text.includes('Приветственный бонус'), false, file.join('/'));
    }
});

test('общие настройки не принимают и не отдают стартовый бонус', async () => {
    const saved = [];
    const db = {
        async setSetting(key, value) { saved.push({ key, value }); },
        async getSettings() { return { general: { start_bonus: 50, site_url: 'https://example.test' } }; }
    };
    await catalog.load(db);
    assert.equal(Object.prototype.hasOwnProperty.call(catalog.getGeneral(), 'start_bonus'), false);
    const out = await catalog.saveGeneral(db, { start_bonus: 99, site_url: 'https://example.test' });
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'start_bonus'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(saved[0].value, 'start_bonus'), false);
    assert.equal(saved[0].value.site_url, 'https://example.test');
    await catalog.load({ async getSettings() { return {}; }, async setSetting() {} });
});
