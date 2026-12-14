require('./test-secrets');
const assert = require('node:assert/strict');
const { adoptTestUrl, assertConnectedTestDatabase } = require('./test-db-guard');
try {
    adoptTestUrl(process.env.GEN_CHARGE_DATABASE_URL || '');
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
const db = require('./db');
const { grantRatingPrizes } = require('../ui_modules/webapp_server');

const grants = [
    { userId: '-11', amount: 30, place: 1 },
    { userId: '-12', amount: 20, place: 2 }
];

function pay(list) {
    return grantRatingPrizes(db.pool, {
        group: '5',
        period: '2026-11-01',
        grants: list,
        reasonOf: (grant) => `Рейтинг · ноябрь 2026 г. · место ${grant.place}`
    });
}

async function main() {
    const pool = db.pool;
    await assertConnectedTestDatabase(pool);
    try {
    await pool.query('DROP TABLE IF EXISTS history, rating_prizes, users CASCADE');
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
        CREATE OR REPLACE FUNCTION fail_history_12() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.user_id = -12 THEN
                RAISE EXCEPTION 'history down';
            END IF;
            RETURN NEW;
        END $$
    `);

    const first = await pay(grants);
    assert.equal(first.count, 2);
    assert.equal(first.total, 50);
    assert.equal(first.failed, 0);
    const balances = await pool.query('SELECT user_id::text, balance FROM users');
    assert.deepEqual(
        balances.rows.map((row) => [row.user_id, Number(row.balance)]).sort((a, b) => Number(a[0]) - Number(b[0])),
        [['-12', 20], ['-11', 30]]
    );
    const history = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(history.rows[0].n, 2);

    const repeat = await pay(grants);
    assert.equal(repeat.count, 0);
    assert.equal(repeat.skipped, 2);
    assert.equal(repeat.failed, 0);
    const same = await pool.query('SELECT balance FROM users WHERE user_id = -11');
    assert.equal(Number(same.rows[0].balance), 30);

    await pool.query('DELETE FROM rating_prizes WHERE user_id = $1', ['-12']);
    await pool.query('UPDATE users SET balance = 0 WHERE user_id = -12');
    await pool.query('DELETE FROM history WHERE user_id = -12');
    await pool.query('CREATE TRIGGER fail_history BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION fail_history_12()');
    const broken = await pay(grants);
    assert.equal(broken.count, 0);
    assert.equal(broken.skipped, 1);
    assert.equal(broken.failed, 1);
    const kept = await pool.query('SELECT balance FROM users WHERE user_id = -11');
    const missed = await pool.query('SELECT balance FROM users WHERE user_id = -12');
    const prize = await pool.query("SELECT user_id FROM rating_prizes WHERE user_id = '-12'");
    assert.equal(Number(kept.rows[0].balance), 30);
    assert.equal(Number(missed.rows[0].balance), 0);
    assert.equal(prize.rows.length, 0);
    await pool.query('DROP TRIGGER fail_history ON history');

    const repaired = await pay(grants);
    assert.equal(repaired.count, 1);
    assert.equal(repaired.skipped, 1);
    assert.equal(repaired.winners[0].userId, '-12');
    assert.equal(repaired.winners[0].balance, 20);
    const lines = await pool.query('SELECT user_id::text, COUNT(*)::int AS n FROM history GROUP BY user_id');
    assert.deepEqual(
        lines.rows.map((row) => [row.user_id, row.n]).sort((a, b) => Number(a[0]) - Number(b[0])),
        [['-12', 1], ['-11', 1]]
    );

    await pool.query('TRUNCATE rating_prizes, history, users');
    const pair = await Promise.all([pay([grants[0]]), pay([grants[0]])]);
    const fresh = pair.filter((row) => row.count === 1);
    assert.equal(fresh.length, 1);
    const once = await pool.query('SELECT balance FROM users WHERE user_id = -11');
    const prizeRows = await pool.query('SELECT COUNT(*)::int AS n FROM rating_prizes');
    const historyRows = await pool.query('SELECT COUNT(*)::int AS n FROM history');
    assert.equal(Number(once.rows[0].balance), 30);
    assert.equal(prizeRows.rows[0].n, 1);
    assert.equal(historyRows.rows[0].n, 1);

    } finally {
        await pool.query('DROP TABLE IF EXISTS history, rating_prizes, users CASCADE');
        await pool.end();
    }
}

main().catch(async (error) => {
    console.error(error && error.message ? error.message : error);
    try { await require('./db').pool.end(); } catch (e) {}
    process.exit(1);
});
