require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const guard = require('./test-db-guard');
const secrets = require('./test-secrets');

test('удалённый адрес и чужое имя базы отвергаются до подключения', () => {
    const railway = 'postgres://user:secret-token@monorail.proxy.rlwy.net:12345/railway';
    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = railway;
    try {
        assert.equal(guard.localTestUrl(''), false);
        assert.equal(guard.localTestUrl(railway), false);
        assert.equal(guard.localTestUrl('postgres://user:secret@db.example.com:5432/gen_charge_test'), false);
        assert.equal(guard.localTestUrl('postgres://user:secret@10.0.0.5:5432/gen_charge_test'), false);
        assert.equal(guard.localTestUrl('postgres://user:secret@127.0.0.1:5432/postgres'), false);
        assert.equal(guard.localTestUrl('postgres://user:secret@127.0.0.1:5432/gen_charge_test_extra'), false);
        assert.equal(guard.localTestUrl('postgres://gencharge:gencharge@127.0.0.1:5432/gen_charge_test'), true);
        assert.equal(guard.localTestUrl('postgres://gencharge:gencharge@localhost:5432/gen_charge_test'), true);
        assert.throws(() => guard.adoptTestUrl(railway), error => {
            assert.equal(error.code, 'UNSAFE_TEST_DB');
            assert.equal(String(error.message).includes('secret-token'), false);
            assert.equal(String(error.message).includes('monorail'), false);
            assert.match(error.message, /локальн/);
            assert.match(error.message, /gen_charge_test/);
            return true;
        });
        assert.equal(process.env.DATABASE_URL, railway);
        assert.equal(guard.probeAllowed({ name: 'gen_charge_test', addr: '127.0.0.1/32' }), true);
        assert.equal(guard.probeAllowed({ name: 'gen_charge_test', addr: '::1' }), true);
        assert.equal(guard.probeAllowed({ name: 'railway', addr: '127.0.0.1' }), false);
        assert.equal(guard.probeAllowed({ name: 'gen_charge_test', addr: '10.1.1.1' }), false);
        assert.equal(guard.probeAllowed({ name: 'gen_charge_test', addr: '' }), false);
    } finally {
        if (saved == null) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = saved;
    }
});

test('обычный прогон не оставляет ключи поставщика и платёжные секреты', () => {
    const token = 'live-provider-secret-value';
    const shop = 'live-shop-secret';
    process.env.BRATUKHA_API_KEY = token;
    process.env.YOOKASSA_SECRET_KEY = shop;
    secrets.stripLiveSecrets();
    assert.equal(process.env.BRATUKHA_API_KEY, '');
    assert.equal(process.env.YOOKASSA_SECRET_KEY, '');
    const text = JSON.stringify(secrets.PROVIDER_AND_PAYMENT);
    assert.equal(text.includes(token), false);
    assert.equal(text.includes(shop), false);
});
