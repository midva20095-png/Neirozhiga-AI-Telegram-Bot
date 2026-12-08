'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const { Client } = require('pg');
const { createTelegramLock, ownPolling, APP_NAME } = require('./telegram-lock');

const jobs = [];
let running = false;
function pump() {
    if (running || !jobs.length) return;
    running = true;
    const job = jobs.shift();
    Promise.resolve()
        .then(job.fn)
        .then(job.resolve, job.reject)
        .finally(() => {
            running = false;
            pump();
        });
}
function queued(name, fn) {
    test(name, () => new Promise((resolve, reject) => {
        jobs.push({ fn, resolve, reject });
        pump();
    }));
}

const DB_URL = 'postgres://gencharge:gencharge@127.0.0.1:5432/gen_charge_test';
const DEAD = 'postgres://gencharge:gencharge@127.0.0.1:1/gen_charge_test';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

async function waitUntil(fn, ms) {
    const start = Date.now();
    while (!fn()) {
        if (Date.now() - start > ms) throw new Error('timeout');
        await sleep(10);
    }
}

async function assertLocalDb() {
    const name = new URL(DB_URL).pathname.replace(/^\//, '');
    assert.equal(name, 'gen_charge_test');
    const probe = new Client({ connectionString: DB_URL, application_name: 'neirozhiga-telegram-lock-test' });
    await probe.connect();
    try {
        const seen = await probe.query('SELECT current_database() AS name');
        assert.equal(seen.rows[0].name, 'gen_charge_test');
    } finally {
        await probe.end();
    }
}

async function terminateIdleLock() {
    const probe = new Client({ connectionString: DB_URL, application_name: 'neirozhiga-telegram-lock-test' });
    await probe.connect();
    try {
        const seen = await probe.query('SELECT current_database() AS name');
        if (seen.rows[0].name !== 'gen_charge_test') throw new Error('refuse');
        const result = await probe.query(
            `SELECT pg_terminate_backend(pid) AS done
             FROM pg_stat_activity
             WHERE application_name = $1
               AND pid <> pg_backend_pid()
               AND state = 'idle'`,
            [APP_NAME]
        );
        assert.equal(result.rows.length > 0, true);
    } finally {
        await probe.end();
    }
}

queued('владелец один, второй ждёт и забирает блокировку после остановки', async () => {
    await assertLocalDb();
    let active = 0;
    let peak = 0;
    const firstGate = deferred();
    const secondGate = deferred();
    const first = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => { firstGate.resolve(); },
        onOwn: async () => {
            active += 1;
            peak = Math.max(peak, active);
            try { await firstGate.promise; }
            finally { active -= 1; }
        }
    });
    const second = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => { secondGate.resolve(); },
        onOwn: async () => {
            active += 1;
            peak = Math.max(peak, active);
            try { await secondGate.promise; }
            finally { active -= 1; }
        }
    });
    try {
        first.hold();
        await waitUntil(() => first.stats().owns === 1 && first.stats().holding, 2000);
        second.hold();
        await sleep(60);
        assert.equal(second.stats().owns, 0);
        assert.equal(peak, 1);
        await first.shutdown();
        await waitUntil(() => second.stats().owns === 1 && second.stats().holding, 2000);
        assert.equal(peak, 1);
        assert.equal(active, 1);
    } finally {
        secondGate.resolve();
        firstGate.resolve();
        await first.shutdown();
        await second.shutdown();
    }
});

queued('обрыв соединения отпускает блокировку раньше конца остановки polling', async () => {
    await assertLocalDb();
    const firstGate = deferred();
    const secondGate = deferred();
    let stopFinished = 0;
    let secondStarted = 0;
    const first = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => {
            await sleep(200);
            stopFinished = Date.now();
            firstGate.resolve();
        },
        onOwn: async () => { await firstGate.promise; }
    });
    const second = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => { secondGate.resolve(); },
        onOwn: async () => {
            secondStarted = Date.now();
            await secondGate.promise;
        }
    });
    try {
        first.hold();
        await waitUntil(() => first.stats().holding, 2000);
        second.hold();
        await sleep(40);
        assert.equal(second.stats().owns, 0);
        await terminateIdleLock();
        await waitUntil(() => second.stats().owns === 1, 2000);
        assert.equal(secondStarted > 0, true);
        assert.equal(stopFinished === 0 || secondStarted < stopFinished, true);
        await waitUntil(() => stopFinished > 0, 2000);
        assert.equal(secondStarted < stopFinished, true);
        assert.equal(first.stats().owns, 1);
    } finally {
        secondGate.resolve();
        firstGate.resolve();
        await first.shutdown();
        await second.shutdown();
    }
});

