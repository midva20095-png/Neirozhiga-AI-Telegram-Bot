const assert = require('node:assert/strict');
const layer = require('./provider-ops');

const url = process.env.GEN_CHARGE_DATABASE_URL || '';
if (!layer.localChargeUrl(url)) {
    console.error('Нужен локальный GEN_CHARGE_DATABASE_URL на базу gen_charge_test. Боевой адрес не принимается.');
    process.exit(1);
}
process.env.DATABASE_URL = url;

const db = require('./db');
const book = layer.ops(db.pool);

function uuid(n) {
    return '22200000-0000-4000-8000-' + String(n).padStart(12, '0');
}

async function check(name, fn) {
    try {
        await fn();
        console.log('ok', name);
    } catch (error) {
        console.error('fail', name, error && error.stack || error);
        throw error;
    }
}

async function main() {
    const probe = await db.pool.connect();
    let addr = '';
    let name = '';
    try {
        const seen = await probe.query('SELECT inet_server_addr()::text AS addr, current_database() AS name');
        addr = String(seen.rows[0] && seen.rows[0].addr || '').split('/')[0];
        name = String(seen.rows[0] && seen.rows[0].name || '');
    } finally {
        probe.release();
    }
    if (addr !== '127.0.0.1' && addr !== '::1') {
        console.error('Отказ: сервер базы не локальный', addr || 'пусто');
        await db.pool.end();
        process.exit(1);
    }
    if (name !== 'gen_charge_test') {
        console.error('Отказ: база не gen_charge_test', name || 'пусто');
        await db.pool.end();
        process.exit(1);
    }
    console.log('ok адрес базы локальный', addr, name);
    await db.initDB();
    await book.apply();
    await db.pool.query('DELETE FROM provider_result');
    await db.pool.query('DELETE FROM provider_attempt');
    await db.pool.query('DELETE FROM provider_generation');
    await db.pool.query('DELETE FROM gen_charge WHERE id = $1', [uuid(1)]);

    const chargeId = uuid(1);
    await db.pool.query(
        `INSERT INTO gen_charge (id, user_id, amount, reason, status)
         VALUES ($1, 910221, 1, 'provider-ops-test', 'open')`,
        [chargeId]
    );

    await check('платная генерация хранит charge_id и читается повторно', async () => {
        const id = uuid(2);
        const opened = await book.openGeneration({
            id, chargeId, paid: true, ownerId: '-230706467', platform: 'vk', communityId: '214554778', modelKey: 'suno'
        });
        assert.equal(opened.paid, true);
        assert.equal(opened.charge_id, chargeId);
        const again = await book.openGeneration({
            id, chargeId, paid: true, ownerId: '-230706467', platform: 'vk', communityId: '214554778', modelKey: 'suno'
        });
        assert.equal(again.id, id);
        const read = await book.readGeneration(id);
        assert.equal(read.model_key, 'suno');
        await assert.rejects(
            () => book.openGeneration({ id, chargeId, paid: true, ownerId: '5', platform: 'tg', communityId: '', modelKey: 'suno' }),
            (error) => error.code === 'generation_mismatch'
        );
    });

    await check('бесплатная генерация не требует charge_id', async () => {
        const row = await book.openGeneration({
            id: uuid(3), paid: false, ownerId: '5', platform: 'tg', communityId: '', modelKey: 'flash'
        });
        assert.equal(row.charge_id, null);
        assert.equal(row.paid, false);
        await assert.rejects(
            () => book.openGeneration({ id: uuid(4), paid: true, ownerId: '5', platform: 'tg', communityId: '', modelKey: 'flash' }),
            (error) => /provider_generation_paid_charge|null value/.test(error.message)
        );
    });

    await check('намерение до POST не считается принятием, потерянный номер остаётся неизвестным', async () => {
        const generationId = uuid(5);
        const attemptId = uuid(6);
        await book.openGeneration({
            id: generationId, paid: false, ownerId: '-1', platform: 'vk', communityId: '230706467', modelKey: 'suno'
        });
        const opened = await book.openAttempt({ id: attemptId, generationId, provider: 'bratukha', accountKey: 'primary' });
        assert.equal(opened.prep_state, 'preparing');
        assert.equal(opened.provider_status, 'none');
        assert.equal(opened.external_id, null);
        await assert.rejects(() => book.markAccepted(attemptId, { externalId: 'op-1' }), (error) => error.code === 'attempt_transition');
        const ready = await book.markReady(attemptId);
        assert.equal(ready.prep_state, 'ready');
        assert.equal(ready.provider_status, 'none');
        const unknown = await book.markUnknown(attemptId);
        assert.equal(unknown.provider_status, 'unknown');
        assert.equal(unknown.external_id, null);
        const reread = await book.readAttempt(attemptId);
        assert.equal(reread.provider_status, 'unknown');
        const accepted = await book.markAccepted(attemptId, { externalId: 'op-1', costAmount: '1.5000', costCurrency: 'USD' });
        assert.equal(accepted.provider_status, 'accepted');
        assert.equal(accepted.external_id, 'op-1');
        assert.equal(accepted.cost_currency, 'USD');
        await assert.rejects(() => book.markAccepted(attemptId, { externalId: 'op-2' }), (error) => error.code === 'attempt_transition');
    });

    await check('внешний номер уникален в паре поставщик и ключ счёта', async () => {
        const generationId = uuid(7);
        await book.openGeneration({
            id: generationId, paid: false, ownerId: '8', platform: 'tg', communityId: '', modelKey: 'suno'
        });
        const first = uuid(8);
        const second = uuid(9);
        const other = uuid(10);
        await book.openAttempt({ id: first, generationId, provider: 'bratukha', accountKey: 'primary' });
        await book.markReady(first);
        await book.markAccepted(first, { externalId: 'same-op' });
        await book.openAttempt({ id: second, generationId, provider: 'bratukha', accountKey: 'primary' });
        await book.markReady(second);
        await assert.rejects(() => book.markAccepted(second, { externalId: 'same-op' }), (error) => /provider_attempt_external_uidx/.test(error.message));
        await book.openAttempt({ id: other, generationId, provider: 'bratukha', accountKey: 'spare' });
        await book.markReady(other);
        const spare = await book.markAccepted(other, { externalId: 'same-op' });
        assert.equal(spare.account_key, 'spare');
    });

    await check('индекс композиции устойчив и файл сохраняется один раз', async () => {
        const generationId = uuid(11);
        const attemptId = uuid(12);
        await book.openGeneration({
            id: generationId, chargeId, paid: true, ownerId: '-230706467', platform: 'vk', communityId: '214554778', modelKey: 'suno'
        });
        await book.openAttempt({ id: attemptId, generationId, provider: 'bratukha', accountKey: 'primary' });
        await book.markReady(attemptId);
        await book.markAccepted(attemptId, { externalId: 'tracks-1' });
        const one = await book.addResult({ id: uuid(13), attemptId, compositionIndex: 0 });
        const two = await book.addResult({ id: uuid(14), attemptId, compositionIndex: 1 });
        const again = await book.addResult({ id: uuid(15), attemptId, compositionIndex: 0 });
        assert.equal(one.created, true);
        assert.equal(two.row.composition_index, 1);
        assert.equal(again.created, false);
        assert.equal(again.row.id, one.row.id);
        const saved = await book.saveResultOnce(one.row.id, 474173);
        assert.equal(saved.saved, true);
        const twice = await book.saveResultOnce(one.row.id, 999);
        assert.equal(twice.saved, false);
        const kept = await db.pool.query('SELECT work_id FROM provider_result WHERE id = $1', [one.row.id]);
        assert.equal(Number(kept.rows[0].work_id), 474173);
        const done = await book.markCompleted(attemptId);
        assert.equal(done.provider_status, 'completed');
        await assert.rejects(() => book.markFailed(attemptId), (error) => error.code === 'attempt_transition');
    });

    await check('сбой до POST можно закрыть как отказ, не как принятие', async () => {
        const generationId = uuid(16);
        const attemptId = uuid(17);
        await book.openGeneration({
            id: generationId, paid: false, ownerId: '9', platform: 'tg', communityId: '', modelKey: 'flash'
        });
        await book.openAttempt({ id: attemptId, generationId, provider: 'kie', accountKey: 'primary' });
        const failed = await book.markFailed(attemptId);
        assert.equal(failed.provider_status, 'failed');
        assert.equal(failed.external_id, null);
        await assert.rejects(() => book.markAccepted(attemptId, { externalId: 'late' }), (error) => error.code === 'attempt_transition');
    });

    await check('аренда восстановления сменяется поколением', async () => {
        await db.pool.query("UPDATE provider_recovery_lease SET owner = '', generation = 0, expires_at = NULL WHERE id = 1");
        const at = Date.parse('2026-12-08T00:00:00Z');
        const [left, right] = await Promise.all([
            book.captureLease('proc-a', at, 60000),
            book.captureLease('proc-b', at, 60000)
        ]);
        const winners = [left, right].filter(Boolean);
        assert.equal(winners.length, 1);
        const owner = winners[0].owner;
        const generation = Number(winners[0].generation);
        assert.equal(await book.renewLease('proc-old', generation - 1, at + 1000, 60000), null);
        const renewed = await book.renewLease(owner, generation, at + 1000, 60000);
        assert.equal(Number(renewed.generation), generation);
        assert.equal(await book.captureLease(owner === 'proc-a' ? 'proc-b' : 'proc-a', at + 2000, 60000), null);
        const taken = await book.captureLease(owner === 'proc-a' ? 'proc-b' : 'proc-a', at + 120000, 60000);
        assert.ok(taken);
        assert.equal(Number(taken.generation) > generation, true);
        assert.equal(await book.renewLease(owner, generation, at + 121000, 60000), null);
        assert.equal(await book.releaseLease(taken.owner, Number(taken.generation)), true);
    });

    await db.pool.query('DELETE FROM provider_result');
    await db.pool.query('DELETE FROM provider_attempt');
    await db.pool.query('DELETE FROM provider_generation');
    await db.pool.query('DELETE FROM gen_charge WHERE id = $1', [chargeId]);
    await db.pool.end();
}

main().catch(async (error) => {
    console.error(error && error.stack ? error.stack : error);
    try { await db.pool.end(); } catch (e) {}
    process.exit(1);
});
