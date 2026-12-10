const { Pool } = require('pg');
const worksLib = require('./works');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000,
});

const SEED_TEMPLATES = [
  ['Портрет в неоне', 'image', 'Кинематографичный портрет, неоновый свет, фиолетовый и розовый, высокая детализация', 'nanobanana', 20],
  ['Обложка для поста', 'image', 'Яркая обложка для соцсети, крупный заголовок, стиль НейроЯга, тёмный фон, неон', 'nanobanana_pro', 50],
  ['Короткий сценарий', 'chat', 'Напиши короткий сценарий ролика на 20 секунд по теме, которую я пришлю следом. Сначала спроси тему, если её нет в этом сообщении.', 'flash', 4],
  ['Промпт для видео', 'video', 'Преврати идею в подробный промпт для видео: камера, движение, свет, настроение. Идея: ', 'pro', 15],
  ['Озвучка текста', 'audio', 'Подготовь текст для озвучки: короткие фразы, без скобок и пометок. Текст: ', 'qwen3-tts-flash', 100],
];

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      user_id BIGINT PRIMARY KEY,
      balance INTEGER DEFAULT 0 NOT NULL,
      current_model TEXT DEFAULT 'flash',
      email TEXT,
      blocked BOOLEAN DEFAULT false,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked BOOLEAN DEFAULT false`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS mail_ok BOOLEAN DEFAULT false`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS history (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      delta INTEGER NOT NULL,
      balance INTEGER NOT NULL,
      reason TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gen_charge (
      id UUID PRIMARY KEY,
      user_id BIGINT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'refund_due', 'refunded', 'succeeded')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS gen_charge_refund_due
    ON gen_charge (created_at)
    WHERE status = 'refund_due'
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS templates (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT DEFAULT 'chat',
      prompt TEXT NOT NULL,
      model TEXT DEFAULT 'flash',
      cost INTEGER DEFAULT 4,
      active BOOLEAN DEFAULT true,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS image TEXT`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS description TEXT`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS hide_prompt BOOLEAN DEFAULT false`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS formats TEXT`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS sort INTEGER DEFAULT 0`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS quality TEXT`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS duration INTEGER`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS audience TEXT DEFAULT 'all'`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS fields TEXT`);
  await pool.query(`ALTER TABLE templates ADD COLUMN IF NOT EXISTS topics TEXT`);
  await pool.query(`ALTER TABLE templates ALTER COLUMN topics TYPE TEXT`);
  const count = await pool.query('SELECT COUNT(*)::int AS n FROM templates');
  if (count.rows[0].n === 0) {
    for (const row of SEED_TEMPLATES) {
      await pool.query(
        `INSERT INTO templates (title, category, prompt, model, cost) VALUES ($1,$2,$3,$4,$5)`,
        row
      );
    }
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gigachat_usage (
      user_id BIGINT NOT NULL,
      model TEXT NOT NULL,
      day DATE NOT NULL,
      count INTEGER DEFAULT 0,
      PRIMARY KEY (user_id, model, day)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_tickets (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      username TEXT,
      message TEXT NOT NULL,
      answer TEXT,
      status TEXT DEFAULT 'open',
      source TEXT DEFAULT 'bot',
      created_at TIMESTAMP DEFAULT NOW(),
      answered_at TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_posts (
      id SERIAL PRIMARY KEY,
      ticket_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS support_posts_ticket_idx ON support_posts (ticket_id, id)`);
  await pool.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS client_read_at TIMESTAMP`);
  await pool.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS staff_read_at TIMESTAMP`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS support_files (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      ticket_id INTEGER,
      post_id INTEGER,
      mime TEXT NOT NULL,
      bytes BYTEA NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS support_files_user_idx ON support_files (user_id, created_at DESC)`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS spent INTEGER DEFAULT 0`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS gens INTEGER DEFAULT 0`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen TIMESTAMP DEFAULT NOW()`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS vk_group BIGINT NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS vk_mode TEXT`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_course_chat (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_course_chat_user_idx ON vk_course_chat (user_id, id DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_course_mark (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_course_mark_user_idx ON vk_course_mark (user_id, id DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_pulls (
      id TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL,
      email TEXT NOT NULL,
      credits INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS works (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      kind TEXT NOT NULL,
      model TEXT,
      prompt TEXT,
      mime TEXT NOT NULL,
      bytes BYTEA NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS works_user_id_idx ON works (user_id, id DESC)`);
  await pool.query(`ALTER TABLE works ADD COLUMN IF NOT EXISTS template_id INTEGER`);
  await pool.query(`ALTER TABLE works ADD COLUMN IF NOT EXISTS shared_at TIMESTAMP`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS journal (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gen_durations (
      id SERIAL PRIMARY KEY,
      model_key TEXT NOT NULL,
      seconds INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS gen_durations_model_idx ON gen_durations (model_key, id DESC)');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_pushes (
      id TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL,
      email TEXT NOT NULL,
      credits INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_activity (
      id SERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      kind TEXT NOT NULL,
      object_key TEXT NOT NULL,
      points INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (user_id, kind, object_key)
    )
  `);
  await pool.query(`ALTER TABLE vk_activity ADD COLUMN IF NOT EXISTS group_id BIGINT NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE vk_activity DROP CONSTRAINT IF EXISTS vk_activity_user_id_kind_object_key_key`);
  await pool.query(`
    DO $$
    DECLARE cname text;
    BEGIN
      FOR cname IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'vk_activity'::regclass AND contype = 'u'
          AND pg_get_constraintdef(oid) NOT LIKE '%group_id%'
      LOOP
        EXECUTE format('ALTER TABLE vk_activity DROP CONSTRAINT %I', cname);
      END LOOP;
    END $$;
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS vk_activity_event_idx ON vk_activity (user_id, kind, object_key, group_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_activity_week_idx ON vk_activity (created_at DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_member (
      user_id BIGINT NOT NULL,
      group_id BIGINT NOT NULL,
      seen_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (user_id, group_id)
    )
  `);
  await pool.query(`
    INSERT INTO vk_member (user_id, group_id)
    SELECT DISTINCT user_id, group_id FROM vk_activity
    WHERE group_id <> 0 AND kind IN ('like', 'comment', 'repost')
    ON CONFLICT DO NOTHING
  `);
  await pool.query(`
    INSERT INTO vk_member (user_id, group_id)
    SELECT u.user_id, u.vk_group FROM users u
    WHERE u.vk_group <> 0
      AND NOT EXISTS (
        SELECT 1 FROM vk_activity a
        WHERE a.user_id = u.user_id AND a.group_id <> 0 AND a.group_id <> u.vk_group
          AND a.kind IN ('like', 'comment', 'repost')
      )
    ON CONFLICT DO NOTHING
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_profiles (
      user_id BIGINT PRIMARY KEY,
      name TEXT NOT NULL,
      photo TEXT,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_donut_survey (
      user_id BIGINT NOT NULL,
      group_id BIGINT NOT NULL,
      step INTEGER NOT NULL DEFAULT 0,
      gaps JSONB NOT NULL DEFAULT '[]',
      updated_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (user_id, group_id)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_donut_log (
      id SERIAL PRIMARY KEY,
      group_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      kind TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_donut_log_group_idx ON vk_donut_log (group_id, id DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_assistant_don (
      user_id BIGINT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE vk_assistant_don ADD COLUMN IF NOT EXISTS drop_open BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE vk_assistant_don ADD COLUMN IF NOT EXISTS amount INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE vk_assistant_don ADD COLUMN IF NOT EXISTS course_hold BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_assistant_community (
      group_id BIGINT PRIMARY KEY,
      owner_id BIGINT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      token TEXT NOT NULL,
      sync_state TEXT NOT NULL DEFAULT '',
      sync_error TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_assistant_community_owner_idx ON vk_assistant_community (owner_id)`);
  await pool.query(`ALTER TABLE vk_assistant_community ADD COLUMN IF NOT EXISTS reply JSONB NOT NULL DEFAULT '{}'::jsonb`);
  await pool.query(`ALTER TABLE vk_assistant_community ADD COLUMN IF NOT EXISTS purge_at TIMESTAMP`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_assistant_setup (
      user_id BIGINT PRIMARY KEY,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE vk_assistant_setup ADD COLUMN IF NOT EXISTS task TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE vk_assistant_setup ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE vk_assistant_setup ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE vk_assistant_setup ADD COLUMN IF NOT EXISTS map TEXT NOT NULL DEFAULT ''`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_assistant_setup_note (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_assistant_setup_note_idx ON vk_assistant_setup_note (user_id, id)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_lesson_memory (
      id SERIAL PRIMARY KEY,
      group_id BIGINT NOT NULL,
      post_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_lesson_memory_idx ON vk_lesson_memory (group_id, post_id, user_id, id DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_bonus (
      user_id BIGINT NOT NULL,
      group_id BIGINT NOT NULL,
      month DATE NOT NULL,
      points INTEGER NOT NULL,
      spent INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, group_id, month)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_honor (
      group_id BIGINT NOT NULL,
      month DATE NOT NULL,
      place INTEGER NOT NULL,
      user_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      points INTEGER NOT NULL,
      PRIMARY KEY (group_id, month, place)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_shop_item (
      id SERIAL PRIMARY KEY,
      group_id BIGINT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL,
      stock INTEGER NOT NULL DEFAULT -1,
      photo TEXT NOT NULL DEFAULT '',
      visible BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_shop_order (
      id SERIAL PRIMARY KEY,
      group_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      item_id INTEGER,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      bonuses INTEGER NOT NULL,
      credits INTEGER NOT NULL DEFAULT 0,
      takes JSONB NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'new',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vk_shop_order_group_idx ON vk_shop_order (group_id, id DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rating_prizes (
      group_id TEXT NOT NULL,
      period TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (group_id, period, user_id)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_promo (
      id SERIAL PRIMARY KEY,
      group_id BIGINT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      owner_id BIGINT,
      package_id TEXT NOT NULL DEFAULT '',
      percent INTEGER NOT NULL DEFAULT 15,
      uses_left INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'admin',
      shop_price INTEGER NOT NULL DEFAULT 0,
      shop_stock INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS vk_promo_shop_owner ON vk_promo (owner_id) WHERE source = 'shop' AND owner_id IS NOT NULL`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_promo_grant (
      code_id INTEGER NOT NULL,
      user_id BIGINT NOT NULL,
      PRIMARY KEY (code_id, user_id)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS yookassa_payment (
      payment_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      credits INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  try {
    const business = require('./business-templates');
    const seeded = await business.ensure({ getSettings, setSetting, listTemplates, saveTemplate });
    if (seeded && seeded.added) console.log('Бизнес-шаблоны добавлены: ' + seeded.added);
  } catch (e) {
    console.error('Бизнес-шаблоны не добавлены:', e.message);
  }
  console.log('✅ Таблица users готова (PostgreSQL)');
}

function surveyGaps(value) {
  if (Array.isArray(value)) return value.map(Number).filter(item => Number.isInteger(item) && item >= 0);
  if (typeof value === 'string') {
    try { return surveyGaps(JSON.parse(value)); } catch (e) { return []; }
  }
  return [];
}

async function getDonutSurvey(userId, groupId) {
  const res = await pool.query(
    'SELECT step, gaps FROM vk_donut_survey WHERE user_id = $1 AND group_id = $2',
    [String(userId), String(groupId)]
  );
  const row = res.rows[0];
  if (!row) return null;
  return { step: Number(row.step) || 0, gaps: surveyGaps(row.gaps) };
}

async function saveDonutSurvey(userId, groupId, step, gaps) {
  await pool.query(
    `INSERT INTO vk_donut_survey (user_id, group_id, step, gaps, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, NOW())
     ON CONFLICT (user_id, group_id)
     DO UPDATE SET step = $3, gaps = $4::jsonb, updated_at = NOW()`,
    [String(userId), String(groupId), Math.max(0, Number(step) || 0), JSON.stringify(surveyGaps(gaps))]
  );
}

async function setVkMode(userId, mode) {
  const next = mode === 'audit' || mode === 'club' || mode === 'admin' ? mode : null;
  await pool.query('UPDATE users SET vk_mode = $2, updated_at = NOW() WHERE user_id = $1', [String(userId), next]);
}

async function getVkMode(userId) {
  const res = await pool.query('SELECT vk_mode FROM users WHERE user_id = $1', [String(userId)]);
  const mode = res.rows[0] && res.rows[0].vk_mode;
  return mode === 'audit' || mode === 'club' || mode === 'admin' ? mode : '';
}

function vkDialogKey(userId, groupId) {
  const group = String(groupId || '').replace(/\D/g, '');
  return `vk_dialog_${group || '0'}_${String(userId)}`;
}

function vkDialogMode(value) {
  const mode = value && value.mode;
  return mode === 'audit' || mode === 'club' || mode === 'admin' ? mode : '';
}

async function setVkDialog(userId, groupId, mode) {
  const next = mode === 'audit' || mode === 'club' || mode === 'admin' ? mode : '';
  const key = vkDialogKey(userId, groupId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (next) {
      await client.query(
        `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = NOW()`,
        [key, JSON.stringify({ mode: next })]
      );
    } else {
      await client.query('DELETE FROM settings WHERE key = $1', [key]);
    }
    await client.query(
      'UPDATE users SET vk_mode = NULL, updated_at = NOW() WHERE user_id = $1 AND vk_mode IS NOT NULL',
      [String(userId)]
    );
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {}
    throw error;
  } finally {
    client.release();
  }
}

async function getVkDialog(userId, groupId) {
  const key = vkDialogKey(userId, groupId);
  const saved = await getSettings([key]);
  return vkDialogMode(saved[key]);
}

async function claimLegacyVkMode(userId, groupId) {
  const key = vkDialogKey(userId, groupId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [key]);
    if (existing.rows[0]) {
      await client.query('COMMIT');
      return vkDialogMode(existing.rows[0].value);
    }
    const res = await client.query(
      `UPDATE users SET vk_mode = NULL, updated_at = NOW()
       WHERE user_id = $1 AND vk_mode IN ('audit', 'club', 'admin')
       RETURNING vk_mode`,
      [String(userId)]
    );
    const mode = res.rows[0] && res.rows[0].vk_mode;
    if (mode === 'audit' || mode === 'club' || mode === 'admin') {
      await client.query(
        `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO NOTHING`,
        [key, JSON.stringify({ mode })]
      );
      await client.query('COMMIT');
      return mode;
    }
    await client.query('COMMIT');
    return '';
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {}
    throw error;
  } finally {
    client.release();
  }
}

async function listCourseChat(userId) {
  const res = await pool.query(
    `SELECT id, role, body FROM (
       SELECT id, role, body FROM vk_course_chat WHERE user_id = $1 ORDER BY id DESC LIMIT 40
     ) recent ORDER BY id ASC`,
    [String(userId)]
  );
  return res.rows.map(row => ({
    id: row.id,
    role: row.role === 'user' ? 'user' : 'ai',
    body: row.body
  }));
}

async function addCourseChat(userId, role, body) {
  const who = role === 'user' ? 'user' : 'ai';
  const text = String(body || '').trim().slice(0, 4000);
  if (!text) return null;
  const res = await pool.query(
    'INSERT INTO vk_course_chat (user_id, role, body) VALUES ($1, $2, $3) RETURNING id, role, body',
    [String(userId), who, text]
  );
  await pool.query(
    `DELETE FROM vk_course_chat WHERE user_id = $1 AND id NOT IN (
       SELECT id FROM vk_course_chat WHERE user_id = $1 ORDER BY id DESC LIMIT 40
     )`,
    [String(userId)]
  );
  const row = res.rows[0];
  return { id: row.id, role: row.role === 'user' ? 'user' : 'ai', body: row.body };
}

async function clearCourseChat(userId) {
  await pool.query('DELETE FROM vk_course_chat WHERE user_id = $1', [String(userId)]);
}

async function listCourseMarks(userId) {
  const res = await pool.query(
    'SELECT id, title, body FROM vk_course_mark WHERE user_id = $1 ORDER BY id DESC LIMIT 40',
    [String(userId)]
  );
  return res.rows.map(row => ({ id: row.id, title: row.title, body: row.body }));
}

async function addCourseMark(userId, title, body) {
  const name = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Закладка';
  const text = String(body || '').trim().slice(0, 4000);
  if (text.length < 2) return null;
  const same = await pool.query(
    'SELECT id, title, body FROM vk_course_mark WHERE user_id = $1 AND body = $2 LIMIT 1',
    [String(userId), text]
  );
  if (same.rows[0]) return same.rows[0];
  const res = await pool.query(
    'INSERT INTO vk_course_mark (user_id, title, body) VALUES ($1, $2, $3) RETURNING id, title, body',
    [String(userId), name, text]
  );
  await pool.query(
    `DELETE FROM vk_course_mark WHERE user_id = $1 AND id NOT IN (
       SELECT id FROM vk_course_mark WHERE user_id = $1 ORDER BY id DESC LIMIT 40
     )`,
    [String(userId)]
  );
  return res.rows[0];
}

async function removeCourseMark(userId, id) {
  const mark = Number(id);
  if (!Number.isInteger(mark) || mark <= 0) return false;
  const res = await pool.query('DELETE FROM vk_course_mark WHERE user_id = $1 AND id = $2', [String(userId), mark]);
  return res.rowCount > 0;
}

async function clearDonutSurvey(userId, groupId) {
  await pool.query(
    'DELETE FROM vk_donut_survey WHERE user_id = $1 AND group_id = $2',
    [String(userId), String(groupId)]
  );
}

async function recordDonut(groupId, userId, kind, amount) {
  const allowed = new Set(['create', 'prolong', 'cancel', 'expire', 'price']);
  const eventKind = allowed.has(kind) ? kind : '';
  const id = String(groupId || '').replace(/\D/g, '');
  const person = Number(userId);
  if (!eventKind || !id || !Number.isInteger(person) || person <= 0) return false;
  const recent = await pool.query(
    `SELECT id FROM vk_donut_log
     WHERE group_id = $1 AND user_id = $2 AND kind = $3 AND created_at > NOW() - INTERVAL '2 minutes'
     LIMIT 1`,
    [id, person, eventKind]
  );
  if (recent.rows.length) return false;
  await pool.query(
    'INSERT INTO vk_donut_log (group_id, user_id, kind, amount) VALUES ($1, $2, $3, $4)',
    [id, person, eventKind, Math.max(0, Math.round(Number(amount) || 0))]
  );
  return true;
}

function assistantPerson(userId) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return 0;
  return id;
}

async function getAssistantDon(userId) {
  const id = assistantPerson(userId);
  if (!id) return null;
  const res = await pool.query(
    'SELECT user_id, name, active, amount, course_hold, updated_at FROM vk_assistant_don WHERE user_id = $1',
    [id]
  );
  return res.rows[0] || null;
}

async function listAssistantDons() {
  const res = await pool.query(
    'SELECT user_id, name, active, amount, course_hold, updated_at FROM vk_assistant_don ORDER BY active DESC, updated_at DESC'
  );
  return res.rows;
}

async function setAssistantCourse(userId, held) {
  const id = assistantPerson(userId);
  if (!id) return null;
  const res = await pool.query(
    `UPDATE vk_assistant_don
     SET course_hold = $2, updated_at = NOW()
     WHERE user_id = $1
     RETURNING user_id, name, active, amount, course_hold, drop_open, updated_at`,
    [id, !!held]
  );
  return res.rows[0] || null;
}

async function latestDonutAmount(userId) {
  const id = assistantPerson(userId);
  if (!id) return 0;
  const res = await pool.query(
    `SELECT amount FROM vk_donut_log
     WHERE user_id = $1 AND amount > 0 AND kind IN ('create', 'prolong', 'price')
     ORDER BY id DESC LIMIT 1`,
    [id]
  );
  return Number(res.rows[0] && res.rows[0].amount) || 0;
}

async function upsertAssistantDon(userId, name, active, amount) {
  const id = assistantPerson(userId);
  if (!id) return null;
  const title = String(name || '').trim().slice(0, 120);
  const paid = Number(amount);
  const nextAmount = Number.isInteger(paid) && paid > 0 ? paid : 0;
  const res = await pool.query(
    `INSERT INTO vk_assistant_don (user_id, name, active, amount, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE vk_assistant_don.name END,
       active = EXCLUDED.active,
       amount = CASE WHEN EXCLUDED.amount > 0 THEN EXCLUDED.amount ELSE vk_assistant_don.amount END,
       drop_open = CASE
         WHEN vk_assistant_don.active = TRUE AND EXCLUDED.active = FALSE THEN TRUE
         WHEN EXCLUDED.active = TRUE THEN FALSE
         ELSE vk_assistant_don.drop_open
       END,
       updated_at = NOW()
     RETURNING user_id, name, active, amount, course_hold, drop_open, updated_at`,
    [id, title, !!active, nextAmount]
  );
  return res.rows[0] || null;
}

async function listAssistantDrops() {
  const res = await pool.query(
    `SELECT user_id, name, updated_at FROM vk_assistant_don
     WHERE drop_open = TRUE
     ORDER BY updated_at DESC`
  );
  return res.rows;
}

async function clearAssistantDrop(userId) {
  const id = assistantPerson(userId);
  if (!id) return false;
  const res = await pool.query(
    'UPDATE vk_assistant_don SET drop_open = FALSE WHERE user_id = $1 AND drop_open = TRUE',
    [id]
  );
  return res.rowCount > 0;
}

async function listAssistantCommunities(ownerId) {
  const id = ownerId == null ? 0 : assistantPerson(ownerId);
  const res = id
    ? await pool.query(
      `SELECT group_id, owner_id, title, token, sync_state, sync_error, reply, purge_at, updated_at
       FROM vk_assistant_community WHERE owner_id = $1 ORDER BY updated_at DESC`,
      [id]
    )
    : await pool.query(
      `SELECT group_id, owner_id, title, token, sync_state, sync_error, reply, purge_at, updated_at
       FROM vk_assistant_community ORDER BY updated_at DESC`
    );
  return res.rows;
}

async function saveAssistantCommunity(row) {
  const groupId = String(row.groupId || '').replace(/\D/g, '');
  const ownerId = assistantPerson(row.ownerId);
  const token = String(row.token || '').replace(/\s+/g, '');
  if (!groupId || !ownerId || token.length < 20) return null;
  const res = await pool.query(
    `INSERT INTO vk_assistant_community (group_id, owner_id, title, token, sync_state, sync_error, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (group_id) DO UPDATE SET
       owner_id = EXCLUDED.owner_id,
       title = EXCLUDED.title,
       token = EXCLUDED.token,
       sync_state = EXCLUDED.sync_state,
       sync_error = EXCLUDED.sync_error,
       updated_at = NOW()
     RETURNING group_id, owner_id, title, sync_state, sync_error, reply, updated_at`,
    [
      groupId,
      ownerId,
      String(row.title || '').trim().slice(0, 120),
      token.slice(0, 2000),
      String(row.syncState || '').slice(0, 20),
      String(row.syncError || '').slice(0, 240)
    ]
  );
  return res.rows[0] || null;
}

async function saveAssistantReply(groupId, ownerId, reply) {
  const id = String(groupId || '').replace(/\D/g, '');
  const owner = assistantPerson(ownerId);
  if (!id || !owner || !reply) return null;
  const res = await pool.query(
    `UPDATE vk_assistant_community
     SET reply = $3::jsonb, updated_at = NOW()
     WHERE group_id = $1 AND owner_id = $2
     RETURNING group_id, owner_id, title, sync_state, sync_error, reply, updated_at`,
    [id, owner, JSON.stringify(reply)]
  );
  return res.rows[0] || null;
}

async function markAssistantCommunity(groupId, state, error) {
  const id = String(groupId || '').replace(/\D/g, '');
  if (!id) return;
  await pool.query(
    `UPDATE vk_assistant_community
     SET sync_state = $2, sync_error = $3, updated_at = NOW()
     WHERE group_id = $1`,
    [id, String(state || '').slice(0, 20), String(error || '').slice(0, 240)]
  );
}

async function markAssistantOwner(ownerId, state, error) {
  const id = assistantPerson(ownerId);
  if (!id) return;
  await pool.query(
    `UPDATE vk_assistant_community
     SET sync_state = $2, sync_error = $3, updated_at = NOW()
     WHERE owner_id = $1`,
    [id, String(state || '').slice(0, 20), String(error || '').slice(0, 240)]
  );
}

async function saveAssistantSetup(userId, card) {
  const id = assistantPerson(userId);
  const pack = card && typeof card === 'object' ? card : { note: card };
  if (!id) return null;
  const note = String(pack.note || pack.task || '').slice(0, 500);
  const task = String(pack.task || note).slice(0, 500);
  const phone = String(pack.phone || '').slice(0, 16);
  const address = String(pack.address || '').slice(0, 300);
  const map = String(pack.map || '').slice(0, 300);
  const res = await pool.query(
    `INSERT INTO vk_assistant_setup (user_id, note, task, phone, address, map, status, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'open', NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET note = EXCLUDED.note, task = EXCLUDED.task, phone = EXCLUDED.phone,
           address = EXCLUDED.address, map = EXCLUDED.map, status = 'open', updated_at = NOW()
     RETURNING user_id, note, task, phone, address, map, status, updated_at`,
    [id, note, task, phone, address, map]
  );
  return res.rows[0] || null;
}

async function getAssistantSetup(userId) {
  const id = assistantPerson(userId);
  if (!id) return null;
  const res = await pool.query(
    'SELECT user_id, note, task, phone, address, map, status, updated_at FROM vk_assistant_setup WHERE user_id = $1',
    [id]
  );
  return res.rows[0] || null;
}

async function listAssistantSetups(status) {
  const state = status === 'done' ? 'done' : 'open';
  const res = await pool.query(
    'SELECT user_id, note, task, phone, address, map, status, updated_at FROM vk_assistant_setup WHERE status = $1 ORDER BY updated_at DESC',
    [state]
  );
  return res.rows;
}

async function countOpenAssistantSetups() {
  const res = await pool.query(`SELECT COUNT(*)::int AS total FROM vk_assistant_setup WHERE status = 'open'`);
  return Number(res.rows[0] && res.rows[0].total) || 0;
}

async function addAssistantSetupNote(userId, role, body) {
  const id = assistantPerson(userId);
  const who = role === 'dev' ? 'dev' : 'don';
  const text = String(body || '').trim().slice(0, 500);
  if (!id || !text) return null;
  const res = await pool.query(
    `INSERT INTO vk_assistant_setup_note (user_id, role, body)
     VALUES ($1, $2, $3)
     RETURNING id, user_id, role, body, created_at`,
    [id, who, text]
  );
  return res.rows[0] || null;
}

async function listAssistantSetupNotes(userIds) {
  const ids = (Array.isArray(userIds) ? userIds : [userIds]).map(assistantPerson).filter(Boolean);
  if (!ids.length) return [];
  const res = await pool.query(
    `SELECT id, user_id, role, body, created_at
     FROM vk_assistant_setup_note
     WHERE user_id = ANY($1::bigint[])
     ORDER BY id`,
    [ids]
  );
  return res.rows;
}

async function closeAssistantSetup(userId) {
  const id = assistantPerson(userId);
  if (!id) return null;
  const res = await pool.query(
    `UPDATE vk_assistant_setup SET status = 'done', updated_at = NOW()
     WHERE user_id = $1 RETURNING user_id, note, status, updated_at`,
    [id]
  );
  return res.rows[0] || null;
}

async function scheduleAssistantPurge(ownerId, at) {
  const id = assistantPerson(ownerId);
  if (!id || !(at instanceof Date) || Number.isNaN(at.getTime())) return;
  await pool.query(
    `UPDATE vk_assistant_community
     SET purge_at = $2
     WHERE owner_id = $1 AND purge_at IS NULL`,
    [id, at]
  );
}

async function clearAssistantPurge(ownerId) {
  const id = assistantPerson(ownerId);
  if (!id) return;
  await pool.query('UPDATE vk_assistant_community SET purge_at = NULL WHERE owner_id = $1', [id]);
}

async function clearAssistantPurgeGroup(groupId) {
  const id = String(groupId || '').replace(/\D/g, '');
  if (!id) return;
  await pool.query('UPDATE vk_assistant_community SET purge_at = NULL WHERE group_id = $1', [id]);
}

async function listDueAssistantCommunities(now) {
  const at = now instanceof Date ? now : new Date();
  const res = await pool.query(
    `SELECT group_id, owner_id, purge_at
     FROM vk_assistant_community
     WHERE purge_at IS NOT NULL AND purge_at <= $1`,
    [at]
  );
  return res.rows;
}

async function deleteAssistantCommunity(groupId) {
  const id = String(groupId || '').replace(/\D/g, '');
  if (!id) return null;
  const res = await pool.query(
    'DELETE FROM vk_assistant_community WHERE group_id = $1 RETURNING group_id, owner_id',
    [id]
  );
  return res.rows[0] || null;
}

async function listDonutLog(groupId, limit) {
  const id = String(groupId || '').replace(/\D/g, '');
  const n = Math.min(200, Math.max(1, Number(limit) || 100));
  if (!id) return [];
  const res = await pool.query(
    `SELECT user_id, kind, amount, created_at
     FROM vk_donut_log WHERE group_id = $1
     ORDER BY id DESC LIMIT $2`,
    [id, n]
  );
  return res.rows;
}

function journalSelect(limit, filter) {
  const n = Math.min(200, Math.max(1, Number(limit) || 80));
  const where = [];
  const params = [];
  const kind = String((filter && filter.kind) || '').trim().slice(0, 20);
  const q = String((filter && filter.q) || '').trim().slice(0, 100);
  const before = Number(filter && filter.before);
  if (kind) {
    params.push(kind);
    where.push(`kind = $${params.length}`);
  }
  if (q) {
    params.push(`%${q.replace(/[!%_]/g, '!$&')}%`);
    where.push(`message ILIKE $${params.length} ESCAPE '!'`);
  }
  if (Number.isInteger(before) && before > 0) {
    params.push(before);
    where.push(`id < $${params.length}`);
  }
  params.push(n);
  return {
    text: `SELECT id, kind, message, created_at FROM journal${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT $${params.length}`,
    params
  };
}

const JOURNAL_MAX = 5000;
const JOURNAL_DAYS = 7;

async function note(kind, message) {
  const line = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!line) return;
  console.log(`[${kind}] ${line}`);
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('journal'))");
    await client.query('INSERT INTO journal (kind, message) VALUES ($1, $2)', [String(kind || 'sys').slice(0, 20), line]);
    await client.query(
      `DELETE FROM journal
       WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')
          OR id NOT IN (
            SELECT id FROM journal
            WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')
            ORDER BY id DESC
            LIMIT $2
          )`,
      [JOURNAL_DAYS, JOURNAL_MAX]
    );
    await client.query('COMMIT');
  } catch (e) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (error) {}
    }
  } finally {
    if (client) client.release();
  }
}

async function listJournal(limit, filter) {
  const query = journalSelect(limit, filter || {});
  const res = await pool.query(query.text, query.params);
  return res.rows;
}

async function getSettings(keys) {
  const res = await pool.query('SELECT key, value FROM settings WHERE key = ANY($1)', [keys]);
  const out = {};
  for (const row of res.rows) out[row.key] = row.value;
  return out;
}

async function setSetting(key, value) {
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
}

async function rememberLesson(groupId, postId, userId, role, body) {
  await pool.query(
    `INSERT INTO vk_lesson_memory (group_id, post_id, user_id, role, body) VALUES ($1,$2,$3,$4,$5)`,
    [String(groupId), String(postId), String(userId), String(role), String(body || '').slice(0, 1500)]
  );
}

async function listLessonMemory(groupId, postId, userId) {
  const res = await pool.query(
    `SELECT role, body FROM vk_lesson_memory
     WHERE group_id = $1 AND post_id = $2 AND user_id = $3
     ORDER BY id DESC LIMIT 8`,
    [String(groupId), String(postId), String(userId)]
  );
  return res.rows.reverse();
}

async function touchUser(userId, username) {
  const id = String(userId);
  await getUser(id);
  await pool.query(
    'UPDATE users SET last_seen = NOW(), username = COALESCE($2, username) WHERE user_id = $1',
    [id, username || null]
  );
}

async function recordGeneration(userId, cost) {
  await pool.query(
    'UPDATE users SET gens = COALESCE(gens, 0) + 1, spent = COALESCE(spent, 0) + $2 WHERE user_id = $1',
    [String(userId), Math.max(0, Number(cost) || 0)]
  );
}

async function recordGenDuration(modelKey, seconds) {
  try {
    const key = String(modelKey || '').trim().slice(0, 80);
    const n = Math.round(Number(seconds));
    if (!key || !(n > 0) || n > 24 * 60 * 60) return;
    await pool.query('INSERT INTO gen_durations (model_key, seconds) VALUES ($1, $2)', [key, n]);
    await pool.query(
      `DELETE FROM gen_durations WHERE model_key = $1 AND id NOT IN (
         SELECT id FROM gen_durations WHERE model_key = $1 ORDER BY id DESC LIMIT 20
       )`,
      [key]
    );
  } catch (e) {}
}

async function recentGenDurations(modelKey) {
  const key = String(modelKey || '').trim().slice(0, 80);
  if (!key) return [];
  const res = await pool.query(
    'SELECT seconds FROM gen_durations WHERE model_key = $1 ORDER BY id DESC LIMIT 20',
    [key]
  );
  return res.rows.map(row => Number(row.seconds)).filter(n => n > 0);
}

async function createTicket(userId, username, message, source) {
  const res = await pool.query(
    `INSERT INTO support_tickets (user_id, username, message, source) VALUES ($1,$2,$3,$4) RETURNING *`,
    [String(userId), username || null, String(message).slice(0, 4000), source || 'bot']
  );
  return res.rows[0];
}

async function listTickets(status, platform, groupId) {
  const params = [];
  const parts = [];
  if (status === 'closed') {
    parts.push(`status IN ('closed', 'answered')`);
  } else if (status && status !== 'all') {
    params.push(status);
    parts.push(`status = $${params.length}`);
  }
  if (platform === 'vk') parts.push('user_id < 0');
  if (platform === 'tg') parts.push('user_id > 0');
  const group = String(groupId || '').replace(/\D/g, '');
  if (group) {
    params.push(group);
    parts.push(`user_id IN (SELECT user_id FROM vk_member WHERE group_id = $${params.length})`);
  }
  const where = parts.length ? `WHERE ${parts.join(' AND ')}` : '';
  const res = await pool.query(`SELECT * FROM support_tickets ${where} ORDER BY id DESC LIMIT 200`, params);
  return res.rows;
}

async function rememberCommunity(userId, groupId) {
  const group = String(groupId || '').replace(/\D/g, '');
  if (!group || group === '0') return;
  await pool.query(
    `INSERT INTO vk_member (user_id, group_id, seen_at) VALUES ($1, $2, NOW())
     ON CONFLICT (user_id, group_id) DO UPDATE SET seen_at = NOW()`,
    [String(userId), group]
  );
  await pool.query('UPDATE users SET vk_group = $2 WHERE user_id = $1', [String(userId), group]);
}

async function communityOf(userId) {
  const res = await pool.query('SELECT vk_group::text AS vk_group FROM users WHERE user_id = $1', [String(userId)]);
  const group = String((res.rows[0] && res.rows[0].vk_group) || '').replace(/\D/g, '');
  return group && group !== '0' ? group : '';
}

async function answerTicket(id, answer) {
  const res = await pool.query(
    `UPDATE support_tickets SET answer = $2, status = 'answered', answered_at = NOW() WHERE id = $1 RETURNING *`,
    [id, String(answer).slice(0, 4000)]
  );
  return res.rows[0];
}

async function supportLatestApp(userId) {
  const res = await pool.query(
    `SELECT * FROM support_tickets
     WHERE user_id = $1 AND source IN ('webapp', 'vk-app')
     ORDER BY id DESC LIMIT 1`,
    [String(userId)]
  );
  return res.rows[0] || null;
}

async function supportGetTicket(id) {
  const res = await pool.query('SELECT * FROM support_tickets WHERE id = $1', [id]);
  return res.rows[0] || null;
}

async function supportPosts(ticketIds) {
  const ids = (ticketIds || []).map(Number).filter((id) => id > 0);
  if (!ids.length) return [];
  const res = await pool.query(
    'SELECT * FROM support_posts WHERE ticket_id = ANY($1::int[]) ORDER BY id',
    [ids]
  );
  return res.rows;
}

async function supportAddPost(ticketId, role, body) {
  const res = await pool.query(
    'INSERT INTO support_posts (ticket_id, role, body) VALUES ($1, $2, $3) RETURNING *',
    [ticketId, role, String(body || '').slice(0, 4000)]
  );
  return res.rows[0];
}

async function supportFileList(ticketIds) {
  const ids = (ticketIds || []).map(Number).filter((id) => id > 0);
  if (!ids.length) return [];
  const res = await pool.query(
    `SELECT id, user_id, ticket_id, post_id, mime, created_at
     FROM support_files WHERE ticket_id = ANY($1::int[]) AND post_id IS NOT NULL ORDER BY id`,
    [ids]
  );
  return res.rows;
}

async function supportGetFile(id) {
  const res = await pool.query('SELECT * FROM support_files WHERE id = $1', [id]);
  return res.rows[0] || null;
}

async function supportInsertFile({ userId, mime, bytes }) {
  const res = await pool.query(
    'INSERT INTO support_files (user_id, mime, bytes) VALUES ($1, $2, $3) RETURNING id, user_id, mime, created_at',
    [String(userId), mime, bytes]
  );
  return res.rows[0];
}

async function supportLooseFiles(ids, userId) {
  const list = (ids || []).map(Number).filter((id) => id > 0);
  if (!list.length) return [];
  const res = await pool.query(
    `SELECT id FROM support_files
     WHERE id = ANY($1::int[]) AND user_id = $2 AND post_id IS NULL
       AND created_at >= NOW() - INTERVAL '1 hour'`,
    [list, String(userId)]
  );
  return res.rows;
}

async function supportBindFiles(ids, userId, ticketId, postId) {
  const list = (ids || []).map(Number).filter((id) => id > 0);
  if (!list.length) return [];
  const res = await pool.query(
    `UPDATE support_files SET ticket_id = $3, post_id = $4
     WHERE id = ANY($1::int[]) AND user_id = $2 AND post_id IS NULL
     RETURNING id`,
    [list, String(userId), ticketId, postId]
  );
  return res.rows;
}

async function supportDropFile(id, userId) {
  await pool.query(
    'DELETE FROM support_files WHERE id = $1 AND user_id = $2 AND post_id IS NULL',
    [id, String(userId)]
  );
}

async function supportCountLoose(userId) {
  const res = await pool.query(
    `SELECT COUNT(*)::int AS n FROM support_files
     WHERE user_id = $1 AND post_id IS NULL AND created_at >= NOW() - INTERVAL '1 hour'`,
    [String(userId)]
  );
  return res.rows[0].n;
}

async function supportCountFilesToday(userId) {
  const res = await pool.query(
    `SELECT COUNT(*)::int AS n FROM support_files
     WHERE user_id = $1
       AND created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow')`,
    [String(userId)]
  );
  return res.rows[0].n;
}

async function supportSweepFiles() {
  await pool.query(
    `DELETE FROM support_files WHERE post_id IS NULL AND created_at < NOW() - INTERVAL '1 hour'`
  );
}

async function supportMarkRead(id, who) {
  const column = who === 'staff' ? 'staff_read_at' : 'client_read_at';
  await pool.query(`UPDATE support_tickets SET ${column} = NOW() WHERE id = $1`, [id]);
}

async function supportClose(id) {
  const res = await pool.query(
    `UPDATE support_tickets SET status = 'closed', answered_at = COALESCE(answered_at, NOW())
     WHERE id = $1 AND status = 'open' RETURNING *`,
    [id]
  );
  return res.rows[0] || null;
}

async function supportReopen(id) {
  const res = await pool.query(
    `UPDATE support_tickets SET status = 'open'
     WHERE id = $1 AND status IN ('closed', 'answered') RETURNING *`,
    [id]
  );
  return res.rows[0] || null;
}

async function supportDigest(platform, groupId) {
  const params = [];
  const parts = [];
  if (platform === 'vk') parts.push('user_id < 0');
  if (platform === 'tg') parts.push('user_id > 0');
  const group = String(groupId || '').replace(/\D/g, '');
  if (group) {
    params.push(group);
    parts.push(`user_id IN (SELECT user_id FROM vk_member WHERE group_id = $${params.length})`);
  }
  const where = parts.length ? `WHERE ${parts.join(' AND ')}` : '';
  const res = await pool.query(
    `SELECT id, status, source, user_id, staff_read_at, created_at,
       (SELECT MAX(created_at) FROM support_posts p WHERE p.ticket_id = support_tickets.id) AS last_at,
       (SELECT MAX(created_at) FROM support_posts p WHERE p.ticket_id = support_tickets.id AND p.role = 'client') AS client_at
     FROM support_tickets ${where}
     ORDER BY id DESC LIMIT 200`,
    params
  );
  return res.rows;
}

async function supportPostsAfter(ticketId, afterId) {
  const res = await pool.query(
    'SELECT * FROM support_posts WHERE ticket_id = $1 AND id > $2 ORDER BY id',
    [ticketId, Number(afterId) || 0]
  );
  return res.rows;
}

async function supportInGroup(userId, groupId) {
  const group = String(groupId || '').replace(/\D/g, '');
  if (!group) return true;
  const res = await pool.query(
    'SELECT 1 FROM vk_member WHERE user_id = $1 AND group_id = $2 LIMIT 1',
    [String(userId), group]
  );
  return res.rows.length > 0;
}

function activityGroup(groupId) {
  return String(groupId || '').replace(/\D/g, '') || '0';
}

async function recordActivity(userId, kind, objectKey, points, groupId) {
  const key = String(objectKey || '').slice(0, 160);
  if (!key) return false;
  const res = await pool.query(
    `INSERT INTO vk_activity (user_id, kind, object_key, points, group_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, kind, object_key, group_id) DO NOTHING
     RETURNING id`,
    [String(userId), String(kind), key, Math.max(0, Math.round(Number(points) || 0)), activityGroup(groupId)]
  );
  return res.rows.length > 0;
}

async function removeActivity(userId, kind, objectKey, groupId) {
  await pool.query(
    'DELETE FROM vk_activity WHERE user_id = $1 AND kind = $2 AND object_key = $3 AND group_id = $4',
    [String(userId), String(kind), String(objectKey || '').slice(0, 160), activityGroup(groupId)]
  );
}

async function listVkProfiles(userIds) {
  const ids = [...new Set((userIds || []).map(id => String(id)).filter(Boolean))];
  if (!ids.length) return [];
  const res = await pool.query(
    'SELECT user_id, name, photo, updated_at FROM vk_profiles WHERE user_id = ANY($1::bigint[])',
    [ids]
  );
  return res.rows;
}

async function saveVkProfiles(rows) {
  const list = (rows || []).filter(row => row && row.userId && row.name);
  for (const row of list) {
    await pool.query(
      `INSERT INTO vk_profiles (user_id, name, photo, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, photo = EXCLUDED.photo, updated_at = NOW()`,
      [String(row.userId), String(row.name).slice(0, 80), String(row.photo || '').slice(0, 300)]
    );
  }
}

async function listWeekActivity(since, groupId, until, limit, postIds) {
  const weights = require('./activity').POINTS;
  const like = Math.max(0, Math.round(Number(weights.like) || 0));
  const comment = Math.max(0, Math.round(Number(weights.comment) || 0));
  const repost = Math.max(0, Math.round(Number(weights.repost) || 0));
  const bot = Math.max(0, Math.round(Number(weights.bot) || 0));
  const cap = Math.min(200, Math.max(1, Math.round(Number(limit) || 50)));
  const params = [since, like, comment, repost, bot, activityGroup(groupId)];
  let untilSql = '';
  if (until) {
    params.push(until);
    untilSql = `a.created_at < $${params.length}`;
  }
  const botWhen = [`a.kind = 'bot'`, 'a.created_at >= $1', untilSql].filter(Boolean).join(' AND ');
  const timeWhen = ['a.created_at >= $1', untilSql].filter(Boolean).join(' AND ');
  let where = `a.group_id = $6 AND ${timeWhen}`;
  if (postIds === 'bot') {
    where = `a.group_id = $6 AND ${botWhen}`;
  } else if (Array.isArray(postIds)) {
    const ids = [...new Set(postIds.map(id => String(Math.round(Number(id) || 0))).filter(id => id !== '0'))];
    params.push(ids);
    where = `a.group_id = $6 AND ((${botWhen}) OR (a.kind <> 'bot' AND split_part(a.object_key, ':', 2) = ANY($${params.length}::text[])))`;
  }
  params.push(cap);
  const res = await pool.query(
    `SELECT a.user_id,
            COALESCE(u.username, '') AS username,
            ($2::int * COUNT(*) FILTER (WHERE a.kind = 'like')
             + $3::int * COUNT(*) FILTER (WHERE a.kind = 'comment')
             + $4::int * COUNT(*) FILTER (WHERE a.kind = 'repost')
             + $5::int * COUNT(*) FILTER (WHERE a.kind = 'bot'))::int AS points,
            COUNT(*) FILTER (WHERE a.kind = 'like')::int AS likes,
            COUNT(*) FILTER (WHERE a.kind = 'comment')::int AS comments,
            COUNT(*) FILTER (WHERE a.kind = 'repost')::int AS reposts,
            COUNT(*) FILTER (WHERE a.kind = 'bot')::int AS bot
     FROM vk_activity a
     LEFT JOIN users u ON u.user_id = a.user_id
     WHERE ${where}
     GROUP BY a.user_id, u.username
     ORDER BY points DESC, a.user_id
     LIMIT $${params.length}`,
    params
  );
  return res.rows;
}

async function setMail(userId, on) {
  await pool.query('UPDATE users SET mail_ok = $2, updated_at = NOW() WHERE user_id = $1', [String(userId), !!on]);
}

async function listUserIds(platform, opts) {
  const gate = platform === 'vk' ? 'AND user_id < 0' : platform === 'tg' ? 'AND user_id > 0' : '';
  const mail = opts && opts.mail ? 'AND mail_ok = true' : '';
  const group = String(opts && opts.group || '').replace(/\D/g, '');
  if (platform === 'vk' && group) {
    const res = await pool.query(
      `SELECT user_id FROM users
       WHERE blocked = false ${gate} ${mail}
         AND user_id IN (SELECT user_id FROM vk_member WHERE group_id = $1)`,
      [group]
    );
    return res.rows.map(r => r.user_id);
  }
  const res = await pool.query(`SELECT user_id FROM users WHERE blocked = false ${gate} ${mail}`);
  return res.rows.map(r => r.user_id);
}

function analyticsPeriod(period) {
  const key = ['today', '7', '30', 'all'].includes(period) ? period : '30';
  const starts = {
    today: `(date_trunc('day', now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow')`,
    '7': `(now() - interval '7 days')`,
    '30': `(now() - interval '30 days')`,
  };
  const start = starts[key] || null;
  const span = column => (start ? `${column} >= ${start}` : 'TRUE');
  const local = `({col} AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Moscow'`;
  if (key === 'today') {
    return { key, span, label: `to_char(${local}, 'HH24')`, hours: true, days: 0 };
  }
  if (key === 'all') {
    return { key, span, label: `to_char(date_trunc('month', ${local}), 'YYYY-MM')`, hours: false, days: 0 };
  }
  return { key, span, label: `to_char(date_trunc('day', ${local}), 'DD.MM')`, hours: false, days: key === '7' ? 6 : 29 };
}

function analyticsPct(part, whole) {
  if (!whole) return null;
  return Math.round((part * 1000) / whole) / 10;
}

async function getAnalytics(platform, groupId, period) {
  const spec = analyticsPeriod(period);
  const params = [];
  let gate = 'TRUE';
  if (platform === 'vk') gate = 'u.user_id < 0';
  else if (platform === 'tg') gate = 'u.user_id > 0';
  const group = String(groupId || '').replace(/\D/g, '');
  let groupSql = '';
  if (group) {
    params.push(group);
    groupSql = ` AND u.vk_group = $${params.length}`;
  }
  const where = `${gate}${groupSql}`;
  const gen = `(h.reason LIKE 'Генерация · %' OR h.reason LIKE 'Шаблон · %' OR h.reason LIKE 'ВК · %')`;
  const money = await pool.query(
    `SELECT COALESCE(SUM(p.credits),0)::int AS rub, COUNT(*)::int AS n
     FROM yookassa_payment p JOIN users u ON u.user_id::text = p.user_id
     WHERE ${where} AND ${spec.span('p.created_at')}`, params);
  const packs = await pool.query(
    `SELECT p.credits, COUNT(*)::int AS n, COALESCE(SUM(p.credits),0)::int AS rub
     FROM yookassa_payment p JOIN users u ON u.user_id::text = p.user_id
     WHERE ${where} AND ${spec.span('p.created_at')}
     GROUP BY p.credits ORDER BY n DESC`, params);
  const fresh = await pool.query(
    `SELECT COUNT(*)::int AS n FROM users u WHERE ${where} AND ${spec.span('u.created_at')}`, params);
  const active = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE u.last_seen >= now() - interval '1 day')::int AS d1,
            COUNT(*) FILTER (WHERE u.last_seen >= now() - interval '7 days')::int AS d7,
            COUNT(*) FILTER (WHERE u.last_seen >= now() - interval '30 days')::int AS d30
     FROM users u WHERE ${where}`, params);
  const generators = await pool.query(
    `SELECT COUNT(DISTINCT h.user_id)::int AS n
     FROM history h JOIN users u ON u.user_id = h.user_id
     WHERE ${where} AND h.delta < 0 AND ${gen} AND ${spec.span('h.created_at')}`, params);
  const funnel = await pool.query(
    `SELECT COUNT(*)::int AS regs,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM history h WHERE h.user_id = u.user_id AND h.delta < 0 AND ${gen}
            ))::int AS gens,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM yookassa_payment p WHERE p.user_id = u.user_id::text
            ))::int AS pays
     FROM users u WHERE ${where} AND ${spec.span('u.created_at')}`, params);
  const repeat = await pool.query(
    `SELECT COUNT(*)::int AS buyers, COUNT(*) FILTER (WHERE n > 1)::int AS repeat FROM (
       SELECT p.user_id, COUNT(*) AS n
       FROM yookassa_payment p JOIN users u ON u.user_id::text = p.user_id
       WHERE ${where} AND ${spec.span('p.created_at')}
       GROUP BY p.user_id) s`, params);
  const models = await pool.query(
    `SELECT CASE
        WHEN h.reason LIKE 'Генерация · %' THEN split_part(h.reason, ' · ', 2)
        ELSE split_part(h.reason, ' · ', 2)
      END AS title,
      COUNT(*)::int AS n, COALESCE(-SUM(h.delta),0)::int AS credits
     FROM history h JOIN users u ON u.user_id = h.user_id
     WHERE ${where} AND h.delta < 0 AND (h.reason LIKE 'Генерация · %' OR h.reason LIKE 'ВК · %')
       AND ${spec.span('h.created_at')}
     GROUP BY 1 ORDER BY n DESC, credits DESC LIMIT 5`, params);
  const templates = await pool.query(
    `SELECT split_part(h.reason, ' · ', 2) AS title, COUNT(*)::int AS n, COALESCE(-SUM(h.delta),0)::int AS credits
     FROM history h JOIN users u ON u.user_id = h.user_id
     WHERE ${where} AND h.delta < 0 AND h.reason LIKE 'Шаблон · %' AND ${spec.span('h.created_at')}
     GROUP BY 1 ORDER BY n DESC LIMIT 10`, params);
  const faults = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE h.delta < 0 AND ${gen})::int AS spends,
            COUNT(*) FILTER (WHERE h.reason = 'Возврат · генерация не вышла')::int AS fails
     FROM history h JOIN users u ON u.user_id = h.user_id
     WHERE ${where} AND ${spec.span('h.created_at')}
       AND ((h.delta < 0 AND ${gen}) OR h.reason = 'Возврат · генерация не вышла')`, params);
  const payers = await pool.query(
    `SELECT u.user_id::text AS id, COALESCE(u.username, '') AS name,
            COALESCE(SUM(p.credits),0)::int AS rub, COUNT(*)::int AS n
     FROM yookassa_payment p JOIN users u ON u.user_id::text = p.user_id
     WHERE ${where} AND ${spec.span('p.created_at')}
     GROUP BY u.user_id, u.username ORDER BY rub DESC LIMIT 10`, params);
  const busy = await pool.query(
    `SELECT u.user_id::text AS id, COALESCE(u.username, '') AS name,
            COUNT(*)::int AS n, COALESCE(-SUM(h.delta),0)::int AS credits
     FROM history h JOIN users u ON u.user_id = h.user_id
     WHERE ${where} AND h.delta < 0 AND ${gen} AND ${spec.span('h.created_at')}
     GROUP BY u.user_id, u.username ORDER BY n DESC LIMIT 10`, params);
  const payDays = await pool.query(
    `SELECT ${spec.label.replaceAll('{col}', 'p.created_at')} AS label, COALESCE(SUM(p.credits),0)::int AS value
     FROM yookassa_payment p JOIN users u ON u.user_id::text = p.user_id
     WHERE ${where} AND ${spec.span('p.created_at')} GROUP BY 1`, params);
  const regDays = await pool.query(
    `SELECT ${spec.label.replaceAll('{col}', 'u.created_at')} AS label, COUNT(*)::int AS value
     FROM users u WHERE ${where} AND ${spec.span('u.created_at')} GROUP BY 1`, params);
  const genDays = await pool.query(
    `SELECT ${spec.label.replaceAll('{col}', 'h.created_at')} AS label, COUNT(*)::int AS value
     FROM history h JOIN users u ON u.user_id = h.user_id
     WHERE ${where} AND h.delta < 0 AND ${gen} AND ${spec.span('h.created_at')} GROUP BY 1`, params);
  let labels;
  if (spec.hours) {
    labels = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
  } else if (spec.days) {
    const axis = await pool.query(
      `SELECT to_char(gs, 'DD.MM') AS label FROM generate_series(
         date_trunc('day', now() AT TIME ZONE 'Europe/Moscow') - interval '${spec.days} days',
         date_trunc('day', now() AT TIME ZONE 'Europe/Moscow'), interval '1 day') gs`);
    labels = axis.rows.map(row => row.label);
  } else {
    labels = [...new Set([...payDays.rows, ...regDays.rows, ...genDays.rows].map(row => row.label))].sort();
  }
  const mapOf = rows => new Map(rows.map(row => [row.label, Number(row.value) || 0]));
  const payMap = mapOf(payDays.rows);
  const regMap = mapOf(regDays.rows);
  const genMap = mapOf(genDays.rows);
  const moneyRow = money.rows[0] || { rub: 0, n: 0 };
  const funnelRow = funnel.rows[0] || { regs: 0, gens: 0, pays: 0 };
  const repeatRow = repeat.rows[0] || { buyers: 0, repeat: 0 };
  const faultRow = faults.rows[0] || { spends: 0, fails: 0 };
  const activeRow = active.rows[0] || { d1: 0, d7: 0, d30: 0 };
  const rub = Number(moneyRow.rub) || 0;
  const count = Number(moneyRow.n) || 0;
  return {
    period: spec.key,
    revenue: rub,
    payments: count,
    average: count ? Math.round((rub / count) * 100) / 100 : 0,
    packages: packs.rows.map(row => ({ title: `${row.credits} ₽ · ${row.credits} кр.`, count: Number(row.n) || 0, rub: Number(row.rub) || 0 })),
    registrations: Number(fresh.rows[0] && fresh.rows[0].n) || 0,
    active: { day: activeRow.d1, week: activeRow.d7, month: activeRow.d30 },
    generators: Number(generators.rows[0] && generators.rows[0].n) || 0,
    toGeneration: analyticsPct(funnelRow.gens, funnelRow.regs),
    toPayment: analyticsPct(funnelRow.pays, funnelRow.regs),
    repeatShare: analyticsPct(repeatRow.repeat, repeatRow.buyers),
    repeatBuyers: Number(repeatRow.repeat) || 0,
    models: models.rows.map(row => ({ title: row.title || 'Модель', count: row.n, credits: row.credits })),
    templates: templates.rows.map(row => ({ title: row.title || 'Шаблон', count: row.n, credits: row.credits })),
    errorRate: analyticsPct(Number(faultRow.fails) || 0, Number(faultRow.spends) || 0),
    chart: labels.map(label => ({
      label,
      revenue: payMap.get(label) || 0,
      regs: regMap.get(label) || 0,
      gens: genMap.get(label) || 0,
    })),
    payers: payers.rows.map(row => ({ id: row.id, title: row.name || row.id, rub: row.rub, count: row.n })),
    activeClients: busy.rows.map(row => ({ id: row.id, title: row.name || row.id, count: row.n, credits: row.credits })),
  };
}

async function getStats(platform, groupId) {
  const group = String(groupId || '').replace(/\D/g, '');
  const groupSql = group ? ` AND vk_group = ${group}` : '';
  const where = (platform === 'vk' ? 'user_id < 0' : platform === 'tg' ? 'user_id > 0' : 'TRUE') + groupSql;
  const q = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM users WHERE ${where}) AS users_total,
      (SELECT COUNT(*)::int FROM users WHERE blocked AND ${where}) AS users_blocked,
      (SELECT COUNT(*)::int FROM users WHERE last_seen >= NOW() - INTERVAL '1 day' AND ${where}) AS active_day,
      (SELECT COUNT(*)::int FROM users WHERE created_at >= NOW() - INTERVAL '1 day' AND ${where}) AS new_day,
      (SELECT COALESCE(SUM(balance),0)::int FROM users WHERE ${where}) AS balance_total,
      (SELECT COALESCE(SUM(gens),0)::int FROM users WHERE ${where}) AS gens_total,
      (SELECT COALESCE(SUM(spent),0)::int FROM users WHERE ${where}) AS spent_total,
      (SELECT COALESCE(SUM(delta),0)::int FROM history WHERE delta > 0 AND ${where}) AS credited_total,
      (SELECT COUNT(*)::int FROM support_tickets WHERE status = 'open' ${platform === 'vk' ? 'AND user_id < 0' : platform === 'tg' ? 'AND user_id > 0' : ''} ${group ? `AND user_id IN (SELECT user_id FROM users WHERE vk_group = ${group})` : ''}) AS tickets_open
  `);
  return q.rows[0];
}

async function findUser(userId) {
  const res = await pool.query('SELECT user_id, blocked, balance FROM users WHERE user_id = $1', [String(userId)]);
  return res.rows[0] || null;
}

async function getUser(userId) {
  const id = String(userId);
  let res = await pool.query('SELECT * FROM users WHERE user_id = $1', [id]);
  if (res.rows.length === 0) {
    await pool.query(
      'INSERT INTO users (user_id, balance, current_model) VALUES ($1, 0, $2) ON CONFLICT (user_id) DO NOTHING',
      [id, 'flash']
    );
    res = await pool.query('SELECT * FROM users WHERE user_id = $1', [id]);
  }
  return res.rows[0];
}

async function ensureUser(userId, username) {
  const id = String(userId);
  const res = await pool.query('SELECT * FROM users WHERE user_id = $1', [id]);
  if (res.rows.length > 0) {
    if (username) {
      await pool.query('UPDATE users SET username = $2, last_seen = NOW() WHERE user_id = $1', [id, username]);
    }
    return { user: res.rows[0], isNew: false };
  }
  const ins = await pool.query(
    'INSERT INTO users (user_id, balance, current_model, username) VALUES ($1, 0, $2, $3) ON CONFLICT (user_id) DO NOTHING RETURNING *',
    [id, 'flash', username || null]
  );
  const user = ins.rows[0] || (await pool.query('SELECT * FROM users WHERE user_id = $1', [id])).rows[0];
  return { user, isNew: ins.rows.length > 0 };
}

async function getUserBalance(userId) {
  try {
    const user = await getUser(userId);
    return user ? parseInt(user.balance, 10) : 0;
  } catch (err) {
    console.error('❌ getUserBalance error:', err.message);
    return 0;
  }
}

async function isBlocked(userId) {
  try {
    const user = await getUser(userId);
    return !!(user && user.blocked);
  } catch (err) {
    return false;
  }
}

async function setBlocked(userId, blocked) {
  const id = String(userId);
  await getUser(id);
  await pool.query('UPDATE users SET blocked = $1, updated_at = NOW() WHERE user_id = $2', [!!blocked, id]);
  return !!blocked;
}

async function updateBalance(userId, amount, reason) {
  const id = String(userId);
  try {
    await getUser(id);
    const res = await pool.query(
      `WITH updated AS (
         UPDATE users
         SET balance = GREATEST(0, balance + $1), updated_at = NOW()
         WHERE user_id = $2
         RETURNING balance
       )
       INSERT INTO history (user_id, delta, balance, reason)
       SELECT $2::bigint, $1::int, balance, $3 FROM updated
       RETURNING balance`,
      [amount, id, reason || (amount >= 0 ? 'Начисление' : 'Списание')]
    );
    return res.rows[0] ? parseInt(res.rows[0].balance, 10) : null;
  } catch (err) {
    console.error('❌ updateBalance error:', err.message);
    return null;
  }
}

async function debitBalance(userId, amount, reason) {
  const id = String(userId);
  const amt = Math.round(Number(amount));
  if (!(amt > 0)) return { ok: false, error: 'amount' };
  try {
    await getUser(id);
    const res = await pool.query(
      `WITH updated AS (
         UPDATE users
         SET balance = balance - $1, updated_at = NOW()
         WHERE user_id = $2 AND balance >= $1
         RETURNING balance
       )
       INSERT INTO history (user_id, delta, balance, reason)
       SELECT $2::bigint, (-$1)::int, balance, $3 FROM updated
       RETURNING balance`,
      [amt, id, reason || 'Списание']
    );
    if (!res.rows[0]) return { ok: false, error: 'balance' };
    return { ok: true, balance: parseInt(res.rows[0].balance, 10) };
  } catch (err) {
    console.error('❌ debitBalance error:', err.message);
    return { ok: false, error: 'balance' };
  }
}

// Не используется вебхуком.
async function claimPayment(paymentId, userId, credits) {
  const res = await pool.query(
    `INSERT INTO yookassa_payment (payment_id, user_id, credits)
     VALUES ($1, $2, $3)
     ON CONFLICT (payment_id) DO NOTHING
     RETURNING payment_id`,
    [String(paymentId), String(userId), Math.round(Number(credits) || 0)]
  );
  return !!res.rows[0];
}

// Не используется вебхуком.
async function releasePayment(paymentId) {
  await pool.query('DELETE FROM yookassa_payment WHERE payment_id = $1', [String(paymentId)]);
}

async function creditPayment({ paymentId, userId, credits }) {
  const id = String(userId);
  const amount = Math.round(Number(credits) || 0);
  const client = await pool.connect();
  let closed = false;
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL statement_timeout = 8000');
    const ins = await client.query(
      `INSERT INTO yookassa_payment (payment_id, user_id, credits)
       VALUES ($1, $2, $3)
       ON CONFLICT (payment_id) DO NOTHING
       RETURNING payment_id`,
      [String(paymentId), id, amount]
    );
    if (!ins.rows[0]) {
      await client.query('COMMIT');
      closed = true;
      return { fresh: false };
    }
    const updated = await client.query(
      `UPDATE users
       SET balance = balance + $1, updated_at = NOW()
       WHERE user_id = $2
       RETURNING balance`,
      [amount, id]
    );
    if (!updated.rows[0]) {
      const missing = new Error('пользователь не найден');
      missing.code = 'no_user';
      throw missing;
    }
    const balance = parseInt(updated.rows[0].balance, 10);
    await client.query(
      'INSERT INTO history (user_id, delta, balance, reason) VALUES ($1,$2,$3,$4)',
      [id, amount, balance, 'Пополнение ЮKassa']
    );
    await client.query('COMMIT');
    closed = true;
    return { fresh: true, balance };
  } catch (error) {
    if (!closed) {
      try { await client.query('ROLLBACK'); } catch (err) {}
    }
    throw error;
  } finally {
    client.release();
  }
}

const CHARGE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GEN_REFUND_REASON = 'Возврат · генерация не вышла';
const chargeLogSeen = new Set();
const genMarkTimers = new Map();
const GEN_MARK_BUSY = Object.freeze({ busy: true });
let genMarkDelays = [2000, 4000, 8000, 16000, 60000];
let genMarkSlow = 60000;
let genMarkEpoch = 0;
let genRecoveryTimer = null;
let genRecoveryRunning = false;
let genRecoveryDown = false;
let refundScan = null;

function chargeUuid(value) {
  const id = String(value || '').trim();
  if (!CHARGE_UUID.test(id)) {
    const error = new Error('некорректный номер операции');
    error.code = 'charge_id';
    throw error;
  }
  return id;
}

function logCharge(stage, id, amount, error) {
  const code = String(error && error.code || '').replace(/[^\w]/g, '').slice(0, 20);
  const key = `${stage}:${id}:${code}`;
  if (chargeLogSeen.has(key)) return;
  chargeLogSeen.add(key);
  if (chargeLogSeen.size > 400) chargeLogSeen.clear();
  const numeric = Number(amount);
  const sum = amount == null || amount === '' || !Number.isFinite(numeric) ? '' : String(Math.round(numeric));
  console.error(`gen_charge ${stage} id=${id} amount=${sum} code=${code}`);
}

function sameCharge(row, userId, amount, reason) {
  return !!row
    && String(row.user_id) === String(userId)
    && Number(row.amount) === Number(amount)
    && String(row.reason) === String(reason);
}

async function lookupCharge(id) {
  const res = await pool.query(
    `SELECT id::text AS id, user_id::text AS user_id, amount, reason, status,
            xmin::text AS txid
     FROM gen_charge WHERE id = $1`,
    [id]
  );
  return res.rows[0] || null;
}

async function userBalance(userId) {
  const res = await pool.query('SELECT balance FROM users WHERE user_id = $1', [String(userId)]);
  return res.rows[0] ? parseInt(res.rows[0].balance, 10) : null;
}

function connectionBroken(error) {
  if (!error) return false;
  const code = String(error.code || '');
  if (code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'EPIPE' || code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH') return true;
  if (/^08/.test(code) || code === '57P01' || code === '57P02' || code === '57P03') return true;
  const message = String(error.message || '').toLowerCase();
  return message.includes('connection terminated')
    || message.includes('connection ended')
    || message.includes('connection refused')
    || message.includes('client has encountered');
}

function releaseChargeClient(client, error) {
  if (!client) return;
  try {
    if (connectionBroken(error)) client.release(error);
    else client.release();
  } catch (err) {}
}

async function connectCharge(stage, id, amount) {
  try {
    return await pool.connect();
  } catch (error) {
    logCharge(stage, id, amount, error);
    return null;
  }
}

async function confirmBegin(id, userId, amount, reason, inserted, txid) {
  let row = null;
  try {
    row = await lookupCharge(id);
  } catch (error) {
    logCharge('begin-read', id, amount, error);
    return { ok: false, code: 'uncertain' };
  }
  if (!row) {
    return inserted
      ? { ok: false, code: 'rolled_back' }
      : { ok: false, code: 'uncertain' };
  }
  if (!sameCharge(row, userId, amount, reason)) {
    return { ok: false, code: 'mismatch', status: row.status };
  }
  let balance = null;
  try {
    balance = await userBalance(userId);
  } catch (error) {
    logCharge('begin-balance', id, amount, error);
    return { ok: false, code: 'uncertain', status: row.status };
  }
  const owns = Boolean(txid) && String(row.txid) === String(txid);
  if (inserted && owns && row.status === 'open') {
    return { ok: true, created: true, status: 'open', balance, recovered: true };
  }
  return { ok: true, created: false, status: row.status, balance };
}

async function beginGenCharge({ id, userId, amount, reason }) {
  const charge = chargeUuid(id);
  const uid = String(userId);
  const sum = Math.round(Number(amount));
  const why = String(reason || '').trim();
  if (!(sum > 0) || !why) return { ok: false, code: 'amount' };
  try {
    await getUser(uid);
  } catch (error) {
    logCharge('begin-user', charge, sum, error);
    return { ok: false, code: 'uncertain' };
  }
  const client = await connectCharge('begin-connect', charge, sum);
  if (!client) return { ok: false, code: 'uncertain' };
  let inserted = false;
  let txid = null;
  let finished = false;
  let broken = null;
  let pending = null;
  try {
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO gen_charge (id, user_id, amount, reason, status)
       VALUES ($1, $2, $3, $4, 'open')
       ON CONFLICT (id) DO NOTHING
       RETURNING id, xmin::text AS txid`,
      [charge, uid, sum, why]
    );
    if (!ins.rows[0]) {
      const row = (await client.query(
        `SELECT id::text AS id, user_id::text AS user_id, amount, reason, status
         FROM gen_charge WHERE id = $1`,
        [charge]
      )).rows[0];
      await client.query('COMMIT');
      finished = true;
      if (!row || !sameCharge(row, uid, sum, why)) {
        pending = { ok: false, code: row ? 'mismatch' : 'uncertain', status: row && row.status };
      } else {
        pending = { ok: true, created: false, status: row.status, readBalance: true };
      }
    } else {
      inserted = true;
      txid = ins.rows[0].txid;
      const updated = await client.query(
        `UPDATE users
         SET balance = balance - $1, updated_at = NOW()
         WHERE user_id = $2 AND balance >= $1
         RETURNING balance`,
        [sum, uid]
      );
      if (!updated.rows[0]) {
        await client.query('ROLLBACK');
        finished = true;
        pending = { ok: false, code: 'no_credits' };
      } else {
        const balance = parseInt(updated.rows[0].balance, 10);
        await client.query(
          'INSERT INTO history (user_id, delta, balance, reason) VALUES ($1, $2, $3, $4)',
          [uid, -sum, balance, why]
        );
        await client.query('COMMIT');
        finished = true;
        pending = { ok: true, created: true, status: 'open', balance };
      }
    }
  } catch (error) {
    if (!finished) {
      try { await client.query('ROLLBACK'); } catch (err) { broken = err || error; }
    }
    if (connectionBroken(error)) broken = error;
    logCharge('begin', charge, sum, error);
    pending = { confirm: true };
  } finally {
    releaseChargeClient(client, broken);
  }
  if (!pending || pending.confirm) return confirmBegin(charge, uid, sum, why, inserted, txid);
  if (pending.readBalance) {
    try {
      pending.balance = await userBalance(uid);
    } catch (error) {
      logCharge('begin-balance', charge, sum, error);
      return { ok: false, code: 'uncertain', status: pending.status };
    }
    delete pending.readBalance;
  }
  return pending;
}

async function readChargeStatus(client, id) {
  const res = await client.query(
    `SELECT id::text AS id, user_id::text AS user_id, amount, reason, status
     FROM gen_charge WHERE id = $1`,
    [id]
  );
  return res.rows[0] || null;
}

async function markGenStatus(id, fromStatus, toStatus, stage) {
  const charge = chargeUuid(id);
  const client = await connectCharge(stage + '-connect', charge, '');
  if (!client) return { ok: false, code: 'uncertain' };
  let finished = false;
  let broken = null;
  let pending = null;
  let failure = null;
  try {
    await client.query('BEGIN');
    const upd = await client.query(
      `UPDATE gen_charge
       SET status = $2, updated_at = NOW()
       WHERE id = $1 AND status = $3
       RETURNING id::text AS id, amount, user_id::text AS user_id`,
      [charge, toStatus, fromStatus]
    );
    if (upd.rows[0]) {
      await client.query('COMMIT');
      finished = true;
      pending = { ok: true, status: toStatus, amount: Number(upd.rows[0].amount) };
    } else {
      const row = await readChargeStatus(client, charge);
      await client.query('COMMIT');
      finished = true;
      if (!row) pending = { ok: false, code: 'missing' };
      else pending = { ok: row.status === toStatus, status: row.status, amount: Number(row.amount), unchanged: true };
    }
  } catch (error) {
    failure = error;
    if (!finished) {
      try { await client.query('ROLLBACK'); } catch (err) { broken = err || error; }
    }
    if (connectionBroken(error)) broken = error;
    pending = { confirm: true };
  } finally {
    releaseChargeClient(client, broken);
  }
  if (!pending || pending.confirm) {
    try {
      const row = await lookupCharge(charge);
      logCharge(stage, charge, row ? row.amount : '', failure);
      if (!row) return { ok: false, code: 'uncertain' };
      return {
        ok: row.status === toStatus,
        status: row.status,
        amount: Number(row.amount),
        recovered: true
      };
    } catch (err) {
      logCharge(stage, charge, '', failure);
      logCharge(stage + '-read', charge, '', err);
      return { ok: false, code: 'uncertain' };
    }
  }
  return pending;
}

function markGenRefundDue(id) {
  return markGenStatus(id, 'open', 'refund_due', 'refund_due');
}

function markGenSucceeded(id) {
  return markGenStatus(id, 'open', 'succeeded', 'succeeded');
}

async function refundGenCharge(id) {
  const charge = chargeUuid(id);
  const client = await connectCharge('refund-connect', charge, '');
  if (!client) return { ok: false, code: 'uncertain' };
  let finished = false;
  let amount = null;
  let broken = null;
  let pending = null;
  let failure = null;
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      `SELECT id::text AS id, user_id::text AS user_id, amount, reason, status
       FROM gen_charge WHERE id = $1 FOR UPDATE`,
      [charge]
    );
    const row = locked.rows[0];
    if (!row) {
      await client.query('COMMIT');
      finished = true;
      pending = { ok: false, code: 'missing' };
    } else {
      amount = Number(row.amount);
      if (row.status === 'refunded') {
        await client.query('COMMIT');
        finished = true;
        pending = { ok: true, already: true, status: 'refunded', amount };
      } else if (row.status !== 'refund_due') {
        await client.query('COMMIT');
        finished = true;
        pending = { ok: false, code: 'status', status: row.status, amount };
      } else {
        const updated = await client.query(
          `UPDATE users
           SET balance = balance + $1, updated_at = NOW()
           WHERE user_id = $2
           RETURNING balance`,
          [amount, row.user_id]
        );
        if (!updated.rows[0]) {
          const missing = new Error('пользователь не найден');
          missing.code = 'no_user';
          throw missing;
        }
        const balance = parseInt(updated.rows[0].balance, 10);
        await client.query(
          'INSERT INTO history (user_id, delta, balance, reason) VALUES ($1, $2, $3, $4)',
          [row.user_id, amount, balance, GEN_REFUND_REASON]
        );
        const flipped = await client.query(
          `UPDATE gen_charge
           SET status = 'refunded', updated_at = NOW()
           WHERE id = $1 AND status = 'refund_due'
           RETURNING id`,
          [charge]
        );
        if (!flipped.rows[0]) {
          const changed = new Error('статус изменился');
          changed.code = 'status';
          throw changed;
        }
        await client.query('COMMIT');
        finished = true;
        pending = { ok: true, status: 'refunded', balance, amount };
      }
    }
  } catch (error) {
    failure = error;
    if (!finished) {
      try { await client.query('ROLLBACK'); } catch (err) { broken = err || error; }
    }
    if (connectionBroken(error)) broken = error;
    pending = { confirm: true };
  } finally {
    releaseChargeClient(client, broken);
  }
  if (!pending || pending.confirm) {
    logCharge('refund', charge, amount, failure);
    try {
      const row = await lookupCharge(charge);
      if (row && row.status === 'refunded') {
        return { ok: true, already: true, status: 'refunded', amount: Number(row.amount) };
      }
      if (row && row.status === 'refund_due') {
        return { ok: false, code: 'pending', status: 'refund_due', amount: Number(row.amount) };
      }
      if (row) return { ok: false, code: 'status', status: row.status, amount: Number(row.amount) };
    } catch (err) {
      logCharge('refund-read', charge, amount, err);
    }
    return { ok: false, code: 'uncertain' };
  }
  return pending;
}

async function listRefundDue(limit) {
  const size = Math.min(20, Math.max(1, Math.round(Number(limit) || 20)));
  const afterAt = refundScan ? refundScan.at : null;
  const afterId = refundScan ? refundScan.id : null;
  const first = await pool.query(
    `SELECT id::text AS id, amount, created_at::text AS cursor_at
     FROM gen_charge
     WHERE status = 'refund_due'
       AND ($2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::uuid))
     ORDER BY created_at, id
     LIMIT $1`,
    [size, afterAt, afterId]
  );
  let rows = first.rows;
  if (refundScan && rows.length < size) {
    const params = [size - rows.length, afterAt, afterId];
    let exclude = '';
    if (rows.length) {
      exclude = 'AND NOT (id = ANY($4::uuid[]))';
      params.push(rows.map(row => row.id));
    }
    const rest = await pool.query(
      `SELECT id::text AS id, amount, created_at::text AS cursor_at
       FROM gen_charge
       WHERE status = 'refund_due'
         AND (created_at, id) <= ($2::timestamptz, $3::uuid)
         ${exclude}
       ORDER BY created_at, id
       LIMIT $1`,
      params
    );
    rows = rows.concat(rest.rows);
  }
  if (!rows.length) {
    refundScan = null;
    return [];
  }
  const last = rows[rows.length - 1];
  refundScan = { at: last.cursor_at, id: last.id };
  return rows.map(row => ({ id: row.id, amount: Number(row.amount) }));
}

async function settleRefundRows(rows, refund) {
  const out = [];
  for (const row of rows || []) {
    try {
      out.push(await refund(row.id));
    } catch (error) {
      logCharge('recover', row.id, row.amount, error);
      out.push({ ok: false, id: row.id, code: 'error' });
    }
  }
  return out;
}

async function recoverGenRefunds(limit) {
  const rows = await listRefundDue(limit);
  return settleRefundRows(rows, refundGenCharge);
}

function markNeedsRetry(mode, result, paid) {
  if (result && result.code === 'missing') return false;
  if (paid && paid.code === 'missing') return false;
  if (mode === 'succeeded') {
    if (result && result.status === 'succeeded') return false;
    if (result && result.status && result.status !== 'open') return false;
    return true;
  }
  if (result && (result.status === 'succeeded' || result.status === 'refunded')) return false;
  if (paid && (paid.ok || paid.already || paid.status === 'refunded')) return false;
  return true;
}

function scheduleGenMark(id, kind) {
  const charge = chargeUuid(id);
  const mode = kind === 'succeeded' ? 'succeeded' : 'refund_due';
  const key = `${charge}:${mode}`;
  if (genMarkTimers.has(key)) return;
  const epoch = genMarkEpoch;
  let step = 0;
  const arm = (delay) => {
    if (epoch !== genMarkEpoch) return;
    const timer = setTimeout(attempt, delay);
    if (timer.unref) timer.unref();
    genMarkTimers.set(key, timer);
  };
  const attempt = async () => {
    if (epoch !== genMarkEpoch) return;
    genMarkTimers.set(key, GEN_MARK_BUSY);
    let again = true;
    try {
      const api = module.exports;
      if (mode === 'succeeded') {
        const result = await api.markGenSucceeded(charge);
        again = markNeedsRetry(mode, result, null);
      } else {
        const result = await api.markGenRefundDue(charge);
        let paid = null;
        if (result && result.code !== 'missing' && result.status !== 'succeeded' && result.status !== 'refunded' && result.status === 'refund_due') {
          paid = await api.refundGenCharge(charge);
        }
        again = markNeedsRetry(mode, result, paid);
      }
    } catch (error) {
      logCharge(mode, charge, '', error);
    }
    if (epoch !== genMarkEpoch || !genMarkTimers.has(key)) return;
    if (!again) {
      genMarkTimers.delete(key);
      return;
    }
    step += 1;
    const delay = step < genMarkDelays.length ? genMarkDelays[step] : genMarkSlow;
    arm(delay);
  };
  arm(genMarkDelays.length ? genMarkDelays[0] : genMarkSlow);
}

function setGenMarkDelays(list, slow) {
  genMarkDelays = Array.isArray(list) && list.length
    ? list.map(item => Math.max(0, Number(item) || 0))
    : [2000, 4000, 8000, 16000, 60000];
  const pace = Number(slow);
  genMarkSlow = Number.isFinite(pace) && pace >= 0 ? pace : 60000;
}

function clearGenMarks() {
  genMarkEpoch += 1;
  for (const timer of genMarkTimers.values()) {
    if (timer && typeof timer.unref === 'function') clearTimeout(timer);
  }
  genMarkTimers.clear();
}

async function genRecoveryTick() {
  if (genRecoveryRunning) return;
  genRecoveryRunning = true;
  try {
    await recoverGenRefunds(20);
    genRecoveryDown = false;
  } catch (error) {
    if (!genRecoveryDown) {
      logCharge('recover-unavailable', 'batch', '', error);
      genRecoveryDown = true;
    }
  } finally {
    genRecoveryRunning = false;
  }
}

function startGenRefundRecovery() {
  if (genRecoveryTimer) return;
  const timer = setInterval(() => {
    genRecoveryTick().catch(() => {});
  }, 60000);
  if (timer.unref) timer.unref();
  genRecoveryTimer = timer;
  genRecoveryTick().catch(() => {});
}

function stopGenRefundRecovery() {
  if (genRecoveryTimer) clearInterval(genRecoveryTimer);
  genRecoveryTimer = null;
  genRecoveryRunning = false;
}

async function findTelegramUser(raw) {
  const text = String(raw || '').trim();
  if (/^\d{5,20}$/.test(text)) {
    const res = await pool.query('SELECT user_id, blocked FROM users WHERE user_id = $1', [text]);
    return res.rows[0] || null;
  }
  const name = text.replace(/^@+/, '').toLowerCase();
  if (!/^[a-z0-9_]{4,32}$/.test(name)) return null;
  const res = await pool.query(
    `SELECT user_id, blocked FROM users
     WHERE lower(username) = $1 OR lower(username) = $2
     LIMIT 2`,
    ['@' + name, name]
  );
  if (res.rows.length > 1) return { ambiguous: true };
  return res.rows[0] || null;
}

async function creditIncoming({ id, userId, email, credits }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO site_pushes (id, user_id, email, credits)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [id, String(userId), email, credits]
    );
    if (!ins.rows.length) {
      const bal = await client.query('SELECT balance FROM users WHERE user_id = $1', [String(userId)]);
      await client.query('COMMIT');
      return { ok: true, duplicate: true, balance: bal.rows[0] ? parseInt(bal.rows[0].balance, 10) : 0 };
    }
    const res = await client.query(
      `UPDATE users
       SET balance = balance + $1, updated_at = NOW()
       WHERE user_id = $2 AND blocked = false
       RETURNING balance`,
      [credits, String(userId)]
    );
    if (!res.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'Аккаунт в боте не найден или заблокирован' };
    }
    const balance = parseInt(res.rows[0].balance, 10);
    await client.query(
      'INSERT INTO history (user_id, delta, balance, reason) VALUES ($1,$2,$3,$4)',
      [String(userId), credits, balance, `Перенос с сайта · ${email}`]
    );
    await client.query('COMMIT');
    return { ok: true, balance };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    console.error('❌ creditIncoming:', err.message);
    return { ok: false, error: 'Не удалось начислить кредиты в бот' };
  } finally {
    client.release();
  }
}

async function insertSitePull({ id, userId, email, credits }) {
  const res = await pool.query(
    `INSERT INTO site_pulls (id, user_id, email, credits, status)
     VALUES ($1,$2,$3,$4,'pending')
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [id, String(userId), email, credits]
  );
  return { ok: res.rows.length > 0 };
}

async function listPendingPulls(userId) {
  const where = `status IN ('pending', 'refunding')`;
  if (userId) {
    const res = await pool.query(
      `SELECT id, user_id, email, credits, status, created_at
       FROM site_pulls WHERE ${where} AND user_id = $1
       ORDER BY created_at`,
      [String(userId)]
    );
    return res.rows;
  }
  const res = await pool.query(
    `SELECT id, user_id, email, credits, status, created_at
     FROM site_pulls WHERE ${where}
     ORDER BY created_at LIMIT 50`
  );
  return res.rows;
}

async function markSitePull(id, status, fromStatus = 'pending') {
  const res = await pool.query(
    `UPDATE site_pulls SET status = $2 WHERE id = $1 AND status = $3`,
    [id, status, fromStatus]
  );
  return res.rowCount > 0;
}

// Начисляет сумму один раз: повтор того же id не увеличивает баланс.
async function creditSitePull({ id, userId, credits, email }) {
  try {
    await getUser(userId);
  } catch (err) {
    console.error('❌ creditSitePull user:', err.message);
    return { ok: false };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await client.query(
      `UPDATE site_pulls SET status = 'credited' WHERE id = $1 AND status = 'pending' RETURNING id`,
      [id]
    );
    if (!lock.rows.length) {
      const cur = await client.query('SELECT status FROM site_pulls WHERE id = $1', [id]);
      const status = cur.rows[0] ? cur.rows[0].status : '';
      let balance = 0;
      if (status === 'credited') {
        const bal = await client.query('SELECT balance FROM users WHERE user_id = $1', [String(userId)]);
        balance = bal.rows[0] ? parseInt(bal.rows[0].balance, 10) : 0;
      }
      await client.query('COMMIT');
      if (status === 'credited') return { ok: true, already: true, balance };
      return { ok: false, status };
    }
    const res = await client.query(
      `UPDATE users SET balance = balance + $1, updated_at = NOW() WHERE user_id = $2 RETURNING balance`,
      [credits, String(userId)]
    );
    if (!res.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'user' };
    }
    const balance = parseInt(res.rows[0].balance, 10);
    await client.query(
      'INSERT INTO history (user_id, delta, balance, reason) VALUES ($1,$2,$3,$4)',
      [String(userId), credits, balance, `Перенос с сайта · ${email}`]
    );
    await client.query('COMMIT');
    return { ok: true, balance };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    console.error('❌ creditSitePull:', err.message);
    return { ok: false };
  } finally {
    client.release();
  }
}

async function setCurrentModel(userId, model) {
  const id = String(userId);
  try {
    await getUser(id);
    await pool.query(
      'UPDATE users SET current_model = $1, updated_at = NOW() WHERE user_id = $2',
      [model, id]
    );
    return true;
  } catch (err) {
    console.error('❌ setCurrentModel error:', err.message);
    return false;
  }
}

async function getCurrentModel(userId) {
  try {
    const user = await getUser(userId);
    return user ? user.current_model : 'flash';
  } catch (err) {
    return 'flash';
  }
}

async function saveWork(userId, input) {
  const row = worksLib.prepareWork(input);
  if (!row) return null;
  const templateId = numericId(input && input.templateId);
  const ins = await pool.query(
    `INSERT INTO works (user_id, kind, model, prompt, mime, bytes, template_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [String(userId), row.kind, row.model || null, row.prompt || null, row.mime, row.buffer, templateId]
  );
  await pool.query(
    `DELETE FROM works WHERE user_id = $1 AND id NOT IN (
       SELECT id FROM works WHERE user_id = $1 ORDER BY id DESC LIMIT $2
     )`,
    [String(userId), worksLib.KEEP]
  );
  return ins.rows[0].id;
}

async function listWorks(userId, limit = 30) {
  const cap = Math.min(worksLib.KEEP, Math.max(1, Number(limit) || 30));
  const res = await pool.query(
    `SELECT id, kind, model, prompt, template_id, shared_at, created_at
     FROM works WHERE user_id = $1 ORDER BY id DESC LIMIT $2`,
    [String(userId), cap]
  );
  return res.rows;
}

async function getWork(userId, id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  const res = await pool.query(
    'SELECT id, kind, model, prompt, mime, bytes, template_id, shared_at FROM works WHERE id = $1 AND user_id = $2',
    [n, String(userId)]
  );
  return res.rows[0] || null;
}

function numericId(id) {
  const n = String(id || '').replace(/^local:/, '');
  return /^\d+$/.test(n) ? Number(n) : null;
}

async function recentShare(userId) {
  const res = await pool.query(
    `SELECT shared_at FROM works
     WHERE user_id = $1 AND shared_at > NOW() - INTERVAL '10 minutes'
     ORDER BY shared_at DESC LIMIT 1`,
    [String(userId)]
  );
  return res.rows[0] || null;
}

async function claimShare(userId, id) {
  const n = numericId(id);
  if (!n) return false;
  const res = await pool.query(
    `UPDATE works SET shared_at = NOW()
     WHERE id = $1 AND user_id = $2 AND shared_at IS NULL
     RETURNING id`,
    [n, String(userId)]
  );
  return !!res.rows.length;
}

async function releaseShare(userId, id) {
  const n = numericId(id);
  if (!n) return;
  await pool.query(
    'UPDATE works SET shared_at = NULL WHERE id = $1 AND user_id = $2',
    [n, String(userId)]
  );
}

async function listHistory(userId, limit = 40) {
  const res = await pool.query(
    'SELECT id, delta, balance, reason, created_at FROM history WHERE user_id = $1 ORDER BY id DESC LIMIT $2',
    [String(userId), limit]
  );
  return res.rows;
}

async function adminClient(userId) {
  const id = String(userId || '').trim();
  if (!/^-?\d+$/.test(id)) return null;
  const res = await pool.query(
    `SELECT user_id::text AS user_id, COALESCE(username, '') AS username, balance, current_model,
            blocked, COALESCE(gens, 0) AS gens, COALESCE(spent, 0) AS spent,
            created_at, last_seen, vk_group::text AS vk_group
     FROM users WHERE user_id = $1`,
    [id]
  );
  if (!res.rows[0]) return null;
  const homes = await pool.query(
    'SELECT group_id::text AS group_id FROM vk_member WHERE user_id = $1 ORDER BY seen_at DESC',
    [id]
  );
  res.rows[0].groups = homes.rows.map(row => row.group_id).join(',');
  return { user: res.rows[0], history: await listHistory(id, 40) };
}

function audienceSql(audience, params) {
  if (audience === 'vk') return `(audience = 'vk' OR audience = 'all' OR audience IS NULL)`;
  if (audience === 'tg') return `(audience = 'tg' OR audience = 'all' OR audience IS NULL)`;
  if (audience === 'vk-only') return `audience = 'vk'`;
  return '';
}

async function listTemplates(all = false, audience) {
  const parts = [];
  if (!all) parts.push('active = true');
  const gate = audienceSql(audience);
  if (gate) parts.push(gate);
  const where = parts.length ? `WHERE ${parts.join(' AND ')}` : '';
  const order = all ? 'sort ASC, id DESC' : 'sort ASC, id ASC';
  const res = await pool.query(`SELECT * FROM templates ${where} ORDER BY ${order}`);
  return res.rows;
}

function topicNames(value) {
  const seen = new Set();
  const out = [];
  const list = Array.isArray(value) ? value : String(value || '').split(/[,;|]/);
  list.forEach(part => {
    const name = String(part || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const key = name.toLowerCase();
    if (!name || seen.has(key) || out.length >= 80) return;
    seen.add(key);
    out.push(name);
  });
  return out;
}

async function listTopicCatalog() {
  const saved = await getSettings(['template_topics']);
  return topicNames(saved.template_topics);
}

async function rememberTopics(value) {
  const fresh = topicNames(value);
  if (!fresh.length) return listTopicCatalog();
  const current = await listTopicCatalog();
  let changed = false;
  fresh.forEach(name => {
    if (current.some(item => item.toLowerCase() === name.toLowerCase())) return;
    current.push(name);
    changed = true;
  });
  if (changed) await setSetting('template_topics', current.slice(0, 80));
  return current.slice(0, 80);
}

function cleanTopics(value) {
  const seen = new Set();
  const out = [];
  String(value || '').split(/[,;|]/).forEach(part => {
    const name = part.trim().replace(/\s+/g, ' ').slice(0, 40);
    const key = name.toLowerCase();
    if (!name || seen.has(key) || out.length >= 80) return;
    seen.add(key);
    out.push(name);
  });
  return out.join(', ') || null;
}

function cleanTemplateImage(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (s.startsWith('data:image/')) {
    if (s.length > 1500000) {
      const err = new Error('Фото-пример слишком большое. Загрузите картинку поменьше.');
      err.code = 'image';
      throw err;
    }
    return s;
  }
  return s.slice(0, 2000);
}

async function saveTemplate(data) {
  const values = [
    String(data.title || '').trim().slice(0, 120),
    data.category || 'image',
    String(data.prompt || '').trim(),
    data.model || 'nanobanana',
    Math.max(0, Math.round(Number(data.cost) || 0)),
    data.active !== false,
    cleanTemplateImage(data.image),
    data.description ? String(data.description).trim().slice(0, 500) : null,
    true,
    data.formats ? String(data.formats).trim().slice(0, 200) : null,
    Number.isFinite(Number(data.sort)) ? Math.round(Number(data.sort)) : 0,
    String(data.quality || '').trim().slice(0, 40) || null,
    Number(data.duration) > 0 ? Math.round(Number(data.duration)) : null,
    ['tg', 'vk', 'all'].includes(data.audience) ? data.audience : 'all',
    String(data.fields || '').trim().slice(0, 8000) || null,
    cleanTopics(data.topics)
  ];
  if (data.id) {
    const res = await pool.query(
      `UPDATE templates
       SET title=$1, category=$2, prompt=$3, model=$4, cost=$5, active=$6,
           image=$7, description=$8, hide_prompt=$9, formats=$10, sort=$11,
           quality=$12, duration=$13, audience=$14, fields=$15, topics=$16
       WHERE id=$17 RETURNING *`,
      [...values, data.id]
    );
    const saved = res.rows[0];
    try { await rememberTopics(saved && saved.topics); } catch (e) {}
    return saved;
  }
  const res = await pool.query(
    `INSERT INTO templates (title, category, prompt, model, cost, active, image, description, hide_prompt, formats, sort, quality, duration, audience, fields, topics)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    values
  );
  const saved = res.rows[0];
  try { await rememberTopics(saved && saved.topics); } catch (e) {}
  return saved;
}

async function deleteTemplate(id) {
  await pool.query('DELETE FROM templates WHERE id = $1', [id]);
}

const DAY_MSK = `(NOW() AT TIME ZONE 'Europe/Moscow')::date`;

// limit === null — без дневного потолка. Иначе число, включая 0.
async function peekGiga(userId, model, limit) {
  if (limit === null || limit === undefined || limit === '') return { ok: true, unlimited: true, used: 0, limit: null };
  const cap = Math.max(0, Math.round(Number(limit)));
  if (!Number.isFinite(cap)) return { ok: true, unlimited: true, used: 0, limit: null };
  if (cap === 0) return { ok: false, used: 0, limit: 0 };
  const res = await pool.query(
    `SELECT count FROM gigachat_usage WHERE user_id=$1 AND model=$2 AND day=${DAY_MSK}`,
    [String(userId), model]
  );
  const used = res.rows[0] ? Number(res.rows[0].count) : 0;
  return { ok: used < cap, used, limit: cap };
}

// Атомарно занимает слот. При гонке второй запрос не проходит, если потолок уже взят.
async function consumeGiga(userId, model, limit) {
  const before = await peekGiga(userId, model, limit);
  if (before.unlimited || !before.ok) return before;
  const res = await pool.query(
    `INSERT INTO gigachat_usage (user_id, model, day, count)
     VALUES ($1, $2, ${DAY_MSK}, 1)
     ON CONFLICT (user_id, model, day)
     DO UPDATE SET count = gigachat_usage.count + 1
     WHERE gigachat_usage.count < $3
     RETURNING count`,
    [String(userId), model, before.limit]
  );
  if (!res.rows.length) {
    const again = await peekGiga(userId, model, before.limit);
    return { ok: false, used: again.used, limit: before.limit };
  }
  return { ok: true, used: Number(res.rows[0].count), limit: before.limit };
}

async function releaseGiga(userId, model) {
  await pool.query(
    `UPDATE gigachat_usage SET count = GREATEST(0, count - 1)
     WHERE user_id=$1 AND model=$2 AND day=${DAY_MSK} AND count > 0`,
    [String(userId), model]
  );
}

const GEN_FAIL_LABEL = {
  refund_due: 'возврат ожидается',
  refunded: 'возвращено',
  open: 'исход неизвестен'
};
const GEN_FAIL_FRESH_SECONDS = 15 * 60;
const GEN_FAIL_NOTE = 'Общесистемный журнал gen_charge. Это не статистика Telegram, ВК или одного сообщества.';

function genFailLimit(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return 20;
  return Math.min(n, 50);
}

function genFailOffset(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return 0;
  return Math.min(n, 5000);
}

function genFailureScope(query) {
  const input = query || {};
  const group = String(input.group == null ? '' : input.group);
  if (group) {
    if (/^\d+$/.test(group)) return { available: false, reason: 'no_community_column' };
    return { available: false, reason: 'bad_group' };
  }
  const platform = String(input.platform == null ? '' : input.platform);
  if (platform && platform !== 'all') {
    if (platform === 'tg' || platform === 'vk') return { available: false, reason: 'no_platform_column' };
    return { available: false, reason: 'bad_platform' };
  }
  const status = String(input.status || '');
  return {
    available: true,
    scope: 'system',
    status: Object.prototype.hasOwnProperty.call(GEN_FAIL_LABEL, status) ? status : '',
    search: String(input.q || input.search || '').trim().slice(0, 80),
    limit: genFailLimit(input.limit),
    offset: genFailOffset(input.offset)
  };
}

async function listGenFailures(scope, runner) {
  const q = runner || pool;
  const statuses = scope.status ? [scope.status] : ['refund_due', 'refunded', 'open'];
  const params = [statuses, scope.limit, scope.offset, GEN_FAIL_FRESH_SECONDS];
  let where = `status = ANY($1::text[]) AND NOT (status = 'open' AND created_at > NOW() - ($4::int * INTERVAL '1 second'))`;
  if (scope.search) {
    params.push('%' + scope.search.replace(/[\\%_]/g, ch => '\\' + ch) + '%');
    where += ` AND (id::text ILIKE $${params.length} ESCAPE '\\' OR user_id::text ILIKE $${params.length} ESCAPE '\\' OR reason ILIKE $${params.length} ESCAPE '\\')`;
  }
  const res = await q.query(
    `SELECT id::text AS id, user_id::text AS user_id, amount, reason, status, created_at,
            FLOOR(EXTRACT(EPOCH FROM (NOW() - created_at)))::int AS age_seconds
     FROM gen_charge
     WHERE ${where}
     ORDER BY created_at DESC, id DESC
     LIMIT $2 OFFSET $3`,
    params
  );
  return res.rows.map(row => ({
    id: row.id,
    userId: row.user_id,
    amount: Number(row.amount),
    reason: row.reason,
    status: row.status,
    statusLabel: GEN_FAIL_LABEL[row.status] || row.status,
    createdAt: row.created_at,
    ageSeconds: Number(row.age_seconds)
  }));
}

function genFailureRefusal(reason) {
  const known = reason === 'no_community_column' || reason === 'no_platform_column';
  return {
    available: false,
    reason,
    scope: '',
    rows: [],
    scopeNote: known ? 'Для этого разреза колонки нет. Общий журнал здесь не показывается.' : 'Параметр не принят. Строки не показаны.'
  };
}

async function adminGenFailures(query, runner) {
  const scope = genFailureScope(query);
  if (!scope.available) return genFailureRefusal(scope.reason);
  const rows = await listGenFailures(scope, runner);
  return {
    available: true,
    scope: 'system',
    scopeNote: GEN_FAIL_NOTE,
    rows,
    limit: scope.limit,
    offset: scope.offset,
    openHiddenSeconds: GEN_FAIL_FRESH_SECONDS
  };
}

module.exports = {
  initDB,
  getUser,
  ensureUser,
  getSettings,
  setSetting,
  rememberLesson,
  listLessonMemory,
  note,
  listJournal,
  journalSelect,
  JOURNAL_MAX,
  JOURNAL_DAYS,
  touchUser,
  recordGeneration,
  recordGenDuration,
  recentGenDurations,
  createTicket,
  listTickets,
  rememberCommunity,
  communityOf,
  answerTicket,
  supportLatestApp,
  supportGetTicket,
  supportPosts,
  supportAddPost,
  supportFileList,
  supportGetFile,
  supportInsertFile,
  supportLooseFiles,
  supportBindFiles,
  supportDropFile,
  supportCountLoose,
  supportCountFilesToday,
  supportSweepFiles,
  supportMarkRead,
  supportClose,
  supportReopen,
  supportDigest,
  supportPostsAfter,
  supportInGroup,
  recordActivity,
  removeActivity,
  listVkProfiles,
  saveVkProfiles,
  listWeekActivity,
  setMail,
  listUserIds,
  getStats,
  getAnalytics,
  findUser,
  adminClient,
  getUserBalance,
  updateBalance,
  debitBalance,
  claimPayment,
  releasePayment,
  creditPayment,
  beginGenCharge,
  markGenRefundDue,
  markGenSucceeded,
  refundGenCharge,
  genFailureScope,
  adminGenFailures,
  recoverGenRefunds,
  settleRefundRows,
  scheduleGenMark,
  setGenMarkDelays,
  clearGenMarks,
  startGenRefundRecovery,
  stopGenRefundRecovery,
  findTelegramUser,
  creditIncoming,
  insertSitePull,
  listPendingPulls,
  markSitePull,
  creditSitePull,
  setCurrentModel,
  getCurrentModel,
  isBlocked,
  setBlocked,
  saveWork,
  listWorks,
  getWork,
  recentShare,
  claimShare,
  releaseShare,
  listHistory,
  listTemplates,
  listTopicCatalog,
  rememberTopics,
  saveTemplate,
  deleteTemplate,
  peekGiga,
  consumeGiga,
  releaseGiga,
  getDonutSurvey,
  saveDonutSurvey,
  setVkMode,
  getVkMode,
  setVkDialog,
  getVkDialog,
  claimLegacyVkMode,
  listCourseChat,
  addCourseChat,
  clearCourseChat,
  listCourseMarks,
  addCourseMark,
  removeCourseMark,
  clearDonutSurvey,
  recordDonut,
  listDonutLog,
  getAssistantDon,
  listAssistantDons,
  listAssistantDrops,
  clearAssistantDrop,
  setAssistantCourse,
  latestDonutAmount,
  upsertAssistantDon,
  listAssistantCommunities,
  saveAssistantCommunity,
  saveAssistantReply,
  markAssistantCommunity,
  markAssistantOwner,
  deleteAssistantCommunity,
  scheduleAssistantPurge,
  clearAssistantPurge,
  clearAssistantPurgeGroup,
  listDueAssistantCommunities,
  saveAssistantSetup,
  getAssistantSetup,
  listAssistantSetups,
  countOpenAssistantSetups,
  addAssistantSetupNote,
  listAssistantSetupNotes,
  closeAssistantSetup,
  pool,
};
