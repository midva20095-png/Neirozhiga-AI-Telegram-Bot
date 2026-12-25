// Проверка вёрстки мини-приложения в headless Chromium.
// Playwright в зависимости проекта не входит: укажите путь к модулю через PLAYWRIGHT_MODULE
// (например, PLAYWRIGHT_MODULE=/tmp/pw/node_modules/playwright).
//
//   node scripts/miniapp-layout.js vk-rects --html vk-app/build/index.html --out vk.json
//   node scripts/miniapp-layout.js compare before.json after.json
//   node scripts/miniapp-layout.js tg-shots --public public --out shots/

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const KEYS = { vk: '-77.sig', tg: '501' };

function arg(name, fallback) {
    const at = process.argv.indexOf('--' + name);
    return at > 0 ? process.argv[at + 1] : fallback;
}

function loadPlaywright() {
    const where = process.env.PLAYWRIGHT_MODULE || 'playwright';
    return require(where);
}

function stubConfig(audience) {
    const catalog = require(path.join(ROOT, 'core', 'catalog'));
    const models = catalog.listModels({ audience }).map(m => ({
        key: m.key, name: m.name, short: m.short, desc: m.desc,
        group: m.group, kind: m.kind || '',
        cost: m.cost, from: catalog.fromPrice(m), label: catalog.priceLabel(m),
        ...(m.metered ? {metered:true, memoryHint:require('../core/bratukha-text').has(m.key) ? require('../core/bratukha-text').hint(m.key) : require('../core/neon').hint} : {}),
        image: m.image, ratio: !!m.ratio && !m.noAspect,
        aspects: m.aspects || null,
        qualities: (m.qualities || []).map(q => ({ id: q.id, name: q.name, desc: q.desc || '', cost: Number(q.cost) || 0, perSec: !!q.perSec })),
        quality: m.quality || null,
        durations: m.durations || null,
        durationPrices: m.durationPrices || null,
        perSec: !!m.perSec,
        rate: m.rate == null ? null : Number(m.rate),
        unit: m.unit || null,
        audio: !!m.audio,
        limit: m.limit,
        free: !(Number(m.cost) > 0)
    }));
    return {
        groups: catalog.GROUPS,
        models,
        packages: catalog.listPackages(),
        site_url: 'https://example.com',
        support_enabled: true,
        default_model: catalog.defaultModelKey()
    };
}

const TEMPLATES = [1, 2, 3, 4].map(n => ({
    id: n,
    title: 'Шаблон ' + n,
    desc: 'Описание шаблона ' + n,
    image: '',
    cost: 10 * n,
    model: 'nano-banana',
    category: 'image',
    cats: ['image'],
    formats: [],
    fields: [
        { key: 'name', label: 'Имя', type: 'текст' },
        { key: 'mood', label: 'Настроение', type: 'текст', optional: true }
    ],
    photo: false,
    hidePrompt: true
}));

function stubWorks(withHistory) {
    if (!withHistory) return [];
    const out = [];
    for (let i = 0; i < 6; i++) {
        out.push({
            id: 900 + i,
            kind: i % 3 === 2 ? 'text' : 'image',
            model: 'nano-banana',
            prompt: 'Запрос номер ' + (i + 1) + ': нарисуй котика в шляпе на фоне заката',
            template_id: null,
            shared: false,
            created_at: new Date(Date.UTC(2026, 11, 5, 9, i)).toISOString()
        });
    }
    return out;
}

function apiReply(url, method, opts) {
    const p = new URL(url).pathname;
    if (p === '/api/maintenance') return { on: false };
    if (p === '/api/vk/session') return { tk: KEYS.vk };
    if (p === '/api/config') return stubConfig(opts.audience);
    if (p === '/api/me') return { user_id: opts.audience === 'vk' ? -77 : 501, balance: 1250, current_model: opts.model, blocked: false, mail: true, history: [] };
    if (p === '/api/works') return { works: stubWorks(opts.history) };
    if (p === '/api/templates') return { templates: TEMPLATES };
    if (p === '/api/generate/active') return { ok: true, job: null };
    if (p === '/api/support/unread') return { unread: false };
    if (p === '/api/support') return { ok: true, messages: [], status: 'open' };
    if (p === '/api/rating') return { vk: true, week: 'неделя', rows: [], mine: null };
    if (p === '/api/set-model') return { success: true, model: opts.model };
    const link = /^\/api\/works\/(\d+)\/link$/.exec(p);
    if (link) return { ok: true, path: '/api/works/' + link[1] + '/file?ft=stub' };
    return { ok: true };
}

