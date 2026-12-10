require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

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
    const host = html.slice(html.indexOf("if (msg.type === 'ny-widget-show')"), html.indexOf("if (msg.type === 'ny-user-ask')"));
    const result = html.slice(html.indexOf("VKWebAppShowCommunityWidgetPreviewBoxResult"), html.indexOf('WidgetPreviewBoxFailed'));
    assert.match(place, /placingCovers/);
    assert.match(place, /ny-widget-show/);
    assert.match(place, /Установить/);
    assert.doesNotMatch(place, /Кнопки стоят на странице/);
    assert.doesNotMatch(place, /Окно ВК открыто/);
    assert.doesNotMatch(place, /\/api\/vk\/widget'/);
    assert.doesNotMatch(place, /vk\.com/);
    assert.ok(place.indexOf('nyPost({ type: \'ny-widget-show\'') < place.indexOf('pin.disabled = true'));
    assert.ok(place.indexOf('if (coverPreview)') < place.indexOf('askCommunityToken'));
    assert.match(host, /window\.top/);
    assert.match(host, /VKWebAppShowCommunityWidgetPreviewBox/);
    assert.match(host, /type: 'cover_list'/);
    assert.match(host, /type: 'vk-connect'/);
    assert.match(host, /sendTime: Date\.now\(\)/);
    assert.match(host, /postMessage/);
    assert.doesNotMatch(host, /vkBridge\.send/);
    assert.doesNotMatch(host, /result === true/);
    assert.match(result, /ny-widget-result/);
    assert.doesNotMatch(result, /ny-widget-preview/);
    assert.doesNotMatch(html, /Окно ВК открыто/);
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
    assert.match(cab, /Кафедра/);
    assert.match(cab, /Моё сообщество/);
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

test('первая установка идёт окном ВК, ключ пишется после обновления', () => {
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const route = server.slice(server.indexOf("app.post('/api/vk/widget'"), server.indexOf("app.get('/api/vk/me'"));
    assert.match(route, /needsInstallPreview\(error\)/);
    assert.match(route, /status\(404\)/);
    assert.ok(route.indexOf('publishCover') < route.indexOf('needsInstallPreview'));
    assert.ok(route.indexOf('needsInstallPreview') < route.indexOf('setSetting'));
    const refresh = fs.readFileSync(path.join(__dirname, '../core/vk.js'), 'utf8');
    const widgetRefresh = refresh.slice(refresh.indexOf('async function ensureCommunityWidget'), refresh.indexOf('module.exports'));
    assert.match(widgetRefresh, /if \(!id \|\| isBananaCommunity\(id\)\) return;/);
    assert.doesNotMatch(widgetRefresh, /needsInstallPreview|status\(404\)|PreviewBox/);
});

test('команда установки уходит в окно ВК и result true не считается установкой', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const start = html.indexOf('function vkSend');
    const script = html.slice(start, html.indexOf('</script>', start));
    const packets = [];
    const told = [];
    const parent = { postMessage(data){ packets.push(['parent', data]); } };
    const top = { postMessage(data){ packets.push(['top', data]); } };
    const listeners = [];
    const sandbox = {
        window: {
            parent: parent,
            top: top,
            dispatchEvent(event){ told.push(event && event.data); },
            addEventListener(type, fn){ listeners.push([type, fn]); },
            vkBridge: { send(){ return Promise.resolve({ result: true }); } }
        },
        location: { search: '?vk_group_id=233239057', hash: '', href: 'https://vk.ru/app54901511' },
        URLSearchParams,
        MessageEvent
    };
    sandbox.vkBridge = sandbox.window.vkBridge;
    sandbox.window.window = sandbox.window;
    vm.runInNewContext(script, sandbox);
    sandbox.window.__nyHost({
        type: 'ny-widget-show',
        group_id: 233239057,
        code: 'return {"title":"НейроЯга","rows":[{"cover_id":"233239057_1","button":"Написать","button_url":"https://vk.ru/write-233239057"}]};'
    });
    assert.deepEqual(packets.map(item => item[0]), ['top']);
    const packet = packets[0][1];
    assert.equal(packet.handler, 'VKWebAppShowCommunityWidgetPreviewBox');
    assert.equal(packet.type, 'vk-connect');
    assert.equal(packet.params.group_id, 233239057);
    assert.equal(packet.params.type, 'cover_list');
    assert.match(packet.params.code, /cover_id/);
    assert.equal(typeof packet.sendTime, 'number');
    assert.equal(told.length, 0);

    const nested = { postMessage(data){ packets.push(['nested', data]); } };
    sandbox.window.top = nested;
    sandbox.window.__nyHost({ type: 'ny-widget-show', group_id: '214554778', code: 'return {"rows":[{"cover_id":"1_2"}]};' });
    assert.equal(packets[1][0], 'nested');
    assert.equal(packets[1][1].params.group_id, 214554778);

    listeners.filter(item => item[0] === 'message').forEach(item => item[1]({
        data: {
            type: 'VKWebAppShowCommunityWidgetPreviewBoxResult',
            data: { result: true }
        }
    }));
    assert.equal(told.at(-1).type, 'ny-widget-result');
    assert.equal(told.at(-1).result, true);

    listeners.filter(item => item[0] === 'message').forEach(item => item[1]({
        data: {
            type: 'VKWebAppShowCommunityWidgetPreviewBoxFailed',
            data: { error_type: 'client_error', error_data: { error_code: 4, error_reason: 'user denied' } }
        }
    }));
    assert.equal(told.at(-1).type, 'ny-widget-fail');
    assert.equal(told.at(-1).error_type, 'client_error');
    assert.equal(told.at(-1).error_code, 4);
    assert.equal(told.at(-1).reason, 'user denied');
});
