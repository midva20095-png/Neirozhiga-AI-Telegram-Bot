(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.nySave = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    function versionAtLeast(version, need) {
        const left = String(version || '0').split('.');
        const right = String(need || '0').split('.');
        const length = Math.max(left.length, right.length);
        for (let i = 0; i < length; i++) {
            const a = parseInt(left[i] || '0', 10) || 0;
            const b = parseInt(right[i] || '0', 10) || 0;
            if (a > b) return true;
            if (a < b) return false;
        }
        return true;
    }

    function telegramCanDownload(webApp) {
        if (!webApp || typeof webApp.downloadFile !== 'function') return false;
        if (!webApp.initData) return false;
        return versionAtLeast(webApp.version, '8.0');
    }

    function searchParams(search) {
        return new URLSearchParams(String(search || '').replace(/^\?/, ''));
    }

    function saveRoute(env) {
        const webApp = env && env.webApp;
        if (telegramCanDownload(webApp)) return 'telegram';
        const params = searchParams(env && env.search);
        const platform = params.get('vk_platform') || '';
        if (platform === 'mobile_android' || platform === 'mobile_iphone' || platform === 'mobile_ipad') return 'vk-app';
        if (params.get('vk_app_id') || params.get('vk_user_id') || platform) return 'vk-web';
        return 'browser';
    }

    function isVkMobile(platform) {
        return String(platform || '').indexOf('mobile_') === 0;
    }

    function downloadKind(env) {
        const webApp = env && env.webApp;
        if (telegramCanDownload(webApp)) return 'telegram';
        const params = searchParams(env && env.search);
        const platform = String((env && env.platform) || params.get('vk_platform') || '');
        const vkUser = !!(env && env.vkUser);
        if (isVkMobile(platform) || (vkUser && !platform)) return 'vk-mobile';
        if (params.get('vk_app_id') || params.get('vk_user_id') || platform) return 'vk-web';
        return 'browser';
    }

    function isIosClient(platform, ua) {
        const value = String(platform || '');
        if (value.indexOf('mobile_iphone') === 0 || value.indexOf('mobile_ipad') === 0) return true;
        return /iPhone|iPad|iPod/i.test(String(ua || ''));
    }

    function workHint(kind, ios) {
        if (!ios) return 'Файл сохранится на телефон';
        if (kind === 'video') return 'Откроется меню. Нажмите «Сохранить видео»';
        if (kind === 'audio') return 'Откроется меню. Нажмите «Сохранить в Файлы»';
        return 'Откроется меню. Нажмите «Сохранить изображение»';
    }

    function preparePercent(loaded, total) {
        const size = Number(total) || 0;
        const done = Number(loaded) || 0;
        if (size <= 0 || done <= 0) return 0;
        return Math.max(0, Math.min(99, Math.floor((done / size) * 100)));
    }

    function preparingStatus(loaded, total) {
        return 'Готовлю… ' + preparePercent(loaded, total) + '%';
    }

    function sentStatus() {
        return 'Отправлено в чат ✓. Файл придёт от сообщества';
    }

    function afterPrepare(kind, tapped) {
        const second = kind !== 'image' || !!tapped;
        return {
            share: false,
            state: 'ready',
            label: 'Сохранить',
            status: second ? 'Файл готов. Нажмите «Сохранить» ещё раз' : '',
            highlight: second
        };
    }

    function onSavePress(state, opts) {
        const current = String(state || 'idle');
        if (current === 'preparing' || current === 'saving' || current === 'sending') {
            return { ignore: true, share: false };
        }
        const options = opts || {};
        const ios = !!options.ios;
        const canShare = !!options.canShare;
        const prepared = !!options.prepared;
        if (ios && canShare && prepared) {
            return { ignore: false, share: true, action: 'share', state: 'saving', label: 'Сохраняю…', status: 'Сохраняю…' };
        }
        if (ios && canShare) {
            return { ignore: false, share: false, action: 'fetch', state: 'preparing', label: 'Готовлю…', status: 'Готовлю…' };
        }
        return { ignore: false, share: false, action: 'vk-download', state: 'saving', label: 'Сохраняю…', status: 'Сохраняю…' };
    }

    function onChatPress(state) {
        const current = String(state || 'idle');
        if (current === 'preparing' || current === 'saving' || current === 'sending' || current === 'sent' || current === 'unknown') {
            return { ignore: true };
        }
        return { ignore: false, state: 'sending' };
    }

    function chatSendView(phase) {
        if (phase === 'sending') return { state: 'sending', label: 'Отправляется…', disabled: true };
        if (phase === 'sent') return { state: 'sent', label: '✓ Отправлено в чат', disabled: true };
        if (phase === 'unknown') return { state: 'unknown', label: 'Проверьте чат', disabled: true };
        if (phase === 'rejected') return { state: 'rejected', label: 'Не отправлено. Повторить', disabled: false };
        return { state: 'idle', label: 'Отправить в чат', disabled: false };
    }

    function afterChat(code) {
        if (code === 'vk_send_unknown') {
            return {
                state: 'unknown',
                label: 'Сохранить',
                status: 'Отправку в чат подтвердить не удалось. Файл можно скачать здесь.',
                highlight: false,
                chatHot: false
            };
        }
        if (code !== 'vk_file_rejected') return null;
        return {
            state: 'rejected',
            label: 'Сохранить',
            status: 'Не удалось отправить файл в чат. Вы можете скачать его здесь или попробовать позже.',
            highlight: false,
            chatHot: false
        };
    }

    function afterShare(errorName) {
        if (!errorName) {
            return { state: 'done', label: 'Готово ✓', status: 'Готово ✓', highlight: false, chatHot: false };
        }
        if (errorName === 'AbortError') {
            return { state: 'idle', label: 'Сохранить', status: '', highlight: false, chatHot: false };
        }
        if (errorName === 'NotAllowedError') {
            return { state: 'ready', label: 'Сохранить', status: 'Нажмите «Сохранить» ещё раз', highlight: true, chatHot: false };
        }
        return {
            state: 'error',
            label: 'Сохранить',
            status: 'Не получилось. Попробуйте «Прислать в чат»',
            highlight: false,
            chatHot: true
        };
    }

    function imagePrefetchIds(visible, pending, heldId) {
        const ids = [];
        const seen = new Set((pending || []).map(function(id) { return String(id); }));
        if (heldId != null && heldId !== '') seen.add(String(heldId));
        (visible || []).forEach(function(id) {
            if ((pending || []).length + ids.length >= 3) return;
            const key = String(id);
            if (seen.has(key)) return;
            ids.push(id);
            seen.add(key);
        });
        return ids;
    }

    function keepPreparedFile(held, id, file, primaryId) {
        if (held && String(held.id) === String(primaryId) && String(id) !== String(primaryId)) {
            return { held: held, stored: false };
        }
        return { held: { id: id, file: file }, stored: true };
    }

    function syncHeld(held, primaryId) {
        if (!held) return null;
        if (primaryId == null || String(held.id) !== String(primaryId)) return null;
        return held;
    }

    function attachmentName(name, ext) {
        const safeExt = ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mp3', 'wav', 'ogg', 'm4a'].includes(ext) ? ext : 'bin';
        const base = String(name || '').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
        return (base || 'neuroyaga') + '.' + safeExt;
    }

    function bridgeDownload(message) {
        let data = message;
        if (typeof data === 'string') {
            try { data = JSON.parse(data); } catch (e) { return null; }
        }
        if (!data || typeof data !== 'object') return null;
        const nested = data.data && typeof data.data === 'object' ? data.data : null;
        let type = nested && typeof nested.type === 'string' ? nested.type : '';
        let payload = nested && nested.data && typeof nested.data === 'object' ? nested.data : {};
        if (!type && typeof data.type === 'string' && data.type.indexOf('VKWebApp') === 0) {
            type = data.type;
            payload = data.data && typeof data.data === 'object' ? data.data : {};
        }
        if (type === 'VKWebAppDownloadFileResult') return { ok: payload.result === true };
        if (type === 'VKWebAppDownloadFileFailed') return { ok: false };
        return null;
    }

    return {
        versionAtLeast, telegramCanDownload, saveRoute, isVkMobile, downloadKind, attachmentName, bridgeDownload,
        isIosClient, workHint, preparePercent, preparingStatus, sentStatus, afterPrepare, onSavePress, onChatPress, chatSendView,
        afterShare, afterChat, imagePrefetchIds, keepPreparedFile, syncHeld
    };
});