const BRIDGE_STUB = 'window.vkBridge={send:function(){return Promise.resolve({});},subscribe:function(){},supports:function(){return false;}};';

// Заглушка telegram-web-app.js: значения берутся из window.__tgCfg (addInitScript).
const TG_STUB = `(function(){
  var cfg = window.__tgCfg || {};
  var handlers = {};
  function setVars(){
    var s = document.documentElement.style;
    s.setProperty('--tg-viewport-height', app.viewportHeight + 'px');
    s.setProperty('--tg-viewport-stable-height', app.viewportStableHeight + 'px');
    ['top','bottom','left','right'].forEach(function(k){
      s.setProperty('--tg-safe-area-inset-' + k, (app.safeAreaInset[k] || 0) + 'px');
      s.setProperty('--tg-content-safe-area-inset-' + k, (app.contentSafeAreaInset[k] || 0) + 'px');
    });
  }
  var app = {
    initData: cfg.initData || '',
    initDataUnsafe: cfg.initData ? { user: { id: 501, first_name: 'Тест' } } : {},
    platform: cfg.platform || 'ios',
    version: cfg.version || '8.0',
    colorScheme: 'dark',
    themeParams: {},
    isExpanded: cfg.isExpanded !== false,
    viewportHeight: cfg.viewportHeight || window.innerHeight,
    viewportStableHeight: cfg.viewportStableHeight || window.innerHeight,
    safeAreaInset: cfg.safeAreaInset || { top: 0, bottom: 0, left: 0, right: 0 },
    contentSafeAreaInset: cfg.contentSafeAreaInset || { top: 0, bottom: 0, left: 0, right: 0 },
    isVerticalSwipesEnabled: true,
    calls: [],
    ready: function(){ app.calls.push('ready'); },
    expand: function(){ app.calls.push('expand'); app.isExpanded = true; },
    disableVerticalSwipes: function(){ app.calls.push('disableVerticalSwipes'); app.isVerticalSwipesEnabled = false; },
    enableVerticalSwipes: function(){ app.isVerticalSwipesEnabled = true; },
    isVersionAtLeast: function(v){
      var a = String(app.version).split('.'), b = String(v).split('.');
      for (var i = 0; i < Math.max(a.length, b.length); i++) {
        var x = Number(a[i] || 0), y = Number(b[i] || 0);
        if (x !== y) return x > y;
      }
      return true;
    },
    onEvent: function(name, fn){ (handlers[name] = handlers[name] || []).push(fn); },
    offEvent: function(name, fn){ handlers[name] = (handlers[name] || []).filter(function(h){ return h !== fn; }); },
    openLink: function(url){ app.calls.push('openLink:' + url); }, openTelegramLink: function(){}, showAlert: function(){}, close: function(){},
    downloadFile: cfg.noDownload ? undefined : function(params, cb){ app.calls.push('downloadFile:' + params.url + '|' + params.file_name); if (cb) cb(!cfg.downloadFails); },
    HapticFeedback: { impactOccurred: function(){}, notificationOccurred: function(){}, selectionChanged: function(){} },
    BackButton: {
      isVisible: false,
      show: function(){ this.isVisible = true; app.calls.push('back:show'); },
      hide: function(){ this.isVisible = false; app.calls.push('back:hide'); },
      onClick: function(fn){ this.fn = fn; },
      offClick: function(){ this.fn = null; }
    },
    MainButton: { show: function(){}, hide: function(){}, setText: function(){}, onClick: function(){}, offClick: function(){} }
  };
  window.__tgSet = function(next){
    Object.keys(next || {}).forEach(function(k){ app[k] = next[k]; });
    setVars();
    (handlers.viewportChanged || []).forEach(function(fn){ try { fn.call(app, { isStateStable: true }); } catch (e) {} });
  };
  window.__tgFire = function(name){
    (handlers[name] || []).forEach(function(fn){ try { fn.call(app, {}); } catch (e) {} });
  };
  setVars();
  window.Telegram = { WebApp: app };
})();`;

