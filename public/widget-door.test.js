require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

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

function cabinet(html) {
    const src = ['esc', 'launchParam', 'vkGroupId', 'inVkApp', 'isVk', 'bananaApp', 'vkAdmin', 'settingsRef', 'communitySettings', 'openCommunitySettings', 'viewMenu', 'viewCab']
        .map(name => grab(html, name))
        .join('\n');
    return new Function('window', 'location', `
        let token = '';
        let userId = '';
        let tab = 'gen';
        let me = { balance: 12 };
        let widgetPics = {};
        let showSetup = false;
        ${src}
        return { vkAdmin, communitySettings, openCommunitySettings, viewMenu, viewCab, state: function(){ return { tab: tab, showSetup: showSetup }; } };
    `);
}

test('настройки сообщества открывают прежний экран кнопок', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const launch = html.slice(html.indexOf("if (data.type === 'ny-launch')"), html.indexOf("if (data.type === 'ny-group'"));
    assert.match(launch, /window\.__vkLaunch = launchBag/);
    assert.match(launch, /openCommunitySettings\(\)/);
    assert.match(launch, /if \(settings\) draw\(\)/);
    const loadAt = html.indexOf('async function load()');
    const load = html.slice(loadAt, html.indexOf('function applyGoal', loadAt));
    assert.match(load, /!communitySettings\(\)/);
    assert.match(load, /openCommunitySettings\(\)/);
    const place = grab(html, 'placeCovers');
    const finish = grab(html, 'finishCoverPreview');
    assert.match(place, /placingCovers/);
    assert.match(place, /ny-widget-show/);
    assert.match(place, /Установить/);
    assert.match(place, /только это ставит кнопки на страницу/);
    assert.match(place, /ny_widget_install/);
    assert.match(place, /target = '_top'/);
    assert.ok(place.indexOf('communitySettings()') < place.indexOf('ny-widget-show'));
    assert.match(load, /keepWidgetInstall\(\)/);
    assert.match(load, /!coverPreview/);
    assert.match(place, /publishCovers/);
    assert.ok(place.indexOf('publishCovers') < place.indexOf('Кнопки стоят на странице'));
    assert.ok(place.indexOf('Кнопки стоят на странице') < place.indexOf('status !== 404'));
    assert.doesNotMatch(place, /\/api\/vk\/widget'/);
    assert.doesNotMatch(place, /vk\.com/);
    assert.ok(place.indexOf('if (coverPreview)') < place.indexOf('askCommunityToken'));
    assert.match(finish, /Окно ВК открыто/);
    assert.match(finish, /на странице сообщества кнопок не будет/);
    assert.match(finish, /publishCovers/);
    const code = grab(html, 'coverCode');
    assert.match(code, /vk\.ru\/write-/);
    assert.match(code, /vk\.ru\/app54901511_-/);
    assert.doesNotMatch(code, /vk\.com/);

    const location = { search: '', hash: '' };
    const window = { __nyApi: 'https://example.test' };
    const api = cabinet(html)(window, location);
    window.__vkLaunch = {
        sign: 'bridge-sign',
        vk_user_id: '82156740',
        vk_group_id: '230706467',
        vk_viewer_group_role: 'admin',
        vk_ref: 'community_installed_app_settings'
    };
    assert.equal(api.vkAdmin(), true);
    assert.equal(api.communitySettings(), true);
    assert.equal(api.openCommunitySettings(), true);
    assert.deepEqual(api.state(), { tab: 'menu', showSetup: true });
    const menu = api.viewMenu();
    assert.match(menu, /door-chat/);
    assert.match(menu, /door-rate/);
    assert.match(menu, /door-shop/);
    assert.match(menu, /Поставить на страницу/);
    assert.match(menu, /Кнопки на странице сообщества/);
    const cab = api.viewCab();
    assert.doesNotMatch(cab, /Кафедра/);
    assert.doesNotMatch(cab, /Моё сообщество/);
    assert.match(cab, /Кнопки сообщества/);
    assert.match(cab, /Чат, шаблоны, рейтинг и магазин — внизу/);

    window.__vkLaunch.vk_ref = 'group_menu';
    assert.equal(api.communitySettings(), false);
    assert.equal(api.openCommunitySettings(), false);

    window.__vkLaunch.vk_ref = 'community_installed_app_settings';
    window.__vkLaunch.vk_viewer_group_role = 'member';
    assert.equal(api.communitySettings(), true);
    assert.equal(api.openCommunitySettings(), false);

    window.__vkLaunch.vk_viewer_group_role = '';
    assert.equal(api.openCommunitySettings(), true);
    assert.deepEqual(api.state(), { tab: 'menu', showSetup: true });

    window.__vkLaunch = {
        sign: 'bridge-sign',
        vk_user_id: '82156740',
        vk_group_id: '230706467'
    };
    const hashed = cabinet(html)(window, { search: '', hash: '#community_installed_app_settings' });
    assert.equal(hashed.communitySettings(), true);
    assert.equal(hashed.openCommunitySettings(), true);

    window.__vkLaunch.vk_viewer_group_role = 'admin';
    window.__vkLaunch.vk_ref = 'community_installed_app_settings"+hrefparams';
    assert.equal(api.communitySettings(), true);
    assert.equal(api.openCommunitySettings(), true);

    window.__vkLaunch = { vk_user_id: '82156740', vk_group_id: '230706467', vk_viewer_group_role: 'admin', vk_ref: 'community_installed_app_settings' };
    assert.equal(api.vkAdmin(), false);
    assert.equal(api.openCommunitySettings(), false);
});

