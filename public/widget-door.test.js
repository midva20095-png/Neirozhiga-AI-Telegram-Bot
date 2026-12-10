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
    const src = ['esc', 'launchParam', 'vkGroupId', 'inVkApp', 'isVk', 'bananaApp', 'vkAdmin', 'settingsLaunch', 'communitySettings', 'openCommunitySettings', 'viewMenu', 'viewCab']
        .map(name => grab(html, name))
        .join('\n');
    return new Function('window', 'location', `
        let token = '';
        let userId = '';
        let tab = 'gen';
        let me = { balance: 12 };
        ${src}
        return { vkAdmin, bananaApp, communitySettings, openCommunitySettings, viewMenu, viewCab, state: function(){ return { tab: tab }; } };
    `);
}

function fakeDocument() {
    const nodes = {};
    function make(id) {
        return {
            id: id || '',
            hidden: false,
            innerHTML: '',
            textContent: '',
            style: {},
            appendChild(child) {
                if (child && child.id) nodes[child.id] = child;
                return child;
            },
            querySelector() { return null; },
            querySelectorAll() { return []; }
        };
    }
    const document = {
        getElementById(id) { return nodes[id] || null; },
        createElement() { return make(''); },
        head: make('head'),
        body: make('body')
    };
    nodes.head = document.head;
    nodes.body = document.body;
    return { document, nodes };
}

function loadDesk(window, location) {
    const src = fs.readFileSync(path.join(__dirname, 'widget-desk.js'), 'utf8');
    const dom = fakeDocument();
    new Function('window', 'location', 'document', src)(window, location, dom.document);
    return { api: window.nyWidgetDesk, nodes: dom.nodes, src };
}

test('настройки виджетов читают роль из подписанного запуска', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const launch = html.slice(html.indexOf("if (data.type === 'ny-launch')"), html.indexOf("if (data.type === 'ny-group'"));
    assert.match(launch, /window\.__vkLaunch = launchBag/);
    assert.match(launch, /openCommunitySettings\(\)/);
    assert.match(launch, /if \(settings \|\| tab === 'cab' \|\| tab === 'menu'\) \{ try \{ draw\(\); \} catch \(e\) \{\} \}/);
    const loadAt = html.indexOf('async function load()');
    const load = html.slice(loadAt, html.indexOf('function applyGoal', loadAt));
    assert.match(load, /!communitySettings\(\)/);
    assert.match(load, /openCommunitySettings\(\)/);
    const location = { search: '', hash: '' };
    const window = { __nyApi: 'https://example.test' };
    const desk = loadDesk(window, location);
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
    assert.equal(desk.api.open({ setup: true }), true);
    const menu = desk.api.markup();
    assert.match(menu, /desk-chat/);
    assert.match(menu, /Своя картинка для чата/);
    assert.doesNotMatch(menu, /desk-rate|desk-shop|Своя картинка для рейтинга|Своя картинка для магазина/);
    const code = desk.api.coverCode('233239057', { chat: '1_2', rate: '3_4', shop: '5_6' });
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
    const desk = loadDesk(window, location);
    const api = cabinet(html)(window, location);
    assert.equal(api.vkAdmin(), true);
    assert.equal(api.bananaApp(), false);
    assert.equal(desk.api.open({ setup: true }), true);
    const menu = desk.api.markup();
    assert.match(menu, /desk-chat/);
    assert.match(menu, /desk-rate/);
    assert.match(menu, /desk-shop/);
    assert.match(menu, /Чат открывает переписку\. Рейтинг и магазин открывают это приложение\./);
    const cab = api.viewCab();
    assert.match(cab, /Кафедра/);
    assert.match(cab, /Моё сообщество/);
    assert.match(cab, /Кнопки сообщества/);
    assert.match(cab, /Чат, шаблоны, рейтинг и магазин — внизу/);
    assert.doesNotMatch(cab, /Чат и шаблоны — внизу/);
    const code = desk.api.coverCode('214554778', { chat: '1_2', rate: '3_4', shop: '5_6' });
    assert.match(code, /Рейтинг/);
    assert.match(code, /Магазин/);
    assert.match(code, /app54901511_-214554778/);
    assert.deepEqual(desk.api.coverKeys('230706467'), ['chat', 'rate', 'shop']);
    assert.deepEqual(desk.api.coverKeys('214554778'), ['chat', 'rate', 'shop']);
    assert.deepEqual(desk.api.coverKeys('233239057'), ['chat']);
});

