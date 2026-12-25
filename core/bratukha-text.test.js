require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const book = require('./bratukha-text');
const catalog = require('./catalog');

test('рубли Братухи считаются по цене документации и округляются вверх до искры', () => {
    const bill = book.price({ usage: { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 } }, 'gpt-6-luna');
    assert.equal(bill.amount, 1);
    assert.equal(bill.facts.markup, 1);
    assert.equal(bill.facts.currency, 'RUB');
    assert.equal(bill.facts.inputRubPer1M, 15);
    assert.equal(bill.facts.outputRubPer1M, 60);
    const exact = book.price({
        usage: {
            prompt_tokens: 1_000_000, completion_tokens: 1, total_tokens: 1_000_001,
            completion_tokens_details: { reasoning_tokens: 1 }
        }
    }, 'qwen3.5-9b');
    assert.equal(exact.amount, book.sparksRaw(1_000_000 * 10 + 30));
    assert.equal(book.sparksRaw(1_000_000), 100);
    assert.equal(book.price({ usage: { prompt_tokens: 100000, completion_tokens: 100000, total_tokens: 200000 } }, 'gemini-3.8-flash').amount, 5400);
    assert.throws(() => book.price({ usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 99 } }, 'gpt-6-luna'));
});

test('потолок резерва считается по тарифу Братухи и не трогает Gemini 4 Neon', () => {
    assert.equal(book.MODELS['gpt-6-luna'].cap, 5);
    assert.equal(book.MODELS['claude-fable-5.1'].cap, 26);
    assert.equal(book.budget('Вопрос', [], 100, 'gpt-6-luna').maxOutputTokens, 1800);
    assert.ok(book.budget('а'.repeat(4000), [], 100, 'claude-fable-5.1').hold <= 8000);
    assert.equal(catalog.quote(catalog.getModel('flash'), {}), 4);
    const neon = catalog.getModel('gemini-4-neon', { includeDisabled: true });
    assert.equal(catalog.quote(neon, {}), 0.01);
    assert.equal(catalog.priceLabel(neon), 'до 5 кр');
});