async function openPage(browser, opts) {
    const context = opts.context || await browser.newContext({
        viewport: { width: 390, height: opts.height || 844 },
        deviceScaleFactor: opts.scale || 1,
        hasTouch: true,
        isMobile: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
        recordVideo: opts.video ? { dir: opts.video, size: { width: 390, height: opts.height || 844 } } : undefined
    });
    const page = await context.newPage();
    if (opts.tg) {
        await page.addInitScript(cfg => { window.__tgCfg = cfg; }, opts.tg);
    }
    if (opts.vvHeight) {
        // Визуальная область меньше окна: так ведёт себя iOS, когда клавиатура закрывает часть веб-вью.
        await page.addInitScript(h => {
            const target = new EventTarget();
            const vv = {
                get height() { return window.__vvH || window.innerHeight; },
                get width() { return window.innerWidth; },
                get offsetTop() { return window.__vvTop || 0; },
                get offsetLeft() { return 0; },
                get pageTop() { return (window.__vvTop || 0) + window.scrollY; },
                get scale() { return 1; },
                addEventListener: target.addEventListener.bind(target),
                removeEventListener: target.removeEventListener.bind(target),
                dispatchEvent: target.dispatchEvent.bind(target)
            };
            Object.defineProperty(window, 'visualViewport', { get: () => vv, configurable: true });
            window.__vvSet = function (height, top) {
                window.__vvH = height;
                window.__vvTop = top || 0;
                target.dispatchEvent(new Event('resize'));
            };
            if (h > 0) window.__vvH = 0;
        }, opts.vvHeight);
    }
    const publicDir = opts.publicDir;
    await page.route('**/*', async route => {
        const url = route.request().url();
        const u = new URL(url);
        if (u.hostname === 'telegram.org') return route.fulfill({ contentType: 'application/javascript', body: TG_STUB });
        if (u.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'application/javascript', body: BRIDGE_STUB });
        if (u.pathname.startsWith('/api/')) {
            if (/^\/api\/works\/\d+(\/file)?$/.test(u.pathname)) {
                return route.fulfill({ contentType: 'image/jpeg', body: fs.readFileSync(path.join(ROOT, 'public', 'cover.jpg')) });
            }
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify(apiReply(url, route.request().method(), opts)) });
        }
        if (u.hostname === 'app.local') {
            if (u.pathname === '/' || u.pathname === '/index.html') {
                return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(opts.html, 'utf8') });
            }
            const file = path.join(publicDir, u.pathname.replace(/^\/+/, ''));
            if (fs.existsSync(file) && fs.statSync(file).isFile()) {
                const type = { '.js':'application/javascript', '.jpg':'image/jpeg', '.webp':'image/webp', '.css':'text/css' }[path.extname(file)] || 'application/octet-stream';
                return route.fulfill({ contentType: type, body: fs.readFileSync(file) });
            }
            return route.fulfill({ status: 404, body: '' });
        }
        return route.abort();
    });
    await page.goto('https://app.local/index.html' + (opts.search || ''));
    await page.waitForTimeout(900);
    return { context, page };
}

async function rects(page) {
    return page.evaluate(() => {
        const pick = sel => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            const shown = getComputedStyle(el).display !== 'none';
            return { x: r.x, y: r.y, w: r.width, h: r.height, shown };
        };
        return {
            feed: pick('#chatfeed'),
            dock: pick('.chatdock'),
            tabs: pick('#tabs'),
            top: pick('.top'),
            app: pick('.app'),
            htmlClass: document.documentElement.className,
            bodyClass: document.body.className
        };
    });
}

async function goTab(page, name) {
    await page.evaluate(n => {
        const b = document.querySelector('#tabs button[data-t="' + n + '"]');
        if (b) b.click();
    }, name);
    await page.waitForTimeout(400);
}

