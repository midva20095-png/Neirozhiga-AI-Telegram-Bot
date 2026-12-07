const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('бонус ВК заменён на одной строке, в Telegram строка не тронута', () => {
    const vk = fs.readFileSync(path.join(__dirname, 'vk.js'), 'utf8');
    const handler = vk.slice(vk.indexOf('async function handleUpdate'), vk.indexOf('async function noticeGroup'));
    assert.match(handler, /ensureUserBonus\(account, `vk:\$\{incoming\.fromId\}`, catalog\.getGeneral\(\)\.start_bonus\)/);
    assert.equal(handler.includes('Приветственный бонус'), false);
    const bot = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
    assert.match(bot, /await db\.updateBalance\(ctx\.from\.id, bonus, 'Приветственный бонус'\)/);
});

test('postgres: приветственный бонус только новой строке', { skip: process.env.BONUS_DATABASE_URL ? false : 'нет BONUS_DATABASE_URL' }, () => {
    const result = spawnSync(process.execPath, ['core/welcome-bonus.live.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, DATABASE_URL: process.env.BONUS_DATABASE_URL },
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
});
