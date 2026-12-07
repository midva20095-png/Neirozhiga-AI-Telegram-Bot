const assert = require('node:assert/strict');
const db = require('./db');

async function main() {
    const pool = db.pool;
    await pool.query('DROP TABLE IF EXISTS history, users CASCADE');
    await pool.query('DROP SEQUENCE IF EXISTS fail_welcome_seq');
    await pool.query(`
        CREATE TABLE users (
            user_id BIGINT PRIMARY KEY,
            balance INTEGER NOT NULL DEFAULT 0,
            current_model TEXT,
            username TEXT,
            last_seen TIMESTAMP
        )
    `);
    await pool.query(`
        CREATE TABLE history (
            id SERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL,
            delta INTEGER NOT NULL,
            balance INTEGER NOT NULL,
            reason TEXT
        )
    `);
    await pool.query('CREATE SEQUENCE fail_welcome_seq');
    await pool.query(`
        CREATE OR REPLACE FUNCTION fail_welcome_once() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF nextval('fail_welcome_seq') = 1 THEN
                RAISE EXCEPTION 'history down';
            END IF;
            RETURN NEW;
        END $$
    `);

    const created = await db.ensureUserBonus('-8', 'vk:8', 15);
    assert.deepEqual(created, { isNew: true, balance: 15 });
    const again = await db.ensureUserBonus('-8', 'vk:8b', 15);
    assert.deepEqual(again, { isNew: false });
    const row = await pool.query('SELECT balance, username FROM users WHERE user_id = -8');
    const history = await pool.query("SELECT delta, reason FROM history WHERE reason = 'Приветственный бонус'");
    assert.equal(Number(row.rows[0].balance), 15);
    assert.equal(row.rows[0].username, 'vk:8b');
    assert.deepEqual(history.rows, [{ delta: 15, reason: 'Приветственный бонус' }]);

    await pool.query('TRUNCATE history, users');
    await pool.query('ALTER SEQUENCE fail_welcome_seq RESTART WITH 1');
    await pool.query('CREATE TRIGGER fail_welcome BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION fail_welcome_once()');
    await assert.rejects(() => db.ensureUserBonus('-8', 'vk:8', 15), /history down/);
    const gone = await pool.query('SELECT COUNT(*)::int AS n FROM users');
    const empty = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(gone.rows[0].n, 0);
    assert.equal(empty.rows[0].n, 0);
    await pool.query('DROP TRIGGER fail_welcome ON history');
    const repaired = await db.ensureUserBonus('-8', 'vk:8', 15);
    assert.equal(repaired.isNew, true);
    assert.equal(repaired.balance, 15);
    const once = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(once.rows[0].n, 1);

    await pool.query('TRUNCATE history, users');
    const pair = await Promise.all([
        db.ensureUserBonus('-9', 'vk:9', 15),
        db.ensureUserBonus('-9', 'vk:9', 15)
    ]);
    assert.equal(pair.filter((item) => item.isNew).length, 1);
    const raced = await pool.query('SELECT balance FROM users WHERE user_id = -9');
    const racedHistory = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(Number(raced.rows[0].balance), 15);
    assert.equal(racedHistory.rows[0].n, 1);

    const zero = await db.ensureUserBonus('-10', 'vk:10', 0);
    assert.deepEqual(zero, { isNew: true, balance: 0 });
    const zeroHistory = await pool.query('SELECT COUNT(*)::int AS n FROM history WHERE user_id = -10');
    assert.equal(zeroHistory.rows[0].n, 0);

    await pool.end();
}

main().catch(async (error) => {
    console.error(error && error.message ? error.message : error);
    try { await require('./db').pool.end(); } catch (e) {}
    process.exit(1);
});
