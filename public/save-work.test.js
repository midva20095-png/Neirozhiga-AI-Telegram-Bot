require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const save = require('./save-work');

const vkPhone = '?vk_platform=mobile_iphone&vk_user_id=1&vk_app_id=54895627&sign=abc';
const vkDesktop = '?vk_platform=desktop_web&vk_user_id=1&vk_app_id=54895627&sign=abc';

test('в приложении ВК скачивание не уходит в метод Telegram', () => {
    const telegram = { version: '6.0', initData: '', downloadFile() { throw new Error('WebAppMethodUnsupported'); } };
    assert.equal(save.saveRoute({ webApp: telegram, search: vkPhone }), 'vk-app');
    assert.equal(save.saveRoute({ webApp: telegram, search: '?vk_platform=mobile_android&vk_user_id=1' }), 'vk-app');
    assert.equal(save.saveRoute({ webApp: telegram, search: '?vk_platform=mobile_ipad&vk_user_id=1' }), 'vk-app');
    assert.equal(save.saveRoute({ webApp: telegram, search: vkDesktop }), 'vk-web');
    assert.equal(save.saveRoute({ webApp: telegram, search: '' }), 'browser');
});

test('скачивание Telegram включается только в самом Telegram', () => {
    const ready = { version: '8.0', initData: 'query_id=1', downloadFile() {} };
    assert.equal(save.telegramCanDownload(ready), true);
    assert.equal(save.saveRoute({ webApp: ready, search: vkPhone }), 'telegram');
    assert.equal(save.telegramCanDownload({ version: '7.9', initData: 'query_id=1', downloadFile() {} }), false);
    assert.equal(save.telegramCanDownload({ version: '8.0', initData: '', downloadFile() {} }), false);
});

test('ответ ВК на скачивание читается и имя файла остаётся безопасным', () => {
    assert.deepEqual(save.bridgeDownload({ data: { type: 'VKWebAppDownloadFileResult', data: { result: true } } }), { ok: true });
    assert.deepEqual(save.bridgeDownload({ data: { type: 'VKWebAppDownloadFileResult', data: {} } }), { ok: false });
    assert.deepEqual(save.bridgeDownload({ type: 'VKWebAppDownloadFileFailed', data: { error_type: 'client_error' } }), { ok: false });
    assert.equal(save.bridgeDownload({ data: { type: 'VKWebAppOpenLinkResult', data: {} } }), null);
    assert.equal(save.attachmentName('neuroyaga-12.png', 'jpg'), 'neuroyaga-12.jpg');
    assert.equal(save.attachmentName('../secret.png', 'png'), 'secret.png');
    assert.equal(save.attachmentName('', 'mp4'), 'neuroyaga.mp4');
    assert.equal(save.attachmentName('neuroyaga-4.mp3', 'wav'), 'neuroyaga-4.wav');
});

test('платформа ВК выбирает маршрут скачивания', () => {
    const cases = [
        ['desktop_web', false, 'vk-web'],
        ['mobile_web', false, 'vk-mobile'],
        ['mobile_android', false, 'vk-mobile'],
        ['mobile_android_messenger', false, 'vk-mobile'],
        ['mobile_iphone', false, 'vk-mobile'],
        ['mobile_iphone_messenger', false, 'vk-mobile'],
        ['mobile_ipad', false, 'vk-mobile']
    ];
    cases.forEach(function(row) {
        const search = '?vk_platform=' + row[0] + '&vk_user_id=1&vk_app_id=54895627';
        assert.equal(save.isVkMobile(row[0]), row[0].indexOf('mobile_') === 0);
        assert.equal(save.downloadKind({ search: search, vkUser: row[1] }), row[2]);
    });
    assert.equal(save.isVkMobile('desktop_web'), false);
    assert.equal(save.isVkMobile(''), false);
    assert.equal(save.downloadKind({ search: '?vk_user_id=1&vk_app_id=54895627', vkUser: true }), 'vk-mobile');
    assert.equal(save.downloadKind({ search: '', platform: '', vkUser: true }), 'vk-mobile');
    assert.equal(save.downloadKind({ search: '', vkUser: false }), 'browser');
    assert.equal(save.downloadKind({ search: '?vk_user_id=1', vkUser: false }), 'vk-web');
    const ready = { version: '8.0', initData: 'query_id=1', downloadFile() {} };
    assert.equal(save.downloadKind({ webApp: ready, search: '?vk_platform=mobile_iphone&vk_user_id=1', vkUser: true }), 'telegram');
});

