const assert = require('node:assert/strict');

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

const url = process.env.GEN_CHARGE_DATABASE_URL || '';
if (!localChargeUrl(url)) {
    console.error('Нужен локальный GEN_CHARGE_DATABASE_URL на базу gen_charge_test. Боевой адрес не принимается.');
    process.exit(1);
}
process.env.DATABASE_URL = url;

const db = require('./db');

async function check(name, fn) {
    try {
        await fn();
        console.log('ok', name);
    } catch (error) {
        console.error('fail', name, error && error.stack || error);
        throw error;
    }
}

function uuid(n) {
    const tail = String(n).padStart(12, '0');
    return `00000000-0000-4000-8000-${tail}`;
}

async function balanceOf(userId) {
    const res = await db.pool.query('SELECT balance FROM users WHERE user_id = $1', [String(userId)]);
    return res.rows[0] ? Number(res.rows[0].balance) : null;
}

async function statusOf(id) {
    const res = await db.pool.query('SELECT status, amount, reason FROM gen_charge WHERE id = $1', [id]);
    return res.rows[0] || null;
}

async function historyOf(userId) {
    const res = await db.pool.query(
        'SELECT delta, reason FROM history WHERE user_id = $1 ORDER BY id',
        [String(userId)]
    );
    return res.rows.map(row => ({ delta: Number(row.delta), reason: row.reason }));
}

async function setBalance(userId, amount) {
    await db.getUser(String(userId));
    await db.pool.query('UPDATE users SET balance = $2 WHERE user_id = $1', [String(userId), amount]);
}

function fault() {
    const error = new Error('connection terminated');
    error.code = '08006';
    return error;
}

function trap(match, when, times) {
    const connect = db.pool.connect.bind(db.pool);
    let left = Math.max(1, Number(times) || 1);
    const wrap = (client) => {
        const query = client.query.bind(client);
        client.query = function (sql, params, cb) {
            const raw = typeof sql === 'string' ? sql : (sql && sql.text) || '';
            const text = String(raw).replace(/\s+/g, ' ').trim();
            const callback = typeof params === 'function' ? params : (typeof cb === 'function' ? cb : null);
            if (!(left > 0 && match(text))) return query(sql, params, cb);
            if (when === 'after') {
                if (callback) {
                    return query(sql, params, (err) => {
                        if (err) return callback(err);
                        left -= 1;
                        callback(fault());
                    });
                }
                return query(sql, params).then(() => {
                    left -= 1;
                    throw fault();
                });
            }
            left -= 1;
            if (callback) {
                process.nextTick(() => callback(fault()));
                return undefined;
            }
            return Promise.reject(fault());
        };
        return client;
    };
    db.pool.connect = function (cb) {
        if (typeof cb === 'function') {
            return connect((err, client, done) => {
                if (err) return cb(err);
                cb(null, wrap(client), done);
            });
        }
        return Promise.resolve(connect()).then(wrap);
    };
    return () => {
        db.pool.connect = connect;
    };
}

function limitConnects(max) {
    const connect = db.pool.connect.bind(db.pool);
    let active = 0;
    const queue = [];
    const kick = () => {
        if (active >= max || !queue.length) return;
        active += 1;
        queue.shift()();
    };
    const track = (client) => {
        const release = client.release.bind(client);
        let used = false;
        client.release = (err) => {
            if (used) return;
            used = true;
            try { release(err); }
            finally {
                active -= 1;
                kick();
            }
        };
        return client;
    };
    db.pool.connect = function (cb) {
        if (typeof cb === 'function') {
            queue.push(() => {
                connect((err, client, done) => {
                    if (err) {
                        active -= 1;
                        kick();
                        cb(err);
                        return;
                    }
                    cb(null, track(client), done);
                });
            });
            kick();
            return;
        }
        return new Promise((resolve, reject) => {
            queue.push(() => {
                Promise.resolve(connect()).then(
                    (client) => resolve(track(client)),
                    (err) => {
                        active -= 1;
                        kick();
                        reject(err);
                    }
                );
            });
            kick();
        });
    };
    return () => {
        db.pool.connect = connect;
    };
}

