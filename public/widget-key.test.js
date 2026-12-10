require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const db = require('../core/db');
const widget = require('../core/vk-widget');
const vk = require('../core/vk');
const { startWebApp } = require('../ui_modules/webapp_server');

const GROUPS = ['230706467', '214554778', '233239057'];

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

function post(server, body) {
    const payload = JSON.stringify(body);
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1',
            port: server.address().port,
            path: '/api/vk/widget',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
            }
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let parsed = {};
                try { parsed = JSON.parse(text); } catch (e) { parsed = { raw: text }; }
                resolve({ status: res.statusCode, body: parsed, text });
            });
        });
        req.on('error', reject);
        req.end(payload);
    });
}

test('новая установка сохраняет ключ всех сообществ только после обновления, автообновление его читает', async () => {
    const envNames = ['VK_GROUP_ID', 'VK_GROUP_TOKEN', 'VK_GROUP_ID_2', 'VK_GROUP_TOKEN_2', 'VK_GROUP_ID_3', 'VK_GROUP_TOKEN_3'];
    const savedEnv = {};
    envNames.forEach(name => { savedEnv[name] = process.env[name]; });
    process.env.VK_GROUP_ID = GROUPS[0];
    process.env.VK_GROUP_TOKEN = 'community-key-one';
    process.env.VK_GROUP_ID_2 = GROUPS[1];
    process.env.VK_GROUP_TOKEN_2 = 'community-key-two';
    process.env.VK_GROUP_ID_3 = GROUPS[2];
    process.env.VK_GROUP_TOKEN_3 = 'community-key-three';
    const settings = new Map();
    const updates = [];
    const original = {
        getSettings: db.getSettings,
        setSetting: db.setSetting,
        note: db.note,
        uploadCover: widget.uploadCover,
        defaultCover: widget.defaultCover,
        publishCover: widget.publishCover,
        checkCommunityToken: vk.checkCommunityToken
    };
    db.getSettings = async keys => {
        const out = {};
        keys.forEach(key => { if (settings.has(key)) out[key] = settings.get(key); });
        return out;
    };
    db.setSetting = async (key, value) => { settings.set(key, value); };
    db.note = async () => {};
    let images = 0;
    widget.uploadCover = async () => { images += 1; return '7_' + images; };
    widget.defaultCover = async () => Buffer.from('cover');
    widget.publishCover = async (token, code) => {
        updates.push({ token: String(token), code: String(code) });
        if (String(token).startsWith('missing-widget')) {
            const error = new Error('Разрешите приложению кнопки сообщества.');
            error.vkCode = 15;
            throw error;
        }
        return true;
    };
    vk.checkCommunityToken = async (token, groupId) => ({ id: String(groupId).replace(/\D/g, ''), name: 'Сообщество' });
    const logs = [];
    const log = console.log;
    const err = console.error;
    console.log = (...args) => { logs.push(args.map(String).join(' ')); };
    console.error = (...args) => { logs.push(args.map(String).join(' ')); };
    const server = await listen(startWebApp({ listen: false }));
    try {
        const missing = 'missing-widget-token-0001';
        const denied = await post(server, {
            token: missing,
            group_id: GROUPS[2],
            ids: { chat: '1_2', rate: '3_4', shop: '5_6' }
        });
        assert.equal(denied.status, 404);
        assert.equal(settings.has('vk_widget_' + GROUPS[2]), false);
        assert.equal(denied.text.includes(missing), false);
        for (const id of GROUPS) {
            const token = 'app-widget-token-' + id + '-ok';
            const before = updates.length;
            const saved = await post(server, {
                token,
                group_id: id,
                ids: { chat: '1_2', rate: '3_4', shop: '5_6' }
            });
            assert.equal(saved.status, 200);
            assert.equal(saved.body.ok, true);
            assert.equal(settings.get('vk_widget_' + id).token, token);
            assert.equal(updates.length, before + 1);
            assert.equal(updates[before].token, token);
            const refreshAt = updates.length;
            await vk.ensureCommunityWidget(id);
            assert.equal(updates.length, refreshAt + 1);
            assert.equal(updates[refreshAt].token, token);
            assert.match(updates[refreshAt].code, new RegExp('write-' + id));
            assert.equal(logs.some(line => line.includes(token)), false);
        }
    } finally {
        console.log = log;
        console.error = err;
        await new Promise(resolve => server.close(resolve));
        db.getSettings = original.getSettings;
        db.setSetting = original.setSetting;
        db.note = original.note;
        widget.uploadCover = original.uploadCover;
        widget.defaultCover = original.defaultCover;
        widget.publishCover = original.publishCover;
        vk.checkCommunityToken = original.checkCommunityToken;
        envNames.forEach(name => {
            if (savedEnv[name] == null) delete process.env[name];
            else process.env[name] = savedEnv[name];
        });
    }
});
