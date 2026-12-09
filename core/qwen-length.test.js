'use strict';
require('./test-secrets');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const catalog = require('./catalog');
const db = require('./db');
const gen = require('./generate');
const fields = require('./template_fields');

function stubDb() {
    const prev = {
        beginGenCharge: db.beginGenCharge,
        markGenSucceeded: db.markGenSucceeded,
        scheduleGenMark: db.scheduleGenMark,
        recordGeneration: db.recordGeneration,
        setCurrentModel: db.setCurrentModel,
        saveWork: db.saveWork,
        updateBalance: db.updateBalance
    };
    const charges = [];
    db.beginGenCharge = async (args) => {
        charges.push(args.amount);
        return { ok: true, created: true, balance: 70 };
    };
    db.markGenSucceeded = async () => ({ status: 'succeeded' });
    db.scheduleGenMark = () => {};
    db.recordGeneration = async () => {};
    db.setCurrentModel = async () => {};
    db.saveWork = async () => 1;
    db.updateBalance = async () => 0;
    return {
        charges,
        restore() {
            Object.assign(db, prev);
        }
    };
}

test('озвучка отклоняет длину до списания и оставляет цену 100', async () => {
    const ordinary = catalog.getModel('qwen3-tts');
    const flash = catalog.getModel('qwen3-tts-flash');
    assert.equal(catalog.quote(ordinary, {}), 100);
    assert.equal(catalog.quote(flash, {}), 100);
    const box = stubDb();
    let calls = 0;
    const plugin = {
        processRequest: async () => {
            calls += 1;
            return { type: 'audio', buffer: Buffer.from('ok'), text: '' };
        }
    };
    try {
        for (const [model, prompt] of [
            [ordinary, ''],
            [flash, ''],
            [ordinary, ' '],
            [flash, '   '],
            [ordinary, '\n\t '],
            [flash, 'я'.repeat(2001)],
            [ordinary, 'я'.repeat(5001)],
            [ordinary, 'я'.repeat(5000) + ' '],
            [flash, '😀'.repeat(2001)],
            [ordinary, '😀'.repeat(5001)]
        ]) {
            await assert.rejects(() => gen.run({
                userId: '7700301',
                prompt,
                model,
                plugin,
                charge: 100
            }), error => error.code === 'user' && gen.userMessage(error) === error.message);
        }
        assert.equal(box.charges.length, 0);
        assert.equal(calls, 0);
        const paid = await gen.run({
            userId: '7700302',
            prompt: 'я'.repeat(1001),
            model: ordinary,
            plugin
        });
        assert.equal(paid.cost, 100);
        assert.deepEqual(box.charges, [100]);
        assert.equal(calls, 1);
        const edge = await gen.run({
            userId: '7700303',
            prompt: 'я, я!',
            model: flash,
            plugin
        });
        assert.equal(edge.cost, 100);
        assert.deepEqual(box.charges, [100, 100]);
        const long = await gen.run({
            userId: '7700304',
            prompt: 'я'.repeat(5000),
            model: ordinary,
            plugin
        });
        assert.equal(long.cost, 100);
        assert.equal(calls, 3);
        let seen = '';
        const recording = {
            processRequest: async (context) => {
                seen = context.prompt;
                calls += 1;
                return { type: 'audio', buffer: Buffer.from('ok'), text: '' };
            }
        };
        const built = fields.buildPrompt('Озвучь {фраза}.', [
            { key: 'фраза', label: 'Фраза', type: 'текст' },
            { key: 'заметка', label: 'Заметка', type: 'текст' }
        ], { фраза: '  я, я!  ', заметка: 'ещё слово' });
        assert.match(built, /я, я!/);
        assert.match(built, /Данные от пользователя/);
        assert.match(built, /Заметка: ещё слово/);
        const voiced = await gen.run({
            userId: '7700305',
            prompt: built,
            model: flash,
            plugin: recording
        });
        assert.equal(voiced.cost, 100);
        assert.equal(seen, built);
        assert.equal(calls, 4);
        const tooLong = fields.buildPrompt('я'.repeat(1970), [
            { key: 'заметка', label: 'Заметка', type: 'текст' }
        ], { заметка: 'ещё слово сверх предела' });
        assert.ok(tooLong.length > 2000);
        await assert.rejects(() => gen.run({
            userId: '7700306',
            prompt: tooLong,
            model: flash,
            plugin: recording
        }), error => error.code === 'user' && error.message.includes(String(tooLong.length)) && error.message.includes('можно 2000'));
        assert.equal(calls, 4);
        const spaced = '  я  ';
        const kept = await gen.run({
            userId: '7700307',
            prompt: spaced,
            model: ordinary,
            plugin: recording
        });
        assert.equal(kept.cost, 100);
        assert.equal(seen, spaced);
    } finally {
        box.restore();
    }
});

test('каналы не подменяют пустую озвучку и не режут её общим потолком 3500', () => {
    const bot = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
    const collect = bot.slice(bot.indexOf('async function collectAndGenerate'), bot.indexOf('const handleTextMessage'));
    assert.match(collect, /model\.key === 'qwen3-tts' \|\| model\.key === 'qwen3-tts-flash'/);
    assert.match(collect, /!voiceModel && prompt\.length > 3500/);
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const route = server.slice(server.indexOf("app.post('/api/generate'"), server.indexOf("app.post('/api/transfer'"));
    assert.match(route, /if \(!prompt && templateKind !== 'audio'\) prompt = 'Сделай изображение по прикреплённому фото'/);
    assert.match(route, /templateKind !== 'video' && templateKind !== 'audio'/);
});
