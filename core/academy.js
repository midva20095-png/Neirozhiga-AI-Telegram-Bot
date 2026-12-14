'use strict';
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('../academy/catalog.json');
const empty = () => ({ done: {}, saved: {}, checks: {}, answers: {} });
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const object = o => !!o && typeof o === 'object' && !Array.isArray(o);
const MAX = 256 * 1024;
const pools = new Set();
function fail(status, code) { const e = new Error(code); e.status = status; throw e; }
function migrationSql() {
  return `CREATE TABLE IF NOT EXISTS academy_progress (
 user_id BIGINT PRIMARY KEY,
 progress JSONB NOT NULL,
 revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;
}
function canonical(input, previous = empty()) {
  if (!object(input) || Object.keys(input).length !== 4 || !['done', 'saved', 'checks', 'answers'].every(k => own(input, k) && object(input[k]))) fail(400, 'invalid_progress');
  if (Buffer.byteLength(JSON.stringify(input)) > MAX) fail(413, 'progress_too_large');
  const out = empty();
  for (const k of Object.keys(out)) for (const [id, v] of Object.entries(input[k])) {
    if (!own(catalog, id)) fail(400, 'unknown_lesson');
    if (k === 'done' || k === 'saved') { if (typeof v !== 'boolean') fail(400, 'invalid_flag'); if (v) out[k][id] = true; continue; }
    if (!object(v)) fail(400, 'invalid_items');
    const m = {};
    const lesson = catalog[id];
    for (const [i, val] of Object.entries(v)) {
      if (!/^(0|[1-9]\d*)$/.test(i)) fail(400, 'invalid_index');
      const n = Number(i);
      if (k === 'checks') { if (n >= lesson.checks || typeof val !== 'boolean') fail(400, 'invalid_check'); m[i] = val; }
      else { if (n >= lesson.answers.length || !Number.isInteger(val) || val < 0 || val >= lesson.answers[n]) fail(400, 'invalid_answer'); m[i] = val; }
    }
    if (Object.keys(m).length) out[k][id] = m;
  }
  for (const id of Object.keys(out.done)) {
    if (previous.done[id]) continue;
    const lesson = catalog[id];
    if (!lesson.correct.every((v, i) => out.answers[id]?.[i] === v) || !Array.from({ length: lesson.checks }, (_, i) => out.checks[id]?.[i] === true).every(Boolean)) fail(400, 'lesson_incomplete');
  }
  return out;
}
function stable(o) { return JSON.stringify(o, (_, v) => object(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v); }
function record(row) { return row ? { state: row.progress, revision: Number(row.revision) } : { state: empty(), revision: 0 }; }
let ready = null;
async function ensureTable(pool) {
  if (!ready) {
    ready = runMigrate(pool).catch(error => { ready = null; throw error; });
  }
  return ready;
}
async function runMigrate(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query(migrationSql());
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw error;
  } finally {
    client.release();
  }
}
async function read(pool, id) {
  const r = await pool.query('SELECT progress, revision FROM academy_progress WHERE user_id=$1', [id]);
  return record(r.rows[0]);
}
async function save(pool, id, revision, input) {
  if (!Number.isSafeInteger(revision) || revision < 0) fail(400, 'invalid_revision');
  if (!object(input) || Buffer.byteLength(JSON.stringify(input)) > MAX) fail(413, 'invalid_progress_size');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO academy_progress(user_id,progress) VALUES($1,$2::jsonb) ON CONFLICT (user_id) DO NOTHING', [id, JSON.stringify(empty())]);
    const r = await c.query('SELECT progress, revision FROM academy_progress WHERE user_id=$1 FOR UPDATE', [id]);
    const cur = record(r.rows[0]);
    const next = canonical(input, cur.state);
    if (revision !== cur.revision) {
      if (stable(next) === stable(cur.state)) { await c.query('COMMIT'); return cur; }
      await c.query('ROLLBACK');
      return { conflict: true, revision: cur.revision };
    }
    if (stable(next) === stable(cur.state)) { await c.query('COMMIT'); return cur; }
    const changed = await c.query('UPDATE academy_progress SET progress=$2::jsonb,revision=revision+1,updated_at=NOW() WHERE user_id=$1 RETURNING progress,revision', [id, JSON.stringify(next)]);
    await c.query('COMMIT');
    return record(changed.rows[0]);
  } catch (error) {
    try { await c.query('ROLLBACK'); } catch (_) {}
    throw error;
  } finally {
    c.release();
  }
}
function createPool() {
  const { Pool } = require('pg');
  const connectionString = process.env.DATABASE_URL;
  const pool = new Pool({
    connectionString,
    max: 2,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 2000,
    statement_timeout: 3000,
    query_timeout: 3000,
    ssl: connectionString && connectionString.includes('localhost') ? false : { rejectUnauthorized: false }
  });
  pool.on('error', () => {});
  pools.add(pool);
  return pool;
}
async function closePools() {
  const open = [...pools];
  pools.clear();
  ready = null;
  await Promise.all(open.map(pool => pool.end().catch(() => {})));
}
function createMembership(vk, axios, now = Date.now) {
  const cache = new Map();
  const pending = new Map();
  return async function member(account) {
    const group = String(vk.clubGroupId());
    const item = vk.communityList().find(x => String(x.id) === group);
    if (!/^\d+$/.test(group) || !item?.token) fail(503, 'membership_unavailable');
    const key = group + ':' + account;
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.value;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 32) fail(503, 'membership_busy');
    const request = (async () => {
      try {
        const body = new URLSearchParams({ group_id: group, user_id: account.slice(1), extended: '0', v: '5.199', access_token: item.token });
        const r = await axios.post('https://api.vk.com/method/groups.isMember', body.toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 5000 });
        const value = r.data?.response;
        if (r.data?.error || ![0, 1, false, true].includes(value)) fail(503, 'membership_unavailable');
        const ok = value === 1 || value === true;
        if (cache.size >= 2048) cache.delete(cache.keys().next().value);
        cache.set(key, { value: ok, until: now() + (ok ? 60000 : 5000) });
        return ok;
      } catch (_) { fail(503, 'membership_unavailable'); }
      finally { pending.delete(key); }
    })();
    pending.set(key, request);
    return request;
  };
}
function mount(app, opts) {
  const pool = opts.pool || (opts.db && opts.db.pool);
  const vk = opts.vk;
  const axios = opts.axios;
  const requireUser = opts.requireUser;
  const contentPath = opts.contentPath || path.join(__dirname, '../academy/content.html');
  const loadPage = require('../academy/page').reader(contentPath);
  const migrate = opts.migrate === true;
  const member = createMembership(vk, axios);
  let contentOpen = 0;
  let busy = 0;
  const occupy = (req, res, next) => {
    const isContent = req.method === 'GET' && String(req.path || req.originalUrl || req.url || '').includes('/content');
    if (isContent && contentOpen >= 4) return res.status(503).json({ error: 'content_busy' });
    if (busy >= 8) return res.status(503).json({ error: 'academy_busy' });
    busy += 1;
    if (isContent) contentOpen += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      busy -= 1;
      if (isContent) contentOpen -= 1;
    };
    res.academyRelease = release;
    if (typeof res.once === 'function') {
      res.once('finish', release);
      res.once('close', release);
    }
    next();
  };
  const gate = async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.destroyed || res.writableEnded) {
      if (res.academyRelease) res.academyRelease();
      return;
    }
    try {
      if (migrate) await ensureTable(pool);
      const id = String(req.userId || '');
      if (!/^-\d+$/.test(id) || id === '-0') fail(403, 'vk_only');
      const r = await pool.query('SELECT blocked FROM users WHERE user_id=$1', [id]);
      if (!r.rows[0] || r.rows[0].blocked) fail(403, 'account_unavailable');
      if (!await member(id)) fail(403, 'subscription_required');
      next();
    } catch (error) {
      if (res.academyRelease) res.academyRelease();
      if (!res.headersSent) res.status(error.status || 503).json({ error: error.status ? error.message : 'academy_unavailable' });
    }
  };
  const handle = fn => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await fn(req, res); }
    catch (error) { if (!res.headersSent) res.status(error.status || 503).json({ error: error.status ? error.message : 'academy_unavailable' }); }
    finally { if (typeof res.once !== 'function' && res.academyRelease) res.academyRelease(); }
  };
  app.get('/api/academy/content', occupy, requireUser, gate, handle(async (req, res) => {
    if (!fs.existsSync(contentPath)) fail(503, 'content_unavailable');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('text/plain; charset=utf-8');
    const page = await loadPage();
    res.set('Content-Length', String(page.length));
    res.end(page);
  }));
  app.get('/api/academy/progress', occupy, requireUser, gate, handle(async (req, res) => res.json(await read(pool, String(req.userId)))));
  app.post('/api/academy/progress', occupy, requireUser, gate, handle(async (req, res) => {
    if (!object(req.body) || Object.keys(req.body).some(k => !['revision', 'state'].includes(k))) fail(400, 'invalid_request');
    const r = await save(pool, String(req.userId), req.body.revision, req.body.state);
    if (r.conflict) return res.status(409).json(r);
    res.json({ revision: r.revision });
  }));
}
function attach(app, deps) {
  let pool = null;
  try {
    pool = createPool();
    mount(app, { pool, vk: deps.vk, axios: deps.axios, requireUser: deps.requireUser, migrate: true });
    return true;
  } catch (error) {
    console.error('Кафедра не подключена');
    if (pool) pool.end().catch(() => {});
    return false;
  }
}
module.exports = { attach, mount, read, save, canonical, createMembership, empty, migrationSql, ensureTable, closePools, createPool };
