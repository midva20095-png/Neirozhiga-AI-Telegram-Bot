const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const works = require('./works');

function sample(name) {
    return fs.readFileSync(path.join(__dirname, 'fixtures', name));
}

test('в память попадает картинка, слишком большой файл и текст — нет', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const saved = works.prepareWork({ kind: 'image', model: 'Картинка', prompt: '  кот\nна   крыше  ', buffer: png });
    assert.equal(saved.kind, 'image');
    assert.equal(saved.mime, 'image/png');
    assert.equal(saved.prompt, 'кот на крыше');
    assert.equal(works.prepareWork({ kind: 'text', buffer: png }), null);
    assert.equal(works.prepareWork({ kind: 'image', buffer: Buffer.alloc(works.LIMITS.image + 1) }), null);
    assert.equal(works.prepareWork({ kind: 'image', buffer: Buffer.alloc(0) }), null);
});

test('ролик крупнее 16 МБ остаётся в истории', () => {
    const mp4 = Buffer.alloc(17 * 1024 * 1024);
    mp4.write('ftyp', 4, 'ascii');
    const saved = works.prepareWork({ kind: 'video', buffer: mp4 });
    assert.equal(saved.mime, 'video/mp4');
    assert.ok(works.LIMITS.video >= 48 * 1024 * 1024);
});

test('mp3 и wav узнаются по байтам, случайный буфер не звук', () => {
    const mp3 = sample('tone-noid3.mp3');
    const id3 = sample('tone-id3.mp3');
    const wav = sample('tone.wav');
    const junk = sample('tone-junk.wav');
    const edge = Buffer.alloc(works.LIMITS.audio);
    mp3.copy(edge);
    const over = Buffer.alloc(works.LIMITS.audio + 1);
    mp3.copy(over);
    assert.equal(works.prepareWork({ kind: 'audio', buffer: mp3 }).mime, 'audio/mpeg');
    assert.equal(works.prepareWork({ kind: 'audio', buffer: id3 }).mime, 'audio/mpeg');
    assert.equal(works.audioFacts(works.prepareWork({ kind: 'audio', buffer: edge }).buffer).ext, 'mp3');
    assert.equal(works.prepareWork({ kind: 'audio', buffer: edge }).buffer.length, works.LIMITS.audio);
    assert.equal(works.prepareWork({ kind: 'audio', buffer: over }), null);
    assert.equal(works.prepareWork({ kind: 'audio', buffer: wav }).mime, 'audio/wav');
    assert.equal(works.audioFacts(junk).ext, 'wav');
    assert.equal(works.audioFacts(sample('tone.ogg')).ext, 'ogg');
    assert.equal(works.audioFacts(sample('tone.m4a')).ext, 'm4a');
    assert.equal(works.audioMime(Buffer.from('ID3')), '');
    const shortRiff = Buffer.alloc(12);
    shortRiff.write('RIFF', 0, 'ascii');
    shortRiff.write('WAVE', 8, 'ascii');
    assert.equal(works.audioMime(shortRiff), '');
    assert.equal(works.audioMime(Buffer.from([0xff, 0xe0, 0x00, 0x00])), '');
    assert.equal(works.prepareWork({ kind: 'audio', buffer: Buffer.from('не звук, просто текст') }), null);
    const frame = Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
    assert.equal(works.audioMime(frame), 'audio/mpeg');
});

test('jpeg и mp4 узнаются по началу файла', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    assert.equal(works.prepareWork({ kind: 'image', buffer: jpeg }).mime, 'image/jpeg');
    const mp4 = Buffer.alloc(16);
    mp4.write('ftyp', 4, 'ascii');
    assert.equal(works.prepareWork({ kind: 'video', buffer: mp4 }).mime, 'video/mp4');
});
