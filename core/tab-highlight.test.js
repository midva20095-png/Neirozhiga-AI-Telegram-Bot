require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function rule(page, selector) {
    const at = page.indexOf(selector + '{');
    assert.ok(at >= 0, selector);
    return page.slice(at, page.indexOf('}', at) + 1);
}

function tabs() {
    const names = ['gen', 'tpl', 'rate', 'shop', 'cab', 'help'];
    const list = names.map(function(name) {
        const on = new Set();
        return {
            dataset: { t: name },
            classList: {
                toggle(cls, value) { if (value) on.add(cls); else on.delete(cls); },
                contains(cls) { return on.has(cls); }
            }
        };
    });
    return {
        list: list,
        querySelectorAll(selector) {
            assert.equal(selector, '#tabs button');
            return list;
        }
    };
}

function marked(list) {
    return list.filter(button => button.classList.contains('on')).map(button => button.dataset.t);
}

test('активная вкладка заметна и не меняет размер кнопки', () => {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const on = rule(page, '.tabbar button.on');
    const vk = rule(page, 'body.vkapp .tabbar button.on');
    assert.match(on, /linear-gradient\(135deg,#b366ff,#ff2d95\)/);
    assert.match(on, /box-shadow:inset 0 3px 0 #fff/);
    assert.equal(on.includes('border'), false);
    assert.match(vk, /linear-gradient\(135deg,#b366ff,#ff2d95\)/);
    assert.match(vk, /box-shadow:inset 0 3px 0 #fff/);
    assert.equal(vk.includes('border'), false);
    assert.match(rule(page, '.tabbar button .ic'), /opacity:\.72/);
    assert.match(rule(page, '.tabbar button.on .ic'), /opacity:1/);
    assert.match(rule(page, '.sdot'), /z-index:2/);
    assert.match(page, /\.tabbar button\{[^}]*color:var\(--mut\)/);
});

test('открытый чат помощи подсвечивает вкладку Кабинет', () => {
    const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const paintStart = page.indexOf('function paintTabs(');
    const paintNext = page.indexOf('\nfunction ', paintStart + 1);
    const paintTabs = new Function('document', `${page.slice(paintStart, paintNext)}\nreturn paintTabs;`)(tabs());
    const goalStart = page.indexOf('function launchGoal(');
    const goalNext = page.indexOf('\nfunction ', goalStart + 1);
    const launchGoal = new Function(`${page.slice(goalStart, goalNext)}\nreturn launchGoal;`)();
    const drawStart = page.indexOf('function draw()');
    const drawNext = page.indexOf('\nfunction ', drawStart + 1);
    const draw = page.slice(drawStart, drawNext);
    const helpAt = draw.indexOf("const helpChat = tab==='help' && !(cfg && cfg.support_enabled===false) && !supGuide;");
    assert.ok(helpAt > 0);
    assert.ok(draw.indexOf('paintTabs(tab, helpChat)', helpAt) > helpAt);
    ['#help', '#tk=15.abcDEF0123456789_-abcdefghij&go=help', ''].forEach(function(hash, index) {
        const search = index === 2 ? '?go=help' : '';
        assert.equal(launchGoal(hash, search).tab, 'help');
    });
    const doc = tabs();
    const paint = new Function('document', `${page.slice(paintStart, paintNext)}\nreturn paintTabs;`)(doc);
    assert.deepEqual(marked(doc.list), []);
    paint('help', true);
    assert.deepEqual(marked(doc.list), ['cab']);
    paint('tpl', false);
    assert.deepEqual(marked(doc.list), ['tpl']);
    paint('help', false);
    assert.deepEqual(marked(doc.list), ['help']);
    assert.equal(typeof paintTabs, 'function');
});
