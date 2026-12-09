'use strict';
require('./test-secrets');

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const copy = require('./google-copy');
const marks = require('./audit-marks');

test('бот не обращается к Google, пока копия выключена', async () => {
    const saved = {
        copy: process.env.GOOGLE_COPY,
        url: process.env.GOOGLE_SCRIPT_URL,
        sheet: process.env.GOOGLE_SHEET_ID,
        post: axios.post
    };
    delete process.env.GOOGLE_COPY;
    delete process.env.GOOGLE_SCRIPT_URL;
    delete process.env.GOOGLE_SHEET_ID;
    let called = 0;
    axios.post = async () => { called += 1; return { status: 200 }; };
    const db = { pool: { query: async () => { throw new Error('база не должна читаться'); } } };
    try {
        assert.equal(copy.enabled(), false);
        assert.equal(copy.status().note.includes('PostgreSQL'), true);
        const result = await copy.syncSafe(db);
        assert.equal(result.skipped, true);
        assert.equal(called, 0);
    } finally {
        axios.post = saved.post;
        if (saved.copy == null) delete process.env.GOOGLE_COPY; else process.env.GOOGLE_COPY = saved.copy;
        if (saved.url == null) delete process.env.GOOGLE_SCRIPT_URL; else process.env.GOOGLE_SCRIPT_URL = saved.url;
        if (saved.sheet == null) delete process.env.GOOGLE_SHEET_ID; else process.env.GOOGLE_SHEET_ID = saved.sheet;
    }
});

test('сбой Google не выходит из копии', async () => {
    const saved = {
        copy: process.env.GOOGLE_COPY,
        url: process.env.GOOGLE_SCRIPT_URL,
        sheet: process.env.GOOGLE_SHEET_ID,
        post: axios.post
    };
    process.env.GOOGLE_COPY = '1';
    process.env.GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/example/exec';
    process.env.GOOGLE_SHEET_ID = 'sheet-1';
    axios.post = async () => { throw new Error('таймаут'); };
    try {
        const result = await copy.syncSafe({
            pool: { query: async () => ({ rows: [{ payment_id: 'pay-1', user_id: '7', credits: 100, created_at: '2026-12-10' }] }) }
        });
        assert.equal(result.ok, false);
        assert.equal(result.error, 'копия не ушла');
    } finally {
        axios.post = saved.post;
        if (saved.copy == null) delete process.env.GOOGLE_COPY; else process.env.GOOGLE_COPY = saved.copy;
        if (saved.url == null) delete process.env.GOOGLE_SCRIPT_URL; else process.env.GOOGLE_SCRIPT_URL = saved.url;
        if (saved.sheet == null) delete process.env.GOOGLE_SHEET_ID; else process.env.GOOGLE_SHEET_ID = saved.sheet;
    }
});

test('отметка аудита хранит дату, результат и источник', () => {
    assert.equal(marks.keyFor('tg', '214554778'), '');
    assert.equal(marks.keyFor('vk', '214554778'), 'audit:vk:214554778');
    const saved = marks.clean({
        money: { state: 'pass', note: 'вебхук один раз', at: '2026-12-10T00:00:00.000Z', source: 'чужой' },
        bot: { state: 'unknown', note: 'нет', at: '2026-12-10T00:00:00.000Z' },
        secret: { state: 'pass', note: 'токен', at: '2026-12-10T00:00:00.000Z' }
    });
    assert.equal(saved.money.state, 'pass');
    assert.equal(saved.money.source, 'admin');
    assert.equal(saved.bot, undefined);
    assert.equal(saved.secret, undefined);
    assert.deepEqual(marks.read(JSON.stringify(saved)).money.note, 'вебхук один раз');
});
