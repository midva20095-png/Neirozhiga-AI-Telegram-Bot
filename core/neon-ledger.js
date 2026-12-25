'use strict';
const {randomUUID,createHash} = require('node:crypto');
const neon = require('./neon');
const bratukhaText = require('./bratukha-text');
const textMemory = require('./text-memory');

// Existing operations move whole credits. Keep the remainder in [0,99] so a whole
// credit operation can never spend a fraction by rounding it up.
function balance(row) {
    return (Number(row.balance)*100+Number(row.balance_sparks || 0))/100;
}
function user(row) {
    if (!row) return row;
    const out = {...row,balance:balance(row)};
    if (row.spent!=null) out.spent=(Number(row.spent)*100+Number(row.spent_sparks || 0))/100;
    delete out.balance_sparks;
    delete out.spent_sparks;
    return out;
}
async function transaction(pool, callback) {
    const client = await pool.connect();
    let broken;
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '4s'");
        const output = await callback(client);
        await client.query('COMMIT');
        return output;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (e) { broken=e; }
        throw error;
    } finally { client.release(broken); }
}
async function install(pool) {
    await transaction(pool, async c=>{
        await c.query(`ALTER TABLE users
            ADD COLUMN IF NOT EXISTS balance_sparks SMALLINT NOT NULL DEFAULT 0 CHECK(balance_sparks BETWEEN 0 AND 99),
            ADD COLUMN IF NOT EXISTS spent_sparks SMALLINT NOT NULL DEFAULT 0 CHECK(spent_sparks BETWEEN 0 AND 99)`);
        await c.query(`ALTER TABLE history
            ADD COLUMN IF NOT EXISTS balance_sparks SMALLINT NOT NULL DEFAULT 0 CHECK(balance_sparks BETWEEN 0 AND 99),
            ADD COLUMN IF NOT EXISTS delta_sparks SMALLINT NOT NULL DEFAULT 0 CHECK(delta_sparks BETWEEN -99 AND 99)`);
        await c.query(`CREATE TABLE IF NOT EXISTS neon_charge (
            id TEXT PRIMARY KEY, user_id BIGINT NOT NULL, held INT NOT NULL CHECK(held BETWEEN 1 AND 8000),
            paid INT CHECK(paid BETWEEN 0 AND held), facts JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
        await c.query('ALTER TABLE neon_charge DROP CONSTRAINT IF EXISTS neon_charge_held_check');
        await c.query('ALTER TABLE neon_charge ADD CONSTRAINT neon_charge_held_check CHECK(held BETWEEN 1 AND 8000)');
        await c.query('CREATE UNIQUE INDEX IF NOT EXISTS neon_one_open ON neon_charge (user_id) WHERE paid IS NULL');
        await c.query(`CREATE TABLE IF NOT EXISTS neon_memory (
            user_id BIGINT NOT NULL, room TEXT NOT NULL, epoch UUID NOT NULL, turns JSONB NOT NULL DEFAULT '[]',
            expires TIMESTAMPTZ NOT NULL DEFAULT now()+interval '24 hours', PRIMARY KEY(user_id,room))`);
        await c.query('CREATE INDEX IF NOT EXISTS neon_expiry ON neon_memory(expires)');
    });
}
async function reset(pool, uid, room) {
    await pool.query('DELETE FROM neon_memory WHERE user_id=$1 AND room=$2',[String(uid),room]);
}
async function reserve(pool, id, uid, room, prompt, fx, budgetFn, provider) {
    return transaction(pool,async c=>{
        const account = (await c.query('SELECT balance,balance_sparks,blocked FROM users WHERE user_id=$1 FOR UPDATE',[uid])).rows[0];
        if (!account || account.blocked) throw neon.fail('Аккаунт недоступен.');
        const state = (await c.query(`INSERT INTO neon_memory(user_id,room,epoch) VALUES($1,$2,$3)
            ON CONFLICT (user_id,room) DO UPDATE SET epoch=excluded.epoch
            RETURNING epoch, CASE WHEN expires > now() THEN turns ELSE '[]'::jsonb END AS turns`,[uid,room,randomUUID()])).rows[0];
        const plan = (budgetFn || ((text, turns, bal, rate) => neon.budget(text, turns, bal, rate)))(prompt,state.turns,balance(account),fx);
        const saved = await c.query(`INSERT INTO neon_charge(id,user_id,held,facts)
            VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,[id,uid,plan.hold,{...fx,provider:provider || neon.spec.provider,maxOutputTokens:plan.maxOutputTokens}]);
        if (!saved.rowCount) throw neon.fail('Этот запрос уже принят или предыдущий ещё выполняется. Повторного списания нет.');
        await adjust(c,uid,-plan.hold,0);
        return {...plan,epoch:state.epoch};
    });
}
async function adjust(c,uid,delta,paid) {
    const total = '(balance::bigint*100+balance_sparks+$2::bigint)';
    const spent = '(COALESCE(spent,0)::bigint*100+spent_sparks+$3::bigint)';
    const changed = await c.query(`UPDATE users SET balance=${total}/100, balance_sparks=${total}%100,
        spent=${spent}/100, spent_sparks=${spent}%100, gens=COALESCE(gens,0)+CASE WHEN $3>0 THEN 1 ELSE 0 END,
        updated_at=now() WHERE user_id=$1 AND ${total}>=0 RETURNING balance,balance_sparks`,[uid,delta,paid]);
    if (!changed.rowCount) throw new Error('neon balance');
    return changed.rows[0];
}
// NULL = held, 0 = released, >0 = settled. Lock and compare on retries after a lost COMMIT.
async function settle(pool,id,receipt) {
    return transaction(pool,async c=>{
        const row = (await c.query('SELECT user_id,held,paid FROM neon_charge WHERE id=$1 FOR UPDATE',[id])).rows[0];
        if (!row) throw new Error('neon missing reservation');
        const uid = row.user_id;
        if (row.paid!=null) {
            if (receipt && !row.paid) throw new Error('neon released');
            const account = (await c.query('SELECT balance,balance_sparks FROM users WHERE user_id=$1',[uid])).rows[0];
            return {balance:balance(account),cost:row.paid/100};
        }
        if (receipt && (!Number.isSafeInteger(receipt.amount) || receipt.amount<=0)) throw new Error('neon invalid payment');
        const paid = receipt ? Math.min(receipt.amount,row.held) : 0;
        const account = await adjust(c,uid,row.held-paid,paid);
        const facts = receipt ? {...receipt.facts,calculated:receipt.amount} : {};
        await c.query('UPDATE neon_charge SET paid=$2,facts=facts || $3::jsonb WHERE id=$1',[id,paid,facts]);
        if (receipt) {
            await c.query(`INSERT INTO history(user_id,delta,delta_sparks,balance,balance_sparks,reason)
                VALUES ($1,$2,$3,$4,$5,$6)`,[uid,-Math.floor(paid/100),-(paid%100),account.balance,account.balance_sparks,receipt.reason]);
            // A reset deletes the epoch, so a late response cannot resurrect erased context.
            if (receipt.room && receipt.epoch) {
                await c.query(`UPDATE neon_memory SET turns=$4::jsonb, expires=now()+interval '24 hours'
                    WHERE user_id=$1 AND room=$2 AND epoch=$3`,[uid,receipt.room,receipt.epoch,JSON.stringify(receipt.turns)]);
            }
        }
        return {balance:balance(account),cost:paid/100};
    });
}
async function sweep(pool) {
    const stale = await pool.query("SELECT id FROM neon_charge WHERE paid IS NULL AND created_at<now()-interval '5 minutes' LIMIT 50");
    for (const row of stale.rows) await settle(pool,row.id,null);
    await pool.query('DELETE FROM neon_memory WHERE expires<=now()');
}
async function run(pool,{uid,room,requestId,prompt,reason,plugin,model}) {
    const question = neon.question(prompt);
    const fx = await neon.exchange();
    const id = createHash('sha256').update(JSON.stringify([uid,room,requestId||randomUUID()])).digest('hex');
    let plan;
    try { plan = await reserve(pool,id,uid,room,question,fx); }
    catch (error) {
        if (error.code==='user') throw error;
        throw neon.fail('Не удалось подтвердить резерв. Проверьте баланс через несколько минут.');
    }
    let result, receipt, failure;
    try {
        result = await plugin.processRequest({prompt:question,modelKey:neon.key,spec:model,plan});
        const bill = neon.price(result,fx);
        if (bill.amount>plan.hold) console.warn('Neon · расчёт выше резерва',bill.amount,plan.hold);
        const turns = neon.memory([...plan.turns,{question,answer:result.text,at:Date.now()}]);
        receipt = {...bill,reason,room,epoch:plan.epoch,turns};
    } catch (error) {
        console.warn(result ? 'Neon · неполные данные о расходе' : 'Neon · ответ не получен',id);
        failure=error;
    }
    let paid;
    for (let attempt=0;attempt<2 && !paid;attempt++) {
        try { paid=await settle(pool,id,receipt); }
        catch (e) { console.error('Neon · не подтверждён расчёт',id,e.code || 'db'); }
    }
    if (!paid) throw neon.fail('Оплата не подтверждена. Проверьте баланс через несколько минут.');
    if (failure) throw failure;
    const text = result.text+(result.limited?'\n\nОтвет достиг лимита. Чтобы продолжить, отправьте новый запрос.':'');
    return {...paid,result:{type:'text',text}};
}
async function reserveBratukha(pool, id, uid, room, prompt, model, extra) {
    return transaction(pool,async c=>{
        const account = (await c.query('SELECT balance,balance_sparks,blocked FROM users WHERE user_id=$1 FOR UPDATE',[uid])).rows[0];
        if (!account || account.blocked) throw neon.fail('Аккаунт недоступен.');
        const prior = textMemory.pairs(await textMemory.load(pool, uid, room));
        const plan = bratukhaText.budget(prompt, prior, balance(account), model.key, extra);
        const saved = await c.query(`INSERT INTO neon_charge(id,user_id,held,facts)
            VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,[id,uid,plan.hold,{provider:'bratukha',maxOutputTokens:plan.maxOutputTokens}]);
        if (!saved.rowCount) throw neon.fail('Этот запрос уже принят или предыдущий ещё выполняется. Повторного списания нет.');
        await adjust(c,uid,-plan.hold,0);
        return plan;
    });
}
async function runBratukha(pool,{uid,room,requestId,prompt,reason,plugin,model,fileBuffer,fileBuffers,mimeType,mimeTypes}) {
    const question = bratukhaText.question(prompt);
    const files = fileBuffers?.length ? fileBuffers : (fileBuffer ? [fileBuffer] : []);
    const extra = files.length * 4000;
    const id = createHash('sha256').update(JSON.stringify([uid,room,requestId||randomUUID()])).digest('hex');
    let plan;
    try {
        plan = await reserveBratukha(pool,id,uid,room,question,model,extra);
    } catch (error) {
        if (error.code==='user') throw error;
        throw neon.fail('Не удалось подтвердить резерв. Проверьте баланс через несколько минут.');
    }
    let result, receipt, failure;
    try {
        result = await plugin.processRequest({
            prompt:question,modelKey:model.key,spec:model,plan,
            fileBuffer: files.length === 1 ? files[0] : null,
            fileBuffers: files.length > 1 ? files : undefined,
            mimeType, mimeTypes
        });
        const bill = bratukhaText.price(result, model.key);
        if (bill.amount>plan.hold) console.warn('Братуха · расчёт выше резерва',bill.amount,plan.hold);
        receipt = {...bill,reason};
    } catch (error) {
        console.warn(result ? 'Братуха · неполные данные о расходе' : 'Братуха · ответ не получен',id);
        failure=error;
    }
    let paid;
    for (let attempt=0;attempt<2 && !paid;attempt++) {
        try { paid=await settle(pool,id,receipt); }
        catch (e) { console.error('Братуха · не подтверждён расчёт',id,e.code || 'db'); }
    }
    if (!paid) throw neon.fail('Оплата не подтверждена. Проверьте баланс через несколько минут.');
    if (failure) throw failure;
    const text = result.text+(result.limited?'\n\nОтвет достиг лимита. Чтобы продолжить, отправьте новый запрос.':'');
    try { await textMemory.remember(pool, uid, room, question, result.text); } catch (_) {}
    return {...paid,result:{type:'text',text}};
}
module.exports = {install,balance,user,reset,run,runBratukha,sweep,settle};
