require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { localTestUrl, adoptTestUrl, assertConnectedTestDatabase } = require('../core/test-db-guard');

const DB_URL = process.env.GEN_CHARGE_DATABASE_URL || '';
const skipDb = localTestUrl(DB_URL) ? false : 'нет локального GEN_CHARGE_DATABASE_URL на gen_charge_test';
const HOME = '900000111';
const OTHER = '900000222';
const SIGNED = '900000333';
const BANANA = '233239057';
const VIEWER = '-910660010';
const STRANGER = '-910660011';
const OTHER_FACE = '-910660020';
const PLACES = [
    { id: '-910660001', name: 'Золото', photo: 'https://sun9-1.userapi.com/impg/gold.jpg', hits: 3 },
    { id: '-910660002', name: 'Серебро', photo: 'https://sun9-2.userapi.com/impg/silver.jpg', hits: 2 },
    { id: '-910660003', name: 'Бронза', photo: 'https://sun9-3.userapi.com/impg/bronze.jpg', hits: 1 }
];

function grab(html, name) {
    const mark = 'function ' + name;
    const start = html.indexOf(mark);
    if (start < 0) throw new Error(name);
    let depth = 0;
    for (let i = html.indexOf('{', start); i < html.length; i++) {
        if (html[i] === '{') depth++;
        else if (html[i] === '}') {
            depth--;
            if (depth === 0) return html.slice(start, i + 1);
        }
    }
    throw new Error(name);
}

function cabinetFns(html) {
    const src = ['launchFields', 'withCommunity', 'communitySearch', 'esc', 'faceHtml', 'podiumFace']
        .map(name => grab(html, name))
        .join('\n');
    return new Function('window', 'location', src + '\nreturn { launchFields, communitySearch, faceHtml, podiumFace };');
}

test('запрос магазина берёт подпись запуска, которую приложение уже получило', () => {
    const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const adopt = html.slice(html.indexOf('async function adoptVkLaunch'), html.indexOf('function askVkUserToken'));
    assert.match(adopt, /window\.__vkLaunch = bag/);
    const location = { search: '', hash: '' };
    const window = {};
    const api = cabinetFns(html)(window, location);
    window.__vkLaunch = {
        sign: 'bridge-sign',
        vk_user_id: '82156740',
        vk_app_id: '54901511',
        vk_group_id: '214554778',
        vk_platform: 'mobile_iphone'
    };
    const query = new URLSearchParams(api.communitySearch({ group: '214554778' }));
    assert.equal(query.get('sign'), 'bridge-sign');
    assert.equal(query.get('vk_group_id'), '214554778');
    assert.equal(query.get('vk_user_id'), '82156740');
    assert.equal(query.get('group'), '214554778');
    location.search = '?vk_user_id=82156740&vk_app_id=54901511&vk_group_id=230706467&sign=page-sign';
    const page = new URLSearchParams(api.communitySearch({ group: '230706467' }));
    assert.equal(page.get('sign'), 'page-sign');
    assert.equal(page.get('vk_group_id'), '230706467');
});

test('первые три места рейтинга показывают фото своих участников', () => {
    const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const api = cabinetFns(html)({}, { search: '', hash: '' });
    const gold = api.podiumFace({ photo: PLACES[0].photo, name: PLACES[0].name });
    const silver = api.faceHtml({ photo: PLACES[1].photo, name: PLACES[1].name });
    const bronze = api.podiumFace({ photo: PLACES[2].photo, name: PLACES[2].name });
    assert.match(gold, /<img class="ava" src="https:\/\/sun9-1\.userapi\.com\/impg\/gold\.jpg"/);
    assert.match(silver, /<img class="ava" src="https:\/\/sun9-2\.userapi\.com\/impg\/silver\.jpg"/);
    assert.match(bronze, /<img class="ava" src="https:\/\/sun9-3\.userapi\.com\/impg\/bronze\.jpg"/);
    assert.match(api.podiumFace({ photo: '', name: 'Анна' }), /class="letter"/);
    assert.match(api.faceHtml({ photo: 'https://evil.example/a.jpg', name: 'Анна' }), /class="ava letter"/);
    assert.match(html, /\.podium \.ava/);
});

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

function ask(server, method, urlPath, token) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1',
            port: server.address().port,
            path: urlPath,
            method,
            headers: token ? { 'x-user-token': token } : {}
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let body = {};
                try { body = JSON.parse(text); } catch (e) { body = { raw: text }; }
                resolve({ status: res.statusCode, body });
            });
        });
        req.on('error', reject);
        req.end();
    });
}

