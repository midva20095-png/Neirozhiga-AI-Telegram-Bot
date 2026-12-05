(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.nyChat = api;
})(typeof self !== 'undefined' ? self : this, function () {
    var PHOTO_CAP = 6;
    var THUMB_EDGE = 256;
    var THUMB_QUALITY = 0.7;
    var PROMPT_ROWS = 6;
    var COPY_MS = 2000;
    var HISTORY_PAGE = 5;
    var PROMPT_CLIP = 80;
    var WELCOME_STEPS = [
        'Выберите модель.',
        'Опишите, что создать.',
        'Файл придёт сюда и в «Мои работы».'
    ];
    var WELCOME = WELCOME_STEPS.map(function (line, index) { return (index + 1) + ' ' + line; }).join(' ');
    var MODEL_HINT = 'Нажмите, чтобы выбрать другую модель';
    var MODEL_HINT_KEY = 'nyChatModelHint';
    var WAIT_REASON = 'Идёт генерация, подождите';
    var FOLD_HINT = 'Можно свернуть приложение, результат появится в «Мои работы».';

    function limitPhotos(list) {
        return (list || []).slice(0, PHOTO_CAP);
    }

    function appendPhotos(current, incoming) {
        return (current || []).concat(incoming || []).slice(-PHOTO_CAP);
    }

    function historyCaption(name) {
        return String(name || '').trim();
    }

    function clipPrompt(text) {
        var value = String(text || '').trim();
        if (value.length <= PROMPT_CLIP) return value;
        return value.slice(0, PROMPT_CLIP) + '…';
    }

    function sessionCaption(name, priceLabel, settingsLabel) {
        var parts = [];
        var left = String(name || '').trim();
        var right = String(priceLabel || '').trim();
        var extra = String(settingsLabel || '').trim();
        if (left) parts.push(left);
        if (right) parts.push(right);
        if (extra) parts.push(extra);
        return parts.join(' · ');
    }

    function clearedComposer() {
        return { prompt: '', photos: [], thumbs: [], voice: null, voiceSeconds: 0 };
    }

    function restoreComposer(current, pending) {
        current = current || {};
        pending = pending || {};
        var text = String(current.prompt || '').trim();
        var photos = current.photos || [];
        if (text || photos.length) {
            return {
                prompt: current.prompt || '',
                photos: photos.slice(),
                thumbs: (current.thumbs || []).slice(),
                voice: current.voice || null,
                voiceSeconds: Number(current.voiceSeconds) || 0,
                quality: current.quality,
                duration: current.duration,
                aspect: current.aspect,
                kept: true
            };
        }
        return {
            prompt: pending.prompt || '',
            photos: limitPhotos(pending.photos || []),
            thumbs: limitPhotos(pending.thumbs || []),
            voice: pending.voice || null,
            voiceSeconds: Number(pending.voiceSeconds) || 0,
            quality: pending.quality,
            duration: pending.duration,
            aspect: pending.aspect,
            kept: false
        };
    }

    function modelHintOn(stored) {
        return String(stored == null ? '' : stored) !== '1';
    }

    function hasSettings(model) {
        if (!model) return false;
        if (model.ratio && model.aspects && model.aspects.length) return true;
        if (model.qualities && model.qualities.length > 1) return true;
        if (model.durations && model.durations.length > 1) return true;
        return false;
    }

    function settingsLabel(model, picks) {
        if (!model) return '';
        picks = picks || {};
        var parts = [];
        if (model.ratio && picks.aspect) parts.push(String(picks.aspect));
        if (model.qualities && model.qualities.length > 1 && picks.quality) {
            var found = null;
            for (var i = 0; i < model.qualities.length; i++) {
                if (model.qualities[i].id === picks.quality) found = model.qualities[i];
            }
            parts.push(found && found.name ? String(found.name) : String(picks.quality));
        }
        if (model.durations && model.durations.length && picks.duration) parts.push(String(picks.duration) + ' сек');
        return parts.join(' · ');
    }

    function settingsGap(model, picks) {
        if (!model) return '';
        picks = picks || {};
        if (model.ratio && model.aspects && model.aspects.length && !picks.aspect) return 'Выберите формат';
        if (model.qualities && model.qualities.length > 1 && !picks.quality) return 'Выберите качество';
        if (model.durations && model.durations.length > 1 && !picks.duration) return 'Выберите длительность';
        return '';
    }

    function clipState(model) {
        if (!model) return { enabled: false, reason: 'Модель ещё не загрузилась' };
        if (model.audio) return { enabled: true, reason: '' };
        if (model.image === 'required' || model.image === 'optional') return { enabled: true, reason: '' };
        return { enabled: false, reason: 'Эта модель без фото' };
    }

    function composerState(input) {
        input = input || {};
        var model = input.model || null;
        var prompt = String(input.prompt || '').trim();
        var photos = input.photos || [];
        var price = Number(input.price) || 0;
        var have = Number(input.balance);
        var gap = settingsGap(model, input.picks);
        var clip = clipState(model);
        var lack = '';
        if (price > 0 && Number.isFinite(have) && have < price) {
            lack = 'Недостаточно кредитов. На балансе ' + have + ', нужно ' + price + '.';
        }
        var waiting = !!(input.jobActive || input.busy);
        var reason = '';
        if (waiting) reason = WAIT_REASON;
        else if (gap) reason = gap;
        else if (lack) reason = lack;
        else if (model && model.audio && (!photos.length || !(Number(input.voiceSeconds) > 0))) reason = 'Прикрепите фото и голосовое';
        else if (model && model.image === 'required' && !photos.length) reason = 'Прикрепите фото';
        else if (model && model.image === 'forbidden' && !prompt) reason = 'Напишите запрос';
        else if (!prompt && !photos.length) reason = 'Напишите запрос';
        return {
            canSend: !reason,
            reason: reason,
            clipEnabled: clip.enabled,
            clipReason: clip.reason,
            lack: lack
        };
    }

    function retryDraft(row) {
        if (!row || row.source === 'work' || row.retry === false) return null;
        if (row.status !== 'error' && row.kind !== 'error') return null;
        return {
            prompt: row.prompt || '',
            photos: limitPhotos(row.photos || []),
            thumbs: limitPhotos(row.thumbs || []),
            modelKey: row.modelKey || '',
            quality: row.quality == null ? null : row.quality,
            duration: row.duration == null ? null : row.duration,
            aspect: row.aspect == null ? null : row.aspect,
            voice: row.voice || null,
            voiceSeconds: Number(row.voiceSeconds) || 0,
            send: false
        };
    }

    function sessionItem(row) {
        row = row || {};
        if (row.role === 'user') {
            return {
                kind: 'user',
                source: 'session',
                id: row.id,
                text: row.prompt || '',
                caption: sessionCaption(row.modelName, row.priceLabel, row.settings),
                thumbs: limitPhotos(row.thumbs || []),
                retry: false,
                workId: row.workId || null
            };
        }
        if (row.status === 'wait') {
            return {
                kind: 'wait',
                mode: row.mode || 'spin',
                source: 'session',
                id: row.id,
                line: row.line || '',
                retry: false
            };
        }
        if (row.status === 'error') {
            return {
                kind: 'error',
                source: 'session',
                id: row.id,
                text: row.error || 'Ошибка',
                retry: true
            };
        }
        return {
            kind: 'result',
            source: 'session',
            id: row.id,
            retry: false,
            workId: row.workId || null,
            result: {
                text: row.text || '',
                type: row.type || '',
                media: row.media || '',
                more: row.more || [],
                workId: row.workId || null,
                cost: row.cost,
                balance: row.balance,
                modelName: row.modelName || '',
                prompt: row.prompt || '',
                created_at: row.created_at || null,
                shared: !!row.shared
            }
        };
    }

    function buildFeed(state) {
        state = state || {};
        var session = Array.isArray(state.session) ? state.session : [];
        var limit = Number.isFinite(Number(state.limit)) ? Number(state.limit) : HISTORY_PAGE;
        var known = {};
        var out = [];
        var i;
        session.forEach(function (row) {
            if (row && row.workId != null && String(row.workId) !== '') known[String(row.workId)] = 1;
        });
        if (!state.worksReady) {
            if (!state.worksFailed) out.push({ kind: 'status', text: 'Загружаю историю…' });
        } else {
            var rows = Array.isArray(state.works) ? state.works : [];
            var picked = [];
            var more = false;
            for (i = 0; i < rows.length; i++) {
                var older = rows[i];
                if (!older || older.id == null || known[String(older.id)]) continue;
                if (picked.length >= limit) { more = true; break; }
                picked.push(older);
            }
            if (more) out.push({ kind: 'earlier', text: 'Показать ранее' });
            for (i = picked.length - 1; i >= 0; i--) {
                var work = picked[i];
                var prompt = clipPrompt(work.prompt);
                if (prompt) {
                    out.push({
                        kind: 'user',
                        source: 'work',
                        workId: work.id,
                        text: prompt,
                        caption: historyCaption(work.model),
                        thumbs: [],
                        retry: false
                    });
                }
                out.push({
                    kind: 'file',
                    source: 'work',
                    workId: work.id,
                    retry: false,
                    work: {
                        id: work.id,
                        kind: work.kind || 'image',
                        model: work.model || '',
                        prompt: work.prompt || '',
                        created_at: work.created_at || null,
                        shared: !!work.shared
                    }
                });
            }
        }
        session.forEach(function (row) { out.push(sessionItem(row)); });
        if (state.jobActive && !session.some(function (row) { return row && row.status === 'wait'; })) {
            out.push({ kind: 'wait', mode: 'percent', source: 'job', retry: false });
        }
        if (!out.length) out.push({ kind: 'welcome', text: WELCOME, steps: WELCOME_STEPS.slice() });
        return out;
    }

    function enterAction(eventLike) {
        if (!eventLike || eventLike.key !== 'Enter') return 'none';
        if (eventLike.isComposing || eventLike.shiftKey || eventLike.coarse) return 'newline';
        return 'send';
    }

    function stickToBottom(metrics) {
        var top = Number(metrics && metrics.scrollTop) || 0;
        var height = Number(metrics && metrics.scrollHeight) || 0;
        var view = Number(metrics && metrics.clientHeight) || 0;
        if (height <= view + 1) return true;
        return top + view >= height - 48;
    }

    function jumpVisible(stick, unseen) {
        return !stick && !!unseen;
    }

    function progressView(job, note) {
        var pct = Math.max(0, Math.min(95, Number(job && job.percent) || 0));
        return {
            mode: 'percent',
            percent: pct,
            about: 'около ' + pct + '%',
            remain: (job && job.remain) || '',
            line: (job && job.line) || '',
            hint: FOLD_HINT,
            note: note || ''
        };
    }

    function syncWaitView(line) {
        return { mode: 'spin', line: line || 'Генерирую…', percent: null };
    }

    function needsCopy(result) {
        if (!result || result.error) return false;
        var type = result.type;
        if (type === 'image' || type === 'video' || type === 'audio') return false;
        return !!String(result.text || '').trim();
    }

    function copyText(text, env) {
        var value = String(text == null ? '' : text);
        env = env || {};
        function fallback() {
            var doc = env.document;
            if (!doc || !doc.body || typeof doc.createElement !== 'function' || typeof doc.execCommand !== 'function') {
                return { ok: false, how: 'none' };
            }
            var area = doc.createElement('textarea');
            area.value = value;
            doc.body.appendChild(area);
            if (typeof area.select === 'function') area.select();
            var ok = false;
            try { ok = !!doc.execCommand('copy'); } catch (e) { ok = false; }
            if (typeof area.remove === 'function') area.remove();
            return { ok: ok, how: 'textarea' };
        }
        var clip = env.clipboard;
        if (clip && typeof clip.writeText === 'function') {
            return Promise.resolve()
                .then(function () { return clip.writeText(value); })
                .then(function () { return { ok: true, how: 'clipboard' }; })
                .catch(function () { return fallback(); });
        }
        return Promise.resolve(fallback());
    }

    function classicOn(search, stored) {
        var text = String(search || '');
        if (/(?:^|[?&#])classic=1(?:&|$)/.test(text)) return true;
        return String(stored || '') === '1';
    }

    function keyboardFrame(metrics) {
        metrics = metrics || {};
        var vvHeight = Number(metrics.vvHeight);
        var offsetTop = Number(metrics.offsetTop) || 0;
        var inner = Number(metrics.innerHeight) || 0;
        var bar = Number(metrics.barHeight);
        var measured = Number.isFinite(bar) && bar > 0 ? Math.round(bar) : 0;
        var open = metrics.open !== false && Number.isFinite(vvHeight) && vvHeight > 0;
        var closedDock = measured
            ? ('calc(' + measured + 'px + env(safe-area-inset-bottom))')
            : 'calc(var(--tab-h, 56px) + env(safe-area-inset-bottom))';
        if (!open) return { height: '', transform: '', dock: '', bar: measured ? (measured + 'px') : '', keyboard: false, scrollTop: 0 };
        var keyboard = inner - vvHeight - offsetTop > 80;
        return {
            height: Math.round(vvHeight) + 'px',
            transform: offsetTop ? ('translateY(' + Math.round(offsetTop) + 'px)') : '',
            dock: keyboard ? '8px' : closedDock,
            bar: measured ? (measured + 'px') : '',
            keyboard: keyboard,
            scrollTop: 0
        };
    }

    function parkChat(state) {
        state = state || {};
        var away = !!state.away;
        var session = (Array.isArray(state.session) ? state.session : []).map(function (row) {
            if (!row || !away) return row;
            var next = Object.assign({}, row);
            var keepFull = row.status === 'wait' || row.status === 'error';
            if (!keepFull) {
                next.photos = [];
                if (row.workId) {
                    next.media = '';
                    next.more = [];
                }
            } else {
                next.photos = appendPhotos([], row.photos || []);
            }
            next.thumbs = appendPhotos([], row.thumbs || []);
            return next;
        });
        return {
            photos: appendPhotos([], state.photos || []),
            thumbs: appendPhotos([], state.thumbs || []),
            draft: state.draft || '',
            scroll: Number(state.scroll) || 0,
            session: session
        };
    }

    function bubble(side, inner) {
        return '<div class="bubble ' + (side === 'me' ? 'me' : 'them') + '">' + (inner || '') + '</div>';
    }

    function chatReady(api) {
        return !!(api && typeof api.buildFeed === 'function' && typeof api.composerState === 'function' && typeof api.retryDraft === 'function' && typeof api.copyText === 'function');
    }

    var COMPOSER_EVENTS = {
        input: -1,
        change: -1,
        keyup: -1,
        paste: 0,
        compositionend: -1,
        focus: -1,
        blur: -1
    };

    function composerEventPlan(name) {
        if (!Object.prototype.hasOwnProperty.call(COMPOSER_EVENTS, name)) return { sync: false, delay: -1 };
        return { sync: true, delay: COMPOSER_EVENTS[name] };
    }

    function syncComposer(input) {
        input = input || {};
        var field = input.field || {};
        var prompt = field.value != null ? String(field.value) : String(input.draft || '');
        var state = composerState({
            model: input.model,
            prompt: prompt,
            photos: input.photos,
            voiceSeconds: input.voiceSeconds,
            price: input.price,
            balance: input.balance,
            jobActive: !!input.jobActive,
            busy: !!input.busy,
            picks: input.picks
        });
        var reason = state.reason;
        if (String(prompt).trim() && reason === 'Напишите запрос') reason = '';
        return {
            prompt: prompt,
            draft: prompt,
            canSend: !reason,
            reason: reason,
            ariaDisabled: !!reason,
            fieldLength: prompt.length,
            draftLength: String(input.draft || '').length,
            event: input.event || '',
            at: Number(input.at) || 0
        };
    }

    function composerPress(input) {
        var next = syncComposer(Object.assign({}, input || {}, { event: (input && input.event) || 'click' }));
        return { send: next.canSend, state: next };
    }

    function composerDebug(input) {
        input = input || {};
        var next = syncComposer(input);
        var have = Number(input.balance);
        var job = input.jobStatus ? String(input.jobStatus) : (input.jobActive ? 'идёт' : 'нет');
        return {
            state: next,
            text: [
                'textarea: ' + next.fieldLength,
                'draft: ' + next.draftLength,
                'busy: ' + !!input.busy,
                'задача: ' + job,
                'фото: ' + ((input.photos || []).length),
                'баланс: ' + (Number.isFinite(have) ? String(have) : '—'),
                'цена: ' + (Number(input.price) || 0),
                'причина: ' + (next.reason || '—'),
                'sync: ' + String(input.time || ''),
                'событие: ' + (next.event || '—')
            ].join('\n')
        };
    }

    return {
        PHOTO_CAP: PHOTO_CAP,
        THUMB_EDGE: THUMB_EDGE,
        THUMB_QUALITY: THUMB_QUALITY,
        PROMPT_ROWS: PROMPT_ROWS,
        COPY_MS: COPY_MS,
        HISTORY_PAGE: HISTORY_PAGE,
        PROMPT_CLIP: PROMPT_CLIP,
        WELCOME: WELCOME,
        WELCOME_STEPS: WELCOME_STEPS,
        MODEL_HINT: MODEL_HINT,
        MODEL_HINT_KEY: MODEL_HINT_KEY,
        WAIT_REASON: WAIT_REASON,
        FOLD_HINT: FOLD_HINT,
        limitPhotos: limitPhotos,
        appendPhotos: appendPhotos,
        historyCaption: historyCaption,
        clipPrompt: clipPrompt,
        sessionCaption: sessionCaption,
        clearedComposer: clearedComposer,
        restoreComposer: restoreComposer,
        modelHintOn: modelHintOn,
        hasSettings: hasSettings,
        settingsLabel: settingsLabel,
        settingsGap: settingsGap,
        composerState: composerState,
        retryDraft: retryDraft,
        buildFeed: buildFeed,
        enterAction: enterAction,
        stickToBottom: stickToBottom,
        jumpVisible: jumpVisible,
        progressView: progressView,
        syncWaitView: syncWaitView,
        needsCopy: needsCopy,
        copyText: copyText,
        classicOn: classicOn,
        keyboardFrame: keyboardFrame,
        parkChat: parkChat,
        bubble: bubble,
        chatReady: chatReady,
        composerEventPlan: composerEventPlan,
        syncComposer: syncComposer,
        composerPress: composerPress,
        composerDebug: composerDebug
    };
});
