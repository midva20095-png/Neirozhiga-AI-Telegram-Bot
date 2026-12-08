'use strict';

const { Client } = require('pg');

const LOCK_KEY = '6204210';
const APP_NAME = 'neirozhiga-telegram-lock';

const sleepers = [];

function sleep(ms) {
    return new Promise(resolve => {
        const timer = setTimeout(finish, ms);
        function finish() {
            clearTimeout(timer);
            const index = sleepers.indexOf(finish);
            if (index >= 0) sleepers.splice(index, 1);
            resolve();
        }
        sleepers.push(finish);
    });
}

function wakeSleepers() {
    sleepers.splice(0).forEach(finish => finish());
}

function createTelegramLock(options) {
    const connectionString = options && options.connectionString;
    const onOwn = options && options.onOwn;
    const stopPolling = options && options.stopPolling;
    const retryMs = options && Number(options.retryMs) >= 0 ? Number(options.retryMs) : 1000;
    let generation = 0;
    let loops = 0;
    let looping = false;
    let closing = false;
    let polling = false;
    let current = null;
    let connects = 0;
    let owns = 0;
    let stopping = null;

    function stats() {
        return {
            connects,
            owns,
            loops,
            looping,
            closing,
            polling,
            holding: Boolean(current && current.holding)
        };
    }

    function stopOnce() {
        if (!stopPolling) return Promise.resolve();
        if (stopping) return stopping;
        stopping = Promise.resolve()
            .then(() => stopPolling())
            .finally(() => {
                stopping = null;
                polling = false;
            });
        return stopping;
    }

    // Обрыв соединения снимает advisory lock на сервере сразу.
    // Этот процесс только начинает остановку polling и не ждёт, что она
    // завершится раньше, чем блокировку сможет взять другой экземпляр.
    function markLost(gen, session) {
        if (!session || session.gen !== gen || session.lost) return;
        session.lost = true;
        session.alive = false;
        if (!closing && session.holding) void stopOnce();
    }

    async function shutdown() {
        closing = true;
        wakeSleepers();
        if (polling) await stopOnce();
        const session = current;
        if (session && session.client) {
            try { await session.client.end(); } catch (error) {}
        }
    }

    async function hold() {
        if (looping) return;
        looping = true;
        loops += 1;
        try {
            while (!closing) {
                if (stopping) await stopping;
                if (closing) break;
                const gen = ++generation;
                const session = { gen, client: null, alive: false, lost: false, holding: false };
                current = session;
                try {
                    connects += 1;
                    session.client = new Client({
                        connectionString,
                        application_name: APP_NAME
                    });
                    session.client.on('error', () => markLost(gen, session));
                    session.client.on('end', () => markLost(gen, session));
                    await session.client.connect();
                    if (closing) break;
                    session.alive = true;
                    await session.client.query('SELECT pg_advisory_lock($1::bigint)', [LOCK_KEY]);
                    if (closing || session.lost || gen !== generation) break;
                    session.holding = true;
                    owns += 1;
                    while (!closing && session.alive && !session.lost) {
                        polling = true;
                        try {
                            await onOwn();
                        } finally {
                            polling = false;
                        }
                        if (closing || !session.alive || session.lost) break;
                        await sleep(retryMs);
                    }
                } catch (error) {
                    if (!closing && session.holding) void stopOnce();
                } finally {
                    session.holding = false;
                    session.alive = false;
                    if (session.client) {
                        try { await session.client.end(); } catch (error) {}
                    }
                    if (current === session) current = null;
                }
                if (closing) break;
                await sleep(retryMs);
            }
        } finally {
            looping = false;
        }
    }

    return { hold, shutdown, stats };
}

async function ownPolling(telegram, launch) {
    try {
        await telegram.deleteWebhook({ drop_pending_updates: true });
        console.log('🧹 Старый вебхук сброшен, запущен Long Polling.');
    } catch (error) {
        console.log('ℹ️ Вебхук:', error && error.message ? error.message : 'не сброшен');
    }
    await launch();
}

module.exports = { createTelegramLock, ownPolling, LOCK_KEY, APP_NAME };