async function vkRects() {
    const html = path.resolve(arg('html', path.join(ROOT, 'vk-app', 'build', 'index.html')));
    const out = arg('out', 'vk-rects.json');
    const { chromium } = loadPlaywright();
    const browser = await chromium.launch();
    const result = {};
    const search = '?vk_app_id=54901511&vk_platform=mobile_iphone&vk_user_id=77&sign=abc';
    try {
        for (const history of [false, true]) {
            for (const height of [844, 520]) {
                const { context, page } = await openPage(browser, { html, publicDir: path.join(ROOT, 'public'), search, height, audience: 'vk', model: 'nano-banana', history });
                const label = (history ? 'history' : 'empty') + '-' + height;
                await goTab(page, 'gen');
                result[label + '-gen'] = await rects(page);
                await page.focus('#prompt').catch(() => {});
                await page.waitForTimeout(300);
                result[label + '-gen-focus'] = await rects(page);
                await page.evaluate(() => document.activeElement && document.activeElement.blur());
                await page.waitForTimeout(200);
                for (const name of ['tpl', 'rate', 'cab']) {
                    await goTab(page, name);
                    result[label + '-' + name] = await rects(page);
                }
                await context.close();
            }
        }
    } finally {
        await browser.close();
    }
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    console.log('vk rects: ' + Object.keys(result).length + ' screens -> ' + out);
}

function compare() {
    const a = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    const b = JSON.parse(fs.readFileSync(process.argv[4], 'utf8'));
    const diffs = [];
    const keys = Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).sort();
    for (const key of keys) {
        const left = JSON.stringify(a[key]);
        const right = JSON.stringify(b[key]);
        if (left !== right) diffs.push(key);
    }
    for (const key of keys) console.log((diffs.includes(key) ? 'DIFF ' : 'same ') + key);
    console.log(diffs.length ? ('отличий: ' + diffs.length) : ('все ' + keys.length + ' экранов совпали до пикселя'));
    process.exit(diffs.length ? 1 : 0);
}

const TG_BASE = {
    initData: 'query_id=AA&user=%7B%22id%22%3A501%7D&auth_date=1&hash=x',
    platform: 'ios',
    version: '8.0',
    viewportHeight: 844,
    viewportStableHeight: 844,
    isExpanded: true,
    safeAreaInset: { top: 47, bottom: 34, left: 0, right: 0 },
    contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 }
};