function within(promise, ms, label) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('таймаут ' + label)), ms);
        Promise.resolve(promise).then(
            (value) => { clearTimeout(timer); resolve(value); },
            (error) => { clearTimeout(timer); reject(error); }
        );
    });
}

async function assertPoolIdle() {
    await db.pool.query('SELECT 1');
    assert.equal(db.pool.waitingCount, 0);
    assert.equal(db.pool.idleCount, db.pool.totalCount);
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
    await db.pool.query('DELETE FROM gen_charge');
    await db.pool.query('DELETE FROM history WHERE user_id >= 910000 AND user_id < 910100');
    await db.pool.query(`DELETE FROM yookassa_payment WHERE user_id LIKE '910%'`);

    await check('успех: одно списание и succeeded', async () => {
        await setBalance(910001, 100);
        const id = uuid(1);
        const begun = await db.beginGenCharge({ id, userId: '910001', amount: 30, reason: 'Генерация · Модель' });
        assert.equal(begun.created, true);
        assert.equal(begun.balance, 70);
        const marked = await db.markGenSucceeded(id);
        assert.equal(marked.status, 'succeeded');
        assert.equal(await balanceOf(910001), 70);
        assert.deepEqual(await historyOf(910001), [{ delta: -30, reason: 'Генерация · Модель' }]);
    });

    await check('сбой: полный возврат исходной суммы', async () => {
        await setBalance(910002, 100);
        const id = uuid(2);
        await db.beginGenCharge({ id, userId: '910002', amount: 30, reason: 'Генерация · Модель' });
        const due = await db.markGenRefundDue(id);
        assert.equal(due.status, 'refund_due');
        const paid = await db.refundGenCharge(id);
        assert.equal(paid.status, 'refunded');
        assert.equal(paid.balance, 100);
        assert.equal(await balanceOf(910002), 100);
        const hist = await historyOf(910002);
        assert.equal(hist[1].delta, 30);
        assert.equal(hist[1].reason, 'Возврат · генерация не вышла');
    });

    await check('повторный возврат не начисляет второй раз', async () => {
        const id = uuid(2);
        const again = await db.refundGenCharge(id);
        assert.equal(again.already, true);
        assert.equal(await balanceOf(910002), 100);
        const hist = await historyOf(910002);
        assert.equal(hist.filter(row => row.reason === 'Возврат · генерация не вышла').length, 1);
    });

    await check('параллельный возврат двумя соединениями', async () => {
        await setBalance(910003, 100);
        const id = uuid(3);
        await db.beginGenCharge({ id, userId: '910003', amount: 30, reason: 'Генерация · Модель' });
        await db.markGenRefundDue(id);
        const pair = await Promise.all([db.refundGenCharge(id), db.refundGenCharge(id)]);
        const fresh = pair.filter(row => row && row.ok && !row.already);
        assert.equal(fresh.length, 1);
        assert.equal(await balanceOf(910003), 100);
        const hist = await historyOf(910003);
        assert.equal(hist.filter(row => row.delta > 0).length, 1);
    });

    await check('повтор beginGenCharge не списывает повторно', async () => {
        await setBalance(910004, 100);
        const id = uuid(4);
        const first = await db.beginGenCharge({ id, userId: '910004', amount: 25, reason: 'Генерация · Модель' });
        const second = await db.beginGenCharge({ id, userId: '910004', amount: 25, reason: 'Генерация · Модель' });
        const mismatch = await db.beginGenCharge({ id, userId: '910004', amount: 99, reason: 'Генерация · Модель' });
        assert.equal(first.created, true);
        assert.equal(second.created, false);
        assert.equal(second.status, 'open');
        assert.equal(mismatch.code, 'mismatch');
        assert.equal(await balanceOf(910004), 75);
    });

    await check('две операции с одной причиной независимы', async () => {
        await setBalance(910005, 100);
        const a = await db.beginGenCharge({ id: uuid(5), userId: '910005', amount: 10, reason: 'Генерация · Модель' });
        const b = await db.beginGenCharge({ id: uuid(6), userId: '910005', amount: 10, reason: 'Генерация · Модель' });
        assert.equal(a.created, true);
        assert.equal(b.created, true);
        assert.notEqual(uuid(5), uuid(6));
        assert.equal(await balanceOf(910005), 80);
    });

    await check('нехватка кредитов откатывает операцию', async () => {
        await setBalance(910006, 5);
        const id = uuid(7);
        const poor = await db.beginGenCharge({ id, userId: '910006', amount: 30, reason: 'Генерация · Модель' });
        assert.equal(poor.code, 'no_credits');
        assert.equal(await statusOf(id), null);
        assert.equal(await balanceOf(910006), 5);
    });

    await check('ошибка каждого SQL-шага списания и возврата', async () => {
        const steps = [
            ['insert', (text) => text.startsWith('INSERT INTO gen_charge')],
            ['debit', (text) => text.startsWith('UPDATE users') && text.includes('balance -')],
            ['history', (text) => text.startsWith('INSERT INTO history')]
        ];
        for (const [name, match] of steps) {
            await setBalance(910007, 80);
            const before = await balanceOf(910007);
            const id = uuid(70 + steps.findIndex(item => item[0] === name));
            const release = trap(match, 'before');
            const out = await db.beginGenCharge({ id, userId: '910007', amount: 20, reason: 'Генерация · Модель' });
            release();
            assert.equal(await balanceOf(910007), before, name);
            assert.equal(await statusOf(id), null, name);
            assert.notEqual(out.created, true, name);
        }
        await setBalance(910008, 80);
        const id = uuid(8);
        await db.beginGenCharge({ id, userId: '910008', amount: 20, reason: 'Генерация · Модель' });
        await db.markGenRefundDue(id);
        const refundSteps = [
            (text) => text.startsWith('UPDATE users') && text.includes('balance +'),
            (text) => text.startsWith('INSERT INTO history'),
            (text) => text.includes("status = 'refunded'")
        ];
        for (const match of refundSteps) {
            const before = await balanceOf(910008);
            const release = trap(match, 'before');
            const out = await db.refundGenCharge(id);
            release();
            assert.equal(await balanceOf(910008), before);
            assert.equal((await statusOf(id)).status, 'refund_due');
            assert.equal(out.ok, false);
        }
        const paid = await db.refundGenCharge(id);
        assert.equal(paid.status, 'refunded');
        assert.equal(await balanceOf(910008), 80);
    });

    await check('потеря ответа после COMMIT списания', async () => {
        await setBalance(910009, 100);
        const id = uuid(9);
        const release = trap((text) => text === 'COMMIT', 'after');
        const out = await db.beginGenCharge({ id, userId: '910009', amount: 30, reason: 'Генерация · Модель' });
        release();
        assert.equal(out.created, true);
        assert.equal(out.recovered, true);
        assert.equal((await statusOf(id)).status, 'open');
        assert.equal(await balanceOf(910009), 70);
        const again = await db.beginGenCharge({ id, userId: '910009', amount: 30, reason: 'Генерация · Модель' });
        assert.equal(again.created, false);
        assert.equal(await balanceOf(910009), 70);
    });

    await check('потеря ответа после COMMIT возврата', async () => {
        const id = uuid(9);
        await db.markGenRefundDue(id);
        const release = trap((text) => text === 'COMMIT', 'after');
        const out = await db.refundGenCharge(id);
        release();
        assert.equal(out.already || out.status === 'refunded', true);
        assert.equal(await balanceOf(910009), 100);
        const again = await db.refundGenCharge(id);
        assert.equal(again.already, true);
        assert.equal(await balanceOf(910009), 100);
    });

    await check('ошибка записи refund_due оставляет open', async () => {
        await setBalance(910010, 50);
        const id = uuid(10);
        await db.beginGenCharge({ id, userId: '910010', amount: 15, reason: 'Генерация · Модель' });
        const release = trap((text) => text.startsWith('UPDATE gen_charge') && text.includes('status = $2'), 'before');
        const out = await db.markGenRefundDue(id);
        release();
        assert.equal(out.status, 'open');
        assert.equal((await statusOf(id)).status, 'open');
        assert.equal(await balanceOf(910010), 35);
        const paid = await db.refundGenCharge(id);
        assert.equal(paid.status, 'open');
        assert.equal(await balanceOf(910010), 35);
    });

    await check('известный результат сохраняется без перезапуска процесса', async () => {
        await setBalance(910017, 100);
        const failed = uuid(19);
        const done = uuid(20);
        await db.beginGenCharge({ id: failed, userId: '910017', amount: 20, reason: 'Генерация · Модель' });
        await db.beginGenCharge({ id: done, userId: '910017', amount: 15, reason: 'Генерация · Модель' });
        db.setGenMarkDelays([40, 40]);
        const release = trap((text) => text.startsWith('UPDATE gen_charge') && text.includes('status = $2'), 'before');
        try {
            db.scheduleGenMark(failed, 'refund_due');
            db.scheduleGenMark(done, 'succeeded');
            const start = Date.now();
            let failedStatus = '';
            let doneStatus = '';
            while (Date.now() - start < 2000) {
                failedStatus = ((await statusOf(failed)) || {}).status || '';
                doneStatus = ((await statusOf(done)) || {}).status || '';
                if (failedStatus === 'refunded' && doneStatus === 'succeeded') break;
                await new Promise(resolve => setTimeout(resolve, 30));
            }
            assert.equal(failedStatus, 'refunded');
            assert.equal(doneStatus, 'succeeded');
            assert.equal(await balanceOf(910017), 100 - 15);
            const hist = await historyOf(910017);
            assert.equal(hist.filter(row => row.reason === 'Возврат · генерация не вышла').length, 1);
        } finally {
            release();
            db.clearGenMarks();
            db.setGenMarkDelays([2000, 4000, 8000, 16000, 60000]);
        }
    });

    await check('восстановление refund_due после повторного вызова', async () => {
        await setBalance(910011, 40);
        const id = uuid(11);
        await db.beginGenCharge({ id, userId: '910011', amount: 10, reason: 'ВК · Модель' });
        await db.markGenRefundDue(id);
        const rows = await db.recoverGenRefunds(20);
        assert.equal(rows.some(row => row && row.status === 'refunded'), true);
        assert.equal(await balanceOf(910011), 40);
        assert.equal((await statusOf(id)).status, 'refunded');
    });

    await check('open и succeeded автоматически не возвращаются', async () => {
        await setBalance(910012, 90);
        const openId = uuid(12);
        const doneId = uuid(13);
        await db.beginGenCharge({ id: openId, userId: '910012', amount: 10, reason: 'Генерация · Модель' });
        await db.beginGenCharge({ id: doneId, userId: '910012', amount: 10, reason: 'Генерация · Модель' });
        await db.markGenSucceeded(doneId);
        await db.recoverGenRefunds(20);
        assert.equal((await statusOf(openId)).status, 'open');
        assert.equal((await statusOf(doneId)).status, 'succeeded');
        assert.equal(await balanceOf(910012), 70);
    });

    await check('ошибка одной операции не блокирует остальные', async () => {
        await setBalance(910013, 30);
        await setBalance(910014, 30);
        const bad = uuid(14);
        const good = uuid(15);
        await db.beginGenCharge({ id: bad, userId: '910013', amount: 10, reason: 'Генерация · Модель' });
        await db.beginGenCharge({ id: good, userId: '910014', amount: 10, reason: 'Генерация · Модель' });
        await db.markGenRefundDue(bad);
        await db.markGenRefundDue(good);
        await db.pool.query('DELETE FROM users WHERE user_id = 910013');
        const rows = await db.recoverGenRefunds(20);
        assert.equal(rows.some(row => row && row.ok === false), true);
        assert.equal((await statusOf(bad)).status, 'refund_due');
        assert.equal((await statusOf(good)).status, 'refunded');
        assert.equal(await balanceOf(910014), 30);
    });

    await check('повтор платежа ЮKassa не начисляет второй раз', async () => {
        await setBalance(910015, 0);
        const first = await db.creditPayment({ paymentId: 'live-gen-charge-pay', userId: '910015', credits: 40 });
        const second = await db.creditPayment({ paymentId: 'live-gen-charge-pay', userId: '910015', credits: 40 });
        assert.equal(first.fresh, true);
        assert.equal(second.fresh, false);
        assert.equal(await balanceOf(910015), 40);
    });

    await check('ограничения схемы', async () => {
        await assert.rejects(() => db.pool.query(
            `INSERT INTO gen_charge (id, user_id, amount, reason, status)
             VALUES ($1, 1, 0, 'x', 'open')`,
            [uuid(16)]
        ));
        await assert.rejects(() => db.pool.query(
            `INSERT INTO gen_charge (id, user_id, amount, reason, status)
             VALUES ($1, 1, 5, 'x', 'other')`,
            [uuid(17)]
        ));
    });

    await check('журнал сбоя содержит UUID и не содержит промпт', async () => {
        const lines = [];
        const prev = console.error;
        console.error = (...args) => { lines.push(args.join(' ')); };
        try {
            await setBalance(910016, 20);
            const id = uuid(18);
            await db.beginGenCharge({ id, userId: '910016', amount: 5, reason: 'Генерация · Модель' });
            const release = trap((text) => text.startsWith('UPDATE gen_charge') && text.includes('status = $2'), 'before');
            await db.markGenRefundDue(id);
            release();
        } finally {
            console.error = prev;
        }
        const text = lines.join('\n');
        assert.match(text, /00000000-0000-4000-8000-000000000018/);
        assert.equal(text.includes('промпт'), false);
        assert.equal(text.includes('секрет'), false);
    });

    await check('сохранение статуса после исчерпания начальных задержек', async () => {
        await setBalance(910060, 50);
        const id = uuid(60);
        await db.beginGenCharge({ id, userId: '910060', amount: 12, reason: 'Генерация · Модель' });
        db.clearGenMarks();
        db.setGenMarkDelays([15, 15], 40);
        const release = trap((text) => text.startsWith('UPDATE gen_charge') && text.includes('status = $2'), 'before', 2);
        try {
            db.scheduleGenMark(id, 'succeeded');
            const start = Date.now();
            let status = '';
            while (Date.now() - start < 2000) {
                status = ((await statusOf(id)) || {}).status || '';
                if (status === 'succeeded') break;
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            assert.equal(status, 'succeeded');
            assert.equal(await balanceOf(910060), 38);
            const hist = await historyOf(910060);
            assert.equal(hist.filter(row => row.delta > 0).length, 0);
        } finally {
            release();
            db.clearGenMarks();
            db.setGenMarkDelays();
        }
    });

    await check('исправный возврат не голодает за двадцатью ошибками', async () => {
        await setBalance(910070, 100);
        await setBalance(910071, 40);
        for (let n = 0; n < 20; n++) {
            const id = uuid(200 + n);
            await db.beginGenCharge({ id, userId: '910070', amount: 1, reason: 'Генерация · Модель' });
            await db.markGenRefundDue(id);
        }
        const good = uuid(250);
        await db.beginGenCharge({ id: good, userId: '910071', amount: 10, reason: 'Генерация · Модель' });
        await db.markGenRefundDue(good);
        await db.pool.query('DELETE FROM users WHERE user_id = 910070');
        const first = await db.recoverGenRefunds(50);
        assert.ok(first.length <= 20);
        assert.equal(first.length, 20);
        assert.equal((await statusOf(good)).status, 'refund_due');
        const second = await db.recoverGenRefunds(50);
        assert.ok(second.length <= 20);
        assert.equal((await statusOf(good)).status, 'refunded');
        assert.equal(await balanceOf(910071), 40);
        const third = await db.recoverGenRefunds(50);
        assert.ok(third.length <= 20);
        assert.equal(await balanceOf(910071), 40);
        const hist = await historyOf(910071);
        assert.equal(hist.filter(row => row.reason === 'Возврат · генерация не вышла').length, 1);
        for (let n = 0; n < 20; n++) {
            assert.equal((await statusOf(uuid(200 + n))).status, 'refund_due');
        }
    });

    await check('пул из одного соединения проводит параллельные списания', async () => {
        await setBalance(910080, 30);
        await setBalance(910081, 30);
        await setBalance(910082, 30);
        const release = limitConnects(1);
        try {
            const out = await within(Promise.all([0, 1, 2].map(i => db.beginGenCharge({
                id: uuid(300 + i),
                userId: String(910080 + i),
                amount: 5,
                reason: 'Генерация · Модель'
            }))), 4000, 'параллельное списание');
            assert.equal(out.filter(row => row && row.created).length, 3);
            assert.equal(await balanceOf(910080), 25);
            assert.equal(await balanceOf(910081), 25);
            assert.equal(await balanceOf(910082), 25);
            await assertPoolIdle();
        } finally {
            release();
        }
    });

    await check('отказ pool.connect не списывает и не начисляет', async () => {
        await setBalance(910083, 20);
        const id = uuid(303);
        const connect = db.pool.connect.bind(db.pool);
        const refused = function (cb) {
            const error = new Error('connect refused');
            error.code = 'ECONNREFUSED';
            if (typeof cb === 'function') {
                cb(error);
                return;
            }
            return Promise.reject(error);
        };
        db.pool.connect = refused;
        let begun;
        let marked;
        let paid;
        try {
            begun = await db.beginGenCharge({ id, userId: '910083', amount: 5, reason: 'Генерация · Модель' });
            marked = await db.markGenRefundDue(id);
            paid = await db.refundGenCharge(id);
        } finally {
            db.pool.connect = connect;
        }
        assert.equal(begun.code, 'uncertain');
        assert.equal(marked.code, 'uncertain');
        assert.equal(paid.code, 'uncertain');
        assert.equal(paid.ok, false);
        assert.equal(await statusOf(id), null);
        assert.equal(await balanceOf(910083), 20);
        await assertPoolIdle();
    });

    await check('обрыв после COMMIT не занимает единственное соединение', async () => {
        await setBalance(910084, 100);
        const id = uuid(304);
        const limit = limitConnects(1);
        let trapRelease = () => {};
        try {
            trapRelease = trap((text) => text === 'COMMIT', 'after');
            const out = await within(
                db.beginGenCharge({ id, userId: '910084', amount: 30, reason: 'Генерация · Модель' }),
                4000,
                'обрыв списания'
            );
            trapRelease();
            assert.equal(out.created, true);
            assert.equal(out.recovered, true);
            assert.equal(await balanceOf(910084), 70);
            const again = await db.beginGenCharge({ id, userId: '910084', amount: 30, reason: 'Генерация · Модель' });
            assert.equal(again.created, false);
            assert.equal(await balanceOf(910084), 70);
            await db.markGenRefundDue(id);
            trapRelease = trap((text) => text === 'COMMIT', 'after');
            const paid = await within(db.refundGenCharge(id), 4000, 'обрыв возврата');
            trapRelease();
            assert.equal(paid.already || paid.status === 'refunded', true);
            assert.equal(await balanceOf(910084), 100);
            const repeat = await db.refundGenCharge(id);
            assert.equal(repeat.already, true);
            assert.equal(await balanceOf(910084), 100);
            await assertPoolIdle();
        } finally {
            trapRelease();
            limit();
            db.clearGenMarks();
        }
    });

    await check('курсор различает возвраты внутри одной миллисекунды', async () => {
        await setBalance(910092, 100);
        await setBalance(910093, 40);
        const ids = [];
        for (let n = 0; n < 20; n++) {
            const id = uuid(400 + n);
            ids.push(id);
            await db.beginGenCharge({ id, userId: '910092', amount: 1, reason: 'Генерация · Модель' });
            await db.markGenRefundDue(id);
        }
        const good = uuid(430);
        await db.beginGenCharge({ id: good, userId: '910093', amount: 10, reason: 'Генерация · Модель' });
        await db.markGenRefundDue(good);
        const stamp = (n) => `2099-06-01 00:00:00.${String(n).padStart(6, '0')}+00`;
        for (let n = 0; n < ids.length; n++) {
            await db.pool.query(
                'UPDATE gen_charge SET created_at = $2::timestamptz WHERE id = $1',
                [ids[n], stamp(n + 1)]
            );
        }
        await db.pool.query(
            'UPDATE gen_charge SET created_at = $2::timestamptz WHERE id = $1',
            [good, stamp(21)]
        );
        const stored = await db.pool.query('SELECT created_at::text AS at FROM gen_charge WHERE id = $1', [ids[19]]);
        assert.match(stored.rows[0].at, /\.00002(\+|$)/);
        const round = await db.pool.query(
            'SELECT ($1::timestamptz = $2::timestamptz) AS same',
            [stored.rows[0].at, stamp(20)]
        );
        assert.equal(round.rows[0].same, true);
        await db.pool.query('DELETE FROM users WHERE user_id = 910092');
        const pending = await db.pool.query(`SELECT count(*)::int AS n FROM gen_charge WHERE status = 'refund_due'`);
        const passes = Math.ceil(Number(pending.rows[0].n) / 20) + 3;
        let refunded = false;
        for (let pass = 0; pass < passes; pass++) {
            const rows = await db.recoverGenRefunds(50);
            assert.ok(rows.length <= 20, String(rows.length));
            if ((await statusOf(good)).status === 'refunded') {
                refunded = true;
                break;
            }
        }
        assert.equal(refunded, true);
        assert.equal(await balanceOf(910093), 40);
        const repeat = await db.refundGenCharge(good);
        assert.equal(repeat.already, true);
        assert.equal(await balanceOf(910093), 40);
        for (const id of ids) assert.equal((await statusOf(id)).status, 'refund_due');
    });

    await check('чужая фиксация того же UUID не даёт created дважды', async () => {
        await setBalance(910094, 100);
        const id = uuid(440);
        const connect = db.pool.connect.bind(db.pool);
        let failUpdate = true;
        let hookRollback = true;
        let secondResult = null;
        const wrap = (client) => {
            const query = client.query.bind(client);
            client.query = function (sql, params, cb) {
                const raw = typeof sql === 'string' ? sql : (sql && sql.text) || '';
                const text = String(raw).replace(/\s+/g, ' ').trim();
                const callback = typeof params === 'function' ? params : (typeof cb === 'function' ? cb : null);
                if (failUpdate && text.startsWith('UPDATE users') && text.includes('balance -')) {
                    failUpdate = false;
                    const error = new Error('rollback after insert');
                    error.code = '40001';
                    if (callback) {
                        process.nextTick(() => callback(error));
                        return undefined;
                    }
                    return Promise.reject(error);
                }
                if (hookRollback && text === 'ROLLBACK') {
                    hookRollback = false;
                    const second = () => db.beginGenCharge({
                        id,
                        userId: '910094',
                        amount: 15,
                        reason: 'Генерация · Модель'
                    }).then((row) => {
                        secondResult = row;
                        return row;
                    });
                    if (callback) {
                        return query(sql, params, (err) => {
                            if (err) return callback(err);
                            second().then(() => callback(null, { rowCount: 0 }), callback);
                        });
                    }
                    return query(sql).then(() => second()).then(() => ({ rowCount: 0 }));
                }
                return query(sql, params, cb);
            };
            return client;
        };
        db.pool.connect = function (cb) {
            if (typeof cb === 'function') {
                return connect((err, client, done) => {
                    if (err) return cb(err);
                    cb(null, wrap(client), done);
                });
            }
            return Promise.resolve(connect()).then(wrap);
        };
        let first;
        try {
            first = await db.beginGenCharge({ id, userId: '910094', amount: 15, reason: 'Генерация · Модель' });
        } finally {
            db.pool.connect = connect;
        }
        const winner = await db.pool.query(
            `SELECT count(*)::int AS n FROM history WHERE user_id = $1 AND delta < 0`,
            ['910094']
        );
        assert.equal(secondResult && secondResult.created, true);
        assert.equal(first.created, false);
        assert.equal(Boolean(first.created && secondResult.created), false);
        assert.equal(await balanceOf(910094), 85);
        assert.equal(winner.rows[0].n, 1);
        assert.equal((await statusOf(id)).status, 'open');
        const owned = await db.beginGenCharge({ id, userId: '910094', amount: 15, reason: 'Генерация · Модель' });
        assert.equal(owned.created, false);
        assert.equal(await balanceOf(910094), 85);
    });

    console.log('LIVE passed');
    await db.pool.end();
}

main().catch(async (error) => {
    console.error(error);
    try { await db.pool.end(); } catch (err) {}
    process.exit(1);
});
