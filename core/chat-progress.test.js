'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const progress = require('./chat-progress');
const { spec } = require('./nano-banana-3');

function clock(t) {
    let now = 100, tick, cleared = 0;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(global, 'setInterval', (fn, ms) => {
        tick = fn;
        return { ms };
    });
    t.mock.method(global, 'clearInterval', () => { cleared++; });
    return {
        async advance(ms) {
            now += ms;
            tick();
            await new Promise(resolve => setImmediate(resolve));
        },
        cleared: () => cleared
    };
}

test('картинка · оценка по времени, очередь, задержка, отправка и остановка таймера', async t => {
    const time = clock(t);
    const p = progress.create(spec, 'cheap_1k');
    const edits = [];
    assert.match(p.initial, /Создаю изображение · Nano Banana 3\n░{10} Около 0%/);
    p.watch(async text => edits.push(text));
    p.stage('queued');
    await time.advance(5000);
    assert.match(edits.at(-1), /в очереди.*\n.*Около 16%/);
    p.stage('generating');
    await time.advance(10000);
    assert.match(edits.at(-1), /█████░░░░░ Около 50%/);
    await time.advance(30000);
    assert.match(edits.at(-1), /█{9}░ Около 95%\nДольше обычного · прошло 45 с/);
    p.stage('download');
    await time.advance(5000);
    assert.match(edits.at(-1), /Получаю результат/);
    p.stage('sending');
    await time.advance(5000);
    assert.match(edits.at(-1), /Отправляю результат/);
    assert.ok(edits.every(text => !text.includes('100%')));
    await p.finish('sent');
    assert.match(edits.at(-1), /Готово · 100%/);
    await time.advance(10000);
    await p.finish('error');
    assert.equal(edits.length, 6);
    assert.equal(time.cleared(), 1);
});

test('оценка использует медиану успешных отправок для выбранного режима', async t => {
    const time = clock(t);
    const model = {...spec, key:'sample'};
    for (const ms of [10000, 40000, 70000, 90000, 90000]) {
        const p = progress.create(model,'normal_4k');
        p.watch(async () => {});
        await time.advance(ms);
        await p.finish(ms === 90000 ? 'error' : 'sent');
    }
    for (const [mode,value] of [['normal_4k',50],['normal_8k',66]]) {
        const p = progress.create(model,mode);
        let shown;
        p.watch(text => { shown = text; });
        await time.advance(20000);
        assert.ok(shown.includes('Около ' + value + '%'));
        await p.finish('delivery');
        assert.doesNotMatch(shown, /100%/);
    }
});

test('медленная правка не перезаписывает финал, отказ API не прерывает обработку', async t => {
    const time = clock(t);
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    const edits = [];
    const p = progress.create(spec, 'normal_2k');
    p.watch(async (text, final) => {
        if (!final) await wait;
        edits.push(text);
        if (final) throw new Error('edit failed');
    });
    await time.advance(5000);
    await time.advance(5000);
    const done = p.finish('error');
    release();
    await done;
    assert.equal(edits.length, 2);
    assert.equal(edits[1], 'Генерация остановлена.');
    assert.ok(edits.every(text => !text.includes('100%')));
});

test('медиа подписаны по типу, короткие текстовые ответы не затронуты', () => {
    assert.equal(progress.create({kind:'text'}), null);
    for (const [kind,key,title] of [['video','wan','Генерирую видео'],['audio','suno','Генерирую музыку'],
        ['audio','qwen3-tts','Озвучиваю текст'],['audio','qwen3-tts-flash','Озвучиваю текст']]) {
        assert.ok(progress.create({kind,key,name:key}).initial.includes(title));
    }
});
