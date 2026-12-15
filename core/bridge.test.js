require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const bridge = require('./bridge');

test('номер ВК становится отдельным счётом, чужой текст не проходит', () => {
    assert.equal(bridge.vkAccount('462733829'), -462733829);
    assert.equal(bridge.vkAccount('id462733829'), -462733829);
    assert.equal(bridge.vkAccount('https://vk.com/id462733829'), -462733829);
    assert.equal(bridge.vkAccount('нет'), null);
    assert.equal(bridge.vkAccount('-5'), -5);
    assert.equal(bridge.amountOf('100'), 100);
    assert.equal(bridge.amountOf('0'), null);
    assert.equal(bridge.amountOf('много'), null);
});

function memoryDb() {
    const committed = new Map();
    const history = [];
    const queries = [];
    let failHistory = 0;
    let historyHits = 0;
    return {
        queries,
        history,
        committed,
        failHistory(n) {
            failHistory = n;
            historyHits = 0;
        },
        pool: {
            async connect() {
                let tx = null;
                return {
                    release() {},
                    async query(sql, params) {
                        const text = String(sql).replace(/\s+/g, ' ').trim();
                        queries.push(text);
                        if (text === 'BEGIN') {
                            tx = {
                                users: new Map([...committed].map(([id, row]) => [id, { ...row }])),
                                history: []
                            };
                            return { rows: [] };
                        }
                        if (text === 'COMMIT') {
                            for (const [id, row] of tx.users) committed.set(id, { ...row });
                            history.push(...tx.history);
                            tx = null;
                            return { rows: [] };
                        }
                        if (text === 'ROLLBACK') {
                            tx = null;
                            return { rows: [] };
                        }
                        if (text.includes('statement_timeout')) return { rows: [] };
                        if (text.startsWith('SELECT')) {
                            const ids = params[0].map(String);
                            return {
                                rows: ids.filter((id) => tx.users.has(id)).map((id) => ({ user_id: id, ...tx.users.get(id) }))
                            };
                        }
                        if (text.includes('balance - $1')) {
                            const row = tx.users.get(String(params[1]));
                            if (!row || row.balance < params[0]) return { rows: [] };
                            row.balance -= params[0];
                            return { rows: [{ balance: row.balance }] };
                        }
                        if (text.includes('GREATEST')) {
                            const row = tx.users.get(String(params[1]));
                            if (!row) return { rows: [] };
                            row.balance = Math.max(0, row.balance + params[0]);
                            return { rows: [{ balance: row.balance }] };
                        }
                        if (text.startsWith('INSERT INTO history')) {
                            historyHits += 1;
                            if (failHistory && historyHits === failHistory) throw new Error('history down');
                            tx.history.push({
                                user_id: String(params[0]),
                                delta: params[1],
                                balance: params[2],
                                reason: params[3]
                            });
                            return { rows: [] };
                        }
                        throw new Error('неизвестный запрос ' + text);
                    }
                };
            }
        }
    };
}

function move(db, fromId, toId, amount) {
    return bridge.moveCredits(db, {
        fromId,
        toId,
        amount,
        takeReason: 'Перенос во ВК',
        giveReason: 'Перенос из Telegram'
    });
}

test('перенос одной транзакцией: чужой аккаунт не создаётся, сбой history откатывает оба счёта', async () => {
    const db = memoryDb();
    db.committed.set('5', { balance: 50, blocked: false });
    const missing = await move(db, '5', '-9', 10);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /Начать/);
    assert.equal(db.committed.get('5').balance, 50);
    assert.equal(db.history.length, 0);
    assert.equal(db.committed.has('-9'), false);

    db.committed.set('-9', { balance: 0, blocked: true });
    const closed = await move(db, '5', '-9', 10);
    assert.equal(closed.ok, false);
    assert.equal(closed.error, 'Этот аккаунт закрыт.');
    assert.equal(db.committed.get('5').balance, 50);

    db.committed.set('-9', { balance: 1, blocked: false });
    const poor = await move(db, '5', '-9', 80);
    assert.equal(poor.error, 'Недостаточно кредитов.');
    assert.equal(db.committed.get('5').balance, 50);
    assert.equal(db.committed.get('-9').balance, 1);

    const bad = await move(db, '5', '-9', 0);
    assert.equal(bad.error, 'Сумма не подошла.');

    const before = db.queries.length;
    const ok = await move(db, '5', '-9', 10);
    assert.deepEqual(ok, { ok: true, balance: 40, destBalance: 11 });
    const order = db.queries.slice(before).map((sql) => sql.slice(0, 24));
    const full = db.queries.slice(before);
    assert.deepEqual(order, [
        'BEGIN',
        'SET LOCAL statement_time',
        'SELECT user_id, blocked,',
        'UPDATE users SET balance',
        'INSERT INTO history (use',
        'UPDATE users SET balance',
        'INSERT INTO history (use',
        'COMMIT'
    ]);
    assert.match(full[2], /ORDER BY user_id FOR UPDATE/);
    assert.match(full[3], /balance - \$1/);
    assert.match(full[3], /balance >= \$1/);
    assert.match(full[5], /GREATEST/);
    assert.equal(db.queries.filter((sql) => sql.includes('Возврат переноса')).length, 0);
    assert.deepEqual(db.history.map((row) => [row.user_id, row.delta, row.reason]), [
        ['5', -10, 'Перенос во ВК'],
        ['-9', 10, 'Перенос из Telegram']
    ]);

    db.failHistory(2);
    const broken = await move(db, '5', '-9', 10);
    assert.equal(broken.ok, false);
    assert.equal(broken.error, 'Перенос не завершился. Кредиты остались на месте.');
    assert.equal(db.committed.get('5').balance, 40);
    assert.equal(db.committed.get('-9').balance, 11);
    assert.equal(db.history.length, 2);
    assert.match(db.queries.at(-1), /^ROLLBACK/);
});

