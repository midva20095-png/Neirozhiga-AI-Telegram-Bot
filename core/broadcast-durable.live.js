const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const assert = require('node:assert/strict');
const layer = require('./broadcast-durable');

const url = process.env.GEN_CHARGE_DATABASE_URL || '';
if (!layer.localChargeUrl(url)) {
    console.error('Нужен локальный GEN_CHARGE_DATABASE_URL на базу gen_charge_test. Боевой адрес не принимается.');
    process.exit(1);
}
process.env.DATABASE_URL = url;

const db = require('./db');
const book = layer.durable(db.pool);

function uuid(n) {
    return '33300000-0000-4000-8000-' + String(n).padStart(12, '0');
}

function people() {
    return [
        { userId: '-11', platform: 'vk', communityId: '230706467' },
        { userId: '22', platform: 'tg', communityId: '' }
    ];
}

async function assertLocal() {
    const seen = await db.pool.query('SELECT inet_server_addr()::text AS addr, current_database() AS name');
    const addr = String(seen.rows[0].addr || '').split('/')[0];
    const name = String(seen.rows[0].name || '');
    if (addr !== '127.0.0.1' && addr !== '::1') {
        console.error('Отказ: сервер базы не локальный', addr || 'пусто');
        process.exit(1);
    }
    if (name !== 'gen_charge_test') {
        console.error('Отказ: база не gen_charge_test', name || 'пусто');
        process.exit(1);
    }
}