queued('SIGTERM ждёт остановку polling и только потом отдаёт блокировку', async () => {
    await assertLocalDb();
    const firstGate = deferred();
    const secondGate = deferred();
    let stopFinished = 0;
    let secondStarted = 0;
    const first = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => {
            await sleep(150);
            stopFinished = Date.now();
            firstGate.resolve();
        },
        onOwn: async () => { await firstGate.promise; }
    });
    const second = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => { secondGate.resolve(); },
        onOwn: async () => {
            secondStarted = Date.now();
            await secondGate.promise;
        }
    });
    try {
        first.hold();
        await waitUntil(() => first.stats().holding, 2000);
        second.hold();
        await sleep(40);
        const pending = first.shutdown();
        await sleep(40);
        assert.equal(stopFinished, 0);
        assert.equal(second.stats().owns, 0);
        await pending;
        assert.equal(stopFinished > 0, true);
        await waitUntil(() => second.stats().owns === 1, 2000);
        assert.equal(secondStarted >= stopFinished, true);
    } finally {
        secondGate.resolve();
        firstGate.resolve();
        await first.shutdown();
        await second.shutdown();
    }
});

queued('остановка во время ожидания блокировки не запускает polling', async () => {
    await assertLocalDb();
    const firstGate = deferred();
    let secondOwns = 0;
    const first = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => { firstGate.resolve(); },
        onOwn: async () => { await firstGate.promise; }
    });
    const second = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        onOwn: async () => { secondOwns += 1; }
    });
    try {
        first.hold();
        await waitUntil(() => first.stats().holding, 2000);
        second.hold();
        await sleep(40);
        assert.equal(second.stats().owns, 0);
        await second.shutdown();
        await first.shutdown();
        await sleep(80);
        assert.equal(second.stats().owns, 0);
        assert.equal(secondOwns, 0);
        assert.equal(second.stats().closing, true);
    } finally {
        firstGate.resolve();
        await first.shutdown();
        await second.shutdown();
    }
});

queued('недоступная база не запускает polling и не плодит циклы захвата', async () => {
    let started = 0;
    const lock = createTelegramLock({
        connectionString: DEAD,
        retryMs: 30,
        onOwn: async () => { started += 1; }
    });
    const pending = lock.hold();
    lock.hold();
    await sleep(100);
    assert.equal(lock.stats().loops, 1);
    assert.equal(lock.stats().owns, 0);
    assert.equal(started, 0);
    assert.equal(lock.stats().connects >= 1, true);
    const seen = lock.stats().connects;
    await lock.shutdown();
    await pending;
    await sleep(120);
    assert.equal(lock.stats().connects, seen);
    assert.equal(lock.stats().looping, false);
    assert.equal(started, 0);
});

queued('health отвечает, пока экземпляр ждёт блокировку', async () => {
    await assertLocalDb();
    const gate = deferred();
    const holder = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        stopPolling: async () => { gate.resolve(); },
        onOwn: async () => { await gate.promise; }
    });
    const waiter = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        onOwn: async () => { throw new Error('waiter must not poll'); }
    });
    const app = express();
    app.get('/health', (req, res) => res.status(200).send('OK'));
    const server = await new Promise(resolve => {
        const handle = app.listen(0, '127.0.0.1', () => resolve(handle));
    });
    try {
        holder.hold();
        await waitUntil(() => holder.stats().holding, 2000);
        waiter.hold();
        await sleep(30);
        const body = await new Promise((resolve, reject) => {
            const req = http.get({
                hostname: '127.0.0.1',
                port: server.address().port,
                path: '/health'
            }, res => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
            });
            req.on('error', reject);
        });
        assert.equal(body.status, 200);
        assert.equal(body.body, 'OK');
        assert.equal(waiter.stats().owns, 0);
    } finally {
        gate.resolve();
        await holder.shutdown();
        await waiter.shutdown();
        await new Promise(resolve => server.close(resolve));
    }
});

queued('deleteWebhook и polling вызываются только из владельца и без сети Telegram', async () => {
    const calls = [];
    await ownPolling({
        deleteWebhook: async (options) => {
            calls.push(['delete', options.drop_pending_updates]);
        }
    }, async () => {
        calls.push(['launch']);
    });
    assert.deepEqual(calls, [['delete', true], ['launch']]);
    const afterError = [];
    await ownPolling({
        deleteWebhook: async () => { throw new Error('webhook down'); }
    }, async () => {
        afterError.push('launch');
    });
    assert.deepEqual(afterError, ['launch']);
});
