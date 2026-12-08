'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const db = require('./db');
const auth = require('./auth');

function localChargeUrl(value) {
    try {
        const parsed = new URL(String(value || ''));
        const protocol = parsed.protocol;
        const host = parsed.hostname;
        const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
        return (protocol === 'postgres:' || protocol === 'postgresql:')
            && (host === 'localhost' || host === '127.0.0.1')
            && name === 'gen_charge_test';
    } catch (error) {
        return false;
    }
}

const DB_URL = process.env.GEN_CHARGE_DATABASE_URL || '';
const skipDb = localChargeUrl(DB_URL) ? false : 'нет локального GEN_CHARGE_DATABASE_URL на gen_charge_test';

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

async function assertLocal(client) {
    const parsed = new URL(DB_URL);
    assert.equal(parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost', true);
    assert.equal(decodeURIComponent(parsed.pathname.replace(/^\//, '')), 'gen_charge_test');
    const seen = await client.query('SELECT current_database() AS name, inet_server_addr() AS addr');
    assert.equal(seen.rows[0].name, 'gen_charge_test');
    const addr = seen.rows[0].addr;
    if (addr != null && addr !== '127.0.0.1' && addr !== '::1') throw new Error('refuse');
}

test('сбои gen_charge читаются без лишних полей и без успешных операций', { skip: skipDb }, async () => {
    const client = new Client({ connectionString: DB_URL, application_name: 'gen-failures-test' });
    await client.connect();
    try {
        await assertLocal(client);
        await client.query('BEGIN');
        const mark = 'gf-' + Date.now();
        const userId = '880000000123';
        const ids = {
            due: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            back: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            open: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            fresh: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            done: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
        };
        const sameTime = '2026-12-08T06:00:00Z';
        await client.query(
            `INSERT INTO gen_charge (id, user_id, amount, reason, status, created_at)
             VALUES ($1, $2, 30, $3, 'refund_due', $4),
                    ($5, $2, 30, $6, 'refunded', $4),
                    ($7, $2, 30, $8, 'open', $4),
                    ($9, $2, 30, $10, 'open', NOW()),
                    ($11, $2, 30, $12, 'succeeded', $4)`,
            [ids.due, userId, mark + ' due', sameTime, ids.back, mark + ' back', ids.open, mark + ' open', ids.fresh, mark + ' fresh', ids.done, mark + ' done']
        );
        const found = await db.adminGenFailures({ q: mark, limit: 10, platform: 'all' }, client);
        assert.equal(found.available, true);
        assert.equal(found.scope, 'system');
        assert.match(found.scopeNote, /не статистика/);
        assert.deepEqual(found.rows.map(row => row.id), [ids.back, ids.due, ids.open]);
        assert.equal(found.rows.some(row => row.id === ids.fresh || row.status === 'succeeded'), false);
        const sample = found.rows.find(row => row.id === ids.open);
        assert.deepEqual(Object.keys(sample).sort(), ['ageSeconds', 'amount', 'createdAt', 'id', 'reason', 'status', 'statusLabel', 'userId']);
        assert.equal(sample.statusLabel, 'исход неизвестен');
        assert.equal(found.rows.find(row => row.id === ids.due).statusLabel, 'возврат ожидается');
        assert.equal(found.rows.find(row => row.id === ids.back).statusLabel, 'возвращено');
        assert.equal(sample.amount, 30);
        assert.equal('platform' in sample || 'community' in sample || 'model' in sample || 'prompt' in sample, false);
        const page = await db.adminGenFailures({ q: mark, limit: 1, offset: 1 }, client);
        assert.equal(page.limit, 1);
        assert.equal(page.offset, 1);
        assert.deepEqual(page.rows.map(row => row.id), [ids.due]);
        const clamped = await db.adminGenFailures({ q: mark, limit: 999999, offset: -4, status: 'succeeded' }, client);
        assert.equal(clamped.limit, 50);
        assert.equal(clamped.offset, 0);
        assert.equal(clamped.rows.some(row => row.status === 'succeeded'), false);
        const hidden = await db.adminGenFailures({ group: '214554778', platform: 'all', q: mark }, client);
        assert.equal(hidden.available, false);
        assert.equal(hidden.reason, 'no_community_column');
        assert.deepEqual(hidden.rows, []);
        assert.equal('suspicious' in found || 'suspiciousNote' in found, false);
        assert.equal('suspicious' in hidden, false);
        const platform = await db.adminGenFailures({ platform: 'vk', q: mark }, client);
        assert.equal(platform.available, false);
        assert.equal(platform.reason, 'no_platform_column');
        assert.equal(platform.rows.length, 0);
        const badPlatform = await db.adminGenFailures({ platform: 'site', q: mark }, client);
        assert.equal(badPlatform.reason, 'bad_platform');
        const badGroup = await db.adminGenFailures({ group: 'club', q: mark }, client);
        assert.equal(badGroup.reason, 'bad_group');
        const after = await client.query('SELECT status FROM gen_charge WHERE id = $1', [ids.due]);
        assert.equal(after.rows[0].status, 'refund_due');
        assert.equal(JSON.stringify(found).includes('SELECT'), false);
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        await client.end();
    }
});

test('маршрут сбоев требует админа и не отдаёт чужой разрез', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const line = source.split('\n').find(item => item.includes("'/api/admin/gen-failures'"));
    assert.match(line, /requireAdmin/);
    const dbSource = fs.readFileSync(path.join(__dirname, 'db.js'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(__dirname, '../public/admin.html'), 'utf8');
    assert.equal(dbSource.includes('listUnlinkedDebits'), false);
    assert.equal(adminHtml.includes('Старые списания'), false);
    const card = adminHtml.slice(adminHtml.indexOf('function genFailureCard'), adminHtml.indexOf('async function paintGenFailures'));
    ['Вернуть', 'Начислить', 'Списать'].forEach(label => assert.equal(card.includes(label), false));
    const { startWebApp } = require('../ui_modules/webapp_server');
    const token = auth.issueAdminToken('password');
    const app = startWebApp({ listen: false });
    const server = await listen(app);
    try {
        const port = server.address().port;
        const denied = await fetch('http://127.0.0.1:' + port + '/api/admin/gen-failures?limit=999999&status=succeeded');
        assert.equal(denied.status, 401);
        const body = await denied.json();
        assert.deepEqual(body, { error: 'admin_auth_required' });
        const asUser = await fetch('http://127.0.0.1:' + port + '/api/admin/gen-failures', {
            headers: { authorization: 'Bearer ' + auth.signUserId(880000000123) }
        });
        assert.equal(asUser.status, 401);
        assert.deepEqual(await asUser.json(), { error: 'admin_auth_required' });
        const allowed = await fetch('http://127.0.0.1:' + port + '/api/admin/gen-failures?group=214554778&platform=all&limit=999999', {
            headers: { authorization: 'Bearer ' + token }
        });
        assert.equal(allowed.status, 200);
        const open = await allowed.json();
        assert.equal(open.available, false);
        assert.equal(open.reason, 'no_community_column');
        assert.deepEqual(open.rows, []);
        assert.equal(JSON.stringify(open).includes('SELECT'), false);
        const bad = await fetch('http://127.0.0.1:' + port + '/api/admin/gen-failures?platform=telegram', {
            headers: { authorization: 'Bearer ' + token }
        });
        const refused = await bad.json();
        assert.equal(refused.reason, 'bad_platform');
        assert.equal(refused.rows.length, 0);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
