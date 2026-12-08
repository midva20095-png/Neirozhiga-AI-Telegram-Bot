'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('./catalog');
const db = require('./db');
const gen = require('./generate');
const input = require('./bratukha_input');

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
            db.beginGenCharge = prev.beginGenCharge;
            db.markGenSucceeded = prev.markGenSucceeded;
            db.scheduleGenMark = prev.scheduleGenMark;
            db.recordGeneration = prev.recordGeneration;
            db.setCurrentModel = prev.setCurrentModel;
            db.saveWork = prev.saveWork;
            db.updateBalance = prev.updateBalance;
        }
    };
}

test('длина Suno считается по символам Юникода и режется до списания', async () => {
    assert.equal(catalog.getModel('suno').desc, 'Песня, инструментал или звуки. 30 кредитов.');
    assert.equal(catalog.quote(catalog.getModel('suno'), { quality: 'song' }), 30);
    assert.equal(catalog.quote(catalog.getModel('suno'), { quality: 'sounds' }), 30);
    assert.equal(input.sunoTextLength('я'.repeat(2999) + '😀'), 3000);
    assert.equal(input.sunoTextLength('я'.repeat(3000) + '😀'), 3001);
    assert.equal('😀'.length, 2);
    const kept = input.buildSiteInput(catalog.getModel('suno'), { prompt: 'я'.repeat(2999) + '😀', quality: 'song' });
    assert.equal(kept.input.prompt_simple.endsWith('😀'), true);
    assert.equal(kept.input.suno_generation_type, 'create_track');
    const sounds = input.buildSiteInput(catalog.getModel('suno'), { prompt: 'з'.repeat(499) + '😀', quality: 'sounds' });
    assert.equal(sounds.input.suno_generation_type, 'sounds');
    assert.equal(sounds.input.sounds_prompt.endsWith('😀'), true);

    const model = catalog.getModel('suno');
    const box = stubDb();
    let calls = 0;
    const plugin = {
        processRequest: async (context) => {
            calls += 1;
            assert.equal(context.modelKey, 'suno');
            return { type: 'audio', buffer: Buffer.from('ok'), text: '' };
        }
    };
    try {
        await assert.rejects(() => gen.run({
            userId: '7700101',
            prompt: 'а'.repeat(3001),
            model,
            plugin,
            quality: 'song',
            charge: 30
        }), error => error.code === 'user' && error.message.includes('3001'));
        assert.equal(box.charges.length, 0);
        assert.equal(calls, 0);

        await assert.rejects(() => gen.run({
            userId: '7700102',
            prompt: 'б'.repeat(501),
            model,
            plugin,
            quality: 'sounds',
            charge: 0
        }), error => error.code === 'user' && error.message.includes('501'));
        assert.equal(box.charges.length, 0);
        assert.equal(calls, 0);

        const paid = await gen.run({
            userId: '7700103',
            prompt: 'а'.repeat(3000),
            model,
            plugin,
            quality: 'song'
        });
        assert.equal(paid.cost, 30);
        assert.deepEqual(box.charges, [30]);
        assert.equal(calls, 1);

        const free = await gen.run({
            userId: '7700104',
            prompt: 'в'.repeat(500),
            model,
            plugin,
            quality: 'sounds',
            charge: 0
        });
        assert.equal(free.cost, 0);
        assert.deepEqual(box.charges, [30]);
        assert.equal(calls, 2);
        assert.equal(catalog.quote(model, { quality: 'instrumental' }), 30);
    } finally {
        box.restore();
    }
});
