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
    var HISTORY_FAIL = 'История не загрузилась';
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
                modelName: row.modelName || '',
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
                retry: row.retry !== false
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

    function lateResultRows(result, seq) {
        result = result || {};
        var id = 'c' + seq;
        var rows = [];
        var prompt = String(result.jobPrompt || '').trim();
        if (prompt) {
            rows.push({
                id: id,
                role: 'user',
                prompt: prompt,
                thumbs: [],
                modelName: result.modelName || '',
                modelKey: '',
                priceLabel: '',
                settings: '',
                workId: result.workId || null
            });
        }
        rows.push({
            id: id + 'a',
            pair: id,
            role: 'assistant',
            status: 'done',
            type: result.type || '',
            text: result.text || '',
            media: result.media || '',
            more: result.more || [],
            workId: result.workId || null,
            cost: result.cost,
            balance: result.balance,
            modelName: result.modelName || '',
            prompt: prompt,
            created_at: result.created_at || null,
            shared: !!result.shared,
            photos: [],
            thumbs: []
        });
        return rows;
    }

    function lateErrorRow(message, seq) {
        return {
            id: 'c' + seq + 'a',
            pair: 'c' + seq,
            role: 'assistant',
            status: 'error',
            error: String(message || 'Ошибка'),
            retry: false,
            photos: [],
            thumbs: []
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
            if (state.worksFailed && !rows.length) out.push({ kind: 'histfail', text: HISTORY_FAIL });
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

    var SHEET_CHIPS = [
        { id: 'text', title: 'Текст', groups: ['text', 'text_pro', 'cheap'] },
        { id: 'image', title: 'Картинки', groups: ['cheap_image', 'image'] },
        { id: 'video', title: 'Видео', groups: ['video', 'video_mid', 'video_top'] },
        { id: 'music', title: 'Музыка', groups: ['music'] },
        { id: 'fix', title: 'Улучшить фото', groups: ['fix'] },
        { id: 'free', title: 'Бесплатные', groups: ['free'] }
    ];
    var QUICK_CHIPS = [
        { id: 'text', title: 'Текст' },
        { id: 'image', title: 'Картинка' },
        { id: 'video', title: 'Видео' },
        { id: 'music', title: 'Музыка' }
    ];
    var GIGA_TEXT_KEYS = ['giga-pro', 'giga-max', 'giga-ultra'];
    var SHEET_EMPTY = 'Ничего не найдено. Сбросьте поиск или выберите группу';
    var SHEET_FAIL = 'Не получилось выбрать модель. Попробуйте ещё раз';
    var RECENT_KEY = 'nyChatRecent';
    var RECENT_CAP = 3;

    function gigaTextKey(model) {
        return !!(model && GIGA_TEXT_KEYS.indexOf(model.key) >= 0);
    }

    function shownPrice(model) {
        if (!model) return 0;
        if (String(model.label || '').trim().toLowerCase() === 'бесплатно') return 0;
        if (model.free) return 0;
        var cost = Number(model.cost);
        if (!Number.isFinite(cost) || cost <= 0) return 0;
        return cost;
    }

    function modelListed(model) {
        if (!model || model.key == null || String(model.key) === '') return false;
        if (model.enabled === false || model.available === false) return false;
        if (gigaTextKey(model) && shownPrice(model) === 0) return false;
        return true;
    }

    function chipById(id) {
        for (var i = 0; i < SHEET_CHIPS.length; i++) {
            if (SHEET_CHIPS[i].id === id) return SHEET_CHIPS[i];
        }
        return null;
    }

    function photoMark(model) {
        if (!model) return '';
        if (model.audio || model.image === 'required') return 'нужно фото';
        if (model.image === 'optional') return 'можно с фото';
        return 'только текст';
    }

    function modelPrice(model) {
        if (!model) return '';
        if (model.label) return String(model.label);
        if (shownPrice(model) === 0) return 'бесплатно';
        return (Number(model.cost) || 0) + ' кр';
    }

    function shortDesc(model) {
        return String(model && model.desc || '')
            .replace(/цена задаётся в админке,?\s*/ig, '')
            .replace(/0\s*[—-]\s*бесплатно/ig, 'бесплатно')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/[.\s]+$/, '');
    }

    function matchesQuery(model, query) {
        var text = String(query || '').trim().toLowerCase();
        if (!text) return true;
        var hay = [model.name, model.short, model.desc].join(' ').toLowerCase();
        return hay.indexOf(text) >= 0;
    }

    function inSheet(model, chipId) {
        if (!modelListed(model)) return false;
        if (!chipId) return true;
        if (chipId === 'free') return model.group === 'free' || shownPrice(model) === 0;
        var chip = chipById(chipId);
        return !!(chip && chip.groups.indexOf(model.group) >= 0);
    }

    function sheetRow(model, current) {
        return {
            key: model.key,
            name: model.name || model.key,
            desc: shortDesc(model),
            price: modelPrice(model),
            mark: photoMark(model),
            current: model.key === current
        };
    }

    function sheetList(input) {
        input = input || {};
        var raw = Array.isArray(input.models) ? input.models : [];
        var models = raw.filter(modelListed);
        var index = {};
        raw.forEach(function (model, at) {
            if (model && model.key != null) index[model.key] = at;
        });
        var order = Array.isArray(input.groupOrder) ? input.groupOrder.slice() : [];
        var seenGroup = {};
        order.forEach(function (group) { seenGroup[group] = 1; });
        models.forEach(function (model) {
            if (model.group && !seenGroup[model.group]) {
                seenGroup[model.group] = 1;
                order.push(model.group);
            }
        });
        var titles = input.groupTitles || {};
        var chipId = input.chip || '';
        var query = input.query || '';
        var current = input.current || '';
        function visible(model) {
            return inSheet(model, chipId) && matchesQuery(model, query);
        }
        function byFrom(list) {
            return list.slice().sort(function (a, b) {
                var delta = (Number(a.from) || 0) - (Number(b.from) || 0);
                if (delta) return delta;
                return (index[a.key] || 0) - (index[b.key] || 0);
            });
        }
        var recent = [];
        var recentSeen = {};
        (Array.isArray(input.recent) ? input.recent : []).forEach(function (key) {
            if (recent.length >= RECENT_CAP) return;
            var model = null;
            for (var i = 0; i < models.length; i++) {
                if (models[i].key === key) model = models[i];
            }
            if (!model || recentSeen[model.key] || !visible(model)) return;
            recentSeen[model.key] = 1;
            recent.push(sheetRow(model, current));
        });
        var sections = [];
        order.forEach(function (group) {
            var rows = byFrom(models.filter(function (model) {
                return model.group === group && visible(model);
            }));
            if (!rows.length) return;
            sections.push({
                id: group,
                title: titles[group] || group,
                rows: rows.map(function (model) { return sheetRow(model, current); })
            });
        });
        var any = recent.length || sections.some(function (section) { return section.rows.length; });
        return {
            chips: SHEET_CHIPS.map(function (chip) {
                return { id: chip.id, title: chip.title, on: chip.id === chipId };
            }),
            quick: QUICK_CHIPS.map(function (chip) { return { id: chip.id, title: chip.title }; }),
            recent: recent,
            sections: sections,
            empty: any || (!String(query || '').trim() && !chipId) ? '' : SHEET_EMPTY
        };
    }

    function normalizeRecent(value) {
        var list = Array.isArray(value) ? value : [];
        var out = [];
        list.forEach(function (key) {
            key = String(key || '');
            if (!key || out.indexOf(key) >= 0) return;
            out.push(key);
        });
        return out.slice(0, RECENT_CAP);
    }

    function rememberRecent(list, key) {
        return normalizeRecent([key].concat(list || []));
    }

    function sheetGate(input) {
        var blocked = !!(input && (input.jobActive || input.busy));
        return { canOpen: !blocked, reason: blocked ? WAIT_REASON : '' };
    }

    function applyModelPick(currentKey, response) {
        var ok = !!(response && response.ok === true && response.model);
        if (!ok) {
            return { currentKey: currentKey || '', open: true, error: SHEET_FAIL, changed: false };
        }
        return { currentKey: response.model, open: false, error: '', changed: true };
    }

    function composerAfterModel(prev, next) {
        prev = prev || {};
        next = next || {};
        var keepPhotos = !!(next.audio || next.image === 'optional' || next.image === 'required');
        return {
            prompt: prev.prompt || '',
            photos: keepPhotos ? limitPhotos(prev.photos || []) : [],
            thumbs: keepPhotos ? limitPhotos(prev.thumbs || []) : [],
            voice: next.audio ? (prev.voice || null) : null,
            voiceSeconds: next.audio ? (Number(prev.voiceSeconds) || 0) : 0
        };
    }

    function sheetFrame(metrics) {
        metrics = metrics || {};
        var vv = Number(metrics.vvHeight);
        var height = Number.isFinite(vv) && vv > 0 ? Math.round(vv * 0.85) : 0;
        return {
            maxHeight: height ? (height + 'px') : '85vh',
            padBottom: 'env(safe-area-inset-bottom)'
        };
    }

    function resetSheetQuery(state) {
        state = state || {};
        return { query: '', chip: state.chip || '' };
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

    var CHAT_LAYOUT_BY_PLATFORM = { vk: 'chat', tg: 'chat' };
    var HINT_MS = 6000;

    function chatLayout(platform) {
        if (platform !== 'vk' && platform !== 'tg') return 'chat';
        return CHAT_LAYOUT_BY_PLATFORM[platform] === 'classic' ? 'classic' : 'chat';
    }

    function modelChipLabel(model, price) {
        var name = model && model.name ? String(model.name) : 'Модель';
        var cost = price == null || price === '' ? '' : String(price);
        return cost ? (name + ' · ' + cost + ' ▾') : (name + ' ▾');
    }

    function settingsChipLabel(model, picks) {
        if (!hasSettings(model)) return '';
        var label = settingsLabel(model, picks);
        return label ? ('⚙ ' + label) : '⚙';
    }

    function photoLimit(model) {
        if (!model || model.audio) return '';
        if (model.image === 'optional' || model.image === 'required') return '';
        return 'без фото';
    }

    function statusLine(input) {
        input = input || {};
        var parts = [];
        if (input.priceText) parts.push(String(input.priceText));
        var limit = input.limit != null ? String(input.limit) : photoLimit(input.model);
        if (limit) parts.push(limit);
        var reason = input.reason && input.reason !== 'Напишите запрос' ? String(input.reason) : '';
        return {
            text: parts.join(' · '),
            reason: reason,
            empty: !parts.length && !reason
        };
    }

    function hintOnce(stored) {
        var seen = String(stored == null ? '' : stored) === '1';
        return { show: !seen, store: '1', hideMs: HINT_MS };
    }

    function columnFrame(metrics) {
        metrics = metrics || {};
        var platform = metrics.platform || '';
        var tgStable = Number(metrics.tgStable);
        var tgHeight = Number(metrics.tgHeight);
        var vv = Number(metrics.vvHeight);
        var inner = Number(metrics.innerHeight) || 0;
        var offsetTop = Number(metrics.offsetTop) || 0;
        var bar = Number(metrics.barHeight);
        var measured = Number.isFinite(bar) && bar > 0 ? Math.round(bar) : 0;
        var envSafe = Number(metrics.envSafe) || 0;
        var inset = Math.max(Number(metrics.safeBottom) || 0, Number(metrics.contentSafeBottom) || 0);
        var tabInset = envSafe > 0 ? 0 : Math.max(0, Math.round(inset));
        var stable = Number.isFinite(tgStable) && tgStable > 0;
        var live = Number.isFinite(tgHeight) && tgHeight > 0;
        var keyboard = false;
        if (stable && live && tgStable - tgHeight > 80) keyboard = true;
        else if (Number.isFinite(vv) && vv > 0 && inner - vv - offsetTop > 80) keyboard = true;
        var height = 0;
        var source = 'dvh';
        if (keyboard && platform === 'tg' && live) {
            height = Math.round(tgHeight);
            source = 'tg';
        } else if (keyboard && Number.isFinite(vv) && vv > 0) {
            height = Math.round(vv);
            source = 'vv';
        } else if (platform === 'tg' && stable) {
            height = Math.round(tgStable);
            source = 'tg';
        } else if (Number.isFinite(vv) && vv > 0) {
            height = Math.round(vv);
            source = 'vv';
        }
        return {
            height: height ? (height + 'px') : '',
            source: source,
            keyboard: keyboard,
            dock: keyboard ? '8px' : (measured ? (measured + 'px') : 'var(--tab-h, 56px)'),
            tabInset: tabInset
        };
    }

    var TG_KEYBOARD_MIN = 80;

    function positive(value) {
        var n = Number(value);
        return Number.isFinite(n) && n > 0 ? n : 0;
    }

    function tgLaunchDenied(env) {
        if (env.vk || env.nyApi) return true;
        var token = env.token == null ? '' : String(env.token);
        var user = env.userId == null ? '' : String(env.userId);
        if (token.charAt(0) === '-' || user.charAt(0) === '-') return true;
        var raw = String(env.search || '').replace(/^\?/, '');
        if (!raw) return false;
        var params = new URLSearchParams(raw);
        return !!(params.get('vk_app_id') || params.get('vk_user_id') || params.get('vk_platform'));
    }

    function tgUserPositive(env) {
        var raw = env.userId != null && String(env.userId) !== '' ? String(env.userId) : String(env.token || '');
        return /^[1-9]\d*$/.test(raw.split('.')[0]);
    }

    // initData пуст при запуске с кнопки клавиатуры. Обычный браузер со скриптом Telegram
    // отдаёт platform «unknown». Токен ВК начинается с «-», параметры запуска ВК — vk_*.
    function tgVideoAction(state) {
        state = state || {};
        if (state.error) return { fetch: false, fallback: true };
        if (!state.visible) return { fetch: false, fallback: false };
        var left = Number(state.expiresIn);
        if (!state.link || (Number.isFinite(left) && left <= 0)) return { fetch: true, fallback: false, refresh: !!state.link };
        return { fetch: false, fallback: false, src: state.link, refreshIn: left };
    }

    function isTgOnly(env) {
        env = env || {};
        if (!env.tg || tgLaunchDenied(env)) return false;
        if (String(env.platform || '') === 'unknown') return false;
        if (String(env.initData || '') !== '') return true;
        var platform = String(env.platform || '');
        if (!platform) return false;
        if (env.userId == null && (env.token == null || env.token === '')) return true;
        return tgUserPositive(env);
    }

    // Клавиатура всегда уменьшает окно или visualViewport; viewportHeight Telegram может отставать,
    // поэтому он берётся, только когда страница своих размеров не сообщает.
    function tgVisibleHeight(metrics) {
        metrics = metrics || {};
        var list = [positive(metrics.vvHeight), positive(metrics.innerHeight)].filter(Boolean);
        if (!list.length) list = [positive(metrics.tgHeight)].filter(Boolean);
        return list.length ? Math.round(Math.min.apply(null, list)) : 0;
    }

    // Высота без клавиатуры: viewportStableHeight, а если живая высота Telegram больше (стабильная ещё не обновилась),
    // то живая. Окно и visualViewport ограничивают сверху. Без данных Telegram берётся visualViewport, иначе 100dvh.
    function tgClosedHeight(metrics) {
        metrics = metrics || {};
        var best = Math.max(positive(metrics.tgStable), positive(metrics.tgHeight));
        var vv = positive(metrics.vvHeight);
        var inner = positive(metrics.innerHeight);
        var height = best || vv || 0;
        if (height && inner) height = Math.min(height, inner);
        if (height && vv) height = Math.min(height, vv);
        return Math.round(height);
    }

    function tgKeyboardOpen(metrics) {
        metrics = metrics || {};
        if (!metrics.focused) return false;
        var base = positive(metrics.baseline) || Math.max(positive(metrics.innerHeight), positive(metrics.tgStable));
        var visible = tgVisibleHeight(metrics);
        if (!base || !visible) return false;
        return base - visible >= TG_KEYBOARD_MIN;
    }

    function tgFrame(metrics) {
        metrics = metrics || {};
        var envSafe = positive(metrics.envSafe);
        var inset = Math.round(Math.max(envSafe, positive(metrics.safeBottom)) + positive(metrics.contentSafeBottom));
        var closed = tgClosedHeight(metrics);
        var keyboard = tgKeyboardOpen(metrics);
        var height = keyboard ? tgVisibleHeight(metrics) : closed;
        var inner = positive(metrics.innerHeight);
        var vv = positive(metrics.vvHeight);
        var top = keyboard && vv && inner && vv < inner ? Math.max(0, Math.round(Number(metrics.offsetTop) || 0)) : 0;
        var bar = Math.round(positive(metrics.barHeight));
        return {
            keyboard: keyboard,
            height: height ? (height + 'px') : '',
            top: top,
            tabs: keyboard ? 'hide' : 'show',
            tabBottom: !keyboard && height && inner ? Math.max(0, Math.round(inner - height)) : 0,
            tabPad: 8 + inset,
            inset: inset,
            space: keyboard ? '8px' : (bar ? (bar + 'px') : ''),
            baseline: metrics.focused ? (positive(metrics.baseline) || closed) : closed
        };
    }

    function tgVersionAtLeast(version, need) {
        var a = String(version || '0').split('.');
        var b = String(need || '0').split('.');
        for (var i = 0; i < Math.max(a.length, b.length); i++) {
            var x = Number(a[i] || 0);
            var y = Number(b[i] || 0);
            if (x !== y) return x > y;
        }
        return true;
    }

    // Как сохранить работу в Telegram: родная загрузка (Bot API 8.0+), иначе внешний браузер, иначе только чат.
    function tgSaveRoute(env) {
        env = env || {};
        if (env.hasDownload && tgVersionAtLeast(env.version, '8.0')) return 'native';
        if (env.hasOpenLink) return 'browser';
        return 'chat';
    }

    var TG_SAVE_NOTES = {
        failed: 'Файл не сохранён. Нажмите «Прислать в чат».',
        sending: 'Отправляю…',
        sent: 'Отправлено в чат с ботом.',
        sendFailed: 'Не удалось отправить в чат.',
        openFailed: 'Файл не открылся.'
    };

    function tgSaveNote(key, detail) {
        if (key === 'sendFailed' && detail) return String(detail);
        return Object.prototype.hasOwnProperty.call(TG_SAVE_NOTES, key) ? TG_SAVE_NOTES[key] : '';
    }

    function chatFrame(metrics) {
        metrics = metrics || {};
        return metrics.tgOnly ? tgFrame(metrics) : columnFrame(metrics);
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
        lateResultRows: lateResultRows,
        lateErrorRow: lateErrorRow,
        HISTORY_FAIL: HISTORY_FAIL,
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
        SHEET_CHIPS: SHEET_CHIPS,
        QUICK_CHIPS: QUICK_CHIPS,
        SHEET_EMPTY: SHEET_EMPTY,
        SHEET_FAIL: SHEET_FAIL,
        RECENT_KEY: RECENT_KEY,
        RECENT_CAP: RECENT_CAP,
        shownPrice: shownPrice,
        modelListed: modelListed,
        photoMark: photoMark,
        modelPrice: modelPrice,
        sheetList: sheetList,
        normalizeRecent: normalizeRecent,
        rememberRecent: rememberRecent,
        sheetGate: sheetGate,
        applyModelPick: applyModelPick,
        composerAfterModel: composerAfterModel,
        sheetFrame: sheetFrame,
        resetSheetQuery: resetSheetQuery,
        composerEventPlan: composerEventPlan,
        syncComposer: syncComposer,
        composerPress: composerPress,
        composerDebug: composerDebug,
        CHAT_LAYOUT_BY_PLATFORM: CHAT_LAYOUT_BY_PLATFORM,
        HINT_MS: HINT_MS,
        chatLayout: chatLayout,
        modelChipLabel: modelChipLabel,
        settingsChipLabel: settingsChipLabel,
        photoLimit: photoLimit,
        statusLine: statusLine,
        hintOnce: hintOnce,
        columnFrame: columnFrame,
        TG_KEYBOARD_MIN: TG_KEYBOARD_MIN,
        isTgOnly: isTgOnly,
        tgVideoAction: tgVideoAction,
        tgVisibleHeight: tgVisibleHeight,
        tgClosedHeight: tgClosedHeight,
        tgKeyboardOpen: tgKeyboardOpen,
        tgFrame: tgFrame,
        tgSaveRoute: tgSaveRoute,
        tgSaveNote: tgSaveNote,
        chatFrame: chatFrame
    };
});
