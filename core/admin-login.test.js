require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function auth() {
    return require('./auth');
}

function initData(userId) {
    const token = process.env.BOT_TOKEN;
    const authDate = String(Math.floor(Date.now() / 1000));
    const user = JSON.stringify({ id: userId, first_name: 'Админ' });
    const pairs = [['auth_date', authDate], ['user', user]].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
    const hash = crypto.createHmac('sha256', secret).update(pairs.map(pair => pair.join('=')).join('\n')).digest('hex');
    return new URLSearchParams({ auth_date: authDate, user, hash }).toString();
}

function req(body, ip) {
    return { body, headers: { 'x-forwarded-for': ip }, socket: { remoteAddress: '10.0.0.8' } };
}

test('слабый, короткий и пустой пароль не пускает, вход через Telegram остаётся', () => {
    process.env.BOT_TOKEN = 'login-test-token';
    process.env.ADMIN_ID = '5943987954';
    const box = auth();
    box.resetLoginFails();
    for (const value of ['', 'admin123', 'Password', 'qwerty123', '12345678']) {
        if (value) process.env.ADMIN_PASSWORD = value;
        else delete process.env.ADMIN_PASSWORD;
        const out = box.loginResult(req({ password: value || 'admin123' }, '1.1.1.1'), 1_000);
        assert.equal(out.status, 503, value || 'пусто');
        assert.equal(out.error, 'Пароль входа не настроен или слишком простой');
        assert.equal(box.passwordStartupWarning(), '');
    }
    process.env.ADMIN_PASSWORD = 'short-pass1';
    const warning = box.passwordStartupWarning();
    assert.match(warning, /короче 12/);
    assert.equal(warning.includes('short-pass1'), false);
    const short = box.loginResult(req({ password: 'short-pass1' }, '1.1.1.2'), 2_000);
    assert.ok(short.token);
    process.env.ADMIN_PASSWORD = 'long-enough-password';
    assert.equal(box.passwordStartupWarning(), '');
    const telegram = box.loginResult(req({ initData: initData(5943987954), password: 'не-тот' }, '1.1.1.1'), 3_000);
    assert.ok(telegram.token);
    const stranger = box.loginResult(req({ initData: initData(1) }, '1.1.1.1'), 3_000);
    assert.equal(stranger.token, undefined);
});

test('длина пароля 7, 8, 11, 12 и 13 решает вход и предупреждение', () => {
    process.env.BOT_TOKEN = 'login-test-token';
    const box = auth();
    box.resetLoginFails();
    const lengths = [
        { password: 'abcdefg', length: 7, gate: 'off', warning: false },
        { password: 'abcdefgh', length: 8, gate: 'short', warning: true },
        { password: 'abcdefghijk', length: 11, gate: 'short', warning: true },
        { password: 'abcdefghijkl', length: 12, gate: 'ok', warning: false },
        { password: 'abcdefghijklm', length: 13, gate: 'ok', warning: false }
    ];
    lengths.forEach((item, index) => {
        assert.equal(item.password.length, item.length);
        process.env.ADMIN_PASSWORD = item.password;
        assert.equal(box.passwordGate(), item.gate);
        const warning = box.passwordStartupWarning();
        if (item.warning) {
            assert.match(warning, /короче 12/);
            assert.equal(warning.includes(item.password), false);
        } else {
            assert.equal(warning, '');
        }
        const out = box.loginResult(req({ password: item.password }, '5.5.5.' + index), 20_000 + index);
        if (item.gate === 'off') {
            assert.equal(out.status, 503);
            assert.equal(out.token, undefined);
        } else {
            assert.ok(out.token);
            assert.equal(out.status, undefined);
        }
    });
    for (const weak of ['qwertyuiop', 'задайте-длинный-пароль']) {
        process.env.ADMIN_PASSWORD = weak;
        assert.ok(weak.length >= 8);
        assert.equal(box.passwordGate(), 'off');
        assert.equal(box.passwordStartupWarning(), '');
        const out = box.loginResult(req({ password: weak }, '5.5.5.9'), 30_000);
        assert.equal(out.status, 503);
        assert.equal(out.token, undefined);
    }
});

