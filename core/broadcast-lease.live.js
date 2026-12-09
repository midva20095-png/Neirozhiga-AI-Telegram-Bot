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
const jobs = require('./broadcast-jobs');

async function main() {
    const pool = db.pool;
    await assertConnectedTestDatabase(pool);
    try {
    await pool.query('DROP TABLE IF EXISTS settings');
    await pool.query(`
        CREATE TABLE settings (
            key TEXT PRIMARY KEY,
            value JSONB NOT NULL,
            updated_at TIMESTAMP DEFAULT NOW()
        )
    `);
    const lease = jobs.pgLease(pool);
    const now = 10_000;
    const first = await Promise.all([lease.capture('proc-a', now), lease.capture('proc-b', now)]);
    assert.equal(first.filter(Boolean).length, 1);
    assert.equal(await lease.capture('proc-c', now + 1000), false);
    const winner = first[0] ? 'proc-a' : 'proc-b';
    assert.equal(await lease.renew(winner, now + 1000), true);
    assert.equal(await lease.capture('proc-c', now + jobs.LEASE_MS), false);
    assert.equal(await lease.capture('proc-c', now + 1000 + jobs.LEASE_MS + 1), true);
    await lease.release('proc-c');
    assert.equal(await lease.capture('proc-a', now), true);
    await lease.release('proc-a');
    const row = await pool.query("SELECT value->>'owner' AS owner, (value->>'expiry')::bigint AS expiry FROM settings WHERE key = $1", [jobs.LEASE_KEY]);
    assert.equal(row.rows[0].owner, '');
    assert.equal(Number(row.rows[0].expiry), 0);

    const shared = jobs.pgLease(pool);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const sends = [];
    function book() {
        return jobs.createBroadcast({
            lease: shared,
            readState: async () => null,
            listIds: async () => ['1'],
            writeState: async () => {},
            note: () => {},
            send: async (id) => { sends.push(String(id)); await gate; return true; },
            sleep: async () => {},
            gapMs: 0,
            renewMs: 0
        });
    }
    const left = book();
    const right = book();
    const [one, two] = await Promise.all([
        left.start({ text: 'один', platform: 'tg', who: '1' }),
        right.start({ text: 'два', platform: 'tg', who: '2' })
    ]);
    const codes = [one.status, two.status].sort();
    assert.deepEqual(codes, [200, 409]);
    release();
    const winnerBook = one.status === 200 ? left : right;
    const winnerOut = one.status === 200 ? one : two;
    await winnerBook.wait(winnerOut.body.jobId);
    assert.deepEqual(sends, ['1']);
    const retry = await right.start({ text: 'после', platform: 'tg', who: '2' });
    assert.equal(retry.status, 200);
    release();
    await right.wait(retry.body.jobId);

    } finally {
        await pool.query('DROP TABLE IF EXISTS settings');
        await pool.end();
    }
}

main().catch(async (error) => {
    console.error(error && error.stack ? error.stack : error);
    try { await require('./db').pool.end(); } catch (e) {}
    process.exit(1);
});
