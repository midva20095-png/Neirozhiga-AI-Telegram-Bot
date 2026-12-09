// Фоновая рассылка админки. Память живёт, пока процесс жив.
// Прогресс лежит в settings.broadcast_state, а не в журнале.
const crypto = require('crypto');

const STATE_KEY = 'broadcast_state';
const LEASE_KEY = 'broadcast_lease';
const FLUSH_EVERY = 50;
const REPEAT_MS = 10 * 60 * 1000;
const LEASE_MS = 60 * 1000;
const RENEW_MS = 20 * 1000;
const KEEP_MS = 30 * 60 * 1000;

function pgLease(pool) {
  return {
    async capture(owner, at) {
      const res = await pool.query(
        `INSERT INTO settings (key, value, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value, updated_at = NOW()
         WHERE COALESCE((settings.value->>'expiry')::bigint, 0) <= $3
            OR settings.value->>'owner' = $4
         RETURNING key`,
        [LEASE_KEY, JSON.stringify({ owner, expiry: at + LEASE_MS }), at, owner]
      );
      return res.rowCount > 0;
    },
    async renew(owner, at) {
      const res = await pool.query(
        `UPDATE settings
         SET value = $2::jsonb, updated_at = NOW()
         WHERE key = $1 AND value->>'owner' = $3
         RETURNING key`,
        [LEASE_KEY, JSON.stringify({ owner, expiry: at + LEASE_MS }), owner]
      );
      return res.rowCount > 0;
    },
    async release(owner) {
      await pool.query(
        `UPDATE settings
         SET value = '{"owner":"","expiry":0}'::jsonb, updated_at = NOW()
         WHERE key = $1 AND value->>'owner' = $2`,
        [LEASE_KEY, owner]
      );
    }
  };
}

function memoryLease() {
  let row = { owner: '', expiry: 0 };
  return {
    async capture(owner, at) {
      if (row.owner && row.owner !== owner && row.expiry > at) return false;
      row = { owner, expiry: at + LEASE_MS };
      return true;
    },
    async renew(owner, at) {
      if (row.owner !== owner) return false;
      row = { owner, expiry: at + LEASE_MS };
      return true;
    },
    async release(owner) {
      if (row.owner === owner) row = { owner: '', expiry: 0 };
    }
  };
}

