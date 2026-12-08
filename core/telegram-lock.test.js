'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Client } = require('pg');
const { Telegraf } = require('telegraf');
const { createTelegramLock, ownPolling, launchPolling, stopLaunch, clientOptions, APP_NAME } = require('./telegram-lock');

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

function localChargeUrl(value) {
    try {
        const parsed = new URL(String(value || ''));
        const host = parsed.hostname;
        const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
        return (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:')
            && (host === 'localhost' || host === '127.0.0.1')
            && name === 'gen_charge_test';
    } catch (error) {
        return false;
    }
}

const DB_URL = process.env.GEN_CHARGE_DATABASE_URL || '';
const DB_READY = localChargeUrl(DB_URL);
const DB_SKIP = 'нет локального GEN_CHARGE_DATABASE_URL на gen_charge_test';
const DEAD = 'postgres://lock-user:lock-secret@127.0.0.1:1/gen_charge_test';

function queuedDb(name, fn) {
    test(name, { skip: DB_READY ? false : DB_SKIP }, () => new Promise((resolve, reject) => {
        jobs.push({
            fn: async () => {
                await assertLocalDb();
                await fn();
            },
            resolve,
            reject
        });
        pump();
    }));
}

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
    if (!localChargeUrl(DB_URL)) throw new Error('refuse');
    const probe = new Client({ connectionString: DB_URL, application_name: 'neirozhiga-telegram-lock-test' });
    await probe.connect();
    try {
        const seen = await probe.query('SELECT current_database() AS name, inet_server_addr() AS addr');
        if (seen.rows[0].name !== 'gen_charge_test') throw new Error('refuse');
        const addr = seen.rows[0].addr;
        if (addr && addr !== '127.0.0.1' && addr !== '::1') throw new Error('refuse');
    } finally {
        await probe.end();
    }
}

async function terminateIdleLock() {
    const probe = new Client({ connectionString: DB_URL, application_name: 'neirozhiga-telegram-lock-test' });
    await probe.connect();
    try {
        const seen = await probe.query('SELECT current_database() AS name, inet_server_addr() AS addr');
        if (seen.rows[0].name !== 'gen_charge_test') throw new Error('refuse');
        const addr = seen.rows[0].addr;
        if (addr && addr !== '127.0.0.1' && addr !== '::1') throw new Error('refuse');
        let pid = null;
        for (let attempt = 0; attempt < 40 && !pid; attempt += 1) {
            const rows = await probe.query(
                `SELECT pid, state
                 FROM pg_stat_activity
                 WHERE application_name = $1
                   AND pid <> pg_backend_pid()`,
                [APP_NAME]
            );
            const idle = rows.rows.filter(row => row.state === 'idle');
            if (idle.length === 1) pid = idle[0].pid;
            else await sleep(25);
        }
        if (!pid) throw new Error('timeout');
        await probe.query('SELECT pg_terminate_backend($1)', [pid]);
    } finally {
        await probe.end();
    }
}

