'use strict';

const { Client } = require('pg');

const LOCK_KEY = '6204210';
const APP_NAME = 'neirozhiga-telegram-lock';
const RETRY_FLOOR_MS = 250;
const RETRY_CAP_MS = 30000;
const WATCH_MS = 15000;
const CHECK_MS = 5000;

const sleepers = [];
let activeLaunch = null;

function sleep(ms, signal) {
    return new Promise(resolve => {
        if (signal && signal.aborted) {
            resolve();
            return;
        }
        const timer = setTimeout(finish, ms);
        function finish() {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', finish);
            const index = sleepers.indexOf(finish);
            if (index >= 0) sleepers.splice(index, 1);
            resolve();
        }
        sleepers.push(finish);
        if (signal) signal.addEventListener('abort', finish, { once: true });
    });
}

function wakeSleepers() {
    sleepers.splice(0).forEach(finish => finish());
}

function note(events, kind) {
    events.push(kind);
    if (events.length > 40) events.splice(0, events.length - 40);
    console.log('Telegram lock: ' + kind);
}

function localDatabase(connectionString) {
    const text = String(connectionString || '');
    try {
        const host = new URL(text).hostname;
        return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    } catch (error) {
        return text.includes('localhost') || text.includes('127.0.0.1');
    }
}

function clientOptions(connectionString) {
    return {
        connectionString,
        application_name: APP_NAME,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10000,
        connectionTimeoutMillis: 5000,
        ssl: localDatabase(connectionString) ? false : { rejectUnauthorized: false }
    };
}

function lostError() {
    const error = new Error('блокировка потеряна');
    error.code = 'lock_lost';
    return error;
}

// Telegraf 4: bot.stop() только прерывает polling и не ждёт promise от launch().
function launchPolling(bot, gate, options) {
    const pauseMs = options && Number.isFinite(Number(options.pauseMs)) ? Number(options.pauseMs) : 15000;
    const attempts = options && Number(options.attempts) > 0 ? Number(options.attempts) : 8;
    const run = runLaunch(bot, gate, pauseMs, attempts);
    activeLaunch = run;
    return run.finally(() => {
        if (activeLaunch === run) activeLaunch = null;
    });
}

async function runLaunch(bot, gate, pauseMs, attempts) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
        if (!gate.owns()) return;
        try {
            console.log('🤖 Подключаюсь к Telegram...');
            await bot.launch({ dropPendingUpdates: false });
            console.log('🤖 Бот остановлен');
            return;
        } catch (error) {
            if (!gate.owns() || (error && error.code === 'lock_lost')) return;
            const conflict = String((error && error.message) || '').includes('409');
            if (conflict) {
                console.error('⚠️ Telegram занят другим экземпляром (' + attempt + '/' + attempts + '). Повтор через 15 секунд.');
            } else {
                console.error('❌ Ошибка запуска бота:', error && error.message ? error.message : 'сбой');
            }
            try { bot.stop('retry'); } catch (err) {}
            if (!conflict || attempt === attempts) return;
            if (!gate.owns()) return;
            await gate.sleep(pauseMs);
            if (!gate.owns()) return;
        }
    }
}

function stopLaunch(bot) {
    try { bot.stop('SIGTERM'); } catch (error) {}
    return activeLaunch || Promise.resolve();
}

async function ownPolling(telegram, launch, gate) {
    if (!gate || !gate.owns()) return;
    const originalDelete = telegram.deleteWebhook.bind(telegram);
    const originalGetMe = typeof telegram.getMe === 'function' ? telegram.getMe.bind(telegram) : null;
    telegram.deleteWebhook = async () => {
        const result = await originalDelete({ drop_pending_updates: false });
        if (!gate.owns()) throw lostError();
        return result;
    };
    if (originalGetMe) {
        telegram.getMe = async () => {
            const me = await originalGetMe();
            if (!gate.owns()) throw lostError();
            return me;
        };
    }
    try {
        if (!gate.owns()) return;
        try {
            await telegram.deleteWebhook();
            console.log('🧹 Старый вебхук сброшен, запущен Long Polling.');
        } catch (error) {
            if (!gate.owns() || (error && error.code === 'lock_lost')) return;
            console.log('ℹ️ Вебхук:', error && error.message ? error.message : 'не сброшен');
        }
        if (!gate.owns()) return;
        await launch(gate);
    } finally {
        telegram.deleteWebhook = originalDelete;
        if (originalGetMe) telegram.getMe = originalGetMe;
    }
}

