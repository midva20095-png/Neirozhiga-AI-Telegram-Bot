'use strict';

const pace = require('./gen-jobs');

// Only times, shared across both chats. Keys come from the catalogue, never from prompts.
const recent = new Map();

function create(model, quality) {
    if (!['image', 'video', 'audio'].includes(model?.kind)) return null;
    const mode = model.qualities?.find(q => q.id === quality)?.id || model.quality || '';
    const key = model.key + '/' + mode;
    const spec = {
        kind: model.kind,
        voice: model.key === 'qwen3-tts' || model.key === 'qwen3-tts-flash',
        modelName: model.name,
        expectedMs: pace.expectedMs(model.kind, recent.get(key)),
        stage: 'generating'
    };
    const interval = model.kind === 'image' ? 5000 : 8000;
    let started, timer, edit, pending, terminal;
    const initial = pace.chatProgressLine(spec);

    function watch(update) {
        if (started != null || terminal) return;
        started = Date.now();
        edit = update;
        timer = setInterval(() => {
            if (terminal || pending) return;
            const elapsedMs = Date.now() - started;
            const text = pace.chatProgressLine({ ...spec, elapsedMs });
            pending = publish(text, false).finally(() => { pending = null; });
        }, interval);
        timer.unref?.();
    }

    // Edits are optional. They must never trigger a retry of a paid operation or a delivery.
    async function publish(text, final) {
        try { await edit(text, final); } catch (_) {}
    }

    function stage(value) {
        if (!terminal) spec.stage = value;
    }

    function finish(outcome) {
        if (terminal) return terminal;
        clearInterval(timer);
        const success = outcome === 'sent';
        if (success && started != null) {
            const seconds = Math.max(1, (Date.now() - started) / 1000);
            recent.set(key, [...(recent.get(key) || []), seconds].slice(-20));
        }
        const text = success ? '✅ Готово · 100% · ' + spec.modelName
            : outcome === 'delivery' ? 'Доставку результата подтвердить не удалось.'
            : 'Генерация остановлена.';
        // A slow intermediate edit must finish before the final state.
        terminal = Promise.resolve(pending).then(() => edit && publish(text, true));
        return terminal;
    }

    return { initial, watch, stage, finish };
}

module.exports = { create };
