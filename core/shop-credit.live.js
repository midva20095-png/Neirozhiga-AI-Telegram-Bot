require('./test-secrets');
const assert = require('node:assert/strict');
const { adoptTestUrl, assertConnectedTestDatabase } = require('./test-db-guard');
try {
    adoptTestUrl(process.env.GEN_CHARGE_DATABASE_URL || '');
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
const shop = require('./shop');
const db = require('./db');

async function main() {
    const pool = db.pool;
    await assertConnectedTestDatabase(pool);
    try {
    await pool.query('DROP TABLE IF EXISTS history, vk_shop_order, users, fail_plan CASCADE');
    await pool.query('DROP SEQUENCE IF EXISTS fail_update_seq, fail_history_seq');
    await pool.query(`
        CREATE TABLE users (
            user_id BIGINT PRIMARY KEY,
            balance INTEGER NOT NULL DEFAULT 0,
            balance_sparks SMALLINT NOT NULL DEFAULT 0,
            current_model TEXT DEFAULT 'flash',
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
    await pool.query(`
        CREATE TABLE vk_shop_order (
            id SERIAL PRIMARY KEY,
            group_id BIGINT NOT NULL,
            user_id BIGINT NOT NULL,
            item_id INTEGER,
            title TEXT NOT NULL,
            kind TEXT NOT NULL,
            bonuses INTEGER NOT NULL,
            credits INTEGER NOT NULL DEFAULT 0,
            takes JSONB NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'new',
            created_at TIMESTAMP DEFAULT NOW()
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

    async function seed(credits, balance) {
        await pool.query('DELETE FROM fail_plan');
        await pool.query('ALTER SEQUENCE fail_update_seq RESTART WITH 1');
        await pool.query('ALTER SEQUENCE fail_history_seq RESTART WITH 1');
        await pool.query('TRUNCATE history, vk_shop_order, users');
        if (balance !== null) {
            await pool.query('INSERT INTO users (user_id, balance) VALUES (7, $1)', [balance]);
        }
        const order = await pool.query(
            `INSERT INTO vk_shop_order (group_id, user_id, title, kind, bonuses, credits)
             VALUES (99, 7, 'Кредиты', 'credit', 100, $1) RETURNING id`,
            [credits]
        );
        return Number(order.rows[0].id);
    }

    const id = await seed(10, 5);
    const done = await shop.takeCreditOrder('99', id);
    assert.equal(done.ok, true);
    assert.equal(done.balance, 15);
    assert.equal(done.order.credits, 10);
    const after = await pool.query('SELECT balance FROM users WHERE user_id = 7');
    const status = await pool.query('SELECT status FROM vk_shop_order WHERE id = $1', [id]);
    const history = await pool.query('SELECT delta, reason FROM history ORDER BY id');
    assert.equal(Number(after.rows[0].balance), 15);
    assert.equal(status.rows[0].status, 'done');
    assert.deepEqual(history.rows, [{ delta: 10, reason: 'Магазин · 10 кр. за 100 б.' }]);

    const repeat = await shop.takeCreditOrder('99', id);
    assert.equal(repeat.ok, false);
    assert.equal(repeat.error, 'Заявку уже закрыли.');
    const still = await pool.query('SELECT balance FROM users WHERE user_id = 7');
    const historyAfterRepeat = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(Number(still.rows[0].balance), 15);
    assert.equal(historyAfterRepeat.rows[0].n, 1);

    const fresh = await seed(10, 5);
    await pool.query("INSERT INTO fail_plan (kind, n) VALUES ('update', 1)");
    const updateFail = await shop.takeCreditOrder('99', fresh);
    assert.equal(updateFail.error, 'Кредиты не начислились, заявка осталась открытой.');
    const updateState = await pool.query('SELECT status FROM vk_shop_order WHERE id = $1', [fresh]);
    const updateBalance = await pool.query('SELECT balance FROM users WHERE user_id = 7');
    assert.equal(updateState.rows[0].status, 'new');
    assert.equal(Number(updateBalance.rows[0].balance), 5);

    await pool.query('DELETE FROM fail_plan');
    await pool.query('ALTER SEQUENCE fail_history_seq RESTART WITH 1');
    await pool.query("INSERT INTO fail_plan (kind, n) VALUES ('history', 1)");
    const historyFail = await shop.takeCreditOrder('99', fresh);
    assert.equal(historyFail.error, 'Кредиты не начислились, заявка осталась открытой.');
    const historyState = await pool.query('SELECT status FROM vk_shop_order WHERE id = $1', [fresh]);
    const historyBalance = await pool.query('SELECT balance FROM users WHERE user_id = 7');
    const historyCount = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(historyState.rows[0].status, 'new');
    assert.equal(Number(historyBalance.rows[0].balance), 5);
    assert.equal(historyCount.rows[0].n, 0);

    await pool.query('DELETE FROM fail_plan');
    const retry = await shop.takeCreditOrder('99', fresh);
    assert.equal(retry.ok, true);
    assert.equal(retry.balance, 15);
    const once = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(once.rows[0].n, 1);

    const raceId = await seed(8, 0);
    const pair = await Promise.all([
        shop.takeCreditOrder('99', raceId),
        shop.takeCreditOrder('99', raceId)
    ]);
    const won = pair.filter(row => row.ok);
    assert.equal(won.length, 1);
    assert.equal(won[0].balance, 8);
    assert.equal(pair.filter(row => !row.ok)[0].error, 'Заявку уже закрыли.');
    const raceBalance = await pool.query('SELECT balance FROM users WHERE user_id = 7');
    const raceHistory = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(Number(raceBalance.rows[0].balance), 8);
    assert.equal(raceHistory.rows[0].n, 1);

    await pool.query('TRUNCATE history, vk_shop_order, users');
    const createdId = Number((await pool.query(
        `INSERT INTO vk_shop_order (group_id, user_id, title, kind, bonuses, credits)
         VALUES (99, 8, 'Кредиты', 'credit', 20, 4) RETURNING id`
    )).rows[0].id);
    const created = await shop.takeCreditOrder('99', createdId);
    assert.equal(created.ok, true);
    assert.equal(created.balance, 4);
    const newborn = await pool.query('SELECT balance FROM users WHERE user_id = 8');
    assert.equal(Number(newborn.rows[0].balance), 4);

    } finally {
        await pool.query('DROP TABLE IF EXISTS history, vk_shop_order, users, fail_plan CASCADE');
        await pool.end();
    }
}

main().catch(async (error) => {
    console.error(error && error.message ? error.message : error);
    try { await require('./db').pool.end(); } catch (e) {}
    process.exit(1);
});