function child(op, fields) {
    const file = path.join(os.tmpdir(), 'bcast-' + process.pid + '-' + Math.random().toString(16).slice(2) + '.json');
    fs.writeFileSync(file, JSON.stringify({ op, fields }));
    return new Promise((resolve, reject) => {
        const proc = fork(__filename, ['child', file], { env: process.env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
        let out = '';
        let err = '';
        proc.stdout.on('data', (chunk) => { out += chunk; });
        proc.stderr.on('data', (chunk) => { err += chunk; });
        proc.on('exit', (code) => {
            try { fs.unlinkSync(file); } catch (e) {}
            if (code !== 0) reject(new Error(err || out || ('child ' + code)));
            else resolve(JSON.parse(out));
        });
    });
}

async function reset() {
    await db.pool.query('DELETE FROM broadcast_request');
    await db.pool.query('DELETE FROM broadcast_run');
}

async function check(name, fn) {
    try {
        await fn();
        console.log('ok', name);
    } catch (error) {
        console.error('fail', name, error && error.stack || error);
        throw error;
    }
}

async function childMain() {
    await assertLocal();
    const payload = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    const fn = book[payload.op];
    const result = await fn(payload.fields);
    process.stdout.write(JSON.stringify(result));
    await db.pool.end();
}

async function main() {
    await assertLocal();
    console.log('ok адрес базы локальный');
    await db.initDB();
    await book.apply();
    await reset();
    const at = Date.parse('2026-12-08T00:00:00Z');
    const ttlMs = 60000;

    await check('одновременный запуск оставляет одну рассылку', async () => {
        const [left, right] = await Promise.all([
            child('begin', { id: uuid(1), requestId: 'req-a', confirmation: 'confirm-a', now: at, ttlMs, owner: 'proc-a', recipients: people() }),
            child('begin', { id: uuid(2), requestId: 'req-b', confirmation: 'confirm-b', now: at, ttlMs, owner: 'proc-b', recipients: people() })
        ]);
        const codes = [left, right].map((item) => item.ok ? 'ok' : item.code).sort();
        assert.deepEqual(codes, ['busy', 'ok']);
        const runs = await db.pool.query('SELECT id FROM broadcast_run');
        assert.equal(runs.rowCount, 1);
    });

    await check('повтор подтверждения не создаёт вторую рассылку', async () => {
        const winner = await db.pool.query('SELECT id, request_id FROM broadcast_run');
        const again = await child('begin', {
            id: uuid(3),
            requestId: winner.rows[0].request_id,
            confirmation: winner.rows[0].request_id === 'req-a' ? 'confirm-a' : 'confirm-b',
            now: at + 1000,
            ttlMs,
            owner: 'proc-c',
            recipients: people()
        });
        assert.equal(again.replay, true);
        assert.equal(again.runId, winner.rows[0].id);
        assert.equal(await book.journalCount(winner.rows[0].id), 1);
    });

    await check('потеря ответа после COMMIT читает ту же запись', async () => {
        const winner = await db.pool.query('SELECT id, request_id FROM broadcast_run');
        const confirmation = winner.rows[0].request_id === 'req-a' ? 'confirm-a' : 'confirm-b';
        const lost = await book.begin({
            id: winner.rows[0].id,
            requestId: winner.rows[0].request_id,
            confirmation,
            now: at + 2000,
            ttlMs,
            owner: 'proc-a',
            recipients: people()
        });
        assert.equal(lost.replay, true);
        assert.equal(lost.runId, winner.rows[0].id);
        assert.equal(await book.journalCount(), 1);
    });

    await check('рестарт и поздний ответ старого владельца', async () => {
        const run = await db.pool.query('SELECT id, owner, generation FROM broadcast_run');
        const runId = run.rows[0].id;
        const owner = run.rows[0].owner;
        const generation = Number(run.rows[0].generation);
        const lost = await book.renew({ runId, owner, generation, now: at + ttlMs + 1, ttlMs });
        assert.equal(lost.ok, false);
        assert.equal(lost.code, 'lease');
        const expired = await book.capture({ runId, owner: 'proc-new', now: at + ttlMs + 1, ttlMs });
        assert.equal(expired.ok, true);
        assert.equal(expired.generation > generation, true);
        const late = await book.markDelivery({
            runId, owner, generation, now: at + ttlMs + 2, position: 0, state: 'confirmed'
        });
        assert.equal(late.ok, false);
        assert.equal(late.code, 'lease');
        const marked = await book.markDelivery({
            runId, owner: 'proc-new', generation: expired.generation, now: at + ttlMs + 2, position: 0, state: 'uncertain'
        });
        assert.equal(marked.ok, true);
        const next = await book.nextNotStarted(runId);
        assert.equal(Number(next.position), 1);
        const retry = await book.markDelivery({
            runId, owner: 'proc-new', generation: expired.generation, now: at + ttlMs + 3, position: 0, state: 'not_started'
        });
        assert.equal(retry.ok, false);
    });

    await check('остановка, продолжение и окончательное прекращение', async () => {
        const run = await db.pool.query('SELECT id, generation, owner FROM broadcast_run');
        const runId = run.rows[0].id;
        const generation = Number(run.rows[0].generation);
        const owner = run.rows[0].owner;
        const now = at + ttlMs + 1000;
        const journals = await book.journalCount(runId);
        const stopped = await child('pause', { runId, owner, generation, now });
        assert.equal(stopped.ok, true);
        assert.equal(await book.journalCount(runId), journals);
        const blocked = await book.markDelivery({ runId, owner, generation, now: now + 1, position: 1, state: 'confirmed' });
        assert.equal(blocked.ok, false);
        const continued = await child('resume', {
            runId, owner, generation, now: now + 2, ttlMs,
            requestId: 'req-continue', confirmation: 'confirm-continue'
        });
        assert.equal(continued.ok, true);
        assert.equal(await book.journalCount(runId), journals);
        const same = await book.resume({
            runId, owner, generation, now: now + 3, ttlMs,
            requestId: 'req-continue', confirmation: 'confirm-continue'
        });
        assert.equal(same.replay, true);
        const abandoned = await child('abandon', { runId, owner, generation, now: now + 4 });
        assert.equal(abandoned.ok, true);
        assert.equal(await book.journalCount(runId), journals + 1);
        const again = await book.pause({ runId, owner, generation, now: now + 5 });
        assert.equal(again.ok, false);
    });

    await check('старый request_id не подтверждается и хранится до очистки', async () => {
        await reset();
        await db.pool.query(
            `INSERT INTO broadcast_request (request_id, confirm_hash, purpose, created_at, expires_at)
             VALUES ('req-old', $1, 'start', $2, $3)`,
            [layer.confirmHash('confirm-old'), new Date(at - layer.KEEP_REQUEST_MS - 1000).toISOString(), new Date(at - 1000).toISOString()]
        );
        const stale = await book.begin({
            id: uuid(4), requestId: 'req-old', confirmation: 'confirm-old', now: at, ttlMs, owner: 'proc-a', recipients: people()
        });
        assert.equal(stale.ok, false);
        assert.equal(stale.code, 'expired');
        const kept = await db.pool.query("SELECT request_id FROM broadcast_request WHERE request_id = 'req-old'");
        assert.equal(kept.rowCount, 1);
        await db.pool.query(
            `INSERT INTO broadcast_request (request_id, confirm_hash, purpose, created_at, expires_at)
             VALUES ('req-young', $1, 'start', $2, $3)`,
            [layer.confirmHash('confirm-young'), new Date(at).toISOString(), new Date(at + layer.CONFIRM_MS).toISOString()]
        );
        const cleaned = await book.cleanup(at);
        assert.equal(cleaned.requests, 1);
        const young = await db.pool.query("SELECT request_id FROM broadcast_request WHERE request_id = 'req-young'");
        assert.equal(young.rowCount, 1);
    });

    await check('незавершённая рассылка не удаляется, завершённая старше 90 дней удаляется', async () => {
        await reset();
        const started = await book.begin({
            id: uuid(5), requestId: 'req-live', confirmation: 'confirm-live', now: at, ttlMs, owner: 'proc-a', recipients: people()
        });
        assert.equal(started.ok, true);
        await book.pause({ runId: uuid(5), owner: 'proc-a', generation: 1, now: at + 1000 });
        await db.pool.query('UPDATE broadcast_run SET created_at = $2 WHERE id = $1', [uuid(5), new Date(at - layer.KEEP_RUN_MS - 1000).toISOString()]);
        const done = await book.begin({
            id: uuid(6), requestId: 'req-done', confirmation: 'confirm-done', now: at, ttlMs, owner: 'proc-b', recipients: []
        });
        assert.equal(done.ok, false);
        assert.equal(done.code, 'busy');
        await book.abandon({ runId: uuid(5), owner: 'proc-a', generation: 1, now: at + 2000 });
        const fresh = await book.begin({
            id: uuid(7), requestId: 'req-fresh', confirmation: 'confirm-fresh', now: at + 3000, ttlMs, owner: 'proc-a', recipients: people()
        });
        assert.equal(fresh.ok, true);
        await book.abandon({ runId: uuid(7), owner: 'proc-a', generation: 1, now: at + 4000 });
        await db.pool.query('UPDATE broadcast_run SET finished_at = $2 WHERE id = $1', [uuid(5), new Date(at - layer.KEEP_RUN_MS - 1000).toISOString()]);
        const removed = await book.cleanup(at);
        assert.equal(removed.runs, 1);
        const left = await db.pool.query('SELECT id FROM broadcast_run ORDER BY id');
        assert.deepEqual(left.rows.map((row) => row.id), [uuid(7)]);
    });

    await check('журнал не растёт от паузы и не превышает 200', async () => {
        await reset();
        for (let i = 0; i < 100; i += 1) {
            const id = uuid(100 + i);
            const opened = await book.begin({
                id, requestId: 'cap-' + i, confirmation: 'cap-' + i, now: at, ttlMs, owner: 'proc-a', recipients: people()
            });
            assert.equal(opened.ok, true);
            const closed = await book.abandon({ runId: id, owner: 'proc-a', generation: 1, now: at + 10 });
            assert.equal(closed.ok, true);
        }
        assert.equal(await book.journalCount(), 200);
        const overflow = await book.begin({
            id: uuid(90), requestId: 'cap-over', confirmation: 'cap-over', now: at, ttlMs, owner: 'proc-a', recipients: people()
        });
        assert.equal(overflow.ok, false);
        assert.equal(overflow.code, 'journal_full');
        await db.pool.query(
            "UPDATE broadcast_run SET finished_at = $1 WHERE status = 'abandoned'",
            [new Date(at - layer.KEEP_RUN_MS - 1000).toISOString()]
        );
        await book.cleanup(at);
        const after = await book.begin({
            id: uuid(91), requestId: 'cap-after', confirmation: 'cap-after', now: at, ttlMs, owner: 'proc-a', recipients: people()
        });
        assert.equal(after.ok, true);
        assert.equal(await book.journalCount(uuid(91)), 1);
    });

    await check('старый offset не отправляется повторно и settings не меняется', async () => {
        await reset();
        const legacy = {
            status: 'running', offset: 2, total: 4, sent: 2, failed: 0, text: 'не трогать'
        };
        await db.pool.query(
            `INSERT INTO settings (key, value) VALUES ('broadcast_state', $1::jsonb)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
            [JSON.stringify(legacy)]
        );
        const adopted = await book.adoptLegacy({
            id: uuid(8), requestId: 'req-legacy', confirmation: 'confirm-legacy', now: at, ttlMs, owner: 'proc-a', offset: 2,
            recipients: [
                { userId: '1', platform: 'tg', communityId: '' },
                { userId: '-2', platform: 'vk', communityId: '214554778' },
                { userId: '3', platform: 'tg', communityId: '' },
                { userId: '-4', platform: 'vk', communityId: '230706467' }
            ]
        });
        assert.equal(adopted.ok, true);
        const states = await db.pool.query('SELECT position, state, random_id FROM broadcast_recipient WHERE run_id = $1 ORDER BY position', [uuid(8)]);
        assert.deepEqual(states.rows.map((row) => row.state), ['confirmed', 'confirmed', 'not_started', 'not_started']);
        states.rows.forEach((row) => {
            assert.match(row.random_id, /^[1-9]\d*$/);
            assert.ok(Number(row.random_id) > 0);
            assert.ok(Number(row.random_id) < 2147483647);
        });
        const next = await book.nextNotStarted(uuid(8));
        assert.equal(Number(next.position), 2);
        const stored = await db.pool.query("SELECT value FROM settings WHERE key = 'broadcast_state'");
        assert.equal(Number(stored.rows[0].value.offset), 2);
        assert.equal(stored.rows[0].value.text, 'не трогать');
        const run = await book.readRun(uuid(8));
        assert.equal(run.status, 'stopped');
    });

    await reset();
    await db.pool.end();
}

if (process.argv[2] === 'child') {
    childMain().catch(async (error) => {
        console.error(error && error.stack ? error.stack : error);
        try { await db.pool.end(); } catch (e) {}
        process.exit(1);
    });
} else {
    main().catch(async (error) => {
        console.error(error && error.stack ? error.stack : error);
        try { await db.pool.end(); } catch (e) {}
        process.exit(1);
    });
}