const { localTestUrl, assertConnectedTestDatabase } = require('./test-db-guard');
const live = localTestUrl(process.env.GEN_CHARGE_DATABASE_URL || '') ? process.env.GEN_CHARGE_DATABASE_URL : '';

async function balances(pool) {
    const res = await pool.query('SELECT user_id, balance FROM users ORDER BY user_id');
    return res.rows.map((row) => [String(row.user_id), Number(row.balance)]);
}

test('postgres: сбой на каждом шаге, параллельные переносы и ожидание блокировки', { skip: live ? false : 'нет локального GEN_CHARGE_DATABASE_URL на gen_charge_test' }, async () => {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: live, ssl: false, max: 4 });
    const db = { pool };
    let opened = false;
    try {
        await assertConnectedTestDatabase(pool);
        opened = true;
        await pool.query('DROP TABLE IF EXISTS history, users, fail_plan CASCADE');
        await pool.query('DROP SEQUENCE IF EXISTS fail_update_seq, fail_history_seq');
        await pool.query(`
            CREATE TABLE users (
                user_id BIGINT PRIMARY KEY,
                balance INTEGER NOT NULL DEFAULT 0,
                balance_sparks SMALLINT NOT NULL DEFAULT 0,
                blocked BOOLEAN DEFAULT false,
                updated_at TIMESTAMP DEFAULT NOW()
            )
        `);
        await pool.query(`
            CREATE TABLE history (
                id SERIAL PRIMARY KEY,
                user_id BIGINT NOT NULL,
                delta INTEGER NOT NULL,
                balance INTEGER NOT NULL,
                balance_sparks SMALLINT NOT NULL DEFAULT 0,
                reason TEXT
            )
        `);
        await pool.query('CREATE TABLE fail_plan (kind TEXT PRIMARY KEY, n INTEGER NOT NULL)');
        await pool.query('CREATE SEQUENCE fail_update_seq');
        await pool.query('CREATE SEQUENCE fail_history_seq');
        await pool.query(`
            CREATE OR REPLACE FUNCTION fail_update_nth() RETURNS trigger
            LANGUAGE plpgsql AS $$
            DECLARE want integer;
            BEGIN
                SELECT n INTO want FROM fail_plan WHERE kind = 'update';
                IF want IS NOT NULL AND nextval('fail_update_seq') = want THEN
                    RAISE EXCEPTION 'update down';
                END IF;
                RETURN NEW;
            END $$
        `);
        await pool.query(`
            CREATE OR REPLACE FUNCTION fail_history_nth() RETURNS trigger
            LANGUAGE plpgsql AS $$
            DECLARE want integer;
            BEGIN
                SELECT n INTO want FROM fail_plan WHERE kind = 'history';
                IF want IS NOT NULL AND nextval('fail_history_seq') = want THEN
                    RAISE EXCEPTION 'history down';
                END IF;
                RETURN NEW;
            END $$
        `);
        await pool.query('CREATE TRIGGER fail_update BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION fail_update_nth()');
        await pool.query('CREATE TRIGGER fail_history BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION fail_history_nth()');

        async function reset(fromBalance, toBalance, blocked = false) {
            await pool.query('DELETE FROM fail_plan');
            await pool.query('ALTER SEQUENCE fail_update_seq RESTART WITH 1');
            await pool.query('ALTER SEQUENCE fail_history_seq RESTART WITH 1');
            await pool.query('TRUNCATE history, users');
            await pool.query(
                'INSERT INTO users (user_id, balance, blocked) VALUES (101, $1, false), (202, $2, $3)',
                [fromBalance, toBalance, blocked]
            );
        }

        await reset(50, 1);
        const ok = await move(db, '101', '202', 10);
        assert.deepEqual(ok, { ok: true, balance: 40, destBalance: 11 });
        assert.deepEqual(await balances(pool), [['101', 40], ['202', 11]]);
        const rows = await pool.query('SELECT user_id::text, delta, reason FROM history ORDER BY id');
        assert.deepEqual(rows.rows.map((row) => [row.user_id, row.delta, row.reason]), [
            ['101', -10, 'Перенос во ВК'],
            ['202', 10, 'Перенос из Telegram']
        ]);

        for (const step of [
            ['update', 1],
            ['update', 2],
            ['history', 1],
            ['history', 2]
        ]) {
            await reset(50, 1);
            await pool.query('INSERT INTO fail_plan (kind, n) VALUES ($1, $2)', step);
            const failed = await move(db, '101', '202', 10);
            assert.equal(failed.ok, false, step.join(' '));
            assert.equal(failed.error, 'Перенос не завершился. Кредиты остались на месте.');
            assert.deepEqual(await balances(pool), [['101', 50], ['202', 1]]);
            const left = await pool.query('SELECT COUNT(*)::int AS n FROM history');
            assert.equal(left.rows[0].n, 0);
        }

        await reset(50, 1);
        const again = await move(db, '101', '202', 10);
        assert.equal(again.balance, 40);
        const twice = await pool.query('SELECT COUNT(*)::int AS n FROM history');
        assert.equal(twice.rows[0].n, 2);

        await reset(100, 0);
        const pair = await Promise.all([move(db, '101', '202', 60), move(db, '101', '202', 60)]);
        const won = pair.filter((row) => row.ok);
        assert.equal(won.length, 1);
        assert.equal(won[0].balance, 40);
        assert.equal(won[0].destBalance, 60);
        assert.equal(pair.filter((row) => !row.ok).length, 1);
        assert.equal(pair.find((row) => !row.ok).error, 'Недостаточно кредитов.');
        assert.deepEqual(await balances(pool), [['101', 40], ['202', 60]]);
        const once = await pool.query('SELECT COUNT(*)::int AS n FROM history');
        assert.equal(once.rows[0].n, 2);

        await reset(80, 80);
        const crossed = await Promise.all([
            bridge.moveCredits(db, { fromId: '101', toId: '202', amount: 30, takeReason: 'A', giveReason: 'A+' }),
            bridge.moveCredits(db, { fromId: '202', toId: '101', amount: 20, takeReason: 'B', giveReason: 'B+' })
        ]);
        assert.equal(crossed.every((row) => row.ok), true);
        assert.deepEqual(await balances(pool), [['101', 70], ['202', 90]]);

        await reset(100, 0);
        const { Client: Hold } = require('pg');
        const holder = new Hold({ connectionString: live, ssl: false });
        await holder.connect();
        try {
            await holder.query('BEGIN');
            await holder.query('SELECT balance FROM users WHERE user_id = 101 FOR UPDATE');
            let finished = false;
            const waiting = move(db, '101', '202', 40).then((row) => {
                finished = true;
                return row;
            });
            await new Promise((resolve) => setTimeout(resolve, 400));
            assert.equal(finished, false);
            assert.deepEqual(await balances(pool), [['101', 100], ['202', 0]]);
            await holder.query('UPDATE users SET balance = 30 WHERE user_id = 101');
            await holder.query('COMMIT');
            const waited = await waiting;
            assert.equal(waited.ok, false);
            assert.equal(waited.error, 'Недостаточно кредитов.');
            assert.deepEqual(await balances(pool), [['101', 30], ['202', 0]]);
            const heldHistory = await pool.query('SELECT COUNT(*)::int AS n FROM history');
            assert.equal(heldHistory.rows[0].n, 0);
        } finally {
            try { await holder.query('ROLLBACK'); } catch (err) {}
            await holder.end();
        }

        await reset(20, 0, true);
        const blocked = await move(db, '101', '202', 5);
        assert.equal(blocked.error, 'Этот аккаунт закрыт.');
        assert.deepEqual(await balances(pool), [['101', 20], ['202', 0]]);
        const absent = await move(db, '101', '303', 5);
        assert.match(absent.error, /Начать/);
        const created = await pool.query('SELECT COUNT(*)::int AS n FROM users');
        assert.equal(created.rows[0].n, 2);
    } finally {
        if (opened) await pool.query('DROP TABLE IF EXISTS history, users, fail_plan CASCADE');
        await pool.end();
    }
});
