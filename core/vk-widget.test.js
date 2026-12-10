require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const widget = require('./vk-widget');

test('код обложек содержит картинки и не содержит служебных подписей', () => {
    const code = widget.coverWidgetCode('230706467', { chat: '1_2', rate: '3_4', shop: '5_6' });
    assert.match(code, /^return \{.*\};$/);
    assert.match(code, /"cover_id":"1_2"/);
    assert.match(code, /"cover_id":"5_6"/);
    assert.match(code, /Чат ИИ/);
    assert.match(code, /Магазин/);
    assert.match(code, /Написать/);
    assert.match(code, /vk\.com\/write-230706467/);
    assert.match(code, /https:\/\/vk\.com\/app54901511_-230706467/);
    assert.doesNotMatch(code, /#rate|#site|away\.vk\.ru|babayagaland|app54895627/);
    assert.match(code, /title_url/);
    assert.doesNotMatch(code, /descr/);
    assert.throws(() => widget.coverWidgetCode('1', { chat: 'bad' }));
    const banana = widget.coverWidgetCode('233239057', { chat: '7_8', rate: '3_4', shop: '5_6' }, { chatOnly: true });
    assert.match(banana, /Чат ИИ/);
    assert.match(banana, /vk\.com\/write-233239057/);
    assert.doesNotMatch(banana, /Рейтинг|Магазин|app54901511/);
    assert.throws(() => widget.coverWidgetCode('233239057', { chat: 'bad' }, { chatOnly: true }));
    const denied = new Error('Разрешите приложению кнопки сообщества.');
    denied.vkCode = 15;
    assert.equal(widget.needsInstallPreview(denied), true);
    assert.equal(widget.needsInstallPreview({ vkCode: 100 }), false);
    assert.equal(widget.needsInstallPreview(new Error('ВК не поставил кнопки на страницу.')), false);
});

test('ответ загрузки картинки готовится для сохранения', () => {
    const fields = widget.uploadFields('{"hash":"abc","server":"1"}');
    assert.equal(fields.hash, 'abc');
    assert.equal(Buffer.from(fields.image, 'base64').toString(), '{"hash":"abc","server":"1"}');
});

test('обложка для телефона держит короткое слово по центру', async () => {
    for (const name of ['chat', 'rate', 'shop']) {
        const svg = widget.coverSvg(name);
        const word = name === 'chat' ? 'Чат ИИ' : name === 'rate' ? 'Рейтинг' : 'Магазин';
        assert.match(svg, new RegExp(word));
        assert.match(svg, /text-anchor="middle"/);
        const cover = await widget.paintCover(name);
        const meta = await sharp(cover).metadata();
        assert.equal(meta.width, 1530);
        assert.equal(meta.height, 384);
    }
});

test('картинка обрезается под обложку ВК', async () => {
    const source = await sharp({
        create: { width: 40, height: 40, channels: 3, background: { r: 20, g: 10, b: 40 } }
    }).png().toBuffer();
    const cover = await widget.fitCover(source);
    const meta = await sharp(cover).metadata();
    assert.equal(meta.width, 1530);
    assert.equal(meta.height, 384);
    assert.equal(meta.format, 'jpeg');
});
