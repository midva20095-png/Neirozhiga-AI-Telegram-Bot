'use strict';

// Память текстового чата как на сайте.
// Клиент отдаёт последние 8 реплик; если первая реплика пользователя длиннее 700 символов, она тоже остаётся.
// Google на сервере берёт не больше 30 реплик. GigaChat и DeepSeek держат хвост до 3500 символов.
// Модели с оплатой по факту, кроме уже работающего Gemini 4 Neon, берут до 3 пар за 24 часа и 6000 байт.

const neon = require('./neon');

function clean(history) {
    const out = [];
    for (const item of history || []) {
        if (!item || typeof item !== 'object') continue;
        const text = String(item.text || '').trim();
        if (!text) continue;
        out.push({ role: item.role === 'user' ? 'user' : 'model', text, at: Number(item.at) || 0 });
    }
    return out;
}

function modelHist(history) {
    const h = clean(history);
    if (h.length <= 8) return h;
    const longFirst = h[0] && h[0].role === 'user' && h[0].text.length > 700;
    const tail = h.slice(-8);
    return longFirst ? [h[0]].concat(tail) : tail;
}

function googleContents(history) {
    return modelHist(history).slice(-30).map(item => ({
        role: item.role === 'user' ? 'user' : 'model',
        parts: [{ text: item.text }]
    }));
}

function chatTurns(prompt, history, limit) {
    const turns = [];
    for (const item of modelHist(history)) {
        const role = item.role === 'user' ? 'user' : 'assistant';
        if (turns.length && turns[turns.length - 1].role === role) {
            turns[turns.length - 1].content = (turns[turns.length - 1].content + '\n' + item.text).trim();
        } else turns.push({ role, content: item.text });
    }
    const question = String(prompt || '').trim();
    if (question && !(turns.length && turns[turns.length - 1].role === 'user' && turns[turns.length - 1].content === question)) {
        if (turns.length && turns[turns.length - 1].role === 'user') {
            turns[turns.length - 1].content = (turns[turns.length - 1].content + '\n' + question).trim();
        } else turns.push({ role: 'user', content: question });
    }
    const kept = [];
    let size = 0;
    const cap = Number(limit) > 0 ? Number(limit) : 3500;
    for (const turn of turns.slice().reverse()) {
        let content = turn.content;
        if (size >= cap && kept.length) break;
        const room = cap - size;
        if (content.length > room) content = content.slice(-room);
        if (!content) continue;
        kept.push({ role: turn.role, content });
        size += content.length;
    }
    kept.reverse();
    while (kept.length && kept[0].role !== 'user') kept.shift();
    return kept;
}

function pairs(history) {
    const out = [];
    let pending = null;
    for (const item of modelHist(history)) {
        if (item.role === 'user') pending = item;
        else if (pending) {
            out.push({ question: pending.text, answer: item.text, at: item.at || pending.at || Date.now() });
            pending = null;
        }
    }
    return neon.memory(out);
}

async function install(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS text_chat_memory (
        user_id BIGINT NOT NULL, room TEXT NOT NULL, messages JSONB NOT NULL DEFAULT '[]',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(user_id, room))`);
}

async function load(pool, uid, room) {
    if (!pool || !room) return [];
    const row = (await pool.query('SELECT messages FROM text_chat_memory WHERE user_id=$1 AND room=$2', [String(uid), room])).rows[0];
    return clean(row && row.messages);
}

async function save(pool, uid, room, messages) {
    if (!pool || !room) return;
    await pool.query(`INSERT INTO text_chat_memory(user_id, room, messages, updated_at)
        VALUES($1,$2,$3::jsonb, now())
        ON CONFLICT (user_id, room) DO UPDATE SET messages=excluded.messages, updated_at=now()`,
        [String(uid), room, JSON.stringify(clean(messages).slice(-40))]);
}

async function remember(pool, uid, room, question, answer) {
    const messages = await load(pool, uid, room);
    const at = Date.now();
    messages.push({ role: 'user', text: String(question || '').trim(), at });
    messages.push({ role: 'model', text: String(answer || '').trim(), at });
    await save(pool, uid, room, messages);
}

async function reset(pool, uid, room) {
    if (!pool || !room) return;
    await pool.query('DELETE FROM text_chat_memory WHERE user_id=$1 AND room=$2', [String(uid), room]);
}

module.exports = { modelHist, googleContents, chatTurns, pairs, install, load, save, remember, reset };