async function tgShots() {
    const publicDir = path.resolve(arg('public', path.join(ROOT, 'public')));
    const outDir = path.resolve(arg('out', 'tg-shots'));
    fs.mkdirSync(outDir, { recursive: true });
    const { chromium } = loadPlaywright();
    const browser = await chromium.launch();
    const report = {};
    const shot = async (page, name) => {
        await page.screenshot({ path: path.join(outDir, name + '.png') });
        report[name] = await rects(page);
    };
    const base = { html: path.join(publicDir, 'index.html'), publicDir, audience: 'tg', model: 'nano-banana', scale: 2 };
    try {
        for (const history of [false, true]) {
            const tag = history ? 'history' : 'empty';
            const { context, page } = await openPage(browser, Object.assign({}, base, { history, tg: TG_BASE }));
            await goTab(page, 'gen');
            await shot(page, tag + '-gen-closed');
            if (history) {
                for (const name of ['models', 'tpl', 'hist', 'top', 'help']) {
                    await goTab(page, name);
                    await shot(page, 'closed-' + name);
                }
                await goTab(page, 'tpl');
                await page.evaluate(() => { const t = document.querySelector('[data-tpl]'); if (t) t.click(); });
                await page.waitForTimeout(400);
                await shot(page, 'closed-tpl-open');
                await goTab(page, 'gen');
                await page.evaluate(() => { const b = document.getElementById('chatmodel'); if (b) b.click(); });
                await page.waitForTimeout(400);
                await shot(page, 'closed-model-sheet');
                await page.evaluate(() => { const b = document.getElementById('sheetclose'); if (b) b.click(); });
                await page.waitForTimeout(300);
                await page.evaluate(() => { const b = document.getElementById('chatgear'); if (b) b.click(); });
                await page.waitForTimeout(300);
                await shot(page, 'closed-settings');
            }
            await context.close();
        }
        // Клавиатура: веб-вью сжимается (окно и visualViewport), стабильная высота Telegram остаётся прежней.
        for (const h of [520, 480]) {
            for (const history of [false, true]) {
                const tag = (history ? 'history' : 'empty') + '-kb' + h;
                const { context, page } = await openPage(browser, Object.assign({}, base, { history, tg: TG_BASE }));
                await goTab(page, 'gen');
                await page.focus('#prompt');
                await page.setViewportSize({ width: 390, height: h });
                await page.evaluate(v => window.__tgSet && window.__tgSet({ viewportHeight: v }), h);
                await page.waitForTimeout(400);
                await shot(page, tag + '-gen-resize');
                if (history && h === 520) {
                    await page.evaluate(() => document.activeElement && document.activeElement.blur());
                    await page.setViewportSize({ width: 390, height: 844 });
                    await page.evaluate(() => window.__tgSet && window.__tgSet({ viewportHeight: 844, viewportStableHeight: 844 }));
                    await page.waitForTimeout(400);
                    await shot(page, tag + '-gen-after-blur');
                    await goTab(page, 'tpl');
                    await page.evaluate(() => { const t = document.querySelector('[data-tpl]'); if (t) t.click(); });
                    await page.waitForTimeout(300);
                    await page.focus('#view input, #view textarea').catch(() => {});
                    await page.setViewportSize({ width: 390, height: h });
                    await page.evaluate(v => window.__tgSet && window.__tgSet({ viewportHeight: v }), h);
                    await page.waitForTimeout(400);
                    await shot(page, tag + '-tpl-open-focus');
                }
                await context.close();
            }
        }
        // Клавиатура: окно прежнее, уменьшается только visualViewport (вариант iOS без сжатия веб-вью).
        for (const h of [520, 480]) {
            const tag = 'history-vv' + h;
            const { context, page } = await openPage(browser, Object.assign({}, base, { history: true, tg: TG_BASE, vvHeight: h }));
            await goTab(page, 'gen');
            await page.focus('#prompt');
            await page.evaluate(v => { window.__tgSet && window.__tgSet({ viewportHeight: v }); window.__vvSet(v, 0); }, h);
            await page.waitForTimeout(400);
            await page.evaluate(v => {
                const kb = document.createElement('div');
                kb.style.cssText = 'position:fixed;left:0;right:0;top:' + v + 'px;bottom:0;background:#9aa0aa;z-index:99;display:flex;align-items:center;justify-content:center;color:#222;font:700 18px system-ui';
                kb.textContent = 'клавиатура';
                document.body.appendChild(kb);
            }, h);
            await shot(page, tag + '-gen-visual');
            await context.close();
        }
        // «Готово» без blur: фокус остаётся, высота возвращается, запасной таймер должен вернуть панель вкладок.
        {
            const { context, page } = await openPage(browser, Object.assign({}, base, { history: true, tg: TG_BASE }));
            await goTab(page, 'gen');
            await page.focus('#prompt');
            await page.setViewportSize({ width: 390, height: 520 });
            await page.evaluate(() => window.__tgSet && window.__tgSet({ viewportHeight: 520 }));
            await page.waitForTimeout(300);
            await page.setViewportSize({ width: 390, height: 844 });
            await page.waitForTimeout(1200);
            await shot(page, 'history-done-no-blur');
            report.calls = await page.evaluate(() => (window.Telegram && Telegram.WebApp.calls) || []);
            await context.close();
        }
    } finally {
        await browser.close();
    }
    fs.writeFileSync(path.join(outDir, 'rects.json'), JSON.stringify(report, null, 2));
    console.log('tg shots: ' + Object.keys(report).length + ' -> ' + outDir);
}

module.exports = { openPage, rects, goTab, loadPlaywright, TG_BASE };

if (require.main === module) {
    const mode = process.argv[2];
    const run = mode === 'vk-rects' ? vkRects : mode === 'tg-shots' ? tgShots : mode === 'compare' ? compare : null;
    if (!run) {
        console.log('usage: vk-rects | tg-shots | compare a.json b.json');
        process.exit(2);
    }
    Promise.resolve(run()).catch(e => { console.error(e); process.exit(1); });
}
