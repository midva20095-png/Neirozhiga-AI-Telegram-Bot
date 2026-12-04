const test = require('node:test');
const assert = require('node:assert/strict');
const works = require('./webapp_server');

function ownerLoader(ownerId) {
    return async function(userId, id) {
        if (String(userId) !== String(ownerId) || String(id) !== '5') return null;
        return { bytes: Buffer.from('file'), mime: 'image/png' };
    };
}

test('повторная отправка работы не уходит второй раз', async () => {
    works.clearWorkSendJobs();
    let calls = 0;
    let release;
    const runner = () => {
        calls += 1;
        return new Promise((resolve) => { release = resolve; });
    };
    const loader = async () => ({ bytes: Buffer.from('file'), mime: 'image/png' });
    const first = works.takeWorkSend('user', 5, loader, runner);
    const second = works.takeWorkSend('user', 5, loader, runner);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    release({ ok: true });
    const done = await Promise.all([first, second]);
    assert.deepEqual(done[0].body, { ok: true });
    assert.deepEqual(done[1].body, { ok: true });
    let now = 10000;
    let laterCalls = 0;
    const clock = () => now;
    await works.takeWorkSend('user', 8, loader, () => {
        laterCalls += 1;
        return { ok: true };
    }, clock);
    now = 10000 + 59000;
    const again = await works.takeWorkSend('user', 8, loader, () => {
        laterCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(again.body.already, true);
    assert.equal(laterCalls, 1);
    now = 10000 + 60001;
    const later = await works.takeWorkSend('user', 8, loader, () => {
        laterCalls += 1;
        return { ok: true };
    }, clock);
    assert.equal(later.body.ok, true);
    assert.equal(later.body.already, undefined);
    assert.equal(laterCalls, 2);
    works.clearWorkSendJobs();
});

test('чужая работа не отправляется', async () => {
    works.clearWorkSendJobs();
    let calls = 0;
    const hidden = await works.takeWorkSend('stranger', 5, ownerLoader('owner'), () => {
        calls += 1;
        return { ok: true };
    });
    assert.equal(hidden.status, 404);
    assert.equal(hidden.body.error, 'Файл не найден');
    assert.equal(calls, 0);
    const own = await works.takeWorkSend('owner', 5, ownerLoader('owner'), () => {
        calls += 1;
        return { ok: true };
    });
    assert.equal(own.status, 200);
    assert.equal(own.body.ok, true);
    assert.equal(calls, 1);
    works.clearWorkSendJobs();
});