test('пять ошибок с одного адреса дают 429, успешный пароль сбрасывает счётчик', () => {
    process.env.BOT_TOKEN = 'login-test-token';
    process.env.ADMIN_PASSWORD = 'long-enough-password';
    const box = auth();
    box.resetLoginFails();
    const now = 10_000_000;
    const call = (password, ip, at) => box.loginResult(req({ password }, ip), at);
    for (let i = 0; i < 4; i++) assert.equal(call('нет', '8.8.8.8', now).status, 401);
    const blocked = call('нет', '8.8.8.8', now + 1);
    assert.equal(blocked.status, 429);
    assert.match(blocked.error, /подождите \d+ минут/);
    assert.equal(call('long-enough-password', '8.8.8.8', now + 2).status, 429);
    assert.ok(call('long-enough-password', '9.9.9.9', now + 3).token);
    box.resetLoginFails();
    assert.equal(call('нет', '8.8.8.8', now).status, 401);
    assert.equal(call('нет', '8.8.8.8', now).status, 401);
    assert.ok(call('long-enough-password', '8.8.8.8', now).token);
    for (let i = 0; i < 4; i++) assert.equal(call('нет', '8.8.8.8', now).status, 401);
    assert.equal(call('нет', '8.8.8.8', now + LOGIN_LATER()).status, 401);
    const chain = { headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3' }, socket: { remoteAddress: '10.0.0.1' } };
    delete process.env.ADMIN_PROXY_HOPS;
    assert.equal(box.clientAddress(chain), '3.3.3.3');
    process.env.ADMIN_PROXY_HOPS = '2';
    assert.equal(box.clientAddress(chain), '2.2.2.2');
    process.env.ADMIN_PROXY_HOPS = '3';
    assert.equal(box.clientAddress(chain), '1.1.1.1');
    delete process.env.ADMIN_PROXY_HOPS;
    assert.equal(box.clientAddress({ headers: {}, socket: { remoteAddress: '::ffff:10.1.1.1' } }), '10.1.1.1');
    box.resetLoginFails();
    box.loginResult(req({ password: 'нет' }, '7.7.7.1'), now);
    box.loginResult(req({ password: 'нет' }, '7.7.7.2'), now);
    assert.equal(box.loginFailCount(), 2);
    box.loginResult(req({ password: 'нет' }, '7.7.7.3'), now + LOGIN_LATER());
    assert.equal(box.loginFailCount(), 1);
});

function LOGIN_LATER() {
    return 10 * 60 * 1000 + 5;
}

test('токен по паролю живёт сутки, токен Telegram — семь дней', () => {
    process.env.BOT_TOKEN = 'login-test-token';
    process.env.ADMIN_ID = '5943987954';
    process.env.ADMIN_PASSWORD = 'long-enough-password';
    const box = auth();
    box.resetLoginFails();
    const now = Math.floor(Date.now() / 1000);
    const password = box.loginResult(req({ password: 'long-enough-password' }, '4.4.4.4'), Date.now());
    const telegram = box.loginResult(req({ initData: initData(5943987954) }, '4.4.4.4'), Date.now());
    assert.ok(box.verifyAdminToken(password.token, now + box.PASSWORD_TOKEN_TTL_SEC - 5));
    assert.equal(box.verifyAdminToken(password.token, now + box.PASSWORD_TOKEN_TTL_SEC + 5), null);
    assert.ok(box.verifyAdminToken(telegram.token, now + 2 * 24 * 3600));
    assert.equal(box.verifyAdminToken(telegram.token, now + box.ADMIN_TOKEN_TTL_SEC + 5), null);
    const oldBody = password.token.split('.')[0];
    const oldSig = crypto.createHmac('sha256', 'admin:' + process.env.BOT_TOKEN).update(oldBody).digest('base64url');
    assert.equal(box.verifyAdminToken(oldBody + '.' + oldSig, now), null);
    const userLink = box.signUserId(880000000123);
    const fileLink = box.signFileToken(880000000123, 42, now);
    process.env.ADMIN_PASSWORD = 'another-long-password';
    assert.equal(box.verifyAdminToken(password.token, now), null);
    assert.ok(box.verifyAdminToken(telegram.token, now));
    assert.equal(box.verifyUserToken(userLink), '880000000123');
    assert.equal(box.verifyFileToken(fileLink, 42, now), '880000000123');
    const renewed = box.loginResult(req({ password: 'another-long-password' }, '4.4.4.5'), Date.now());
    assert.ok(box.verifyAdminToken(renewed.token, now));
    delete process.env.ADMIN_PASSWORD;
    assert.equal(box.verifyAdminToken(renewed.token, now), null);
    assert.ok(box.verifyAdminToken(telegram.token, now));
    assert.equal(box.verifyUserToken(userLink), '880000000123');
    assert.equal(box.verifyFileToken(fileLink, 42, now), '880000000123');
    process.env.ADMIN_PASSWORD = 'long-enough-password';
    for (let i = 0; i < 5; i++) box.loginResult(req({ password: 'нет' }, '4.4.4.4'), Date.now());
    assert.ok(box.loginResult(req({ initData: initData(5943987954) }, '4.4.4.4'), Date.now()).token);
});

test('поиск журнала не вклеивает запрос в текст SQL', () => {
    const result = spawnSync(process.execPath, ['-e', `
        const assert = require('node:assert/strict');
        const db = require('./core/db');
        const query = db.journalSelect(999, { kind: 'pay', q: "100%_'секрет'", before: '40' });
        assert.equal(query.params.at(-1), 200);
        assert.deepEqual(query.params.slice(0, 3), ['pay', "%100!%!_'секрет'%", 40]);
        assert.equal(query.text.includes('секрет'), false);
        assert.match(query.text, /kind = \\\$1 AND message ILIKE \\\$2 ESCAPE '!' AND id < \\\$3/);
        const plain = db.journalSelect();
        assert.deepEqual(plain.params, [80]);
        assert.equal(plain.text.includes('WHERE'), false);
        db.pool.end();
    `], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, DATABASE_URL: 'postgresql://credit_test:credit_test@localhost:5432/login_test' },
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('вход и журнал в коде не пишут пароль и помнят место после 401', () => {
    const root = path.join(__dirname, '..');
    const login = fs.readFileSync(path.join(root, 'core', 'auth.js'), 'utf8');
    const page = fs.readFileSync(path.join(root, 'public', 'admin.html'), 'utf8');
    const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    assert.equal(login.includes("ADMIN_PASSWORD || 'admin123'"), false);
    assert.match(login, /'admin123'/);
    assert.equal(example.includes('admin123'), false);
    assert.equal(readme.includes('admin123'), false);
    assert.equal(example.includes('ADMIN_PASSWORD=задайте-длинный-пароль'), true);
    assert.match(page, /r\.status===401\)\{ logout\(true\)/);
    assert.match(page, /onclick="logout\(\)"/);
    assert.equal(page.includes("sessionStorage.removeItem('ny_admin_place')"), true);
    const loginFn = page.slice(page.indexOf('async function login()'), page.indexOf('function logout('));
    assert.equal(loginFn.includes('ny_admin_place'), false);
    assert.match(page, /id="journalMore"/);
    assert.match(page, /Показать ещё/);
    const server = fs.readFileSync(path.join(root, 'ui_modules', 'webapp_server.js'), 'utf8');
    const route = server.slice(server.indexOf("app.post('/api/admin/login'"), server.indexOf("app.get('/api/admin/me'"));
    assert.equal(route.includes('note('), false);
    assert.equal(route.includes('console.'), false);
    assert.match(route, /auth\.loginResult\(req\)/);
});

test('postgres: журнал хранит 7 дней в пределах лимита строк и фильтруется', { skip: require('./test-db-guard').liveSkip() }, () => {
    const result = spawnSync(process.execPath, ['core/journal-login.live.js'], {
        cwd: path.join(__dirname, '..'),
        env: require('./test-db-guard').liveChildEnv(),
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
});
