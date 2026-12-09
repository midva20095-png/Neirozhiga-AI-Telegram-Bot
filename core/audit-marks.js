'use strict';

const IDS = ['bot', 'ai', 'money', 'delivery', 'app', 'support', 'security', 'backup'];

function keyFor(platform, group) {
    const place = platform === 'tg' || platform === 'vk' || platform === 'all' ? platform : '';
    const id = String(group || '').replace(/\D/g, '');
    if (!place) return '';
    if (id && place !== 'vk') return '';
    return 'audit:' + place + ':' + (place === 'vk' ? id : '');
}

function clean(input) {
    const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const out = {};
    IDS.forEach(id => {
        const row = src[id];
        if (!row || typeof row !== 'object') return;
        if (row.state !== 'pass' && row.state !== 'fail') return;
        const note = String(row.note || '').replace(/\s+/g, ' ').trim().slice(0, 240);
        const at = Date.parse(row.at);
        if (!note || !Number.isFinite(at)) return;
        out[id] = { state: row.state, note, at: new Date(at).toISOString(), source: 'admin' };
    });
    return out;
}

function read(value) {
    let data = value;
    if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch (error) { return {}; }
    }
    if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch (error) { return {}; }
    }
    return clean(data);
}

module.exports = { IDS, keyFor, clean, read };
