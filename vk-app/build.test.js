require('../core/test-secrets');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');

test('приложение ВК остаётся на своём адресе и сразу сообщает о запуске', () => {
    require('./build.js');
    const html = fs.readFileSync(path.join(__dirname, 'build/index.html'), 'utf8');
    assert.equal(html.includes('location.replace'), false);
    assert.equal(html.includes('telegram.org'), false);
    assert.equal(html.includes('VKWebAppInit'), true);
    assert.equal(html.includes('@vkontakte/vk-bridge'), true);
    assert.equal(html.includes('document.write'), false);
    assert.equal(html.includes('if (echoing) return;'), true);
    assert.equal(html.includes('window.__nyVkBoot'), true);
    assert.equal(html.split('VKWebAppInit').length, 3);
    const source = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    assert.equal(source.includes('@vkontakte/vk-bridge'), false);
    assert.equal(html.includes('VKWebAppGetAuthToken'), true);
    assert.equal(html.includes('function launchFields'), true);
    assert.equal(html.includes('54901511'), true);
    assert.equal(html.includes('54895627'), false);
    assert.equal(html.includes("method: 'POST'"), true);
    assert.equal(html.includes("'/api/vk/session'"), true);
    assert.equal(html.includes('window.__nyApi'), true);
    assert.equal(html.includes('https://neirozhiga-ai-telegram-bot-production-7ae5.up.railway.app'), true);
    assert.equal(html.includes('nySave'), true);
    assert.equal(fs.existsSync(path.join(__dirname, 'build/widget/chat.jpg')), true);
    assert.equal(fs.existsSync(path.join(__dirname, 'build/cover.jpg')), true);
    assert.equal(html.includes("['tpl', 'Шаблоны']"), false);
    assert.equal(html.includes("['models', 'Модели']"), false);
    assert.equal(html.includes('class="cover"'), true);
    assert.equal(html.includes('src="cover.jpg"'), true);
    assert.equal(html.includes('function tplOf'), true);
    assert.equal(html.includes("type: 'ny-tpl'"), true);
    assert.equal(source.includes('function openSharedTpl'), true);
    assert.equal(source.includes('function hashTpl'), true);
    const door = fs.readFileSync(path.join(__dirname, '../public/vk.html'), 'utf8');
    assert.equal(door.includes("key === 'tpl'"), true);
    assert.equal(door.includes("dest.set('tpl', fromHash[1])"), true);
    const initAt = html.indexOf('VKWebAppInit');
    const appAt = html.indexOf('function downloadWork');
    assert.ok(initAt > 0 && appAt > initAt);
    const local = [...html.matchAll(/<script src="([^"]+)"/g)].map(item => item[1]).filter(src => !/^https?:\/\//.test(src));
    assert.equal(local.includes('/gen-client.js'), false);
    assert.equal(local.includes('/chat-ui.js'), false);
    assert.equal(local.includes('/save-work.js'), false);
    assert.equal(local.includes('trades.js'), false);
    for (const name of ['gen-client.js', 'chat-ui.js', 'save-work.js']) {
        const code = fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');
        assert.equal(html.includes(code), true, name);
    }
    assert.equal(html.includes('root.nyChat = api'), true);
    assert.equal(html.indexOf('window.__nyApi') < html.indexOf('root.nyChat = api'), true);
    const parts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(item => item[1]);
    assert.ok(parts.length >= 3);
    parts.forEach(part => { new Function(part); });
    assert.equal(source.includes('data-ny-academy'), false);
    assert.equal(html.includes('data-ny-academy'), true);
    assert.equal(html.includes('Кафедра НЕЙРОЯГА AI'), true);
    assert.equal(html.includes('data-go="academy"'), false);
});