test('панель управления сообщества открывает прежние настройки виджетов', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const location = { search: '', hash: '' };
    const window = { __nyApi: 'https://example.test' };
    const desk = loadDesk(window, location);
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
    assert.deepEqual(api.state(), { tab: 'gen' });
    assert.equal(desk.api.state().open, true);
    assert.equal(desk.api.state().setup, true);
    const menu = desk.api.markup();
    assert.match(menu, /desk-chat/);
    assert.match(menu, /desk-rate/);
    assert.match(menu, /desk-shop/);
    assert.match(menu, /Поставить на страницу/);
    assert.match(menu, /Кнопки на странице сообщества/);

    window.__vkLaunch.vk_group_id = '233239057';
    assert.equal(api.openCommunitySettings(), true);
    const banana = desk.api.markup();
    assert.match(banana, /desk-chat/);
    assert.match(banana, /Поставить на страницу/);
    assert.doesNotMatch(banana, /desk-rate|desk-shop|Рейтинг|Магазин/);

    window.__vkLaunch.vk_ref = 'group_menu';
    window.__vkLaunch.vk_group_id = '214554778';
    assert.equal(api.communitySettings(), false);
    assert.equal(api.openCommunitySettings(), false);

    window.__vkLaunch.vk_ref = 'community_installed_app_settings';
    window.__vkLaunch.vk_viewer_group_role = 'member';
    assert.equal(api.communitySettings(), true);
    assert.equal(api.openCommunitySettings(), false);

    window.__vkLaunch.vk_viewer_group_role = 'admin';
    window.__vkLaunch.vk_ref = 'community_installed_app_settings"+hrefparams';
    assert.equal(api.communitySettings(), true);
    assert.equal(api.openCommunitySettings(), true);
    assert.deepEqual(api.state(), { tab: 'gen' });
    assert.equal(desk.api.wantsSettings(), true);

    const plainWindow = { __nyApi: 'https://example.test' };
    const plainLocation = {
        search: '?ref=' + encodeURIComponent('community_installed_app_settings"+hrefparams'),
        hash: ''
    };
    const plainDesk = loadDesk(plainWindow, plainLocation);
    const plain = cabinet(html)(plainWindow, plainLocation);
    assert.equal(plain.communitySettings(), true);
    assert.equal(plain.vkAdmin(), false);
    assert.equal(plain.openCommunitySettings(), false);
    assert.equal(plainDesk.api.isAdmin(), false);
    assert.equal(plainDesk.api.wantsSettings(), false);

    const spacedWindow = { __nyApi: 'https://example.test' };
    const spacedLocation = {
        search: '?vk_ref=' + encodeURIComponent('community_installed_app_settings" hrefparams') + '&vk_viewer_group_role=admin&vk_group_id=230706467&vk_user_id=1',
        hash: ''
    };
    const spacedDesk = loadDesk(spacedWindow, spacedLocation);
    const spaced = cabinet(html)(spacedWindow, spacedLocation);
    assert.equal(spaced.communitySettings(), true);
    assert.equal(spaced.openCommunitySettings(), true);
    assert.deepEqual(spaced.state(), { tab: 'gen' });
    assert.match(spacedDesk.api.markup(), /desk-rate/);
    assert.match(spacedDesk.api.markup(), /desk-shop/);
});

test('первая установка открывает окно ВК и не считает отмену успехом', () => {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const desk = fs.readFileSync(path.join(__dirname, 'widget-desk.js'), 'utf8');
    const place = grab(desk, 'placeCovers');
    const ask = grab(desk, 'askWidgetPreview');
    const show = place.indexOf('askWidgetPreview(');
    const keep = place.indexOf('keep: true');
    assert.ok(show > 0);
    assert.ok(keep > show);
    assert.match(ask, /ny-widget-show/);
    assert.doesNotMatch(place, /status === 404|needsInstallPreview/);
    assert.doesNotMatch(desk, /ensureCommunityWidget|appWidgets\.update|chatItems|viewGen/);
    assert.match(ask, /data\.result === true/);
    assert.match(ask, /shown: true/);
    assert.match(place, /if \(placing\) return/);
    assert.match(place, /Окно ВК показано/);
    assert.doesNotMatch(place, /Кнопки установлены/);
    assert.match(ask, /Установка кнопок отменена/);
    assert.match(ask, /ny-widget-fail/);
    assert.equal(html.includes('function placeCovers'), false);
    assert.match(html, /key === 'ref'/);
    assert.match(html, /VKWebAppShowCommunityWidgetPreviewBoxResult/);
    assert.match(html, /ny-widget-result/);
    assert.match(html, /VKWebAppShowCommunityWidgetPreviewBox/);
    assert.match(html, /VKWebAppGetCommunityToken/);
    const host = html.slice(0, html.indexOf('function settingsLaunch'));
    assert.match(host, /key === 'ref'/);
    assert.doesNotMatch(host, /vk_viewer_group_role = .*ref/);
    const gate = grab(html, 'openCommunitySettings');
    assert.doesNotMatch(gate, /tab = 'menu'/);
    const bootAt = html.indexOf('async function boot()');
    const boot = html.slice(bootAt, html.indexOf('setTimeout(function()', bootAt));
    const opened = boot.indexOf('openCommunitySettings()');
    const drawn = boot.indexOf('draw()');
    assert.ok(opened > 0 && opened < drawn);
    assert.match(boot, /try \{ await load\(\); \} catch \(e\) \{\}/);
    const bindAt = html.indexOf('function bind()');
    const bind = html.slice(bindAt, html.indexOf('function bindPlain', bindAt));
    const menuClick = bind.indexOf("dataset.go === 'menu'");
    const tabClick = bind.indexOf('tab = button.dataset.go');
    assert.ok(menuClick > 0 && menuClick < tabClick);
    assert.match(bind, /nyWidgetDesk\.open\(\)/);
});

test('сбой модуля виджетов не ломает проверку экрана', () => {
    const src = fs.readFileSync(path.join(__dirname, 'widget-desk.js'), 'utf8');
    const window = {};
    const location = {
        search: '?vk_ref=' + encodeURIComponent('community_installed_app_settings"+hrefparams') + '&vk_viewer_group_role=admin&vk_group_id=233239057',
        hash: ''
    };
    const document = {
        getElementById() { throw new Error('экран сломан'); },
        createElement() { throw new Error('экран сломан'); },
        head: { appendChild() { throw new Error('экран сломан'); } },
        body: { appendChild() { throw new Error('экран сломан'); } }
    };
    assert.doesNotThrow(() => new Function('window', 'location', 'document', src)(window, location, document));
    assert.equal(window.nyWidgetDesk.wantsSettings(), true);
    assert.equal(window.nyWidgetDesk.open({ setup: true }), false);
    assert.equal(window.nyWidgetDesk.isAdmin(), true);
    location.search = '?ref=' + encodeURIComponent('community_installed_app_settings"+hrefparams');
    assert.equal(window.nyWidgetDesk.isAdmin(), false);
    assert.equal(window.nyWidgetDesk.wantsSettings(), false);
});
