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
    var WELCOME = 'Выберите модель и опишите, что создать. Файл придёт сюда и в «Мои работы»';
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

    function sessionCaption(name, priceLabel) {
        var left = String(name || '').trim();
        var right = String(priceLabel || '').trim();
        if (left && right) return left + ' · ' + right;
        return left || right;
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
                caption: sessionCaption(row.modelName, row.priceLabel),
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
        var limit = state.limit || 10;
        var known = {};
        var out = [];
        var i;
        session.forEach(function (row) {
            if (row && row.workId != null && String(row.workId) !== '') known[String(row.workId)] = 1;
        });
        if (!state.worksReady) {
            if (!state.worksFailed) out.push({ kind: 'status', text: 'Загружаю историю…' });
        } else {
            var rows = Array.isArray(state.works) ? state.works.slice(0, limit) : [];
            for (i = rows.length - 1; i >= 0; i--) {
                var work = rows[i];
                if (!work || work.id == null || known[String(work.id)]) continue;
                var prompt = String(work.prompt || '').trim();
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
        if (!out.length) out.push({ kind: 'welcome', text: WELCOME });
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
        var open = metrics.open !== false && Number.isFinite(vvHeight) && vvHeight > 0;
        if (!open) return { height: '', transform: '', dock: '', keyboard: false, scrollTop: 0 };
        var keyboard = inner - vvHeight - offsetTop > 80;
        return {
            height: Math.round(vvHeight) + 'px',
            transform: offsetTop ? ('translateY(' + Math.round(offsetTop) + 'px)') : '',
            dock: keyboard ? '8px' : 'calc(56px + env(safe-area-inset-bottom))',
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

    return {
        PHOTO_CAP: PHOTO_CAP,
        THUMB_EDGE: THUMB_EDGE,
        THUMB_QUALITY: THUMB_QUALITY,
        PROMPT_ROWS: PROMPT_ROWS,
        COPY_MS: COPY_MS,
        WELCOME: WELCOME,
        WAIT_REASON: WAIT_REASON,
        FOLD_HINT: FOLD_HINT,
        limitPhotos: limitPhotos,
        appendPhotos: appendPhotos,
        historyCaption: historyCaption,
        sessionCaption: sessionCaption,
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
        chatReady: chatReady
    };
});
