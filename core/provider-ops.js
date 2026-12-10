const fs = require('fs');
const path = require('path');

const SQL_PATH = path.join(__dirname, 'provider-ops.sql');

function localChargeUrl(value) {
    try {
        const parsed = new URL(String(value || ''));
        const protocol = parsed.protocol;
        const host = parsed.hostname;
        const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
        return (protocol === 'postgres:' || protocol === 'postgresql:')
            && (host === 'localhost' || host === '127.0.0.1')
            && name === 'gen_charge_test';
    } catch (error) {
        return false;
    }
}

function sameGeneration(row, fields) {
    return row
        && String(row.charge_id || '') === String(fields.chargeId || '')
        && row.paid === !!fields.paid
        && String(row.owner_id) === String(fields.ownerId)
        && String(row.platform) === String(fields.platform)
        && String(row.community_id) === String(fields.communityId || '')
        && String(row.model_key) === String(fields.modelKey);
}

function ops(pool) {
    async function apply() {
        const sql = fs.readFileSync(SQL_PATH, 'utf8');
        await pool.query(sql);
    }

    async function readGeneration(id) {
        const res = await pool.query('SELECT * FROM provider_generation WHERE id = $1', [id]);
        return res.rows[0] || null;
    }

    async function openGeneration(fields) {
        await pool.query(
            `INSERT INTO provider_generation (id, charge_id, paid, owner_id, platform, community_id, model_key)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (id) DO NOTHING`,
            [fields.id, fields.chargeId || null, !!fields.paid, String(fields.ownerId), fields.platform, String(fields.communityId || ''), String(fields.modelKey)]
        );
        const row = await readGeneration(fields.id);
        if (!sameGeneration(row, fields)) {
            const error = new Error('generation mismatch');
            error.code = 'generation_mismatch';
            throw error;
        }
        return row;
    }

    async function readAttempt(id) {
        const res = await pool.query('SELECT * FROM provider_attempt WHERE id = $1', [id]);
        return res.rows[0] || null;
    }

    async function openAttempt(fields) {
        await pool.query(
            `INSERT INTO provider_attempt (id, generation_id, provider, account_key, prep_state, provider_status)
             VALUES ($1, $2, $3, $4, 'preparing', 'none')
             ON CONFLICT (id) DO NOTHING`,
            [fields.id, fields.generationId, String(fields.provider), String(fields.accountKey)]
        );
        const row = await readAttempt(fields.id);
        if (!row || String(row.generation_id) !== String(fields.generationId) || row.provider !== String(fields.provider) || row.account_key !== String(fields.accountKey)) {
            const error = new Error('attempt mismatch');
            error.code = 'attempt_mismatch';
            throw error;
        }
        return row;
    }

    async function changeAttempt(id, sql, params) {
        const res = await pool.query(sql, params);
        if (!res.rows[0]) {
            const error = new Error('attempt transition refused');
            error.code = 'attempt_transition';
            throw error;
        }
        return res.rows[0];
    }

    function markReady(id) {
        return changeAttempt(
            id,
            `UPDATE provider_attempt SET prep_state = 'ready'
             WHERE id = $1 AND prep_state = 'preparing' AND provider_status = 'none'
             RETURNING *`,
            [id]
        );
    }

    function markAbandoned(id) {
        return changeAttempt(
            id,
            `UPDATE provider_attempt SET prep_state = 'abandoned'
             WHERE id = $1 AND provider_status = 'none' AND prep_state IN ('preparing', 'ready')
             RETURNING *`,
            [id]
        );
    }

    function markUnknown(id) {
        return changeAttempt(
            id,
            `UPDATE provider_attempt SET provider_status = 'unknown'
             WHERE id = $1 AND prep_state = 'ready' AND provider_status = 'none' AND external_id IS NULL
             RETURNING *`,
            [id]
        );
    }

    function markAccepted(id, external) {
        const cost = external.costAmount == null ? null : external.costAmount;
        const currency = external.costCurrency || null;
        return changeAttempt(
            id,
            `UPDATE provider_attempt
             SET provider_status = 'accepted', external_id = $2, cost_amount = $3, cost_currency = $4
             WHERE id = $1 AND prep_state = 'ready' AND provider_status IN ('none', 'unknown') AND external_id IS NULL
             RETURNING *`,
            [id, String(external.externalId), cost, currency]
        );
    }

    function markFailed(id) {
        return changeAttempt(
            id,
            `UPDATE provider_attempt SET provider_status = 'failed'
             WHERE id = $1 AND provider_status IN ('none', 'unknown', 'accepted')
             RETURNING *`,
            [id]
        );
    }

    function markCompleted(id) {
        return changeAttempt(
            id,
            `UPDATE provider_attempt SET provider_status = 'completed'
             WHERE id = $1 AND provider_status = 'accepted' AND external_id IS NOT NULL
             RETURNING *`,
            [id]
        );
    }

    async function addResult(fields) {
        const inserted = await pool.query(
            `INSERT INTO provider_result (id, attempt_id, composition_index)
             VALUES ($1, $2, $3)
             ON CONFLICT (attempt_id, composition_index) DO NOTHING
             RETURNING *`,
            [fields.id, fields.attemptId, fields.compositionIndex]
        );
        if (inserted.rows[0]) return { row: inserted.rows[0], created: true };
        const existing = await pool.query(
            'SELECT * FROM provider_result WHERE attempt_id = $1 AND composition_index = $2',
            [fields.attemptId, fields.compositionIndex]
        );
        return { row: existing.rows[0] || null, created: false };
    }

    async function saveResultOnce(id, workId) {
        const res = await pool.query(
            `UPDATE provider_result SET work_id = $2
             WHERE id = $1 AND work_id IS NULL
             RETURNING *`,
            [id, workId]
        );
        return { row: res.rows[0] || null, saved: !!res.rows[0] };
    }

    async function captureLease(owner, at, ttlMs) {
        const expiry = new Date(at + ttlMs);
        const res = await pool.query(
            `UPDATE provider_recovery_lease
             SET owner = $1, generation = generation + 1, expires_at = $2
             WHERE id = 1
               AND (owner = '' OR owner = $1 OR expires_at IS NULL OR expires_at <= $3)
             RETURNING owner, generation, expires_at`,
            [String(owner), expiry.toISOString(), new Date(at).toISOString()]
        );
        return res.rows[0] || null;
    }

    async function renewLease(owner, generation, at, ttlMs) {
        const expiry = new Date(at + ttlMs);
        const res = await pool.query(
            `UPDATE provider_recovery_lease
             SET expires_at = $4
             WHERE id = 1 AND owner = $1 AND generation = $2 AND expires_at > $3
             RETURNING owner, generation, expires_at`,
            [String(owner), generation, new Date(at).toISOString(), expiry.toISOString()]
        );
        return res.rows[0] || null;
    }

    async function releaseLease(owner, generation) {
        const res = await pool.query(
            `UPDATE provider_recovery_lease
             SET owner = '', expires_at = NULL
             WHERE id = 1 AND owner = $1 AND generation = $2
             RETURNING generation`,
            [String(owner), generation]
        );
        return res.rowCount > 0;
    }

    return {
        apply,
        readGeneration,
        openGeneration,
        readAttempt,
        openAttempt,
        markReady,
        markAbandoned,
        markUnknown,
        markAccepted,
        markFailed,
        markCompleted,
        addResult,
        saveResultOnce,
        captureLease,
        renewLease,
        releaseLease
    };
}

module.exports = { localChargeUrl, ops, SQL_PATH };