for (const audience of ['tg', 'vk']) {
    test(`Nano Banana 3 · поиск, цены и отправка в мини-приложении ${audience}`,
        { timeout: 45000, skip: !process.env.CHROME_PATH }, async t => {
            const { openPage, goTab, loadPlaywright, TG_BASE } = require('../scripts/miniapp-layout');
            const vk = audience === 'vk';
            if (vk) require('./build.js');
            const publicDir = path.resolve(__dirname, '../public');
            const html = path.join(vk ? path.join(__dirname, 'build') : publicDir, 'index.html');
            const browser = await loadPlaywright().chromium.launch({
                executablePath: process.env.CHROME_PATH, args: ['--no-sandbox']
            });
            t.after(() => browser.close());
            const { page } = await openPage(browser, {
                html, publicDir, audience, model: 'flash', tg: vk ? undefined : TG_BASE,
                search: vk ? '?vk_app_id=54901511&vk_platform=mobile_iphone&vk_user_id=77&sign=abc' : ''
            });
            page.setDefaultTimeout(6000);
            const posts = [];
            await page.route('**/api/set-model', route => {
                const model = route.request().postDataJSON().model;
                posts.push(model);
                return route.fulfill({ json: { success: true, model } });
            });
            await page.route('**/api/generate', route => {
                posts.push(route.request().postDataJSON());
                return route.fulfill({ json: { type:'text', text:'ok', cost:24, balance:1226 } });
            });
            await goTab(page, 'gen');
            await page.click('#chatmodel');
            await page.fill('#sheetq', 'Nano Banana 3');
            await page.click('[data-pick="nano-banana-3"]');
            await page.click('#chatgear');
            const modes = page.locator('[data-q]');
            assert.equal(await modes.count(), 7);
            assert.equal(await page.locator('[data-asp]').count(), 11);
            for (const [i, cost] of [12,12,12,12,15,24,60].entries()) {
                await modes.nth(i).click();
                assert.ok((await page.getAttribute('#chatline', 'data-price')).includes(String(cost)));
            }
            await page.click('[data-q="normal_4k"]');
            await page.click('[data-asp="16:9"]');
            await page.click('#chatgear');
            await page.fill('#prompt', 'Летний пейзаж');
            const response = page.waitForResponse('**/api/generate');
            await page.click('#go');
            await response;
            assert.equal(posts.length, 2);
            assert.equal(posts[0], 'nano-banana-3');
            assert.deepEqual([posts[1].model, posts[1].quality, posts[1].format],
                [posts[0], 'normal_4k', '16:9']);
        });
}

for (const audience of ['tg','vk']) {
    test('Gemini 4 Neon · выбор, оплата и новый диалог '+audience, {timeout:45000,skip:!process.env.CHROME_PATH}, async t=>{
        const {openPage,goTab,loadPlaywright,TG_BASE}=require('../scripts/miniapp-layout');
        const vk=audience==='vk';
        if (vk) require('./build.js');
        const publicDir=path.resolve(__dirname,'../public');
        const html=path.join(vk ? path.join(__dirname,'build') : publicDir,'index.html');
        const browser=await loadPlaywright().chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
        t.after(()=>browser.close());
        process.env.GEMINI_API_KEY='local-test';
        t.after(()=>{delete process.env.GEMINI_API_KEY;});
        const {page}=await openPage(browser,{html,publicDir,audience,model:'flash',tg:vk?undefined:TG_BASE,
            search:vk?'?vk_app_id=54901511&vk_platform=mobile_iphone&vk_user_id=77&sign=abc':''});
        page.setDefaultTimeout(6000);
        const calls=[];
        await page.route('**/api/set-model',route=>route.fulfill({json:{success:true,model:route.request().postDataJSON().model}}));
        await page.route('**/api/generate',route=>{
            calls.push(route.request().postDataJSON());
            return route.fulfill({json:{model:'gemini-4-neon',type:'text',text:'Ответ для проверки',cost:0.02,balance:1249.98}});
        });
        await page.route('**/api/neon/reset',route=>{
            calls.push('reset');
            return route.fulfill({json:{ok:true}});
        });
        await goTab(page,'gen');
        await page.click('#chatmodel');
        await page.fill('#sheetq','Gemini 4 Neon');
        await page.click('[data-pick="gemini-4-neon"]');
        await page.waitForSelector('#neonreset');
        assert.match(await page.innerText('#chatmodel'),/до 5 кр/);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        await page.fill('#prompt','Вопрос');
        await page.click('#go');
        await page.waitForSelector('text=Ответ для проверки');
        assert.equal(calls[0].model,'gemini-4-neon');
        assert.ok(calls[0].requestId);
        assert.match(await page.innerText('#chatfeed'),/0\.02/);
        page.on('dialog',d=>d.accept());
        await page.click('#neonreset');
        await page.waitForSelector('text=Ответ для проверки',{state:'detached'});
        assert.equal(calls.length,2);
        assert.equal(calls[1],'reset');
    });
}
