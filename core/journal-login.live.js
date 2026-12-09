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

(async () => {
    const pool = db.pool;
    let opened = false;
    try {
        await assertConnectedTestDatabase(pool);
        opened = true;
        await pool.query('DROP TABLE IF EXISTS journal');
        await pool.query(`CREATE TABLE journal (
            id SERIAL PRIMARY KEY,
            kind TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT NOW()
        )`);
        await pool.query("INSERT INTO journal (kind, message, created_at) VALUES ('sys', 'старая', NOW() - INTERVAL '91 days')");
        await pool.query("INSERT INTO journal (kind, message) SELECT 'pay', 'оплата ' || g FROM generate_series(1, 5001) g");
        await db.note('gen', 'сбой модели');
        const left = await pool.query('SELECT COUNT(*)::int AS n FROM journal');
        assert.equal(left.rows[0].n, 5000);
        const old = await pool.query("SELECT id FROM journal WHERE message = 'старая'");
        assert.equal(old.rowCount, 0);
        const gen = await db.listJournal(20, { kind: 'gen', q: 'модели' });
        assert.deepEqual(gen.map(row => row.message), ['сбой модели']);
        const pay = await db.listJournal(10, { q: 'оплата 5001' });
        assert.equal(pay.length, 1);
        const top = await db.listJournal(1);
        const older = await db.listJournal(5, { before: top[0].id });
        assert.ok(older.every(row => Number(row.id) < Number(top[0].id)));
        const secret = 'super-secret-password';
        assert.equal(JSON.stringify(await db.listJournal(50)).includes(secret), false);
        console.log('journal-login live ok');
    } finally {
        if (opened) await pool.query('DROP TABLE IF EXISTS journal');
        await pool.end();
    }
})().catch(error => {
    console.error(error && error.stack || error);
    process.exit(1);
});
