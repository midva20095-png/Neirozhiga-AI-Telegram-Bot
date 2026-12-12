const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SQL_PATH = path.join(__dirname, 'broadcast-durable.sql');
const CONFIRM_MS = 15 * 60 * 1000;
const KEEP_RUN_MS = 90 * 24 * 60 * 60 * 1000;
const KEEP_REQUEST_MS = 180 * 24 * 60 * 60 * 1000;
const JOURNAL_MAX = 200;

function localChargeUrl(value) {
    try {
        const parsed = new URL(String(value || ''));
        const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
        return (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:')
            && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
            && name === 'gen_charge_test';
    } catch (error) {
        return false;
    }
}

function confirmHash(value) {
    return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function fail(opCode) {
    const error = new Error(opCode);
    error.opCode = opCode;
    return error;
}

function durable(pool) {
    async function apply() {
        await pool.query(fs.readFileSync(SQL_PATH, 'utf8'));
    }

    async function withTx(fn) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await fn(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch (e) {}
            if (error && error.opCode) return { ok: false, code: error.opCode };
            if (error && error.code === '23505' && String(error.constraint || '') === 'broadcast_run_one_active') {
                return { ok: false, code: 'busy' };
            }
            throw error;
        } finally {
            client.release();
        }
    }

    async function journalRoom(client) {
        const count = await client.query('SELECT COUNT(*)::int AS n FROM broadcast_journal');
        if (Number(count.rows[0].n) >= JOURNAL_MAX) throw fail('journal_full');
    }

    async function writeJournal(client, runId, kind, body) {
        await journalRoom(client);
        await client.query(
            `INSERT INTO broadcast_journal (id, run_id, kind, body)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (run_id, kind) DO NOTHING`,
            [crypto.randomUUID(), runId, kind, JSON.stringify(body)]
        );
    }

    async function insertRecipients(client, runId, recipients, confirmedUntil) {
        const limit = Number(confirmedUntil) || 0;
        for (let position = 0; position < recipients.length; position += 1) {
            const item = recipients[position];
            await client.query(
                `INSERT INTO broadcast_recipient (run_id, position, user_id, platform, community_id, random_id, state)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [
                    runId,
                    position,
                    String(item.userId),
                    item.platform,
                    String(item.communityId || ''),
                    String(crypto.randomInt(1, 2147483647)),
                    position < limit ? 'confirmed' : 'not_started'
                ]
            );
        }
    }

    async function claimRequest(client, fields, purpose) {
        const hash = confirmHash(fields.confirmation);
        const found = await client.query('SELECT * FROM broadcast_request WHERE request_id = $1 FOR UPDATE', [fields.requestId]);
        const row = found.rows[0];
        if (row) {
            if (row.confirm_hash !== hash) throw fail('confirm_mismatch');
            if (row.purpose !== purpose) throw fail('confirm_purpose');
            if (row.used_at) return { replay: true, runId: row.run_id };
            if (new Date(row.expires_at).getTime() <= fields.now) throw fail('expired');
            return { replay: false, hash };
        }
        if (fields.now == null) throw fail('expired');
        await client.query(
            `INSERT INTO broadcast_request (request_id, confirm_hash, purpose, created_at, expires_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [fields.requestId, hash, purpose, new Date(fields.now).toISOString(), new Date(fields.now + CONFIRM_MS).toISOString()]
        );
        return { replay: false, hash };
    }

    async function begin(fields) {
        return withTx(async (client) => {
            const claim = await claimRequest(client, fields, 'start');
            if (claim.replay) return { ok: true, replay: true, runId: claim.runId };
            const active = await client.query("SELECT id FROM broadcast_run WHERE status IN ('running', 'stopped')");
            if (active.rows[0]) throw fail('busy');
            await journalRoom(client);
            const expiry = new Date(fields.now + fields.ttlMs).toISOString();
            await client.query(
                `INSERT INTO broadcast_run (id, status, request_id, confirm_hash, owner, generation, lease_expires_at, legacy_offset)
                 VALUES ($1, 'running', $2, $3, $4, 1, $5, $6)`,
                [fields.id, fields.requestId, claim.hash, String(fields.owner), expiry, fields.legacyOffset == null ? null : fields.legacyOffset]
            );
            await insertRecipients(client, fields.id, fields.recipients || [], fields.legacyOffset || 0);
            await client.query(
                `INSERT INTO broadcast_journal (id, run_id, kind, body)
                 VALUES ($1, $2, 'start', $3::jsonb)
                 ON CONFLICT (run_id, kind) DO NOTHING`,
                [crypto.randomUUID(), fields.id, JSON.stringify({ total: (fields.recipients || []).length })]
            );
            await client.query(
                'UPDATE broadcast_request SET used_at = $2, run_id = $3 WHERE request_id = $1',
                [fields.requestId, new Date(fields.now).toISOString(), fields.id]
            );
            return { ok: true, replay: false, runId: fields.id, generation: 1 };
        });
    }

    async function leaseMatch(client, runId, owner, generation, at, statuses) {
        const res = await client.query(
            `SELECT * FROM broadcast_run
             WHERE id = $1 AND owner = $2 AND generation = $3
               AND lease_expires_at > $4 AND status = ANY($5::text[])
             FOR UPDATE`,
            [runId, String(owner), generation, new Date(at).toISOString(), statuses]
        );
        if (!res.rows[0]) throw fail('lease');
        return res.rows[0];
    }

    async function capture(fields) {
        return withTx(async (client) => {
            const res = await client.query(
                `UPDATE broadcast_run
                 SET owner = $2, generation = generation + 1, lease_expires_at = $3
                 WHERE id = $1 AND status IN ('running', 'stopped')
                   AND (owner = '' OR owner = $2 OR lease_expires_at IS NULL OR lease_expires_at <= $4)
                 RETURNING generation, owner, status`,
                [fields.runId, String(fields.owner), new Date(fields.now + fields.ttlMs).toISOString(), new Date(fields.now).toISOString()]
            );
            if (!res.rows[0]) throw fail('lease');
            return { ok: true, generation: Number(res.rows[0].generation), owner: res.rows[0].owner, status: res.rows[0].status };
        });
    }

    async function renew(fields) {
        return withTx(async (client) => {
            await leaseMatch(client, fields.runId, fields.owner, fields.generation, fields.now, ['running', 'stopped']);
            await client.query(
                'UPDATE broadcast_run SET lease_expires_at = $2 WHERE id = $1',
                [fields.runId, new Date(fields.now + fields.ttlMs).toISOString()]
            );
            return { ok: true, generation: fields.generation };
        });
    }

    async function pause(fields) {
        return withTx(async (client) => {
            await leaseMatch(client, fields.runId, fields.owner, fields.generation, fields.now, ['running']);
            await client.query("UPDATE broadcast_run SET status = 'stopped' WHERE id = $1", [fields.runId]);
            return { ok: true };
        });
    }

    async function resume(fields) {
        return withTx(async (client) => {
            const claim = await claimRequest(client, fields, 'continue');
            if (claim.replay) return { ok: true, replay: true, runId: claim.runId };
            await leaseMatch(client, fields.runId, fields.owner, fields.generation, fields.now, ['stopped']);
            await client.query("UPDATE broadcast_run SET status = 'running' WHERE id = $1", [fields.runId]);
            await client.query(
                'UPDATE broadcast_request SET used_at = $2, run_id = $3 WHERE request_id = $1',
                [fields.requestId, new Date(fields.now).toISOString(), fields.runId]
            );
            return { ok: true, replay: false };
        });
    }

    async function markDelivery(fields) {
        return withTx(async (client) => {
            await leaseMatch(client, fields.runId, fields.owner, fields.generation, fields.now, ['running']);
            const current = await client.query(
                'SELECT state FROM broadcast_recipient WHERE run_id = $1 AND position = $2 FOR UPDATE',
                [fields.runId, fields.position]
            );
            const state = current.rows[0] && current.rows[0].state;
            const next = fields.state;
            const allowed = (state === 'not_started' && (next === 'uncertain' || next === 'confirmed' || next === 'refused'))
                || (state === 'uncertain' && next === 'confirmed')
                || (state === 'uncertain' && next === 'refused');
            if (!allowed) throw fail('delivery');
            await client.query(
                'UPDATE broadcast_recipient SET state = $3 WHERE run_id = $1 AND position = $2',
                [fields.runId, fields.position, next]
            );
            return { ok: true };
        });
    }

    async function finish(fields) {
        return withTx(async (client) => {
            await leaseMatch(client, fields.runId, fields.owner, fields.generation, fields.now, ['running', 'stopped']);
            const open = await client.query(
                "SELECT COUNT(*)::int AS n FROM broadcast_recipient WHERE run_id = $1 AND state IN ('not_started', 'uncertain')",
                [fields.runId]
            );
            if (Number(open.rows[0].n) > 0) throw fail('unfinished');
            await closeRun(client, fields, 'done');
            return { ok: true };
        });
    }

    async function abandon(fields) {
        return withTx(async (client) => {
            await leaseMatch(client, fields.runId, fields.owner, fields.generation, fields.now, ['running', 'stopped']);
            await closeRun(client, fields, 'abandoned');
            return { ok: true };
        });
    }

    async function closeRun(client, fields, status) {
        const counts = await client.query(
            `SELECT state, COUNT(*)::int AS n FROM broadcast_recipient WHERE run_id = $1 GROUP BY state`,
            [fields.runId]
        );
        const body = { status };
        counts.rows.forEach((row) => { body[row.state] = row.n; });
        await writeJournal(client, fields.runId, 'final', body);
        await client.query(
            "UPDATE broadcast_run SET status = $2, finished_at = $3, owner = '', lease_expires_at = NULL WHERE id = $1",
            [fields.runId, status, new Date(fields.now).toISOString()]
        );
    }

    async function nextNotStarted(runId) {
        const res = await pool.query(
            `SELECT position, user_id, platform, community_id, random_id, state
             FROM broadcast_recipient
             WHERE run_id = $1 AND state = 'not_started'
             ORDER BY position
             LIMIT 1`,
            [runId]
        );
        return res.rows[0] || null;
    }

    async function journalCount(runId) {
        const params = [];
        let where = '';
        if (runId) {
            params.push(runId);
            where = 'WHERE run_id = $1';
        }
        const res = await pool.query(`SELECT COUNT(*)::int AS n FROM broadcast_journal ${where}`, params);
        return Number(res.rows[0].n);
    }

    async function readRun(id) {
        const res = await pool.query('SELECT * FROM broadcast_run WHERE id = $1', [id]);
        return res.rows[0] || null;
    }

    async function adoptLegacy(fields) {
        return withTx(async (client) => {
            const saved = await client.query("SELECT value FROM settings WHERE key = 'broadcast_state'");
            const legacy = saved.rows[0] && saved.rows[0].value;
            if (!legacy || (legacy.status !== 'running' && legacy.status !== 'stopped')) throw fail('legacy');
            const offset = Math.max(0, Number(legacy.offset) || 0);
            if (offset !== fields.offset) throw fail('legacy_offset');
            const active = await client.query("SELECT id FROM broadcast_run WHERE status IN ('running', 'stopped')");
            if (active.rows[0]) throw fail('busy');
            const started = await beginOn(client, Object.assign({}, fields, { legacyOffset: offset, status: 'stopped' }));
            return started;
        });
    }

    async function beginOn(client, fields) {
        const claim = await claimRequest(client, fields, 'start');
        if (claim.replay) return { ok: true, replay: true, runId: claim.runId };
        await journalRoom(client);
        const status = fields.status || 'running';
        await client.query(
            `INSERT INTO broadcast_run (id, status, request_id, confirm_hash, owner, generation, lease_expires_at, legacy_offset)
             VALUES ($1, $2, $3, $4, $5, 1, $6, $7)`,
            [fields.id, status, fields.requestId, claim.hash, String(fields.owner), new Date(fields.now + fields.ttlMs).toISOString(), fields.legacyOffset == null ? null : fields.legacyOffset]
        );
        await insertRecipients(client, fields.id, fields.recipients || [], fields.legacyOffset || 0);
        await client.query(
            `INSERT INTO broadcast_journal (id, run_id, kind, body)
             VALUES ($1, $2, 'start', $3::jsonb)
             ON CONFLICT (run_id, kind) DO NOTHING`,
            [crypto.randomUUID(), fields.id, JSON.stringify({ total: (fields.recipients || []).length, legacyOffset: fields.legacyOffset || 0 })]
        );
        await client.query(
            'UPDATE broadcast_request SET used_at = $2, run_id = $3 WHERE request_id = $1',
            [fields.requestId, new Date(fields.now).toISOString(), fields.id]
        );
        return { ok: true, replay: false, runId: fields.id, generation: 1 };
    }

    async function cleanup(now) {
        const requests = await pool.query(
            'DELETE FROM broadcast_request WHERE created_at < $1 RETURNING request_id',
            [new Date(now - KEEP_REQUEST_MS).toISOString()]
        );
        const runs = await pool.query(
            "DELETE FROM broadcast_run WHERE status IN ('done', 'abandoned') AND finished_at < $1 RETURNING id",
            [new Date(now - KEEP_RUN_MS).toISOString()]
        );
        return { requests: requests.rowCount, runs: runs.rowCount };
    }

    return {
        apply, begin, capture, renew, pause, resume, markDelivery, finish, abandon,
        nextNotStarted, journalCount, readRun, adoptLegacy, cleanup
    };
}

module.exports = {
    localChargeUrl, confirmHash, durable, SQL_PATH,
    CONFIRM_MS, KEEP_RUN_MS, KEEP_REQUEST_MS, JOURNAL_MAX
};