function sortIds(ids) {
  return (ids || []).map((id) => String(id)).sort((a, b) => {
    const left = Number(a);
    const right = Number(b);
    if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left - right;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function textHash(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function audienceHash(ids) {
  return crypto.createHash('sha256').update(sortIds(ids).join('\n'), 'utf8').digest('hex');
}

function preview(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// Один повтор: Telegram 429 (retry_after) и ВК 6. 403 и 901 — сразу ошибка.
function deliveryPlan(error, tried) {
  if (!error || tried) return { retry: false };
  const code = Number(error.code);
  if (code === 429 || error.retryAfter != null) {
    const seconds = Number(error.retryAfter);
    const waitMs = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 1000;
    return { retry: true, waitMs };
  }
  if (code === 6) return { retry: true, waitMs: 1000 };
  return { retry: false };
}

function publicView(job) {
  return {
    jobId: job.id,
    status: job.status,
    total: job.total,
    sent: job.sent,
    failed: job.failed,
    offset: job.offset,
    startedAt: job.startedAt
  };
}

function createBroadcast(deps) {
  const jobs = new Map();
  const seen = new Map();
  const flight = new Map();
  const tickets = new Map();
  let slot = null;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const gapMs = deps.gapMs == null ? 40 : deps.gapMs;
  const now = deps.now || (() => Date.now());
  const lease = deps.lease || memoryLease();
  const renewEvery = deps.renewMs == null ? RENEW_MS : deps.renewMs;
  const owner = crypto.randomUUID();
  const line = deps.line || ((who, action, target, detail) => [who, action, target, detail].filter(Boolean).join(' · '));

  function startingView(token) {
    return {
      jobId: token.id,
      status: 'запускается',
      total: 0,
      sent: 0,
      failed: 0,
      offset: 0,
      startedAt: token.startedAt
    };
  }

  function slotView(token) {
    if (token.job && token.job.status === 'running') return publicView(token.job);
    return startingView(token);
  }

  function takeSlot() {
    if (slot) return { status: 409, body: { ok: false, error: 'busy', job: slotView(slot) } };
    const token = { id: crypto.randomUUID(), job: null, stop: false, startedAt: now() };
    slot = token;
    return { token };
  }

  function releaseSlot(token) {
    if (slot === token) slot = null;
  }

  function sweep(at) {
    for (const [id, job] of jobs) {
      if (job.status !== 'done' && job.status !== 'stopped' && job.status !== 'error') continue;
      if (!job.finishedAt || at - job.finishedAt <= KEEP_MS) continue;
      if (slot && slot.job === job) continue;
      jobs.delete(id);
    }
  }

  function armLease() {
    let closed = false;
    const timer = renewEvery > 0 ? setInterval(() => {
      if (closed) return;
      Promise.resolve(lease.renew(owner, now())).then((ok) => {
        if (closed || ok !== false) return;
        if (slot && slot.job && slot.job.status === 'running') slot.job.stop = true;
      }).catch(() => {
        if (closed) return;
        if (slot && slot.job && slot.job.status === 'running') slot.job.stop = true;
      });
    }, renewEvery) : null;
    if (timer && timer.unref) timer.unref();
    return async () => {
      closed = true;
      if (timer) clearInterval(timer);
      try { await lease.release(owner); } catch (error) {}
    };
  }

  async function occupy(work) {
    sweep(now());
    const taken = takeSlot();
    if (!taken.token) return taken;
    const token = taken.token;
    let committed = false;
    let hold = null;
    try {
      if (!(await lease.capture(owner, now()))) {
        return { status: 409, body: { ok: false, error: 'busy', job: startingView(token) } };
      }
      hold = armLease();
      token.leaseHold = hold;
      const out = await work(token);
      committed = !!(token.job && token.job.status === 'running');
      return out;
    } catch (error) {
      return { status: 500, body: { error: 'Рассылка не запустилась' } };
    } finally {
      if (!committed && hold) await hold();
      if (!committed) releaseSlot(token);
    }
  }

  function cancelled(token) {
    return {
      status: 200,
      body: {
        ok: false,
        error: 'stopped',
        job: {
          jobId: token.id,
          status: 'stopped',
          total: 0,
          sent: 0,
          failed: 0,
          offset: 0,
          startedAt: token.startedAt
        }
      }
    };
  }

  async function readState() {
    if (!deps.readState) return null;
    const value = await deps.readState();
    return value && typeof value === 'object' ? value : null;
  }

  async function writeState(job, status) {
    if (!deps.writeState) return;
    await deps.writeState({
      jobId: job.id,
      status,
      platform: job.platform,
      subscribers: !!job.subscribers,
      total: job.total,
      sent: job.sent,
      failed: job.failed,
      offset: job.offset,
      textHash: job.textHash,
      audienceHash: job.audienceHash || '',
      text: job.text,
      preview: preview(job.text),
      who: job.who,
      startedAt: job.startedAt,
      finishedAt: status === 'running' ? null : job.finishedAt
    });
  }

  function note(who, action, target, detail) {
    if (!deps.note) return Promise.resolve();
    return Promise.resolve(deps.note(line(who, action, target, detail))).catch(() => {});
  }

  async function sendOne(job, id) {
    let tried = false;
    while (true) {
      try {
        const ok = await deps.send(id, job.text, job.platform);
        if (ok === false) return false;
        return true;
      } catch (error) {
        const plan = deliveryPlan(error, tried);
        if (!plan.retry) return false;
        tried = true;
        await sleep(plan.waitMs);
      }
    }
  }

  async function run(job) {
    try {
      for (let index = 0; index < job.ids.length; index += 1) {
        if (job.stop) break;
        const ok = await sendOne(job, job.ids[index]);
        job.offset += 1;
        if (ok) job.sent += 1;
        else job.failed += 1;
        if (job.offset % FLUSH_EVERY === 0) {
          try { await writeState(job, 'running'); } catch (error) {}
        }
        if (job.stop) break;
        if (index < job.ids.length - 1 && gapMs > 0) await sleep(gapMs);
        if (job.stop) break;
      }
      job.status = job.stop ? 'stopped' : 'done';
    } catch (error) {
      job.status = 'error';
      job.error = error && error.message ? error.message : 'сбой';
    }
    job.finishedAt = now();
    try { await writeState(job, job.status); } catch (error) {}
    const hold = slot && slot.job === job ? slot.leaseHold : null;
    if (slot && slot.job === job) slot = null;
    if (hold) {
      try { await hold(); } catch (error) {}
    }
    const word = job.status === 'stopped' ? 'остановка' : job.status === 'error' ? 'сбой' : 'итог';
    await note(job.who, 'рассылка', job.platform, word + ', отправлено ' + job.sent + ' из ' + job.total + ', ошибок ' + job.failed + ', «' + preview(job.text) + '»');
  }

  async function begin(spec, token) {
    if (token.stop) return cancelled(token);
    const job = {
      id: token.id,
      status: 'running',
      platform: spec.platform,
      subscribers: !!spec.subscribers,
      text: spec.text,
      textHash: spec.textHash,
      audienceHash: spec.audienceHash || '',
      who: spec.who,
      ids: spec.ids,
      total: spec.total,
      sent: spec.sent || 0,
      failed: spec.failed || 0,
      offset: spec.offset || 0,
      startedAt: spec.startedAt || token.startedAt,
      finishedAt: null,
      stop: false,
      resumed: !!spec.resumed
    };
    jobs.set(job.id, job);
    token.job = job;
    try {
      await writeState(job, 'running');
      if (token.stop) {
        job.status = 'stopped';
        job.finishedAt = now();
        try { await writeState(job, 'stopped'); } catch (error) {}
        jobs.delete(job.id);
        token.job = null;
        return cancelled(token);
      }
      if (!job.resumed) {
        await note(job.who, 'рассылка', job.platform, 'старт, получателей ' + job.total + ', «' + preview(job.text) + '»');
      }
      if (token.stop) {
        job.stop = true;
        job.status = 'stopped';
        job.finishedAt = now();
        try { await writeState(job, 'stopped'); } catch (error) {}
        await note(job.who, 'рассылка', job.platform, 'остановка, отправлено 0 из ' + job.total + ', ошибок 0, «' + preview(job.text) + '»');
        jobs.delete(job.id);
        token.job = null;
        return cancelled(token);
      }
    } catch (error) {
      jobs.delete(job.id);
      token.job = null;
      throw error;
    }
    const pending = run(job);
    job.done = pending;
    return { status: 200, body: { ok: true, jobId: job.id, total: job.total, offset: job.offset } };
  }

  function cleanRequestId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) return '';
    return id;
  }

  function pruneMarks(at) {
    for (const [id, row] of seen) {
      if (at - row.at > REPEAT_MS) seen.delete(id);
    }
    for (const [id, row] of tickets) {
      if (at - row.at > REPEAT_MS) tickets.delete(id);
    }
  }

  function remember(requestId, result) {
    if (!requestId || !result || result.status === 500) return result;
    if (result.body && result.body.error === 'busy') return result;
    seen.set(requestId, { at: now(), result });
    return result;
  }

  function issueTicket(text, platform, subscribers) {
    const id = crypto.randomBytes(16).toString('hex');
    tickets.set(id, {
      textHash: textHash(text),
      platform,
      subscribers: !!subscribers,
      at: now()
    });
    return id;
  }

  function claimTicket(id, text, platform, subscribers) {
    const key = String(id || '').trim();
    const row = tickets.get(key);
    if (!row) return false;
    if (now() - row.at > REPEAT_MS) {
      tickets.delete(key);
      return false;
    }
    if (row.textHash !== textHash(text) || row.platform !== platform || row.subscribers !== !!subscribers) return false;
    tickets.delete(key);
    return true;
  }

  async function runStart(input, text, requestId) {
    return occupy(async (token) => {
      pruneMarks(now());
      if (requestId && seen.has(requestId)) return seen.get(requestId).result;
      const platform = input && input.platform === 'vk' ? 'vk' : 'tg';
      const subscribers = !!(input && input.subscribers);
      const confirmToken = String((input && input.confirmToken) || '').trim();
      if (input && input.confirm && !confirmToken) {
        return remember(requestId, { status: 400, body: { ok: false, error: 'Подтверждение не принято' } });
      }
      const saved = await readState();
      if (token.stop) return cancelled(token);
      const stamp = now();
      const repeat = !!(saved && saved.finishedAt && (saved.status === 'done' || saved.status === 'stopped')
        && stamp - Number(saved.finishedAt) <= REPEAT_MS
        && saved.textHash === textHash(text) && saved.platform === platform);
      if (confirmToken) {
        if (!claimTicket(confirmToken, text, platform, subscribers)) {
          return remember(requestId, { status: 400, body: { ok: false, error: 'Подтверждение не принято' } });
        }
      } else if (repeat) {
        return remember(requestId, {
          status: 409,
          body: {
            ok: false,
            error: 'repeat',
            needConfirm: true,
            confirmToken: issueTicket(text, platform, subscribers)
          }
        });
      }
      const ids = sortIds(await deps.listIds(platform, subscribers));
      if (token.stop) return cancelled(token);
      return remember(requestId, await begin({
        platform,
        subscribers,
        text,
        textHash: textHash(text),
        audienceHash: audienceHash(ids),
        who: input.who || 'пароль',
        ids,
        total: ids.length,
        offset: 0
      }, token));
    });
  }

  return {
    jobs,
    async start(input) {
      const text = String((input && input.text) || '').trim();
      if (!text) return { status: 400, body: { error: 'Нужен текст' } };
      const requestId = cleanRequestId(input && input.requestId);
      pruneMarks(now());
      if (requestId && seen.has(requestId)) return seen.get(requestId).result;
      if (requestId && flight.has(requestId)) return flight.get(requestId);
      const run = runStart(input, text, requestId).finally(() => {
        if (requestId) flight.delete(requestId);
      });
      if (requestId) flight.set(requestId, run);
      return run;
    },
    async resume(input) {
      return occupy(async (token) => {
        const saved = await readState();
        if (token.stop) return cancelled(token);
        if (!saved || saved.status !== 'running') return { status: 404, body: { error: 'Нет прерванной рассылки' } };
        const ids = sortIds(await deps.listIds(saved.platform, saved.subscribers));
        if (token.stop) return cancelled(token);
        const listed = audienceHash(ids);
        if (!saved.audienceHash || saved.audienceHash !== listed) {
          return { status: 409, body: { ok: false, error: 'Список получателей не подтверждён' } };
        }
        const offset = Math.max(0, Number(saved.offset) || 0);
        return begin({
          platform: saved.platform,
          subscribers: saved.subscribers,
          text: String(saved.text || ''),
          textHash: saved.textHash || textHash(saved.text || ''),
          audienceHash: listed,
          who: (input && input.who) || saved.who || 'пароль',
          ids: ids.slice(offset),
          total: Number(saved.total) || ids.length,
          sent: Number(saved.sent) || 0,
          failed: Number(saved.failed) || 0,
          offset,
          startedAt: saved.startedAt || token.startedAt,
          resumed: true
        }, token);
      });
    },
    get(id) {
      sweep(now());
      const job = jobs.get(String(id || ''));
      return job ? publicView(job) : null;
    },
    stop(id) {
      const key = String(id || '');
      if (slot && slot.id === key && !slot.job) {
        slot.stop = true;
        return startingView(slot);
      }
      const job = jobs.get(key);
      if (!job) return null;
      if (job.status === 'running') {
        job.stop = true;
        if (slot && slot.job === job) slot.stop = true;
      }
      return publicView(job);
    },
    async active() {
      sweep(now());
      if (slot && !slot.job) return { ok: true, ...startingView(slot) };
      if (slot && slot.job && slot.job.status === 'running') return { ok: true, ...publicView(slot.job) };
      const saved = await readState();
      if (saved && saved.status === 'running') {
        return {
          ok: true,
          status: 'interrupted',
          jobId: saved.jobId || '',
          total: Number(saved.total) || 0,
          sent: Number(saved.sent) || 0,
          failed: Number(saved.failed) || 0,
          offset: Number(saved.offset) || 0,
          startedAt: saved.startedAt || null
        };
      }
      return { ok: true, status: 'idle' };
    },
    wait(id) {
      const job = jobs.get(String(id || '')) || (slot && slot.job);
      return job && job.done ? job.done : Promise.resolve();
    }
  };
}

function attachBroadcast(app, deps) {
  const book = deps.book || createBroadcast(Object.assign({}, deps, {
    lease: deps.lease || pgLease(require('./db').pool)
  }));
  const guard = deps.requireAdmin;
  function send(res, out) {
    res.status(out.status || 200).json(out.body);
  }
  app.get('/api/admin/broadcast/active', guard, async (req, res) => {
    res.json(await book.active());
  });
  app.get('/api/admin/broadcast/:jobId', guard, (req, res) => {
    const job = book.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Нет рассылки' });
    res.json(job);
  });
  app.post('/api/admin/broadcast/:jobId/stop', guard, (req, res) => {
    const job = book.stop(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Нет рассылки' });
    res.json(job);
  });
  app.post('/api/admin/broadcast/resume', guard, async (req, res) => {
    if (deps.gate) {
      const blocked = await deps.gate('resume', req);
      if (blocked) return res.status(blocked.status).json(blocked.body);
    }
    send(res, await book.resume({ who: deps.who ? deps.who(req) : 'пароль' }));
  });
  app.post('/api/admin/broadcast', guard, async (req, res) => {
    const body = req.body || {};
    const platform = body.platform === 'vk' ? 'vk' : 'tg';
    if (deps.gate) {
      const blocked = await deps.gate(platform, req);
      if (blocked) return res.status(blocked.status).json(blocked.body);
    }
    send(res, await book.start({
      text: body.text,
      platform,
      subscribers: !!body.subscribers,
      confirm: !!body.confirm,
      confirmToken: body.confirmToken,
      requestId: body.requestId,
      who: deps.who ? deps.who(req) : 'пароль'
    }));
  });
  return book;
}

module.exports = {
  sortIds, textHash, audienceHash, deliveryPlan, createBroadcast, attachBroadcast, pgLease, memoryLease,
  FLUSH_EVERY, REPEAT_MS, STATE_KEY, LEASE_KEY, LEASE_MS, RENEW_MS, KEEP_MS
};
