'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const input = require('./bratukha_input');

test('пустые дополнительные поля Suno оставляют простой режим', () => {
    const body = input.buildSiteInput({ key: 'suno', tool: 'suno', kind: 'audio' }, { prompt: 'тихая песня', quality: 'song' });
    assert.equal(body.input.customMode, 'false');
    assert.equal(body.input.prompt_simple, 'тихая песня');
    assert.equal(body.input.style, undefined);
});

test('расширенный Suno проверяется до сборки запроса', () => {
    assert.throws(() => input.assertTune('suno', 'song', { style: 'джаз' }, 'тихая песня'), /стиль|название|Длина|текст/i);
    const tune = { style: 'тихий джаз', title: 'Дождь', duration: '120', vocal: 'f', model: 'V6_MINI', lyrics: 'капля за каплей' };
    const checked = input.assertTune('suno', 'song', tune, 'тихая песня');
    assert.equal(checked.lyrics, 'капля за каплей');
    const body = input.buildSiteInput({ key: 'suno', tool: 'suno', kind: 'audio' }, { prompt: 'тихая песня', quality: 'song', tune });
    assert.equal(body.input.customMode, 'true');
    assert.equal(body.input.prompt_lyrics, 'капля за каплей');
    assert.equal(body.input.suno_model, 'V6_MINI');
    assert.equal(body.input.vocalGender, 'f');
    assert.equal(body.input.use_advanced, 'true');
    assert.equal(body.input.duration, 120);
});

test('звуки принимают темп и тональность и не принимают текст песни', () => {
    const body = input.buildSiteInput({ key: 'suno', tool: 'suno', kind: 'audio' }, {
        prompt: 'шум дождя',
        quality: 'sounds',
        tune: { tempo: '90', key: 'Am', loop: 'true' }
    });
    assert.equal(body.input.suno_generation_type, 'sounds');
    assert.equal(body.input.sounds_tempo, 90);
    assert.equal(body.input.sounds_key, 'Am');
    assert.equal(body.input.sounds_loop, true);
    assert.throws(() => input.assertTune('suno', 'sounds', { lyrics: 'текст песни длинный' }, 'шум дождя'), /звуков/);
});

test('Qwen и Flash не смешивают поля, клонирование закрыто', () => {
    const full = input.voiceInput('qwen3-tts', 'привет', { voice: 'Vivian', language: 'Russian', styleNote: 'спокойно' });
    assert.equal(full.generation_type, 'preset');
    assert.equal(full.style_instruction, 'спокойно');
    assert.equal(full.language_type, undefined);
    const designed = input.voiceInput('qwen3-tts', 'привет', { voiceDescription: 'низкий спокойный голос', language: 'English' });
    assert.equal(designed.generation_type, 'design');
    assert.equal(designed.voice, undefined);
    const flash = input.voiceInput('qwen3-tts-flash', 'привет', { voice: 'Cherry', language: 'Auto' });
    assert.equal(flash.language_type, 'Auto');
    assert.equal(flash.generation_type, undefined);
    assert.throws(() => input.assertTune('qwen3-tts-flash', '', { styleNote: 'спокойно' }, 'привет'), /короткой/);
    assert.throws(() => input.assertTune('qwen3-tts', '', { clone: true }, 'привет'), /Клонирование/);
    assert.throws(() => input.assertTune('qwen3-tts', '', { voice: 'Vivian', voiceDescription: 'новый' }, 'привет'), /не сочетаются/);
});

test('проверка параметров стоит до списания кредитов', () => {
    const src = fs.readFileSync(path.join(__dirname, 'generate.js'), 'utf8');
    const run = src.slice(src.indexOf('async function run'), src.indexOf('async function generateForWeb'));
    assert.equal(run.indexOf('assertTune') > 0, true);
    assert.equal(run.indexOf('assertTune') < run.indexOf('beginGenCharge'), true);
});
