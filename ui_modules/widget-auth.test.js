require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const { startWebApp } = require('./webapp_server');

const GROUP = '230706467';
const SECRET = 'widget-auth-secret';

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

function post(server, urlPath, body) {
    const payload = JSON.stringify(body);
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1',
            port: server.address().port,
            path: urlPath,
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
                resolve({ status: res.statusCode, body: parsed });
            });
        });
        req.on('error', reject);
        req.end(payload);
    });
}

function signed(fields) {
    const pairs = Object.keys(fields).sort().map(key => `${key}=${fields[key]}`).join('&');
    const sign = crypto.createHmac('sha256', process.env.VK_APP_SECRET).update(pairs).digest('base64url');
    return Object.assign({ sign }, fields);
}

function launch(role, group) {
    const fields = {
        vk_app_id: '54901511',
        vk_group_id: group || GROUP,
        vk_user_id: '82156740'
    };
    if (role) fields.vk_viewer_group_role = role;
    return signed(fields);
}

test('кнопки сообщества принимает только подписанный администратор своего сообщества', async () => {
    const previous = process.env.VK_APP_SECRET;
    process.env.VK_APP_SECRET = SECRET;
    const server = await listen(startWebApp({ listen: false }));
    const key = 'short-key';
    try {
        const bare = await post(server, '/api/vk/widget', { group_id: GROUP, token: key, ids: {} });
        assert.equal(bare.status, 403);

        const identity = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: {} }, launch('')));
        assert.equal(identity.status, 403);

        const member = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: {} }, launch('member')));
        assert.equal(member.status, 403);

        const moder = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: {} }, launch('moder')));
        assert.equal(moder.status, 403);

        const other = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: {} }, launch('admin', '214554778')));
        assert.equal(other.status, 403);

        const forged = launch('admin');
        forged.sign = 'not-a-signature';
        const fake = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: {} }, forged));
        assert.equal(fake.status, 403);

        const added = launch('');
        added.vk_viewer_group_role = 'admin';
        const unsignedRole = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: {} }, added));
        assert.equal(unsignedRole.status, 403);

        const editor = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: {} }, launch('editor')));
        assert.equal(editor.status, 400);
        assert.match(editor.body.error, /ключ/i);

        const keptMember = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: { chat: '1_2' }, keep: true }, launch('member')));
        assert.equal(keptMember.status, 403);
        const kept = await post(server, '/api/vk/widget', Object.assign({ group_id: GROUP, token: key, ids: { chat: '1_2' }, keep: true }, launch('editor')));
        assert.equal(kept.status, 400);
        assert.match(kept.body.error, /ключ/i);

        const picture = await post(server, '/api/vk/widget-image', { name: 'chat', token: key, group_id: GROUP });
        assert.equal(picture.status, 403);
        const pictureAdmin = await post(server, '/api/vk/widget-image', Object.assign({ name: 'chat', token: key, group_id: GROUP }, launch('admin')));
        assert.equal(pictureAdmin.status, 400);
        assert.match(pictureAdmin.body.error, /ключ/i);
    } finally {
        if (previous == null) delete process.env.VK_APP_SECRET;
        else process.env.VK_APP_SECRET = previous;
        await new Promise(resolve => server.close(resolve));
    }
});