test('обычный вход администратора остаётся чатом, три кнопки на месте', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const location = { search: '?vk_viewer_group_role=editor&vk_group_id=214554778&vk_user_id=1', hash: '' };
    const window = { __nyApi: 'https://example.test' };
    const api = cabinet(html)(window, location);
    assert.equal(api.vkAdmin(), true);
    assert.equal(api.communitySettings(), false);
    assert.equal(api.openCommunitySettings(), false);
    assert.deepEqual(api.state(), { tab: 'gen', showSetup: false });
    const menu = api.viewMenu();
    assert.match(menu, /door-chat/);
    assert.match(menu, /door-rate/);
    assert.match(menu, /door-shop/);
    const spaced = cabinet(html)({ __nyApi: 'https://example.test' }, {
        search: '?vk_ref=' + encodeURIComponent('community_installed_app_settings" hrefparams') + '&vk_viewer_group_role=admin&vk_group_id=233239057&vk_user_id=1',
        hash: ''
    });
    assert.equal(spaced.communitySettings(), true);
    assert.equal(spaced.openCommunitySettings(), true);
    const banana = spaced.viewMenu();
    assert.match(banana, /door-chat/);
    assert.match(banana, /door-rate/);
    assert.match(banana, /door-shop/);
    assert.match(banana, /Поставить на страницу/);
});

test('черновик кнопок открывается на странице приложения и не в панели настроек', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const src = ['launchParam', 'vkGroupId', 'settingsRef', 'communitySettings', 'keepWidgetInstall'].map(name => grab(html, name)).join('\n');
    const run = new Function('window', 'location', 'sessionStorage', `
        let tab = 'gen';
        let showSetup = false;
        let coverPreview = null;
        ${src}
        return { keepWidgetInstall, state: function(){ return { tab: tab, showSetup: showSetup, coverPreview: coverPreview }; } };
    `);
    const store = {};
    const sessionStorage = {
        getItem: function(key){ return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
        setItem: function(key, value){ store[key] = String(value); },
        removeItem: function(key){ delete store[key]; }
    };
    const draft = JSON.stringify({ groupId: '233239057', code: 'return {"title":"НейроЯга"};', at: Date.now() });
    store.ny_widget_install = draft;
    const settings = run({ __nyApi: 'https://example.test' }, { search: '?vk_group_id=233239057&vk_ref=community_installed_app_settings', hash: '' }, sessionStorage);
    assert.equal(settings.keepWidgetInstall(), false);
    assert.equal(store.ny_widget_install, draft);
    const page = run({ __nyApi: 'https://example.test' }, { search: '?vk_group_id=233239057', hash: '' }, sessionStorage);
    assert.equal(page.keepWidgetInstall(), true);
    assert.equal(store.ny_widget_install, undefined);
    assert.deepEqual(page.state(), {
        tab: 'menu',
        showSetup: true,
        coverPreview: { groupId: '233239057', code: 'return {"title":"НейроЯга"};', ids: {}, token: '' }
    });
    store.ny_widget_install = draft;
    const other = run({ __nyApi: 'https://example.test' }, { search: '?vk_group_id=214554778', hash: '' }, sessionStorage);
    assert.equal(other.keepWidgetInstall(), false);
    assert.equal(store.ny_widget_install, draft);
});

