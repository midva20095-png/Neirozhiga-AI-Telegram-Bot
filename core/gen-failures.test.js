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
        const otherId = '880000000124';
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
        const min = await client.query('SELECT MIN(created_at) AS at FROM gen_charge');
        const oldAt = min.rows[0].at;
        const generation = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -30, 10, $2, $3::timestamptz - interval '20 minutes')
             RETURNING id, created_at`,
            [userId, 'Генерация · ' + mark, oldAt]
        );
        const transfer = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -30, 10, $2, $3::timestamptz - interval '20 minutes')
             RETURNING id`,
            [userId, 'Перенос на сайт · ' + mark, oldAt]
        );
        const shop = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -10, 10, $2, $3::timestamptz - interval '20 minutes')
             RETURNING id`,
            [userId, 'Магазин · ' + mark, oldAt]
        );
        const tooOld = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -30, 10, $2, $3::timestamptz - interval '40 days')
             RETURNING id`,
            [userId, 'ВК · ' + mark, oldAt]
        );
        const tooFresh = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -30, 10, 'Генерация · ' || $2, NOW() - interval '1 minute')
             RETURNING id`,
            [userId, mark]
        );
        const refundedDebit = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -15, 10, $2, $3::timestamptz - interval '25 minutes')
             RETURNING id, created_at`,
            [userId, 'Генерация · ' + mark, oldAt]
        );
        await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, 15, 40, 'Возврат · генерация не вышла', $2::timestamptz + interval '1 hour')`,
            [userId, refundedDebit.rows[0].created_at]
        );
        await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, 15, 40, 'Возврат · генерация не вышла', $2::timestamptz + interval '1 hour')`,
            [otherId, generation.rows[0].created_at]
        );
        await client.query(
            `INSERT INTO works (user_id, kind, model, prompt, mime, bytes, created_at)
             VALUES ($1, 'audio', $2, '', 'audio/mpeg', ''::bytea, $3)`,
            [userId, mark, generation.rows[0].created_at]
        );
        const template = await client.query(
            `INSERT INTO templates (title, prompt) VALUES ($1, '') RETURNING id`,
            ['Шаблон ' + mark]
        );
        const templateDebit = await client.query(
            `INSERT INTO history (user_id, delta, balance, reason, created_at)
             VALUES ($1, -4, 10, $2, $3::timestamptz - interval '30 minutes')
             RETURNING id, created_at`,
            [userId, 'Шаблон · Шаблон ' + mark, oldAt]
        );
        await client.query(
            `INSERT INTO works (user_id, kind, model, prompt, mime, bytes, template_id, created_at)
             VALUES ($1, 'image', 'flash', '', 'image/png', ''::bytea, $2, $3)`,
            [userId, template.rows[0].id, templateDebit.rows[0].created_at]
        );
        const emptyProbe = await client.query(
            `SELECT 1 AS hit WHERE NOW() < (SELECT MIN(created_at) FROM gen_charge WHERE false)`
        );
        assert.equal(emptyProbe.rows.length, 0);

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
        assert.equal(hidden.suspicious.length, 0);
        const platform = await db.adminGenFailures({ platform: 'vk', q: mark }, client);
        assert.equal(platform.available, false);
        assert.equal(platform.reason, 'no_platform_column');
        assert.equal(platform.rows.length, 0);
        const badPlatform = await db.adminGenFailures({ platform: 'site', q: mark }, client);
        assert.equal(badPlatform.reason, 'bad_platform');
        const badGroup = await db.adminGenFailures({ group: 'club', q: mark }, client);
        assert.equal(badGroup.reason, 'bad_group');
        const idsShown = found.suspicious.map(row => row.historyId);
        assert.equal(idsShown.includes(Number(generation.rows[0].id)), true);
        assert.equal(idsShown.includes(Number(templateDebit.rows[0].id)), true);
        [transfer, shop, tooOld, tooFresh, refundedDebit].forEach(row => {
            assert.equal(idsShown.includes(Number(row.rows[0].id)), false);
        });
        assert.equal(found.suspicious.find(row => row.historyId === Number(generation.rows[0].id)).link, 'possible');
        assert.equal(found.suspicious.find(row => row.historyId === Number(templateDebit.rows[0].id)).link, 'possible');
        assert.match(found.suspiciousNote, /не доказывает/);
        assert.match(found.suspiciousNote, /Пустая таблица/);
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
