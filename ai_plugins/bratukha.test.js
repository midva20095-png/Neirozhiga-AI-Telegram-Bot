require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const { operationOutcome, isMedia, collectSiteFiles } = require('./bratukha_plugin');

test('статус Братухи «выполняется» значит ждать, а не ошибку', () => {
    assert.equal(operationOutcome('processing'), 'wait');
    assert.equal(operationOutcome('queued'), 'wait');
    assert.equal(operationOutcome(''), 'wait');
    assert.equal(operationOutcome('completed'), 'ready');
    assert.equal(operationOutcome('succeeded'), 'ready');
    assert.equal(operationOutcome('failed'), 'failed');
    assert.equal(operationOutcome('cancelled'), 'failed');
});

test('готовый ролик mp4 и webm принимается как файл', () => {
    const mp4 = Buffer.alloc(64);
    mp4.write('ftyp', 4, 'ascii');
    assert.equal(isMedia(mp4), true);
    const webm = Buffer.alloc(32);
    webm[0] = 0x1a;
    webm[1] = 0x45;
    webm[2] = 0xdf;
    webm[3] = 0xa3;
    assert.equal(isMedia(webm), true);
    assert.equal(isMedia(Buffer.alloc(64), 'video/mp4'), true);
    assert.equal(isMedia(Buffer.from('не файл'.padEnd(40, '.')), 'text/html'), false);
});

test('если второй файл не скачался, частичный файл не возвращается и ссылка не пишется', async () => {
    const logs = [];
    const original = console.error;
    console.error = (line) => { logs.push(String(line)); };
    try {
        const first = Buffer.from('one');
        await assert.rejects(() => collectSiteFiles(['https://files.example/a', 'https://files.example/secret'], 2, 0, async (url) => {
            if (String(url).endsWith('secret')) throw new Error('https://files.example/secret?sig=1');
            return first;
        }), (error) => {
            assert.equal(error.code, 'partial');
            assert.equal(String(error.message).includes('http'), false);
            return true;
        });
        assert.equal(logs.some((line) => line.includes('следующий файл не скачался')), true);
        assert.equal(logs.some((line) => line.includes('http')), false);
        await assert.rejects(() => collectSiteFiles(['https://files.example/a'], 1, 0, async () => {
            throw new Error('первый');
        }), /первый/);
    } finally {
        console.error = original;
    }
});