test('первая установка идёт окном ВК, ключ пишется после обновления', () => {
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const route = server.slice(server.indexOf("app.post('/api/vk/widget'"), server.indexOf("app.get('/api/vk/me'"));
    assert.match(route, /needsInstallPreview\(error\)/);
    assert.match(route, /status\(404\)/);
    assert.ok(route.indexOf('publishCover') < route.indexOf('needsInstallPreview'));
    assert.ok(route.indexOf('needsInstallPreview') < route.indexOf('setSetting'));
    assert.doesNotMatch(route, /isBananaCommunity/);
    assert.match(route, /communityList\(\)\.some\(item => item\.id === checked\.id\)/);
    assert.match(route, /setSetting\(`vk_widget_\$\{checked\.id\}`, \{ token \}\)/);
    const refresh = fs.readFileSync(path.join(__dirname, '../core/vk.js'), 'utf8');
    const widgetRefresh = refresh.slice(refresh.indexOf('async function ensureCommunityWidget'), refresh.indexOf('module.exports'));
    assert.match(widgetRefresh, /if \(!id\) return;/);
    assert.doesNotMatch(widgetRefresh, /isBananaCommunity/);
    assert.doesNotMatch(widgetRefresh, /needsInstallPreview|status\(404\)|PreviewBox/);
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const publish = grab(html, 'publishCovers');
    const place = grab(html, 'placeCovers');
    const finish = grab(html, 'finishCoverPreview');
    assert.match(publish, /\/api\/vk\/widget'/);
    assert.match(place, /publishCovers/);
    assert.match(place, /status !== 404/);
    assert.match(finish, /publishCovers/);
    assert.match(finish, /Окно ВК открыто/);
    assert.doesNotMatch(finish, /boxShown/);
    const boot = refresh.slice(refresh.indexOf('async function startVk'), refresh.indexOf('function widgetSettingKey'));
    assert.match(boot, /ensureCommunityWidget\(item\.id\)\.catch/);
    assert.doesNotMatch(boot, /isBananaCommunity/);
});

test('ключ новой установки не попадает в адрес и сохраняется после обновления, не после окна', async () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    function grabRunnable(name) {
        const asyncMark = 'async function ' + name;
        const mark = html.includes(asyncMark) ? asyncMark : 'function ' + name;
        const start = html.indexOf(mark);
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
    const src = ['settingsRef', 'launchParam', 'vkGroupId', 'communitySettings', 'coverCode', 'clearCoverTimer', 'publishCovers', 'placeCovers', 'keepWidgetInstall', 'finishCoverPreview']
        .map(name => grabRunnable(name))
        .join('\n');
    const token = 'community-app-widget-token';
    const ids = { chat: '1_2', rate: '3_4', shop: '5_6' };
    const calls = [];
    let mode = 'ok';
    const store = {};
    const sessionStorage = {
        getItem: function(key){ return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
        setItem: function(key, value){ store[key] = String(value); },
        removeItem: function(key){ delete store[key]; }
    };
    const els = {};
    let href = '';
    const document = {
        getElementById: function(id){ return els[id] || (els[id] = { textContent: '', disabled: false }); },
        createElement: function(){ return { set href(value){ href = value; }, get href(){ return href; }, target: '', click: function(){} }; },
        body: { appendChild: function(){} }
    };
    const fetch = async function(url, options){
        calls.push({ url: String(url), body: options && options.body });
        if (String(url).indexOf('/api/vk/widget-image') >= 0) {
            return { ok: true, status: 200, json: async function(){ return { id: '1_2' }; } };
        }
        if (mode === 'deny') return { ok: false, status: 404, json: async function(){ return { error: 'Подтвердите кнопки в окне ВК.' }; } };
        return { ok: true, status: 200, json: async function(){ return { ok: true }; } };
    };
    const run = new Function('window', 'location', 'sessionStorage', 'document', 'fetch', `
        let tab = 'menu';
        let showSetup = true;
        let placingCovers = false;
        let coverPreview = null;
        let coverTimer = 0;
        let coverFinishing = false;
        const widgetPics = { chat: '', rate: '', shop: '' };
        const posted = [];
        function nyPost(msg){ posted.push(msg); }
        function askCommunityToken(){ return Promise.resolve('community-app-widget-token'); }
        ${src}
        return {
            placeCovers: placeCovers,
            finishCoverPreview: finishCoverPreview,
            keepWidgetInstall: keepWidgetInstall,
            clearCoverTimer: clearCoverTimer,
            setPreview: function(value){ coverPreview = value; },
            preview: function(){ return coverPreview; },
            posted: function(){ return posted; }
        };
    `);
    const settingsWindow = {
        __nyApi: 'https://example.test',
        __vkLaunch: { sign: 's', vk_user_id: '1', vk_group_id: '233239057', vk_ref: 'community_installed_app_settings', vk_viewer_group_role: 'admin' }
    };
    const settings = run(settingsWindow, { search: '?vk_group_id=233239057&vk_ref=community_installed_app_settings', hash: '' }, sessionStorage, document, fetch);
    settings.setPreview({ token: token, groupId: '233239057', ids: ids, code: 'return {"title":"НейроЯга"};' });
    await settings.placeCovers();
    assert.equal(href, 'https://vk.ru/app54901511_-233239057#widget-install');
    assert.equal(href.includes(token), false);
    const draft = JSON.parse(store.ny_widget_install);
    assert.equal(draft.token, token);
    assert.deepEqual(draft.ids, ids);
    assert.equal(calls.length, 0);

    const page = run(
        { __nyApi: 'https://example.test', __vkLaunch: { sign: 's', vk_user_id: '1', vk_group_id: '233239057' } },
        { search: '?vk_group_id=233239057', hash: '' },
        sessionStorage,
        document,
        fetch
    );
    assert.equal(page.keepWidgetInstall(), true);
    assert.equal(page.preview().token, token);
    assert.equal(store.ny_widget_install, undefined);
    const beforeWindow = calls.length;
    await page.placeCovers();
    page.clearCoverTimer();
    assert.equal(calls.length, beforeWindow);
    assert.equal(page.posted().length, 1);
    assert.equal(page.posted()[0].type, 'ny-widget-show');
    mode = 'deny';
    await page.finishCoverPreview(true);
    const widgetCalls = calls.filter(function(call){ return call.url === '/api/vk/widget'; });
    assert.equal(widgetCalls.length, 1);
    const denied = JSON.parse(widgetCalls[0].body);
    assert.equal(denied.token, token);
    assert.equal(denied.group_id, '233239057');
    assert.equal(page.preview().token, token);
    assert.match(els.submsg.textContent, /Окно ВК открыто/);
    assert.doesNotMatch(els.submsg.textContent, /Кнопки стоят/);
    assert.equal(els.submsg.textContent.includes(token), false);
    await new Promise(function(resolve){ setTimeout(resolve, 0); });
    assert.equal(calls.filter(function(call){ return call.url === '/api/vk/widget'; }).length, 1);
    mode = 'ok';
    await page.finishCoverPreview(true);
    assert.equal(calls.filter(function(call){ return call.url === '/api/vk/widget'; }).length, 2);
    assert.equal(page.preview(), null);
    assert.match(els.submsg.textContent, /Кнопки стоят на странице сообщества/);
    assert.equal(els.submsg.textContent.includes(token), false);
});

test('уже установленный виджет сохраняет ключ одним обновлением и не открывает окно', async () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    function grabRunnable(name) {
        const asyncMark = 'async function ' + name;
        const mark = html.includes(asyncMark) ? asyncMark : 'function ' + name;
        const start = html.indexOf(mark);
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
    const src = ['launchParam', 'vkGroupId', 'coverCode', 'clearCoverTimer', 'publishCovers', 'placeCovers'].map(name => grabRunnable(name)).join('\n');
    const calls = [];
    const posted = [];
    const token = 'community-app-widget-token';
    const fetch = async function(url, options){
        calls.push({ url: String(url), body: options && options.body });
        if (String(url).indexOf('/api/vk/widget-image') >= 0) return { ok: true, status: 200, json: async function(){ return { id: '1_2' }; } };
        return { ok: true, status: 200, json: async function(){ return { ok: true }; } };
    };
    const run = new Function('window', 'location', 'document', 'fetch', 'posted', `
        let placingCovers = false;
        let coverPreview = null;
        let coverTimer = 0;
        const widgetPics = { chat: '', rate: '', shop: '' };
        function nyPost(msg){ posted.push(msg); }
        function askCommunityToken(){ return Promise.resolve('${token}'); }
        ${src}
        return { placeCovers: placeCovers, preview: function(){ return coverPreview; } };
    `);
    const els = {};
    const document = {
        getElementById: function(id){ return els[id] || (els[id] = { textContent: '', disabled: false }); },
        body: { appendChild: function(){} }
    };
    const api = run({ __vkLaunch: { sign: 's', vk_user_id: '1', vk_group_id: '214554778' } }, { search: '?vk_group_id=214554778', hash: '' }, document, fetch, posted);
    await api.placeCovers();
    const saved = calls.filter(function(call){ return call.url === '/api/vk/widget'; });
    assert.equal(saved.length, 1);
    const body = JSON.parse(saved[0].body);
    assert.equal(body.token, token);
    assert.equal(body.group_id, '214554778');
    assert.equal(body.ids.chat, '1_2');
    assert.equal(api.preview(), null);
    assert.equal(posted.length, 0);
    assert.match(els.submsg.textContent, /Кнопки стоят на странице сообщества/);
    assert.equal(els.submsg.textContent.includes(token), false);
    await api.placeCovers();
    assert.equal(calls.filter(function(call){ return call.url === '/api/vk/widget'; }).length, 2);
});
