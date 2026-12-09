require('./test-secrets');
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
    const onlyTag = Buffer.alloc(10);
    onlyTag.write('ID3', 0, 'ascii');
    onlyTag[3] = 3;
    assert.equal(works.audioMime(onlyTag), '');
    const tagPastEnd = Buffer.alloc(10);
    tagPastEnd.write('ID3', 0, 'ascii');
    tagPastEnd[3] = 3;
    tagPastEnd[9] = 20;
    assert.equal(works.audioMime(tagPastEnd), '');
    const tagNoAudio = Buffer.alloc(20);
    tagNoAudio.write('ID3', 0, 'ascii');
    tagNoAudio[3] = 4;
    assert.equal(works.audioMime(tagNoAudio), '');
    const shortRiff = Buffer.alloc(12);
    shortRiff.write('RIFF', 0, 'ascii');
    shortRiff.write('WAVE', 8, 'ascii');
    assert.equal(works.audioMime(shortRiff), '');
    assert.equal(works.audioMime(wav.subarray(0, wav.length - 100)), '');
    const dataHeader = Buffer.from(wav.subarray(0, 78));
    assert.equal(works.audioMime(dataHeader), '');
    assert.equal(works.audioMime(Buffer.from([0xff, 0xe0, 0x00, 0x00])), '');
    assert.equal(works.audioMime(Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4])), '');
    assert.equal(works.prepareWork({ kind: 'audio', buffer: Buffer.from('не звук, просто текст') }), null);
    const footer = Buffer.alloc(20 + mp3.length);
    footer.write('ID3', 0, 'ascii');
    footer[3] = 4;
    footer[5] = 0x10;
    mp3.copy(footer, 20);
    assert.equal(works.audioMime(footer), 'audio/mpeg');
    assert.equal(works.audioFacts(oddWav()).ext, 'wav');
    assert.equal(works.audioFacts(floatWav()).ext, 'wav');
    assert.equal(works.audioMime(emptyDataWav()), '');
});

function chunk(id, payload) {
    const size = payload.length;
    const body = Buffer.alloc(8 + size + (size & 1));
    body.write(id, 0, 'ascii');
    body.writeUInt32LE(size, 4);
    payload.copy(body, 8);
    return body;
}

function waveFile(parts) {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(12);
    head.write('RIFF', 0, 'ascii');
    head.writeUInt32LE(4 + body.length, 4);
    head.write('WAVE', 8, 'ascii');
    return Buffer.concat([head, body]);
}

function fmtChunk(format, bits) {
    const payload = Buffer.alloc(16);
    payload.writeUInt16LE(format, 0);
    payload.writeUInt16LE(1, 2);
    payload.writeUInt32LE(8000, 4);
    payload.writeUInt32LE(8000 * (bits / 8), 8);
    payload.writeUInt16LE(bits / 8, 12);
    payload.writeUInt16LE(bits, 14);
    return chunk('fmt ', payload);
}

function oddWav() {
    return waveFile([
        chunk('JUNK', Buffer.from([1])),
        fmtChunk(1, 8),
        chunk('data', Buffer.from([1, 2, 3, 4]))
    ]);
}

function floatWav() {
    const samples = Buffer.alloc(8);
    samples.writeFloatLE(0.25, 0);
    samples.writeFloatLE(-0.25, 4);
    return waveFile([fmtChunk(3, 32), chunk('data', samples)]);
}

function emptyDataWav() {
    return waveFile([fmtChunk(1, 16), chunk('data', Buffer.alloc(0))]);
}

test('jpeg и mp4 узнаются по началу файла', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    assert.equal(works.prepareWork({ kind: 'image', buffer: jpeg }).mime, 'image/jpeg');
    const mp4 = Buffer.alloc(16);
    mp4.write('ftyp', 4, 'ascii');
    assert.equal(works.prepareWork({ kind: 'video', buffer: mp4 }).mime, 'video/mp4');
});
