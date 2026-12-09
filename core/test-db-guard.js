const TEST_DB_NAME = 'gen_charge_test';
const REFUSAL = 'Нужен локальный GEN_CHARGE_DATABASE_URL на базу gen_charge_test. Боевой адрес не принимается.';
const PROBE_REFUSAL = 'тест подключён не к локальной gen_charge_test';
const FALLBACK_URL_KEYS = [
    'DATABASE_URL',
    'DATABASE_URL_TEST',
    'LOGIN_DATABASE_URL',
    'PROMO_DATABASE_URL',
    'RATING_DATABASE_URL',
    'SHOP_DATABASE_URL',
    'BRIDGE_DATABASE_URL',
    'BROADCAST_DATABASE_URL'
];

function localTestUrl(value) {
    try {
        const parsed = new URL(String(value || ''));
        const protocol = parsed.protocol;
        const host = parsed.hostname;
        const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
        return (protocol === 'postgres:' || protocol === 'postgresql:')
            && (host === 'localhost' || host === '127.0.0.1')
            && name === TEST_DB_NAME;
    } catch (error) {
        return false;
    }
}

function adoptTestUrl(value) {
    if (!localTestUrl(value)) {
        const error = new Error(REFUSAL);
        error.code = 'UNSAFE_TEST_DB';
        throw error;
    }
    const url = String(value);
    process.env.DATABASE_URL = url;
    return url;
}

function probeAllowed(row) {
    const name = String(row && row.name || '');
    const addr = String(row && row.addr || '').split('/')[0];
    return name === TEST_DB_NAME && (addr === '127.0.0.1' || addr === '::1');
}

async function assertConnectedTestDatabase(client) {
    const seen = await client.query('SELECT current_database() AS name, inet_server_addr()::text AS addr');
    if (!probeAllowed(seen.rows[0])) {
        const error = new Error(PROBE_REFUSAL);
        error.code = 'UNSAFE_TEST_DB';
        throw error;
    }
}

function liveSkip() {
    return localTestUrl(process.env.GEN_CHARGE_DATABASE_URL || '')
        ? false
        : 'нет локального GEN_CHARGE_DATABASE_URL на gen_charge_test';
}

function liveChildEnv() {
    const value = process.env.GEN_CHARGE_DATABASE_URL || '';
    if (!localTestUrl(value)) {
        const error = new Error(REFUSAL);
        error.code = 'UNSAFE_TEST_DB';
        throw error;
    }
    const env = { ...process.env };
    for (const key of FALLBACK_URL_KEYS) delete env[key];
    env.GEN_CHARGE_DATABASE_URL = String(value);
    return env;
}

module.exports = {
    TEST_DB_NAME,
    REFUSAL,
    localTestUrl,
    adoptTestUrl,
    probeAllowed,
    assertConnectedTestDatabase,
    liveSkip,
    liveChildEnv
};
