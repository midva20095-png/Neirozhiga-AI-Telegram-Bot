'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Client } = require('pg');
const db = require('./db');
const auth = require('./auth');

const DB_URL = 'postgres://gencharge:gencharge@127.0.0.1:5432/gen_charge_test';

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

test('сбои gen_charge читаются без лишних полей и без успешных операций', async () => {
    const name = new URL(DB_URL).pathname.replace(/^\//, '');
    assert.equal(name, 'gen_charge_test');
    const client = new Client({ connectionString: DB_URL, application_name: 'gen-failures-test' });
    await client.connect();
    try {
        const seen = await client.query('SELECT current_database() AS name');
        assert.equal(seen.rows[0].name, 'gen_charge_test');
        await client.query('BEGIN');
        const mark = 'gf-' + Date.now();
        const userId = '880000000123';
        const ids = {
            due: '11111111-1111-4111-8111-111111111111',
            back: '22222222-2222-4222-8222-222222222222',
            open: '33333333-3333-4333-8333-333333333333',
            done: '44444444-4444-4444-8444-444444444444'
        };
        for (const [status, id] of [['refund_due', ids.due], ['refunded', ids.back], ['open', ids.open], ['succeeded', ids.done]]) {
            await client.query(
                `INSERT INTO gen_charge (id, user_id, amount, reason, status, created_at)
                 VALUES ($1, $2, 30, $3, $4, '1990-01-01T00:00:00Z')`,
                [id, userId, mark + ' ' + status, status]
            );
        }
        const min = await client.query('SELECT MIN(created_at) AS at FROM gen_charge');
        const earlyId = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -15, 10, $2, $3::timestamptz - interval '1 second')
             RETURNING id`,
            [userId, mark + ' early', min.rows[0].at]
        );
        const sameId = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -15, 10, $2, $3)
             RETURNING id`,
            [userId, mark + ' same', min.rows[0].at]
        );
        const found = await db.adminGenFailures({ q: mark, limit: 10 }, client);
        assert.equal(found.available, true);
        assert.deepEqual(found.rows.map(row => row.id).sort(), [ids.due, ids.back, ids.open].sort());
        assert.equal(found.rows.some(row => row.status === 'succeeded'), false);
        const sample = found.rows.find(row => row.id === ids.open);
        assert.deepEqual(Object.keys(sample).sort(), ['ageSeconds', 'amount', 'createdAt', 'id', 'reason', 'status', 'statusLabel', 'userId']);
        assert.equal(sample.statusLabel, 'исход неизвестен');
        assert.equal(found.rows.find(row => row.id === ids.due).statusLabel, 'возврат ожидается');
        assert.equal(found.rows.find(row => row.id === ids.back).statusLabel, 'возвращено');
        assert.equal(sample.amount, 30);
        assert.equal('platform' in sample || 'community' in sample || 'model' in sample, false);
        const one = await db.adminGenFailures({ q: mark, status: 'open', limit: 1, offset: 0 }, client);
        assert.deepEqual(one.rows.map(row => row.id), [ids.open]);
        const hidden = await db.adminGenFailures({ group: '214554778', q: mark }, client);
        assert.equal(hidden.available, false);
        assert.deepEqual(hidden.rows, []);
        assert.equal(hidden.suspicious.length, 0);
        const platform = await db.adminGenFailures({ platform: 'vk', q: mark }, client);
        assert.equal(platform.available, false);
        assert.equal(found.suspicious.some(row => row.historyId === Number(earlyId.rows[0].id)), true);
        assert.equal(found.suspicious.some(row => row.historyId === Number(sameId.rows[0].id)), false);
        assert.equal(found.suspicious.every(row => row.link === 'none'), true);
        assert.match(found.suspiciousNote, /не доказывает сбой/);
        const after = await client.query('SELECT status FROM gen_charge WHERE id = $1', [ids.due]);
        assert.equal(after.rows[0].status, 'refund_due');
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        await client.end();
    }
});

test('маршрут сбоев требует админа и не отдаёт текст SQL', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const line = source.split('\n').find(item => item.includes("'/api/admin/gen-failures'"));
    assert.match(line, /requireAdmin/);
    const token = auth.issueAdminToken('password');
    const app = express();
    app.get('/api/admin/gen-failures', (req, res, next) => {
        const header = req.headers.authorization || '';
        const raw = header.startsWith('Bearer ') ? header.slice(7) : header;
        if (!auth.verifyAdminToken(raw)) return res.status(401).json({ error: 'admin_auth_required' });
        return next();
    }, (req, res) => {
        res.json(db.genFailureScope(req.query));
    });
    const server = await listen(app);
    try {
        const port = server.address().port;
        const denied = await fetch('http://127.0.0.1:' + port + '/api/admin/gen-failures');
        assert.equal(denied.status, 401);
        const body = await denied.json();
        assert.equal(body.error, 'admin_auth_required');
        assert.equal(JSON.stringify(body).includes('SELECT'), false);
        const allowed = await fetch('http://127.0.0.1:' + port + '/api/admin/gen-failures?group=214554778', {
            headers: { authorization: 'Bearer ' + token }
        });
        assert.equal(allowed.status, 200);
        const open = await allowed.json();
        assert.equal(open.available, false);
        assert.equal(open.reason, 'no_community_column');
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
