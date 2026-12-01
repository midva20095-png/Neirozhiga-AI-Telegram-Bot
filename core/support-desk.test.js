const test = require('node:test');
const assert = require('node:assert/strict');
const desk = require('./support-desk');

function choose(state, choice) {
    return desk.apply(state, { choice });
}

test('опрос собирает имя, проблему, ссылку и файлы одним обращением', () => {
    let state = desk.menuState();
    let step = choose(state, 'survey');
    assert.match(step.text, /обращаться/);
    step = desk.apply(step.state, { text: 'Анна' });
    step = desk.apply(step.state, { text: 'Не пришли кредиты' });
    step = desk.apply(step.state, { text: 'https://vk.com/wall1_2' });
    step = desk.apply(step.state, { file: 'photo' });
    assert.equal(step.handoff, null);
    step = desk.apply(step.state, { file: 'voice' });
    step = choose(step.state, 'skip-files');
    assert.equal(step.handoff.kind, 'brief');
    assert.match(step.handoff.body, /Анна/);
    assert.match(step.handoff.body, /Не пришли кредиты/);
    assert.match(step.handoff.body, /https:\/\/vk.com\/wall1_2/);
    assert.match(step.handoff.body, /Скрин/);
    assert.match(step.handoff.body, /Голосовое/);
    assert.equal(step.state.step, 'live');
    const next = desk.apply(step.state, { text: 'Ещё скрин не открывается' });
    assert.equal(next.handoff.kind, 'line');
    assert.match(next.handoff.body, /Ещё скрин/);
});

test('оператор обходит опрос и забирает уже собранное', () => {
    const started = choose(desk.menuState(), 'operator');
    assert.equal(started.handoff.kind, 'operator');
    assert.equal(started.handoff.body, 'Клиент просит оператора.');
    let step = choose(desk.menuState(), 'survey');
    step = desk.apply(step.state, { text: 'Илья' });
    step = choose(step.state, 'operator');
    assert.match(step.handoff.body, /Клиент просит оператора/);
    assert.match(step.handoff.body, /Илья/);
    assert.equal(step.state.step, 'live');
});

test('диалог закрывает клиент', () => {
    const live = desk.liveState(7);
    const end = choose(live, 'end');
    assert.equal(end.close, true);
    assert.equal(end.state.ticketId, 7);
    assert.match(end.text, /закрыт/);
});

test('разделы дают ссылку на кафедру и способ оплаты', () => {
    const guide = choose(desk.menuState(), 'guide');
    const course = choose(guide.state, 'topic:course');
    assert.match(course.text, new RegExp(desk.COURSE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(course.text, /Уроки/);
    const pay = choose(guide.state, 'topic:credits');
    assert.match(pay.text, /Пополнить/);
    assert.match(pay.text, /babayagaland.ru/);
    const ids = desk.rows('guide').flat().map(item => item.id);
    assert.ok(ids.includes('topic:course'));
    assert.ok(ids.includes('operator'));
});

test('из справки открытого диалога возврат остаётся в диалоге', () => {
    const live = desk.liveState(3);
    const guide = choose(live, 'guide');
    const back = choose(guide.state, 'menu');
    assert.equal(back.state.step, 'live');
    assert.equal(back.state.ticketId, 3);
    assert.equal(back.handoff, null);
});
