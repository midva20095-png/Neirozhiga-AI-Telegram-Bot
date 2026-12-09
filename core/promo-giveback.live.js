require('./test-secrets');
const assert = require('node:assert/strict');
const { adoptTestUrl, assertConnectedTestDatabase } = require('./test-db-guard');
try {
    adoptTestUrl(process.env.GEN_CHARGE_DATABASE_URL || '');
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
const promo = require('./promo');
const db = require('./db');

async function state(pool, id) {
    const row = await pool.query('SELECT uses_left, status FROM vk_promo WHERE id = $1', [id]);
    const grants = await pool.query('SELECT COUNT(*)::int AS n FROM vk_promo_grant WHERE code_id = $1', [id]);
    return {
        uses: Number(row.rows[0].uses_left),
        status: row.rows[0].status,
        grants: grants.rows[0].n
    };
}

async function main() {
    const pool = db.pool;
    await assertConnectedTestDatabase(pool);
    try {
    await pool.query('DROP TABLE IF EXISTS vk_promo_grant, vk_promo CASCADE');
    await pool.query('DROP SEQUENCE IF EXISTS fail_grant_seq');
    await pool.query(`
        CREATE TABLE vk_promo (
            id SERIAL PRIMARY KEY,
            group_id BIGINT NOT NULL,
            code TEXT NOT NULL UNIQUE,
            percent INTEGER NOT NULL DEFAULT 15,
            uses_left INTEGER NOT NULL DEFAULT 1,
            shop_price INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'open'
        )
    `);
    await pool.query(`
        CREATE TABLE vk_promo_grant (
            code_id INTEGER NOT NULL,
            user_id BIGINT NOT NULL,
            PRIMARY KEY (code_id, user_id)
        )
    `);
    await pool.query(`
        CREATE OR REPLACE FUNCTION fail_grant_once() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF nextval('fail_grant_seq') = 1 THEN
                RAISE EXCEPTION 'grant down';
            END IF;
            RETURN NEW;
        END $$
    `);
    await pool.query('CREATE SEQUENCE fail_grant_seq');

    const created = await pool.query(
        `INSERT INTO vk_promo (group_id, code, uses_left, shop_price, status)
         VALUES (5, 'NYTEST', 0, 40, 'used') RETURNING id`
    );
    const id = Number(created.rows[0].id);
    await promo.giveBack(id, '-7');
    assert.deepEqual(await state(pool, id), { uses: 1, status: 'open', grants: 1 });
    await promo.giveBack(id, '-7');
    assert.deepEqual(await state(pool, id), { uses: 2, status: 'open', grants: 1 });

    await pool.query('UPDATE vk_promo SET uses_left = 0, status = $2 WHERE id = $1', [id, 'used']);
    await pool.query('DELETE FROM vk_promo_grant WHERE code_id = $1', [id]);
    await pool.query('ALTER SEQUENCE fail_grant_seq RESTART WITH 1');
    await pool.query('CREATE TRIGGER fail_grant BEFORE INSERT ON vk_promo_grant FOR EACH ROW EXECUTE FUNCTION fail_grant_once()');
    await assert.rejects(() => promo.giveBack(id, '-7'), /grant down/);
    assert.deepEqual(await state(pool, id), { uses: 0, status: 'used', grants: 0 });
    await pool.query('DROP TRIGGER fail_grant ON vk_promo_grant');
    await promo.giveBack(id, '-7');
    assert.deepEqual(await state(pool, id), { uses: 1, status: 'open', grants: 1 });

    const plain = await pool.query(
        `INSERT INTO vk_promo (group_id, code, uses_left, shop_price, status)
         VALUES (5, 'NYFREE', 0, 0, 'used') RETURNING id`
    );
    const freeId = Number(plain.rows[0].id);
    await promo.giveBack(freeId, '-7');
    assert.deepEqual(await state(pool, freeId), { uses: 1, status: 'open', grants: 0 });

    const off = await pool.query(
        `INSERT INTO vk_promo (group_id, code, uses_left, shop_price, status)
         VALUES (5, 'NYOFF', 3, 10, 'off') RETURNING id`
    );
    const offId = Number(off.rows[0].id);
    await promo.giveBack(offId, '-7');
    assert.deepEqual(await state(pool, offId), { uses: 3, status: 'off', grants: 1 });

    await pool.query('UPDATE vk_promo SET uses_left = 0, status = $2 WHERE id = $1', [id, 'used']);
    await pool.query('DELETE FROM vk_promo_grant WHERE code_id = $1', [id]);
    await Promise.all([promo.giveBack(id, '-7'), promo.giveBack(id, '-7')]);
    assert.deepEqual(await state(pool, id), { uses: 2, status: 'open', grants: 1 });

    } finally {
        await pool.query('DROP TABLE IF EXISTS vk_promo_grant, vk_promo CASCADE');
        await pool.end();
    }
}

main().catch(async (error) => {
    console.error(error && error.message ? error.message : error);
    try { await require('./db').pool.end(); } catch (e) {}
    process.exit(1);
});