queuedDb('владелец один, второй ждёт и забирает блокировку после остановки', async () => {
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

queuedDb('обрыв соединения отпускает блокировку раньше конца остановки polling', async () => {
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

queuedDb('SIGTERM ждёт остановку polling и только потом отдаёт блокировку', async () => {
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

queuedDb('остановка во время ожидания блокировки не запускает polling', async () => {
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

queuedDb('health отвечает, пока экземпляр ждёт блокировку', async () => {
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
        const side = new Client({ connectionString: DB_URL, application_name: 'neirozhiga-side-query' });
        await side.connect();
        try {
            const started = Date.now();
            await side.query('SELECT 1 AS ok');
            assert.equal(Date.now() - started < 1000, true);
        } finally {
            await side.end();
        }
    } finally {
        gate.resolve();
        await holder.shutdown();
        await waiter.shutdown();
        await new Promise(resolve => server.close(resolve));
    }
});

function openGate() {
    return { owns: () => true, sleep: (ms) => sleep(ms) };
}

queued('deleteWebhook не сбрасывает обновления и не запускает polling без владения', async () => {
    const calls = [];
    await ownPolling({
        deleteWebhook: async (options) => {
            calls.push(['delete', options.drop_pending_updates]);
        }
    }, async () => {
        calls.push(['launch']);
    }, openGate());
    assert.deepEqual(calls, [['delete', false], ['launch']]);
    const afterError = [];
    await ownPolling({
        deleteWebhook: async () => { throw new Error('webhook down'); }
    }, async () => {
        afterError.push('launch');
    }, openGate());
    assert.deepEqual(afterError, ['launch']);
    let denied = 0;
    await ownPolling({
        deleteWebhook: async () => { denied += 1; }
    }, async () => {
        denied += 10;
    }, { owns: () => false, sleep });
    assert.equal(denied, 0);
    const seen = [];
    const telegram = {
        deleteWebhook: async (options) => { seen.push(options.drop_pending_updates); return true; }
    };
    await ownPolling(telegram, async () => {
        await telegram.deleteWebhook({ drop_pending_updates: true });
    }, openGate());
    assert.deepEqual(seen, [false, false]);
});

queued('клиент блокировки включает keepalive и не пишет секрет в журнал', async () => {
    const options = clientOptions(DEAD);
    assert.equal(options.keepAlive, true);
    assert.equal(options.keepAliveInitialDelayMillis > 0, true);
    assert.equal(options.connectionTimeoutMillis > 0, true);
    assert.equal(options.application_name, APP_NAME);
    assert.equal(options.ssl, false);
    const remote = clientOptions('postgres://lock-user:lock-secret@monorail.proxy.rlwy.net:12345/railway');
    assert.equal(remote.ssl && remote.ssl.rejectUnauthorized, false);
    assert.equal(Object.prototype.hasOwnProperty.call(remote, 'statement_timeout'), false);
    const lines = [];
    const prev = console.log;
    console.log = (line) => { lines.push(String(line)); };
    const lock = createTelegramLock({
        connectionString: DEAD,
        retryMs: 20,
        minRetryMs: 40,
        maxRetryMs: 80,
        onOwn: async () => { throw new Error('must not own'); }
    });
    try {
        const pending = lock.hold();
        await sleep(200);
        await lock.shutdown();
        await pending;
        const text = lines.join('\n');
        assert.equal(text.includes('lock-secret'), false);
        assert.equal(text.includes('postgres://'), false);
        assert.equal(text.includes('Telegram lock: ожидание'), true);
        assert.equal(text.includes('Telegram lock: база недоступна'), true);
        assert.equal(lock.stats().connects >= 2, true);
        assert.equal(lock.stats().connects <= 6, true);
    } finally {
        console.log = prev;
        await lock.shutdown();
    }
});

queued('SIGTERM во время connect не ждёт тайм-аут и не запускает polling', async () => {
    const sockets = new Set();
    const server = net.createServer(socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.pause();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    let started = 0;
    const lock = createTelegramLock({
        connectionString: 'postgres://lock-user:lock-secret@127.0.0.1:' + port + '/gen_charge_test',
        retryMs: 50,
        onOwn: async () => { started += 1; }
    });
    const pending = lock.hold();
    try {
        await waitUntil(() => lock.stats().connects >= 1, 2000);
        const startedAt = Date.now();
        await lock.shutdown();
        await pending;
        assert.equal(Date.now() - startedAt < 1000, true);
        assert.equal(started, 0);
        assert.equal(lock.stats().owns, 0);
        assert.equal(lock.stats().looping, false);
    } finally {
        await lock.shutdown();
        for (const socket of sockets) socket.destroy();
        await new Promise(resolve => server.close(resolve));
    }
});

queuedDb('SIGTERM во время проверки соединения не ждёт полный таймаут SELECT', async () => {
    const gate = deferred();
    const lock = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        watchMs: 15,
        checkMs: 20000,
        stopPolling: async () => { gate.resolve(); },
        onOwn: async () => { await gate.promise; }
    });
    try {
        lock.hold();
        await waitUntil(() => lock.stats().holding, 2000);
        await sleep(40);
        const startedAt = Date.now();
        await lock.shutdown();
        assert.equal(Date.now() - startedAt < 1000, true);
        assert.equal(lock.stats().holding, false);
        assert.equal(lock.stats().looping, false);
    } finally {
        gate.resolve();
        await lock.shutdown();
    }
});

queued('кнопка меню по умолчанию ставится только владельцем, getMe остаётся для кабинета', () => {
    const source = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
    const ownStart = source.indexOf('async function ownTelegram');
    const lockStart = source.indexOf('const telegramLock');
    assert.equal(ownStart > 0 && lockStart > ownStart, true);
    const own = source.slice(ownStart, lockStart);
    assert.equal(own.includes('setChatMenuButton'), true);
    assert.equal(own.includes('gate.owns()'), true);
    const before = source.slice(0, ownStart);
    assert.equal(before.includes('getMe'), true);
    assert.equal(before.includes('chat_id: ctx.chat.id'), true);
    assert.equal(before.includes("baseWebappUrl() + '/?v=20'"), false);
    assert.equal(own.includes("baseWebappUrl() + '/?v=20'"), true);
    assert.equal(source.includes('startGenRefundRecovery'), true);
    const recovery = source.indexOf('startGenRefundRecovery');
    assert.equal(recovery < ownStart, true);
    assert.equal(source.includes('process.exit(0)'), true);
});

function controllableGate() {
    const controller = new AbortController();
    let open = true;
    return {
        close() { open = false; controller.abort(); },
        gate: {
            owns: () => open && !controller.signal.aborted,
            sleep(ms) {
                return new Promise(resolve => {
                    const timer = setTimeout(done, ms);
                    function done() {
                        clearTimeout(timer);
                        controller.signal.removeEventListener('abort', done);
                        resolve();
                    }
                    controller.signal.addEventListener('abort', done, { once: true });
                });
            }
        }
    };
}

function hangingBot(options) {
    const delay = options && options.delay || 0;
    const fail = options && options.fail;
    let release = null;
    const bot = {
        launches: 0,
        launch() {
            bot.launches += 1;
            if (fail && bot.launches === 1) return Promise.reject(new Error(fail));
            return new Promise(resolve => { release = resolve; });
        },
        stop() {
            if (!release) throw new Error('Bot is not running!');
            const done = release;
            release = null;
            setTimeout(done, delay);
        }
    };
    return bot;
}

queued('потеря владения во время deleteWebhook, запуска и паузы 409 не повторяет polling', async () => {
    const lostDelete = controllableGate();
    let releaseDelete;
    const deleteWaits = new Promise(resolve => { releaseDelete = resolve; });
    const deleteBot = hangingBot();
    const deleteRun = ownPolling({
        deleteWebhook: async () => { await deleteWaits; }
    }, () => launchPolling(deleteBot, lostDelete.gate, { pauseMs: 50 }), lostDelete.gate);
    await sleep(20);
    lostDelete.close();
    releaseDelete();
    await deleteRun;
    assert.equal(deleteBot.launches, 0);

    const lostLaunch = controllableGate();
    const launchBot = hangingBot({ delay: 80 });
    const launchRun = ownPolling({
        deleteWebhook: async () => true
    }, (gate) => launchPolling(launchBot, gate, { pauseMs: 50 }), lostLaunch.gate);
    await waitUntil(() => launchBot.launches === 1, 1000);
    const started = Date.now();
    lostLaunch.close();
    const stopping = stopLaunch(launchBot);
    await sleep(20);
    assert.equal(launchBot.launches, 1);
    await stopping;
    await launchRun;
    assert.equal(Date.now() - started >= 60, true);
    assert.equal(launchBot.launches, 1);

    const lostPause = controllableGate();
    const pauseBot = hangingBot({ fail: '409: Conflict' });
    const pauseRun = launchPolling(pauseBot, lostPause.gate, { pauseMs: 20000, attempts: 4 });
    await sleep(20);
    assert.equal(pauseBot.launches, 1);
    const pauseStarted = Date.now();
    lostPause.close();
    await pauseRun;
    assert.equal(pauseBot.launches, 1);
    assert.equal(Date.now() - pauseStarted < 1000, true);
});

queued('SIGTERM во время подготовки, запуска и паузы не даёт повторный polling', async () => {
    async function duringDelete() {
        const handle = controllableGate();
        let releaseDelete;
        const bot = hangingBot();
        const run = ownPolling({
            deleteWebhook: async () => { await new Promise(resolve => { releaseDelete = resolve; }); }
        }, () => launchPolling(bot, handle.gate), handle.gate);
        await sleep(15);
        handle.close();
        releaseDelete();
        await run;
        assert.equal(bot.launches, 0);
    }
    async function duringLaunch() {
        const handle = controllableGate();
        const bot = hangingBot({ delay: 100 });
        const run = ownPolling({
            deleteWebhook: async () => true
        }, (gate) => launchPolling(bot, gate), handle.gate);
        await waitUntil(() => bot.launches === 1, 1000);
        const started = Date.now();
        handle.close();
        await stopLaunch(bot);
        await run;
        assert.equal(bot.launches, 1);
        assert.equal(Date.now() - started >= 80, true);
    }
    async function duringPause() {
        const handle = controllableGate();
        const bot = hangingBot({ fail: '409: Conflict' });
        const run = launchPolling(bot, handle.gate, { pauseMs: 20000, attempts: 3 });
        await sleep(15);
        const started = Date.now();
        handle.close();
        await run;
        assert.equal(bot.launches, 1);
        assert.equal(Date.now() - started < 1000, true);
    }
    await duringDelete();
    await duringLaunch();
    await duringPause();
});

queued('реальный Telegraf ждёт конец launch после stop и не сбрасывает обновления', async () => {
    const bot = new Telegraf('123:test');
    const calls = [];
    bot.telegram.callApi = async (method, payload, controller) => {
        calls.push(method);
        if (method === 'getMe') return { id: 1, is_bot: true, first_name: 'Y', username: 'yaga' };
        if (method === 'deleteWebhook') {
            assert.equal(payload.drop_pending_updates, false);
            return true;
        }
        if (method === 'getUpdates' && payload && payload.limit === 1) {
            await sleep(120);
            return [];
        }
        if (method === 'getUpdates') {
            const signal = controller && controller.signal;
            await new Promise(resolve => {
                if (!signal) return;
                if (signal.aborted) resolve();
                else signal.addEventListener('abort', () => resolve(), { once: true });
            });
            const error = new Error('aborted');
            error.name = 'AbortError';
            throw error;
        }
        throw new Error('network ' + method);
    };
    const handle = controllableGate();
    let launchDone = false;
    const run = ownPolling(bot.telegram, (gate) => launchPolling(bot, gate).then(() => { launchDone = true; }), handle.gate);
    await waitUntil(() => calls.includes('getUpdates'), 1000);
    const started = Date.now();
    const stopResult = bot.stop('SIGTERM');
    assert.equal(stopResult, undefined);
    assert.equal(launchDone, false);
    handle.close();
    await stopLaunch(bot);
    await run;
    assert.equal(launchDone, true);
    assert.equal(Date.now() - started >= 100, true);
    assert.equal(calls.includes('getMe'), true);
    assert.equal(calls.filter(method => method === 'deleteWebhook').length >= 1, true);
});

function pair(bot, pauseMs) {
    const secondGate = deferred();
    let secondOwns = 0;
    const first = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        minRetryMs: 60000,
        watchMs: 60000,
        stopPolling: () => stopLaunch(bot),
        onOwn: (gate) => ownPolling(
            bot.telegram,
            (gate) => launchPolling(bot, gate, { pauseMs: pauseMs || 20000, attempts: 3 }),
            gate
        )
    });
    const second = createTelegramLock({
        connectionString: DB_URL,
        retryMs: 20,
        minRetryMs: 20,
        watchMs: 60000,
        stopPolling: async () => { secondGate.resolve(); },
        onOwn: async () => {
            secondOwns += 1;
            await secondGate.promise;
        }
    });
    return {
        first,
        second,
        secondGate,
        secondOwns: () => secondOwns
    };
}

queuedDb('на PostgreSQL потеря lock во время deleteWebhook не запускает polling', async () => {
    let release;
    const bot = hangingBot();
    bot.telegram = { deleteWebhook: () => new Promise(resolve => { release = resolve; }) };
    const locks = pair(bot);
    try {
        locks.first.hold();
        await waitUntil(() => typeof release === 'function', 2000);
        locks.second.hold();
        await sleep(30);
        assert.equal(locks.secondOwns(), 0);
        await terminateIdleLock();
        release();
        release = null;
        await sleep(80);
        assert.equal(bot.launches, 0);
        assert.equal(locks.first.stats().events.includes('потеря'), true);
        assert.equal(locks.first.stats().events.join(' ').includes('lock-secret'), false);
    } finally {
        if (release) release();
        locks.secondGate.resolve();
        await locks.first.shutdown();
        await locks.second.shutdown();
    }
});

queuedDb('на PostgreSQL потеря lock во время запуска не повторяет polling', async () => {
    const bot = hangingBot({ delay: 180 });
    bot.telegram = { deleteWebhook: async () => true };
    const locks = pair(bot);
    try {
        locks.first.hold();
        await waitUntil(() => bot.launches === 1, 2000);
        locks.second.hold();
        await terminateIdleLock();
        await waitUntil(() => locks.secondOwns() === 1, 2000);
        await sleep(40);
        assert.equal(bot.launches, 1);
        await waitUntil(() => bot.launches === 1 && locks.first.stats().events.includes('потеря'), 2000);
        assert.equal(bot.launches, 1);
    } finally {
        locks.secondGate.resolve();
        await locks.first.shutdown();
        await locks.second.shutdown();
    }
});

queuedDb('на PostgreSQL потеря lock во время паузы после 409 не повторяет polling', async () => {
    const bot = hangingBot({ fail: '409: Conflict' });
    bot.telegram = { deleteWebhook: async () => true };
    const locks = pair(bot);
    try {
        locks.first.hold();
        await waitUntil(() => bot.launches === 1, 2000);
        locks.second.hold();
        const started = Date.now();
        await terminateIdleLock();
        await sleep(80);
        assert.equal(bot.launches, 1);
        assert.equal(Date.now() - started < 5000, true);
        assert.equal(locks.first.stats().events.includes('потеря'), true);
    } finally {
        locks.secondGate.resolve();
        await locks.first.shutdown();
        await locks.second.shutdown();
    }
});

queuedDb('на PostgreSQL SIGTERM во время deleteWebhook, запуска и паузы отпускает lock после остановки', async () => {
    async function caseDelete() {
        let release;
        const bot = hangingBot();
        bot.telegram = { deleteWebhook: () => new Promise(resolve => { release = resolve; }) };
        const locks = pair(bot);
        try {
            locks.first.hold();
            await waitUntil(() => typeof release === 'function', 2000);
            locks.second.hold();
            const pending = locks.first.shutdown();
            await sleep(30);
            assert.equal(locks.secondOwns(), 0);
            assert.equal(bot.launches, 0);
            release();
            await pending;
            assert.equal(bot.launches, 0);
            await waitUntil(() => locks.secondOwns() === 1, 2000);
        } finally {
            if (release) release();
            locks.secondGate.resolve();
            await locks.first.shutdown();
            await locks.second.shutdown();
        }
    }
    async function caseLaunch() {
        const bot = hangingBot({ delay: 150 });
        bot.telegram = { deleteWebhook: async () => true };
        const locks = pair(bot);
        let stopFinished = 0;
        const started = { at: 0 };
        const original = bot.stop;
        bot.stop = () => {
            original.call(bot);
            stopFinished = Date.now();
        };
        try {
            locks.first.hold();
            await waitUntil(() => bot.launches === 1, 2000);
            locks.second.hold();
            const pending = locks.first.shutdown();
            await sleep(40);
            assert.equal(locks.secondOwns(), 0);
            await pending;
            started.at = Date.now();
            assert.equal(stopFinished > 0, true);
            await waitUntil(() => locks.secondOwns() === 1, 2000);
            assert.equal(bot.launches, 1);
            assert.equal(locks.first.stats().events.includes('освобождение'), true);
        } finally {
            locks.secondGate.resolve();
            await locks.first.shutdown();
            await locks.second.shutdown();
        }
    }
    async function casePause() {
        const bot = hangingBot({ fail: '409: Conflict' });
        bot.telegram = { deleteWebhook: async () => true };
        const locks = pair(bot);
        try {
            locks.first.hold();
            await waitUntil(() => bot.launches === 1, 2000);
            locks.second.hold();
            const started = Date.now();
            await locks.first.shutdown();
            assert.equal(Date.now() - started < 2000, true);
            assert.equal(bot.launches, 1);
            await waitUntil(() => locks.secondOwns() === 1, 2000);
        } finally {
            locks.secondGate.resolve();
            await locks.first.shutdown();
            await locks.second.shutdown();
        }
    }
    await caseDelete();
    await caseLaunch();
    await casePause();
});
