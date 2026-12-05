(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.nyGen = api;
})(typeof self !== 'undefined' ? self : this, function () {
    var POLL_START_MS = 4000;
    var POLL_MAX_MS = 15000;
    var POLL_TIMEOUT_MS = 10000;
    var POLL_NOTE = 'Нет связи, пробую снова…';
    var UNSAVED_FILE = 'Файл не сохранился в «Мои работы». Скачайте его сразу или сгенерируйте заново';

    function noteOf(misses) {
        return misses >= 3 ? POLL_NOTE : '';
    }

    function pack(patch) {
        return {
            inFlight: !!patch.inFlight,
            visible: patch.visible !== false,
            misses: patch.misses,
            delay: patch.delay,
            waiting: !!patch.waiting,
            note: patch.note || '',
            request: !!patch.request,
            arm: patch.arm == null ? null : patch.arm,
            stop: !!patch.stop
        };
    }

    function nextPoll(state, event) {
        var s = state || {};
        var misses = Number(s.misses) || 0;
        var delay = Number(s.delay) || POLL_START_MS;
        var visible = s.visible !== false;
        var inFlight = !!s.inFlight;
        var waiting = !!s.waiting;
        if (event === 'hide') {
            return pack({ inFlight: inFlight, visible: false, misses: misses, delay: delay, waiting: waiting, note: noteOf(misses), request: false, arm: null, stop: false });
        }
        if (event === 'show') {
            return pack({ inFlight: inFlight, visible: true, misses: misses, delay: delay, waiting: waiting, note: noteOf(misses), request: waiting && !inFlight, arm: null, stop: false });
        }
        if (event === 'done' || event === 'error' || event === 'lost') {
            return pack({ inFlight: false, visible: visible, misses: 0, delay: POLL_START_MS, waiting: false, note: '', request: false, arm: null, stop: true });
        }
        if (event === 'fail') {
            var nextMiss = misses + 1;
            var nextDelay = delay >= 8000 ? POLL_MAX_MS : 8000;
            return pack({ inFlight: false, visible: visible, misses: nextMiss, delay: nextDelay, waiting: true, note: noteOf(nextMiss), request: false, arm: nextDelay, stop: false });
        }
        if (event === 'ok') {
            return pack({ inFlight: false, visible: visible, misses: 0, delay: POLL_START_MS, waiting: true, note: '', request: false, arm: POLL_START_MS, stop: false });
        }
        if (!waiting) {
            return pack({ inFlight: inFlight, visible: visible, misses: misses, delay: delay, waiting: false, note: '', request: false, arm: null, stop: false });
        }
        if (!visible) {
            return pack({ inFlight: inFlight, visible: false, misses: misses, delay: delay, waiting: true, note: noteOf(misses), request: false, arm: delay, stop: false });
        }
        if (inFlight) {
            return pack({ inFlight: true, visible: true, misses: misses, delay: delay, waiting: true, note: noteOf(misses), request: false, arm: null, stop: false });
        }
        return pack({ inFlight: true, visible: true, misses: misses, delay: delay, waiting: true, note: noteOf(misses), request: true, arm: null, stop: false });
    }

    function resultChrome(result) {
        var type = result && result.type;
        var file = type === 'image' || type === 'video' || type === 'audio';
        if (!file) return { buttons: false, warning: '' };
        if (result.workId) return { buttons: true, warning: '' };
        return { buttons: false, warning: UNSAVED_FILE };
    }

    return {
        POLL_START_MS: POLL_START_MS,
        POLL_MAX_MS: POLL_MAX_MS,
        POLL_TIMEOUT_MS: POLL_TIMEOUT_MS,
        POLL_NOTE: POLL_NOTE,
        UNSAVED_FILE: UNSAVED_FILE,
        nextPoll: nextPoll,
        resultChrome: resultChrome
    };
});
