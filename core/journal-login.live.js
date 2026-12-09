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
        await pool.query("INSERT INTO journal (kind, message, created_at) VALUES ('sys', 'старая', NOW() - INTERVAL '8 days')");
        await pool.query("INSERT INTO journal (kind, message, created_at) VALUES ('sys', 'неделя', NOW() - INTERVAL '6 days')");
        await db.note('sys', 'свежая');
        const week = await pool.query("SELECT message FROM journal ORDER BY id");
        assert.deepEqual(week.rows.map(row => row.message), ['неделя', 'свежая']);
        await pool.query('DELETE FROM journal');
        await pool.query("INSERT INTO journal (kind, message) SELECT 'pay', 'оплата ' || g FROM generate_series(1, $1) g", [db.JOURNAL_MAX + 1]);
        await db.note('gen', 'сбой модели');
        const left = await pool.query('SELECT COUNT(*)::int AS n FROM journal');
        assert.equal(left.rows[0].n, db.JOURNAL_MAX);
        const old = await pool.query("SELECT id FROM journal WHERE message = 'старая'");
        assert.equal(old.rowCount, 0);
        const gen = await db.listJournal(20, { kind: 'gen', q: 'модели' });
        assert.deepEqual(gen.map(item => item.message), ['сбой модели']);
        const pay = await db.listJournal(10, { q: 'оплата ' + db.JOURNAL_MAX });
        assert.equal(pay.length, 1);
        const top = await db.listJournal(1);
        const older = await db.listJournal(5, { before: top[0].id });
        assert.ok(older.every(item => Number(item.id) < Number(top[0].id)));

        const beforeRace = await pool.query('SELECT COUNT(*)::int AS n FROM journal');
        assert.equal(beforeRace.rows[0].n, db.JOURNAL_MAX);
        const raced = await Promise.race([
            Promise.all(Array.from({ length: 40 }, (_, index) => db.note(index % 2 ? 'admin' : 'sys', 'гонка ' + index))),
            new Promise((_, reject) => setTimeout(() => reject(new Error('дедлок или зависание журнала')), 15000))
        ]);
        assert.equal(raced.length, 40);
        const afterRace = await pool.query('SELECT COUNT(*)::int AS n FROM journal');
        assert.equal(afterRace.rows[0].n, db.JOURNAL_MAX);
        const fresh = await pool.query("SELECT id, kind, message FROM journal WHERE message LIKE 'гонка %' ORDER BY id");
        assert.equal(fresh.rowCount, 40);
        fresh.rows.forEach((row, index) => {
            if (index) assert.ok(Number(row.id) > Number(fresh.rows[index - 1].id));
        });
        const kinds = new Set(fresh.rows.map(row => row.kind));
        assert.equal(kinds.has('sys'), true);
        assert.equal(kinds.has('admin'), true);
        const newest = await pool.query('SELECT id FROM journal ORDER BY id DESC LIMIT 1');
        assert.equal(Number(newest.rows[0].id), Number(fresh.rows[fresh.rows.length - 1].id));

        await pool.query(`CREATE OR REPLACE FUNCTION fail_journal_insert() RETURNS trigger AS $$
            BEGIN
                IF NEW.message = 'fail-insert' THEN RAISE EXCEPTION 'insert down'; END IF;
                RETURN NEW;
            END $$ LANGUAGE plpgsql`);
        await pool.query('CREATE TRIGGER fail_journal_insert BEFORE INSERT ON journal FOR EACH ROW EXECUTE FUNCTION fail_journal_insert()');
        const beforeFail = await pool.query('SELECT COUNT(*)::int AS n FROM journal');
        await db.note('sys', 'fail-insert');
        const afterFail = await pool.query('SELECT COUNT(*)::int AS n FROM journal');
        assert.equal(afterFail.rows[0].n, beforeFail.rows[0].n);
        const failedRow = await pool.query("SELECT id FROM journal WHERE message = 'fail-insert'");
        assert.equal(failedRow.rowCount, 0);
        await pool.query('DROP TRIGGER fail_journal_insert ON journal');

        await pool.query(`CREATE OR REPLACE FUNCTION fail_journal_delete() RETURNS trigger AS $$
            BEGIN
                RAISE EXCEPTION 'delete down';
            END $$ LANGUAGE plpgsql`);
        await pool.query('CREATE TRIGGER fail_journal_delete BEFORE DELETE ON journal FOR EACH ROW EXECUTE FUNCTION fail_journal_delete()');
        await db.note('admin', 'не должна сохраниться');
        const kept = await pool.query("SELECT id FROM journal WHERE message = 'не должна сохраниться'");
        assert.equal(kept.rowCount, 0);
        const still = await pool.query('SELECT COUNT(*)::int AS n FROM journal');
        assert.equal(still.rows[0].n, db.JOURNAL_MAX);
        await pool.query('DROP TRIGGER fail_journal_delete ON journal');

        const secret = 'super-secret-password';
        assert.equal(JSON.stringify(await db.listJournal(50)).includes(secret), false);
        console.log('journal-login live ok');
    } finally {
        if (opened) await pool.query('DROP TABLE IF EXISTS journal');
        await pool.end();
    }
})().catch(error => {
    console.error(error && error.message ? error.message : 'journal live failed');
    process.exit(1);
});