function signLaunch(fields) {
    const pairs = Object.keys(fields).sort().map(key => `${key}=${fields[key]}`).join('&');
    const sign = crypto.createHmac('sha256', process.env.VK_APP_SECRET).update(pairs).digest('base64url');
    const params = new URLSearchParams();
    Object.keys(fields).forEach(key => params.set(key, fields[key]));
    params.set('sign', sign);
    return params;
}

test('магазин открывается по подписанному запуску и по уже проверенному сообществу', { skip: skipDb }, async () => {
    adoptTestUrl(DB_URL);
    const previousSecret = process.env.VK_APP_SECRET;
    process.env.VK_APP_SECRET = 'shop-open-secret';
    const db = require('../core/db');
    const auth = require('../core/auth');
    const activity = require('../core/activity');
    const { startWebApp } = require('./webapp_server');
    const server = await listen(startWebApp({ listen: false }));
    const ids = [VIEWER, STRANGER, OTHER_FACE, ...PLACES.map(row => row.id)];
    try {
        await assertConnectedTestDatabase({ query: (sql, params) => db.pool.query(sql, params) });
        await db.initDB();
        for (const id of ids) await db.ensureUser(id, `vk:${id.replace(/^-/, '')}`);
        await db.rememberCommunity(VIEWER, HOME);
        await db.pool.query('UPDATE users SET vk_group = 0 WHERE user_id = $1', [STRANGER]);
        for (const row of PLACES) {
            await db.saveVkProfiles([{ userId: row.id, name: row.name, photo: row.photo }]);
            for (let hit = 0; hit < row.hits; hit++) {
                await db.recordActivity(row.id, 'bot', `shop-open-${row.id}-${hit}`, 1, HOME);
            }
        }
        const token = auth.signUserId(VIEWER);
        const stranger = auth.signUserId(STRANGER);
        const shop = await ask(server, 'GET', `/api/shop?group=${HOME}`, token);
        assert.equal(shop.status, 200);
        assert.equal(shop.body.vk, true);
        assert.equal(Array.isArray(shop.body.items), true);
        const swapped = await ask(server, 'GET', `/api/shop?group=${OTHER}`, token);
        assert.equal(swapped.status, 400);
        assert.equal(swapped.body.error, 'Нет сообщества');
        const unbound = await ask(server, 'GET', `/api/shop?group=${HOME}`, stranger);
        assert.equal(unbound.status, 400);
        await db.pool.query('UPDATE users SET balance = 40 WHERE user_id = $1', [VIEWER]);
        await db.rememberCommunity(VIEWER, OTHER);
        await db.saveVkProfiles([{ userId: OTHER_FACE, name: 'Чужой', photo: 'https://sun9-9.userapi.com/impg/other.jpg' }]);
        await db.recordActivity(OTHER_FACE, 'bot', 'shop-open-other-face', 1, OTHER);
        await db.pool.query(
            `INSERT INTO vk_shop_item (group_id, title, body, price, stock, visible)
             VALUES ($1, 'shop-open-home', '', 10, -1, TRUE), ($2, 'shop-open-other', '', 10, -1, TRUE)`,
            [HOME, OTHER]
        );
        const kept = await db.pool.query('SELECT balance::int AS balance FROM users WHERE user_id = $1', [VIEWER]);
        assert.equal(kept.rows.length, 1);
        assert.equal(kept.rows[0].balance, 40);
        const homeShop = await ask(server, 'GET', `/api/shop?group=${HOME}`, token);
        const otherShop = await ask(server, 'GET', `/api/shop?group=${OTHER}`, token);
        assert.equal(homeShop.status, 200);
        assert.equal(otherShop.status, 200);
        assert.deepEqual(homeShop.body.items.map(item => item.title), ['shop-open-home']);
        assert.deepEqual(otherShop.body.items.map(item => item.title), ['shop-open-other']);
        const unnamedShop = await ask(server, 'GET', '/api/shop', token);
        assert.equal(unnamedShop.status, 400);
        assert.equal(unnamedShop.body.error, 'Нет сообщества');
        const homeRate = await ask(server, 'GET', `/api/rating?group=${HOME}`, token);
        const otherRate = await ask(server, 'GET', `/api/rating?group=${OTHER}`, token);
        const unnamedRate = await ask(server, 'GET', '/api/rating', token);
        assert.equal(homeRate.body.rows.some(row => String(row.photo).includes('other.jpg')), false);
        assert.equal(homeRate.body.rows[0].photo, PLACES[0].photo);
        assert.equal(otherRate.body.vk, true);
        assert.equal(otherRate.body.rows.some(row => String(row.photo).includes('gold.jpg')), false);
        assert.equal(otherRate.body.rows.some(row => String(row.photo).includes('other.jpg')), true);
        assert.equal(unnamedRate.status, 200);
        assert.equal(unnamedRate.body.vk, false);
        assert.deepEqual(unnamedRate.body.rows, []);
        const fields = {
            vk_access_token_settings: '',
            vk_app_id: '54901511',
            vk_are_notifications_enabled: '0',
            vk_group_id: SIGNED,
            vk_platform: 'desktop_web',
            vk_user_id: VIEWER.replace(/^-/, '')
        };
        const signed = signLaunch(fields);
        signed.set('group', SIGNED);
        const opened = await ask(server, 'GET', `/api/shop?${signed.toString()}`, token);
        assert.equal(opened.status, 200);
        assert.equal(opened.body.vk, true);
        const forged = signLaunch(fields);
        forged.set('group', HOME);
        const rejected = await ask(server, 'GET', `/api/shop?${forged.toString()}`, token);
        assert.equal(rejected.status, 400);
        const LINES = '230706467';
        const CLUB = '214554778';
        await db.pool.query(
            `INSERT INTO vk_shop_item (group_id, title, body, price, stock, visible)
             VALUES ($1, 'shop-open-lines', '', 10, -1, TRUE),
                    ($2, 'shop-open-club', '', 10, -1, TRUE),
                    ($3, 'shop-open-banana', '', 10, -1, TRUE)`,
            [LINES, CLUB, BANANA]
        );
        await db.recordActivity(PLACES[0].id, 'bot', 'shop-open-lines-act', 5, LINES);
        await db.recordActivity(PLACES[1].id, 'bot', 'shop-open-club-act', 5, CLUB);
        await db.recordActivity(PLACES[2].id, 'bot', 'shop-open-banana-act', 5, BANANA);
        const own = {
            [LINES]: { shop: 'shop-open-lines', photo: 'gold.jpg' },
            [CLUB]: { shop: 'shop-open-club', photo: 'silver.jpg' },
            [BANANA]: { shop: 'shop-open-banana', photo: 'bronze.jpg' }
        };
        for (const group of [LINES, CLUB, BANANA]) {
            await db.rememberCommunity(VIEWER, group);
            const openedShop = await ask(server, 'GET', `/api/shop?group=${group}`, token);
            const openedRate = await ask(server, 'GET', `/api/rating?group=${group}`, token);
            assert.equal(openedShop.status, 200, group);
            assert.equal(openedRate.status, 200, group);
            assert.equal(openedRate.body.vk, true, group);
            assert.deepEqual(openedShop.body.items.map(item => item.title), [own[group].shop]);
            assert.equal(openedRate.body.rows.some(row => String(row.photo).includes(own[group].photo)), true, group);
            for (const other of [LINES, CLUB, BANANA]) {
                if (other === group) continue;
                assert.equal(openedShop.body.items.some(item => item.title === own[other].shop), false, group);
                assert.equal(openedRate.body.rows.some(row => String(row.photo).includes(own[other].photo)), false, group);
            }
        }
        await db.rememberCommunity(VIEWER, HOME);
        const rating = await ask(server, 'GET', `/api/rating?group=${HOME}`, token);
        assert.equal(rating.status, 200);
        assert.equal(rating.body.vk, true);
        assert.equal(rating.body.week, activity.monthRange(new Date()).label);
        assert.deepEqual(rating.body.rules, activity.POINTS);
        assert.deepEqual(rating.body.rows.slice(0, 3).map(row => ({ name: row.name, photo: row.photo })), PLACES.map(row => ({
            name: row.name,
            photo: row.photo
        })));
    } finally {
        await db.pool.query(`DELETE FROM vk_shop_item WHERE title LIKE 'shop-open-%'`);
        await db.pool.query('DELETE FROM vk_activity WHERE object_key LIKE $1', ['shop-open-%']);
        await db.pool.query('DELETE FROM vk_profiles WHERE user_id = ANY($1::bigint[])', [ids]);
        await db.pool.query('DELETE FROM vk_member WHERE user_id = ANY($1::bigint[])', [ids]);
        await db.pool.query('DELETE FROM users WHERE user_id = ANY($1::bigint[])', [ids]);
        if (previousSecret == null) delete process.env.VK_APP_SECRET;
        else process.env.VK_APP_SECRET = previousSecret;
        await new Promise(resolve => server.close(resolve));
    }
});
