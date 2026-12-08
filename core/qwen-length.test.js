'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('./catalog');
const db = require('./db');
const gen = require('./generate');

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
            [flash, 'я'.repeat(2001)],
            [ordinary, 'я'.repeat(5001)],
            [flash, '😀'.repeat(2001)]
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
    } finally {
        box.restore();
    }
});