function createTelegramLock(options) {
    const connectionString = options && options.connectionString;
    const onOwn = options && options.onOwn;
    const stopPolling = options && options.stopPolling;
    const retryMs = options && Number(options.retryMs) >= 0 ? Number(options.retryMs) : 1000;
    const maxRetryMs = options && Number(options.maxRetryMs) >= retryMs ? Number(options.maxRetryMs) : RETRY_CAP_MS;
    const minRetryMs = options && Number(options.minRetryMs) >= 0 ? Number(options.minRetryMs) : RETRY_FLOOR_MS;
    const watchMs = options && Number(options.watchMs) >= 0 ? Number(options.watchMs) : WATCH_MS;
    const checkMs = options && Number(options.checkMs) > 0 ? Number(options.checkMs) : CHECK_MS;
    const events = [];
    let generation = 0;
    let loops = 0;
    let looping = false;
    let closing = false;
    let polling = false;
    let current = null;
    let connects = 0;
    let owns = 0;
    let stopping = null;
    let onOwnDone = null;
    let shut = null;
    let loopDone = Promise.resolve();
    let resolveLoop = null;
    let delay = Math.max(retryMs, minRetryMs);

    function stats() {
        return {
            connects,
            owns,
            loops,
            looping,
            closing,
            polling,
            holding: Boolean(current && current.holding),
            events: events.slice()
        };
    }

    function sessionOwns(session) {
        return Boolean(session && session.holding && session.alive && !session.lost && !closing && current === session);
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
    // Остановка polling только начинается. Краткое пересечение запросов возможно,
    // пока этот процесс ещё завершает уже начатый launch.
    function markLost(gen, session) {
        if (!session || session.gen !== gen || session.lost) return;
        const held = session.holding;
        session.lost = true;
        session.alive = false;
        if (session.controller && !session.controller.signal.aborted) session.controller.abort();
        if (held && !closing) {
            note(events, 'потеря');
            void stopOnce();
        }
    }

    function nextDelay() {
        const currentDelay = Math.max(delay, minRetryMs);
        delay = Math.min(maxRetryMs, Math.max(currentDelay * 2, minRetryMs));
        return currentDelay;
    }

    async function watch(session) {
        while (!closing && session.holding && !session.lost && current === session) {
            await sleep(watchMs, session.controller.signal);
            if (closing || !session.holding || session.lost || current !== session) return;
            let timer = null;
            try {
                await Promise.race([
                    session.client.query('SELECT 1'),
                    new Promise((resolve, reject) => {
                        timer = setTimeout(() => reject(new Error('timeout')), checkMs);
                    })
                ]);
            } catch (error) {
                markLost(session.gen, session);
                const stream = session.client && session.client.connection && session.client.connection.stream;
                if (stream && !stream.destroyed) {
                    try { stream.destroy(); } catch (err) {}
                }
                return;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
    }

    function endClient(session) {
        const client = session && session.client;
        if (!client) return Promise.resolve();
        session.client = null;
        client.removeAllListeners();
        client.on('error', () => {});
        if (client.connectionTimeoutHandle) clearTimeout(client.connectionTimeoutHandle);
        const stream = client.connection && client.connection.stream;
        if (!stream || stream.destroyed) return Promise.resolve();
        return new Promise(resolve => {
            let settled = false;
            const done = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(done, 500);
            stream.once('close', done);
            try { stream.destroy(); } catch (error) { done(); }
        });
    }

    async function shutdown() {
        if (shut) return shut;
        closing = true;
        const session = current;
        if (session && session.controller && !session.controller.signal.aborted) session.controller.abort();
        wakeSleepers();
        shut = (async () => {
            const held = Boolean(session && session.holding);
            if (!held) await endClient(session);
            const done = onOwnDone;
            try {
                if (held && (stopping || polling || done)) await stopOnce();
                if (held && done) await done;
            } catch (error) {}
            await endClient(session);
            if (session) session.holding = false;
            await loopDone;
        })();
        return shut;
    }

    async function hold() {
        if (looping) return;
        looping = true;
        loops += 1;
        loopDone = new Promise(resolve => { resolveLoop = resolve; });
        try {
            while (!closing) {
                if (stopping) await stopping;
                if (closing) break;
                const gen = ++generation;
                const controller = new AbortController();
                const session = { gen, client: null, alive: false, lost: false, holding: false, controller };
                current = session;
                const gate = {
                    owns: () => sessionOwns(session),
                    sleep: (ms) => sleep(ms, controller.signal)
                };
                let owned = false;
                let busy = false;
                try {
                    connects += 1;
                    note(events, 'ожидание');
                    session.client = new Client(clientOptions(connectionString));
                    session.client.on('error', () => markLost(gen, session));
                    session.client.on('end', () => markLost(gen, session));
                    await session.client.connect();
                    if (!closing && !session.lost) {
                        session.alive = true;
                        const got = await session.client.query('SELECT pg_try_advisory_lock($1::bigint) AS ok', [LOCK_KEY]);
                        busy = !(got.rows[0] && got.rows[0].ok === true);
                    }
                    if (!busy && !closing && session.alive && !session.lost && current === session) {
                        session.holding = true;
                        owned = true;
                        owns += 1;
                        delay = Math.max(retryMs, minRetryMs);
                        note(events, 'захват');
                        void watch(session);
                        while (!closing && session.alive && !session.lost && current === session) {
                            const run = Promise.resolve().then(() => onOwn(gate));
                            onOwnDone = run;
                            polling = true;
                            try {
                                await run;
                            } finally {
                                polling = false;
                                if (onOwnDone === run) onOwnDone = null;
                            }
                            if (closing || !session.alive || session.lost || current !== session) break;
                            await sleep(retryMs, controller.signal);
                        }
                    }
                } catch (error) {
                    if (session.holding) markLost(gen, session);
                    else if (!closing) note(events, 'база недоступна');
                } finally {
                    const release = owned;
                    session.holding = false;
                    session.alive = false;
                    if (!session.controller.signal.aborted) session.controller.abort();
                    if (release) note(events, 'освобождение');
                    await endClient(session);
                    if (current === session) current = null;
                }
                if (closing) break;
                await sleep(busy ? retryMs : nextDelay(), null);
            }
        } finally {
            looping = false;
            if (resolveLoop) resolveLoop();
            resolveLoop = null;
        }
    }

    return { hold, shutdown, stats };
}

module.exports = {
    createTelegramLock,
    ownPolling,
    launchPolling,
    stopLaunch,
    clientOptions,
    LOCK_KEY,
    APP_NAME
};
