require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const memory = require('./text-memory');
const kie = require('./kie');
const catalog = require('./catalog');

test('сайт отдаёт модели последние 8 реплик и длинную первую', () => {
    const short = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: 'р' + i }));
    assert.equal(memory.modelHist(short).length, 8);
    const long = [{ role: 'user', text: 'а'.repeat(701) }].concat(short);
    const kept = memory.modelHist(long);
    assert.equal(kept[0].text.length, 701);
    assert.equal(kept.length, 9);
    const plain = [{ role: 'user', text: 'коротко' }].concat(short);
    assert.deepEqual(memory.modelHist(plain).map(item => item.text), short.map(item => item.text));
});

test('DeepSeek и GigaChat держат хвост переписки как на сайте', () => {
    const turns = memory.chatTurns('как меня зовут', [
        { role: 'user', text: 'меня зовут Влад' },
        { role: 'model', text: 'Запомнила' }
    ], 3500);
    assert.equal(turns[0].content, 'меня зовут Влад');
    assert.equal(turns.at(-1).content, 'как меня зовут');
    const deep = kie.buildChat(catalog.getModel('kie-deepseek', { includeDisabled: true }), 'как меня зовут', [
        { role: 'user', text: 'меня зовут Влад' },
        { role: 'model', text: 'Запомнила' }
    ]);
    assert.match(deep.body.input, /Влад/);
    assert.match(deep.body.input, /как меня зовут/);
});

test('модели Братухи берут до 3 пар, Gemini 4 Neon не переписан', () => {
    const history = [];
    for (let i = 0; i < 5; i++) {
        history.push({ role: 'user', text: 'в' + i, at: Date.now() });
        history.push({ role: 'model', text: 'о' + i, at: Date.now() });
    }
    assert.equal(memory.pairs(history).length, 3);
    assert.equal(require('./neon').memory([{ question: 'а', answer: 'б', at: Date.now() }]).length, 1);
    assert.equal(catalog.quote(catalog.getModel('flash'), {}), 4);
    assert.equal(catalog.priceLabel(catalog.getModel('gemini-4-neon', { includeDisabled: true })), 'до 5 кр');
});