test('подпись и подсказка сохранения зависят от платформы и состояния', () => {
    assert.equal(save.isIosClient('mobile_iphone', ''), true);
    assert.equal(save.isIosClient('mobile_iphone_messenger', ''), true);
    assert.equal(save.isIosClient('mobile_ipad', ''), true);
    assert.equal(save.isIosClient('mobile_android', 'Mozilla/5.0 (Linux; Android 14)'), false);
    assert.equal(save.isIosClient('', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), true);
    assert.equal(save.workHint('video', true), 'Откроется меню. Нажмите «Сохранить видео»');
    assert.equal(save.workHint('image', true), 'Откроется меню. Нажмите «Сохранить изображение»');
    assert.equal(save.workHint('audio', true), 'Откроется меню. Нажмите «Сохранить в Файлы»');
    assert.equal(save.workHint('video', false), 'Файл сохранится на телефон');
    assert.equal(save.preparingStatus(40, 100), 'Готовлю… 40%');
    assert.equal(save.preparePercent(100, 100), 99);
    const videoReady = save.afterPrepare('video', true);
    assert.equal(videoReady.share, false);
    assert.equal(videoReady.status, 'Файл готов. Нажмите «Сохранить» ещё раз');
    assert.equal(videoReady.highlight, true);
    const imageReady = save.afterPrepare('image', false);
    assert.equal(imageReady.share, false);
    assert.equal(imageReady.status, '');
    assert.equal(imageReady.highlight, false);
    assert.equal(save.onSavePress('preparing', { ios: true, canShare: true, prepared: true }).ignore, true);
    assert.equal(save.onSavePress('saving', { ios: true, canShare: true, prepared: true }).share, false);
    const share = save.onSavePress('idle', { ios: true, canShare: true, prepared: true, kind: 'image' });
    assert.equal(share.action, 'share');
    assert.equal(share.share, true);
    const fetchVideo = save.onSavePress('idle', { ios: true, canShare: true, prepared: false, kind: 'video' });
    assert.equal(fetchVideo.action, 'fetch');
    assert.equal(fetchVideo.share, false);
    assert.equal(save.onSavePress('idle', { ios: false, canShare: true, prepared: true }).action, 'vk-download');
    assert.equal(save.afterShare('').status, 'Готово ✓');
    assert.equal(save.afterShare('AbortError').status, '');
    assert.equal(save.afterShare('AbortError').label, 'Сохранить');
    assert.equal(save.afterShare('NotAllowedError').status, 'Нажмите «Сохранить» ещё раз');
    assert.equal(save.afterShare('NotAllowedError').highlight, true);
    assert.equal(save.afterShare('TypeError').status, 'Не получилось. Попробуйте «Прислать в чат»');
    assert.equal(save.afterShare('TypeError').chatHot, true);
    assert.equal(save.onChatPress('sending').ignore, true);
    assert.equal(save.onChatPress('sent').ignore, true);
    assert.equal(save.onChatPress('unknown').ignore, true);
    assert.equal(save.onChatPress('rejected').ignore, false);
    assert.equal(save.onChatPress('idle').ignore, false);
    assert.equal(save.chatSendView('idle').label, 'Отправить в чат');
    assert.equal(save.chatSendView('sending').label, 'Отправляется…');
    assert.equal(save.chatSendView('sending').disabled, true);
    assert.equal(save.chatSendView('sent').label, '✓ Отправлено в чат');
    assert.equal(save.chatSendView('rejected').label, 'Не отправлено. Повторить');
    assert.equal(save.chatSendView('unknown').label, 'Проверьте чат');
    assert.equal(save.chatSendView('unknown').disabled, true);
    assert.equal(save.sentStatus(), 'Отправлено в чат ✓. Файл придёт от сообщества');
    assert.deepEqual(save.imagePrefetchIds(['a', 'b', 'c', 'd'], [], null), ['a', 'b', 'c']);
    assert.deepEqual(save.imagePrefetchIds(['a', 'b'], ['a'], null), ['b']);
    const first = { id: 'a', file: { name: 'a' } };
    const kept = save.keepPreparedFile(first, 'b', { name: 'b' }, 'a');
    assert.equal(kept.stored, false);
    assert.equal(kept.held, first);
    const replaced = save.keepPreparedFile(first, 'b', { name: 'b' }, 'b');
    assert.equal(replaced.stored, true);
    assert.equal(replaced.held.file.name, 'b');
    assert.equal(save.syncHeld(replaced.held, 'a'), null);
    assert.equal(save.syncHeld(null, 'a'), null);
});

test('отказ ВК показывает свой текст и возвращает кнопку через 3 секунды', () => {
    const api = require('./save-work');
    const step = api.afterChat('vk_file_rejected');
    assert.equal(step.status, 'Не удалось отправить файл в чат. Вы можете скачать его здесь или попробовать позже.');
    assert.equal(step.state, 'rejected');
    assert.equal(step.chatHot, false);
    assert.equal(step.retryMs, undefined);
    const unknown = api.afterChat('vk_send_unknown');
    assert.equal(unknown.status, 'Отправку в чат подтвердить не удалось. Файл можно скачать здесь.');
    assert.equal(unknown.status.includes('попробу'), false);
    assert.equal(unknown.chatHot, false);
    assert.equal(api.afterChat('other'), null);
    const page = require('fs').readFileSync(require('path').join(__dirname, 'index.html'), 'utf8');
    const fn = page.slice(page.indexOf('async function sendWorkOut('), page.indexOf('function showWorkFull('));
    assert.match(fn, /paintChatSend\(tile, 'sending'\)/);
    assert.match(fn, /paintChatSend\(tile, 'sent'\)/);
    assert.match(fn, /vk_send_unknown/);
    assert.match(fn, /paintChatSend\(tile, 'unknown'\)/);
    assert.match(fn, /paintChatSend\(tile, 'rejected'\)/);
    assert.match(fn, /onChatPress/);
    const ask = page.slice(page.indexOf('async function sendWorkToChat('), page.indexOf('function workUrl('));
    assert.match(ask, /error\.code = d\.code/);
});
