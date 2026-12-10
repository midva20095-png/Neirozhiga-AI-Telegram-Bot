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
    const src = ['esc', 'launchParam', 'vkGroupId', 'inVkApp', 'isVk', 'bananaApp', 'vkAdmin', 'communitySettings', 'openCommunitySettings', 'coverCode', 'viewMenu', 'viewCab']
        .map(name => grab(html, name))
        .join('\n');
    return new Function('window', 'location', `
        let token = '';
        let userId = '';
        let tab = 'gen';
        let me = { balance: 12 };
        let widgetPics = {};
        let showSetup = true;
        ${src}
        return { vkAdmin, bananaApp, communitySettings, openCommunitySettings, coverCode, viewMenu, viewCab, state: function(){ return { tab: tab, showSetup: showSetup }; } };
    `);
}

test('настройки виджетов читают роль из подписанного запуска', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const launch = html.slice(html.indexOf("if (data.type === 'ny-launch')"), html.indexOf("if (data.type === 'ny-group'"));
    assert.match(launch, /window\.__vkLaunch = launchBag/);
    assert.match(launch, /openCommunitySettings\(\)/);
    assert.match(launch, /if \(settings \|\| tab === 'cab' \|\| tab === 'menu'\) draw\(\)/);
    const loadAt = html.indexOf('async function load()');
    const load = html.slice(loadAt, html.indexOf('function applyGoal', loadAt));
    assert.match(load, /!communitySettings\(\)/);
    assert.match(load, /openCommunitySettings\(\)/);
    const location = { search: '', hash: '' };
    const window = { __nyApi: 'https://example.test' };
    const api = cabinet(html)(window, location);
    window.__vkLaunch = {
        sign: 'bridge-sign',
        vk_user_id: '82156740',
        vk_group_id: '233239057',
        vk_viewer_group_role: 'admin'
    };
    assert.equal(api.vkAdmin(), true);
    assert.equal(api.bananaApp(), true);
    const cab = api.viewCab();
    assert.match(cab, /Установить в сообщество/);
    assert.match(cab, /Кнопки сообщества/);
    assert.match(cab, /Чат и шаблоны — внизу/);
    assert.doesNotMatch(cab, /Кафедра|Моё сообщество|рейтинг и магазин/);
    const menu = api.viewMenu();
    assert.match(menu, /door-chat/);
    assert.match(menu, /Своя картинка для чата/);
    assert.doesNotMatch(menu, /door-rate|door-shop|Своя картинка для рейтинга|Своя картинка для магазина/);
    const code = api.coverCode('233239057', { chat: '1_2', rate: '3_4', shop: '5_6' });
    assert.match(code, /Чат ИИ/);
    assert.doesNotMatch(code, /Рейтинг|Магазин/);

    window.__vkLaunch = { vk_user_id: '82156740', vk_group_id: '233239057', vk_viewer_group_role: 'admin' };
    assert.equal(api.vkAdmin(), false);
    assert.doesNotMatch(api.viewCab(), /Кнопки сообщества/);
});

test('в Точках и НейроЯге остаются три кнопки и кафедра', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const location = { search: '?vk_viewer_group_role=editor&vk_group_id=230706467&vk_user_id=1', hash: '' };
    const window = { __nyApi: 'https://example.test' };
    const api = cabinet(html)(window, location);
    assert.equal(api.vkAdmin(), true);
    assert.equal(api.bananaApp(), false);
    const menu = api.viewMenu();
    assert.match(menu, /door-chat/);
    assert.match(menu, /door-rate/);
    assert.match(menu, /door-shop/);
    assert.match(menu, /Чат открывает переписку\. Рейтинг и магазин открывают это приложение\./);
    const cab = api.viewCab();
    assert.match(cab, /Кафедра/);
    assert.match(cab, /Моё сообщество/);
    assert.match(cab, /Кнопки сообщества/);
    assert.match(cab, /Чат, шаблоны, рейтинг и магазин — внизу/);
    assert.doesNotMatch(cab, /Чат и шаблоны — внизу/);
    const code = api.coverCode('214554778', { chat: '1_2', rate: '3_4', shop: '5_6' });
    assert.match(code, /Рейтинг/);
    assert.match(code, /Магазин/);
    assert.match(code, /app54901511_-214554778/);
});

test('панель управления сообщества открывает прежние настройки виджетов', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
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
    assert.equal(api.communitySettings(), true);
    assert.equal(api.openCommunitySettings(), true);
    assert.deepEqual(api.state(), { tab: 'menu', showSetup: true });
    const menu = api.viewMenu();
    assert.match(menu, /door-chat/);
    assert.match(menu, /door-rate/);
    assert.match(menu, /door-shop/);
    assert.match(menu, /Поставить на страницу/);

    window.__vkLaunch.vk_group_id = '233239057';
    assert.equal(api.openCommunitySettings(), true);
    const banana = api.viewMenu();
    assert.match(banana, /door-chat/);
    assert.match(banana, /Поставить на страницу/);
    assert.doesNotMatch(banana, /door-rate|door-shop|Рейтинг|Магазин/);

    window.__vkLaunch.vk_ref = 'group_menu';
    window.__vkLaunch.vk_group_id = '214554778';
    assert.equal(api.communitySettings(), false);
    assert.equal(api.openCommunitySettings(), false);

    window.__vkLaunch.vk_ref = 'community_installed_app_settings';
    window.__vkLaunch.vk_viewer_group_role = 'member';
    assert.equal(api.communitySettings(), true);
    assert.equal(api.openCommunitySettings(), false);
});
