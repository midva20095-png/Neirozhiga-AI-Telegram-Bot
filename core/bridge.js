const ledger = require('./neon-ledger');
// Перенос кредитов между Telegram и ВК. Списывает только у того, кто запросил перенос.

function vkAccount(raw) {
    const text = String(raw || '').trim();
    const fromLink = text.match(/vk\.(?:com|ru)\/id(\d+)/i);
    const digits = fromLink ? fromLink[1] : text.replace(/^id/i, '').replace(/\D/g, '');
    if (!/^\d{1,12}$/.test(digits)) return null;
    const n = Number(digits);
    if (!Number.isInteger(n) || n <= 0) return null;
    return -n;
}

function amountOf(raw) {
    const n = Math.round(Number(String(raw || '').replace(/\s/g, '')));
    if (!Number.isInteger(n) || n <= 0 || n > 1000000) return null;
    return n;
}

function accountIds(fromId, toId) {
    const ids = [...new Set([String(fromId), String(toId)])];
    ids.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
    return ids;
}

async function moveCredits(db, { fromId, toId, amount, takeReason, giveReason }) {
    const amt = Math.round(Number(amount));
    if (!(amt > 0)) return { ok: false, error: 'Сумма не подошла.' };
    const from = String(fromId);
    const to = String(toId);
    let client;
    try {
        client = await db.pool.connect();
    } catch (err) {
        return { ok: false, error: 'Перенос не завершился. Кредиты остались на месте.' };
    }
    let closed = false;
    try {
        await client.query('BEGIN');
        await client.query('SET LOCAL statement_timeout = 8000');
        const locked = await client.query(
            `SELECT user_id, blocked, balance
             FROM users
             WHERE user_id = ANY($1::bigint[])
             ORDER BY user_id
             FOR UPDATE`,
            [accountIds(from, to)]
        );
        const rows = new Map(locked.rows.map((row) => [String(row.user_id), row]));
        const dest = rows.get(to);
        if (!dest) {
            await client.query('ROLLBACK');
            closed = true;
            return { ok: false, error: 'Такого аккаунта ещё нет. Пусть человек сначала откроет своего бота и нажмёт «Начать».' };
        }
        if (dest.blocked) {
            await client.query('ROLLBACK');
            closed = true;
            return { ok: false, error: 'Этот аккаунт закрыт.' };
        }
        const debited = await client.query(
            `UPDATE users
             SET balance = balance - $1, updated_at = NOW()
             WHERE user_id = $2 AND balance >= $1
             RETURNING balance,balance_sparks`,
            [amt, from]
        );
        if (!debited.rows[0]) {
            await client.query('ROLLBACK');
            closed = true;
            return { ok: false, error: 'Недостаточно кредитов.' };
        }
        const balance = ledger.balance(debited.rows[0]);
        await client.query(
            'INSERT INTO history (user_id, delta, balance, reason, balance_sparks) VALUES ($1,$2,$3,$4,$5)',
            [from, -amt, Math.floor(balance), takeReason || 'Списание', debited.rows[0].balance_sparks || 0]
        );
        const credited = await client.query(
            `UPDATE users
             SET balance = GREATEST(0, balance + $1), updated_at = NOW()
             WHERE user_id = $2
             RETURNING balance,balance_sparks`,
            [amt, to]
        );
        if (!credited.rows[0]) throw new Error('получатель пропал');
        const destBalance = ledger.balance(credited.rows[0]);
        await client.query(
            'INSERT INTO history (user_id, delta, balance, reason, balance_sparks) VALUES ($1,$2,$3,$4,$5)',
            [to, amt, Math.floor(destBalance), giveReason || 'Начисление', credited.rows[0].balance_sparks || 0]
        );
        await client.query('COMMIT');
        closed = true;
        return { ok: true, balance, destBalance };
    } catch (err) {
        if (!closed) {
            try { await client.query('ROLLBACK'); } catch (e) {}
        }
        return { ok: false, error: 'Перенос не завершился. Кредиты остались на месте.' };
    } finally {
        client.release();
    }
}

module.exports = { vkAccount, amountOf, moveCredits };
