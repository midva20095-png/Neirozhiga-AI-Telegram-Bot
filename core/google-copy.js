'use strict';

const axios = require('axios');

function enabled() {
    return process.env.GOOGLE_COPY === '1'
        && /^https:\/\//i.test(String(process.env.GOOGLE_SCRIPT_URL || ''))
        && String(process.env.GOOGLE_SHEET_ID || '').trim().length > 0;
}

function status() {
    return {
        enabled: enabled(),
        urlSet: /^https:\/\//i.test(String(process.env.GOOGLE_SCRIPT_URL || '')),
        sheetSet: String(process.env.GOOGLE_SHEET_ID || '').trim().length > 0,
        note: enabled()
            ? 'Дополнительная копия Google включена. PostgreSQL остаётся рабочей базой.'
            : 'Google не требуется. Бот работает с PostgreSQL.'
    };
}

async function pushRows(tab, rows) {
    if (!enabled()) return { ok: true, skipped: true };
    const body = {
        sheetId: String(process.env.GOOGLE_SHEET_ID).trim(),
        tab: String(tab || '').slice(0, 40),
        rows: (Array.isArray(rows) ? rows : []).slice(0, 50)
    };
    const response = await axios.post(process.env.GOOGLE_SCRIPT_URL, body, {
        timeout: 8000,
        maxRedirects: 0,
        validateStatus: () => true
    });
    if (response.status !== 200) {
        const error = new Error('google');
        error.status = response.status;
        throw error;
    }
    return { ok: true, sent: body.rows.length };
}

async function syncSafe(db) {
    if (!enabled()) return { ok: true, skipped: true };
    try {
        const payments = await db.pool.query(
            'SELECT payment_id, user_id, credits, created_at FROM yookassa_payment ORDER BY created_at DESC LIMIT 50'
        );
        const rows = payments.rows.map(row => ({
            id: String(row.payment_id || ''),
            user: String(row.user_id || ''),
            credits: Number(row.credits) || 0,
            at: row.created_at
        }));
        await pushRows('Платежи', rows);
        return { ok: true, sent: rows.length };
    } catch (error) {
        return { ok: false, error: 'копия не ушла' };
    }
}

module.exports = { enabled, status, pushRows, syncSafe };
