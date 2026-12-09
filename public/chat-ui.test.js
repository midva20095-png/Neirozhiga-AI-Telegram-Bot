require('../core/test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ny = require('./chat-ui');

const imageModel = { key: 'nano', name: 'Nano', kind: 'image', image: 'optional', cost: 4 };
const photoModel = { key: 'edit', name: 'Правка', kind: 'image', image: 'required', cost: 6 };
const textModel = { key: 'flash', name: 'Флеш', kind: 'text', image: 'forbidden', cost: 1 };
const audioModel = { key: 'suno', name: 'Suno', kind: 'audio', audio: true, cost: 8 };
const videoModel = {
    key: 'wan',
    name: 'Wan',
    kind: 'video',
    image: 'optional',
    ratio: true,
    aspects: ['16:9', '9:16'],
    durations: [5, 10],
    qualities: [{ id: 'std', name: 'Обычное' }, { id: 'pro', name: 'Выше' }]
};

test('лента: 10 работ по времени, пустой запрос только файлом, сессия не дублируется по workId', () => {
    const works = [];
    for (let id = 12; id >= 1; id--) {
        works.push({ id: id, prompt: id === 4 ? '' : 'кадр ' + id, model: 'Nano', kind: 'image', created_at: '2026-12-0' + (id % 9) });
    }
    const session = [
        { id: 'u', role: 'user', prompt: 'кадр 8', modelName: 'Nano', priceLabel: '4 кр', thumbs: ['data:image/jpeg;base64,aaa'], workId: 8 },
        { id: 'a', role: 'assistant', status: 'done', workId: 8, type: 'image', text: 'готово', prompt: 'кадр 8', modelName: 'Nano' }
    ];
    const feed = ny.buildFeed({ session: session, works: works, worksReady: true, limit: 10 });
    const ids = feed.filter(item => item.source === 'work').map(item => item.workId);
    assert.deepEqual([...new Set(ids)], [2, 3, 4, 5, 6, 7, 9, 10, 11, 12]);
    assert.equal(ids.includes(8), false);
    assert.equal(ids.includes(1), false);
    const fileOnly = feed.filter(item => item.workId === 4);
    assert.equal(fileOnly.length, 1);
    assert.equal(fileOnly[0].kind, 'file');
    const oldUser = feed.find(item => item.source === 'work' && item.kind === 'user');
    assert.equal(oldUser.caption, 'Nano');
    assert.deepEqual(oldUser.thumbs, []);
    assert.equal(oldUser.retry, false);
    assert.equal(feed.find(item => item.workId === 4 && item.retry), undefined);
    const sessionUser = feed.find(item => item.source === 'session' && item.kind === 'user');
    assert.equal(sessionUser.caption, 'Nano · 4 кр');
    assert.equal(sessionUser.thumbs.length, 1);
    const samePrompt = ny.buildFeed({
        session: [],
        worksReady: true,
        works: [
            { id: 1, prompt: 'кот', model: 'Nano', kind: 'image' },
            { id: 2, prompt: 'кот', model: 'Nano', kind: 'image' }
        ]
    });
    assert.equal(samePrompt.filter(item => item.kind === 'file').length, 2);
});

test('пока /api/works не загрузился, работ в ленте нет', () => {
    const loading = ny.buildFeed({
        session: [],
        works: [{ id: 1, prompt: 'скрыто', model: 'Nano', kind: 'image' }],
        worksReady: false
    });
    assert.equal(loading.some(item => item.kind === 'file' || item.kind === 'user'), false);
    assert.equal(loading.some(item => item.text === 'Загружаю историю…'), true);
    assert.equal(loading.some(item => item.kind === 'welcome'), false);
    const failed = ny.buildFeed({ session: [], worksReady: false, worksFailed: true });
    assert.equal(failed.some(item => item.text === 'Загружаю историю…'), false);
    assert.equal(failed[0].kind, 'welcome');
    assert.equal(failed[0].text, ny.WELCOME);
    assert.equal(ny.WELCOME.includes('workId'), false);
});

test('отправка: задача, кредиты, фото, настройки', () => {
    const ready = ny.composerState({ model: imageModel, prompt: 'кот', photos: [], price: 4, balance: 10 });
    assert.equal(ready.canSend, true);
    assert.equal(ready.reason, '');
    const running = ny.composerState({ model: imageModel, prompt: 'кот', photos: [], price: 4, balance: 10, jobActive: true });
    assert.equal(running.canSend, false);
    assert.equal(running.reason, 'Идёт генерация, подождите');
    const busy = ny.composerState({ model: imageModel, prompt: 'кот', price: 4, balance: 10, busy: true });
    assert.equal(busy.reason, 'Идёт генерация, подождите');
    const poor = ny.composerState({ model: imageModel, prompt: 'кот', price: 4, balance: 1 });
    assert.equal(poor.canSend, false);
    assert.equal(poor.reason, 'Недостаточно кредитов. На балансе 1, нужно 4.');
    const empty = ny.composerState({ model: imageModel, prompt: '  ', photos: [], price: 4, balance: 10 });
    assert.equal(empty.canSend, false);
    assert.equal(empty.reason, 'Напишите запрос');
    const needPhoto = ny.composerState({ model: photoModel, prompt: 'исправь', photos: [], price: 6, balance: 10 });
    assert.equal(needPhoto.reason, 'Прикрепите фото');
    const text = ny.composerState({ model: textModel, prompt: 'сказ', photos: ['x'], price: 1, balance: 3 });
    assert.equal(text.canSend, true);
    assert.equal(text.clipEnabled, false);
    assert.equal(text.clipReason, 'Эта модель без фото');
    const voice = ny.composerState({ model: audioModel, prompt: '', photos: [], price: 0, balance: 10, voiceSeconds: 0 });
    assert.equal(voice.canSend, false);
    assert.equal(voice.reason, 'Прикрепите фото и голосовое');
    assert.equal(voice.clipEnabled, true);
    const gap = ny.composerState({
        model: videoModel,
        prompt: 'ролик',
        photos: [],
        price: 20,
        balance: 50,
        picks: { aspect: '', quality: 'std', duration: 5 }
    });
    assert.equal(gap.canSend, false);
    assert.equal(gap.reason, 'Выберите формат');
});

test('подпись настроек и модели', () => {
    assert.equal(ny.sessionCaption('Wan', '20 кр'), 'Wan · 20 кр');
    assert.equal(ny.sessionCaption('Wan', '20 кр', '16:9 · 5 сек'), 'Wan · 20 кр · 16:9 · 5 сек');
    assert.equal(ny.historyCaption('Wan'), 'Wan');
    assert.equal(ny.settingsLabel(videoModel, { aspect: '16:9', quality: 'pro', duration: 5 }), '16:9 · Выше · 5 сек');
    assert.equal(ny.settingsGap(videoModel, { aspect: '16:9', quality: '', duration: 5 }), 'Выберите качество');
    assert.equal(ny.settingsGap(videoModel, { aspect: '16:9', quality: 'std', duration: null }), 'Выберите длительность');
    assert.equal(ny.hasSettings(imageModel), false);
    assert.equal(ny.hasSettings(videoModel), true);
});

test('повторить возвращает поля и не отправляет, старая работа без повтора', () => {
    const photos = ['1', '2', '3', '4', '5', '6', '7'];
    const back = ny.retryDraft({
        status: 'error',
        prompt: 'ещё раз',
        photos: photos,
        thumbs: photos,
        modelKey: 'nano',
        quality: 'std',
        duration: 5,
        aspect: '16:9',
        voice: null,
        voiceSeconds: 0
    });
    assert.equal(back.send, false);
    assert.equal(back.prompt, 'ещё раз');
    assert.equal(back.photos.length, 6);
    assert.equal(back.modelKey, 'nano');
    assert.equal(back.aspect, '16:9');
    assert.equal(ny.retryDraft({ source: 'work', status: 'error', prompt: 'старое' }), null);
    assert.equal(ny.retryDraft({ status: 'done', prompt: 'готово' }), null);
});

test('в памяти не больше 6 фото, превью уменьшенное', () => {
    assert.equal(ny.PHOTO_CAP, 6);
    assert.equal(ny.appendPhotos(['a', 'b', 'c', 'd', 'e', 'f'], ['g']).join(''), 'bcdefg');
    assert.equal(ny.limitPhotos(['1', '2', '3', '4', '5', '6', '7']).length, 6);
    assert.equal(ny.THUMB_EDGE <= 320, true);
    assert.equal(ny.THUMB_QUALITY < 0.92, true);
    assert.equal(ny.PROMPT_ROWS, 6);
});

test('Enter отправляет на компьютере и переносит строку на телефоне', () => {
    assert.equal(ny.enterAction({ key: 'Enter', shiftKey: false, coarse: false }), 'send');
    assert.equal(ny.enterAction({ key: 'Enter', shiftKey: true, coarse: false }), 'newline');
    assert.equal(ny.enterAction({ key: 'Enter', shiftKey: false, coarse: true }), 'newline');
    assert.equal(ny.enterAction({ key: 'a' }), 'none');
});

test('копирование: clipboard и запасной textarea', async () => {
    let written = '';
    const clip = await ny.copyText('привет', {
        clipboard: { writeText: function (value) { written = value; return Promise.resolve(); } }
    });
    assert.equal(clip.ok, true);
    assert.equal(clip.how, 'clipboard');
    assert.equal(written, 'привет');
    let selected = '';
    let command = '';
    const doc = {
        body: { appendChild: function () {}, },
        createElement: function () {
            return { value: '', select: function () { selected = this.value; }, remove: function () {} };
        },
        execCommand: function (name) { command = name; return true; }
    };
    const spare = await ny.copyText('запас', {
        clipboard: { writeText: function () { return Promise.reject(new Error('no')); } },
        document: doc
    });
    assert.equal(spare.ok, true);
    assert.equal(spare.how, 'textarea');
    assert.equal(selected, 'запас');
    assert.equal(command, 'copy');
    const none = await ny.copyText('нет', {});
    assert.equal(none.ok, false);
    assert.equal(ny.needsCopy({ type: 'text', text: 'абзац' }), true);
    assert.equal(ny.needsCopy({ type: 'image', text: 'картинка', workId: 1 }), false);
});

test('клавиатура, память фото, копирование, шаблон и старый чат', () => {
    const closed = ny.keyboardFrame({ open: true, vvHeight: 800, offsetTop: 0, innerHeight: 800 });
    assert.equal(closed.keyboard, false);
    assert.equal(closed.height, '800px');
    assert.equal(closed.transform, '');
    assert.match(closed.dock, /safe-area-inset-bottom/);
    assert.equal(closed.scrollTop, 0);
    const measured = ny.keyboardFrame({ open: true, vvHeight: 800, offsetTop: 0, innerHeight: 800, barHeight: 88 });
    assert.equal(measured.keyboard, false);
    assert.equal(measured.dock, 'calc(88px + env(safe-area-inset-bottom))');
    assert.equal(measured.bar, '88px');
    const keyedBar = ny.keyboardFrame({ open: true, vvHeight: 420, offsetTop: 96, innerHeight: 800, barHeight: 88 });
    assert.equal(keyedBar.keyboard, true);
    assert.equal(keyedBar.dock, '8px');
    const lifted = ny.keyboardFrame({ open: true, vvHeight: 420, offsetTop: 96, innerHeight: 800 });
    assert.equal(lifted.keyboard, true);
    assert.equal(lifted.height, '420px');
    assert.equal(lifted.transform, 'translateY(96px)');
    assert.equal(lifted.dock, '8px');
    assert.equal(lifted.scrollTop, 0);
    const hidden = ny.keyboardFrame({ open: false, vvHeight: 800, innerHeight: 800 });
    assert.equal(hidden.height, '');
    assert.equal(hidden.dock, '');

    const parked = ny.parkChat({
        away: true,
        photos: ['1', '2', '3', '4', '5', '6', '7'],
        thumbs: ['t1', 't2', 't3', 't4', 't5', 't6', 't7'],
        draft: 'текст',
        scroll: 40,
        session: [
            { role: 'user', prompt: 'кот', thumbs: ['a'], photos: ['FULL'] },
            { role: 'assistant', status: 'done', workId: 3, photos: ['FULL'], media: 'data:big', more: ['x'], text: 'готово' },
            { role: 'assistant', status: 'error', photos: ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7'], thumbs: ['et'], prompt: 'ещё' }
        ]
    });
    assert.equal(parked.photos.length, 6);
    assert.equal(parked.photos[0], '2');
    assert.equal(parked.thumbs.length, 6);
    assert.equal(parked.draft, 'текст');
    assert.equal(parked.scroll, 40);
    assert.deepEqual(parked.session[0].photos, []);
    assert.deepEqual(parked.session[0].thumbs, ['a']);
    assert.equal(parked.session[0].prompt, 'кот');
    assert.deepEqual(parked.session[1].photos, []);
    assert.equal(parked.session[1].media, '');
    assert.equal(parked.session[2].photos.length, 6);
    assert.equal(parked.session[2].prompt, 'ещё');
    const stayed = ny.parkChat({ away: false, photos: ['p'], thumbs: ['t'], draft: 'черновик', scroll: 3, session: [{ status: 'done', photos: ['FULL'], prompt: 'жив' }] });
    assert.deepEqual(stayed.session[0].photos, ['FULL']);
    assert.equal(stayed.draft, 'черновик');

    assert.equal(ny.COPY_MS, 2000);
    assert.equal(ny.bubble('them', 'файл'), '<div class="bubble them">файл</div>');
    assert.equal(ny.bubble('me', 'я'), '<div class="bubble me">я</div>');
    assert.equal(ny.settingsLabel({ ratio: true, aspects: ['16:9'], durations: [5, 10] }, { aspect: '16:9', duration: 5 }), '16:9 · 5 сек');
    assert.equal(ny.classicOn('?vk_user_id=1&classic=1', ''), true);
    assert.equal(ny.classicOn('#classic=1', ''), true);
    assert.equal(ny.classicOn('?classic=12', ''), false);
    assert.equal(ny.classicOn('', '1'), true);
    assert.equal(ny.classicOn('', '0'), false);

    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /visualViewport/);
    assert.match(page, /safe-area-inset-bottom/);
    assert.match(page, /interactive-widget=resizes-content/);
    assert.match(page, /nyChat\.columnFrame/);
    assert.match(page, /offsetHeight/);
    assert.match(page, /--tab-h/);
    assert.match(page, /clearedComposer/);
    assert.match(page, /restoreComposer/);
    assert.match(page, /sentBox\.value = ''/);
    assert.match(page, /chatearlier/);
    assert.match(page, /Выбрать модель/);
    assert.match(page, /nyChat\.MODEL_HINT/);
    assert.match(page, /max-height:40vh/);
    assert.match(page, /preload="metadata"/);
    const feedCss = page.slice(page.indexOf('.chatfeed .tile'), page.indexOf('.chatclip'));
    assert.match(feedCss, /data-save/);
    assert.match(feedCss, /var\(--grad\)/);
    assert.equal(page.slice(page.indexOf('function viewWorks()'), page.indexOf('function viewHist()')).includes('chatfeed'), false);
    const copy = page.slice(page.indexOf("document.querySelectorAll('[data-chatcopy]')"), page.indexOf('const promptBox = document.getElementById(\'prompt\')'));
    assert.match(copy, /navigator\.clipboard/);
    assert.match(copy, /nyChat\.copyText/);
    assert.match(copy, /Скопировано/);
    assert.match(copy, /nyChat\.COPY_MS/);
    assert.equal(copy.includes('alert('), false);
    const tpl = page.slice(page.indexOf('function viewTplRun()'), page.indexOf('function ensureWorks('));
    assert.match(tpl, /genWaitBlock\(\)/);
    assert.match(tpl, /renderResult\(/);
    assert.match(tpl, /nyChat\.bubble\(/);
    const chat = page.slice(page.indexOf('function viewGenChat()'), page.indexOf('function userBubble('));
    assert.match(chat, /settingsChipLabel/);
    assert.match(chat, /settingsGap/);
    assert.match(chat, /chatgear/);
    assert.match(chat, /need/);
    const draw = page.slice(page.indexOf('function draw()'), page.indexOf('function vkAdmin('));
    const memory = page.slice(page.indexOf('function rememberChatScroll()'), page.indexOf('function fitChatPrompt('));
    assert.match(draw, /releaseHeldPhotos/);
    assert.match(draw, /rememberChatScroll/);
    assert.equal(draw.includes('chatItems = []'), false);
    assert.equal(draw.includes('genPhotos = []'), false);
    assert.match(memory, /chatScroll/);
    assert.match(memory, /draft = box.value/);
    assert.match(page, /nyClassicChat/);
    assert.match(page, /classicOn/);
    assert.match(page, /if \(!chatUiOn\(\)\) return viewGenForm\(\)/);
});

test('после отправки поле пустое, ошибка возвращает запрос только в пустое поле', () => {
    const cleared = ny.clearedComposer();
    assert.equal(cleared.prompt, '');
    assert.deepEqual(cleared.photos, []);
    assert.deepEqual(cleared.thumbs, []);
    assert.equal(cleared.voice, null);
    const pack = {
        prompt: 'Привет',
        photos: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
        thumbs: ['t'],
        voice: 'voice',
        voiceSeconds: 3,
        quality: 'std',
        duration: 5,
        aspect: '16:9'
    };
    const back = ny.restoreComposer({ prompt: '', photos: [] }, pack);
    assert.equal(back.kept, false);
    assert.equal(back.prompt, 'Привет');
    assert.equal(back.photos.length, 6);
    assert.deepEqual(back.thumbs, ['t']);
    assert.equal(back.aspect, '16:9');
    assert.equal(back.voice, 'voice');
    const typed = ny.restoreComposer({ prompt: 'уже пишу', photos: [] }, pack);
    assert.equal(typed.kept, true);
    assert.equal(typed.prompt, 'уже пишу');
    assert.deepEqual(typed.photos, []);
    const shots = ny.restoreComposer({ prompt: '  ', photos: ['новое'] }, pack);
    assert.equal(shots.kept, true);
    assert.deepEqual(shots.photos, ['новое']);
    assert.equal(shots.prompt, '  ');
});

test('история по 5, «Показать ранее» и запрос старых работ до 80 символов', () => {
    const works = [];
    for (let id = 12; id >= 1; id--) {
        works.push({ id: id, prompt: 'запрос ' + id + ' ' + 'я'.repeat(90), model: 'Nano', kind: 'image' });
    }
    const first = ny.buildFeed({ session: [], works: works, worksReady: true });
    const files = first.filter(item => item.kind === 'file');
    assert.equal(ny.HISTORY_PAGE, 5);
    assert.equal(files.length, 5);
    assert.deepEqual(files.map(item => item.workId), [8, 9, 10, 11, 12]);
    assert.equal(first[0].kind, 'earlier');
    assert.equal(first[0].text, 'Показать ранее');
    const old = first.find(item => item.kind === 'user');
    assert.equal(old.text.length, ny.PROMPT_CLIP + 1);
    assert.equal(old.text.endsWith('…'), true);
    assert.equal(ny.clipPrompt('коротко'), 'коротко');
    const next = ny.buildFeed({ session: [], works: works, worksReady: true, limit: 10 });
    assert.equal(next.filter(item => item.kind === 'file').length, 10);
    assert.equal(next[0].kind, 'earlier');
    const all = ny.buildFeed({ session: [], works: works, worksReady: true, limit: 12 });
    assert.equal(all.some(item => item.kind === 'earlier'), false);
    assert.equal(all.filter(item => item.kind === 'file').length, 12);
    assert.equal(all.find(item => item.kind === 'file').workId, 1);
    const session = [{ id: 'a', role: 'assistant', status: 'done', workId: 12, type: 'image', prompt: 'запрос', modelName: 'Nano' }];
    const skipped = ny.buildFeed({ session: session, works: works, worksReady: true });
    const shown = skipped.filter(item => item.kind === 'file' && item.source === 'work').map(item => item.workId);
    assert.deepEqual(shown, [7, 8, 9, 10, 11]);
    assert.equal(shown.includes(12), false);
    const welcome = ny.buildFeed({ session: [], works: [], worksReady: true });
    assert.equal(welcome[0].kind, 'welcome');
    assert.deepEqual(welcome[0].steps, ny.WELCOME_STEPS);
    assert.equal(welcome[0].steps[0], 'Выберите модель.');
    assert.equal(welcome[0].steps[2], 'Файл придёт сюда и в «Мои работы».');
    assert.equal(ny.modelHintOn(''), true);
    assert.equal(ny.modelHintOn('1'), false);
    assert.equal(ny.MODEL_HINT, 'Нажмите, чтобы выбрать другую модель');
    const withSettings = ny.buildFeed({
        session: [{ id: 'u', role: 'user', prompt: 'ролик', modelName: 'Wan', priceLabel: '20 кр', settings: '16:9 · 5 сек', thumbs: ['data:image/jpeg;base64,a'] }],
        worksReady: true,
        works: []
    });
    assert.equal(withSettings.find(item => item.kind === 'user').caption, 'Wan · 20 кр · 16:9 · 5 сек');
});

test('панель модели: группы, поиск, недавние, цена 0 и блокировка', () => {
    const models = [
        { key: 'cheap', name: 'Дешёвый', short: 'Дешёвый', desc: 'Короткий текст', group: 'cheap', kind: 'text', cost: 2, from: 2, image: 'forbidden' },
        { key: 'flash', name: 'Чат Flash', short: 'Flash', desc: 'Быстрые ответы', group: 'text', kind: 'text', cost: 4, from: 4, image: 'optional' },
        { key: 'pro', name: 'Чат Pro', short: 'Pro', desc: 'Длинные ответы', group: 'text_pro', kind: 'text', cost: 15, from: 15, image: 'optional' },
        { key: 'giga-lite', name: 'Giga Lite', short: 'Lite', desc: 'Бесплатно, лимит в день', group: 'free', kind: 'text', cost: 0, free: true, from: 0, image: 'no' },
        { key: 'giga-pro', name: 'Giga Pro', short: 'Pro', desc: 'Текст', group: 'text_pro', kind: 'text', cost: 0, free: true, from: 0, image: 'no' },
        { key: 'giga-max', name: 'Giga Max', short: 'Max', desc: 'Текст', group: 'text_pro', kind: 'text', cost: 0, free: true, from: 0, image: 'no' },
        { key: 'giga-ultra', name: 'Giga Ultra', short: 'Ultra', desc: 'Текст', group: 'text_pro', kind: 'text', cost: 0, free: true, from: 0, image: 'no' },
        { key: 'giga-paid', name: 'Giga платная', short: 'Платная', desc: 'Сильнее', group: 'text_pro', kind: 'text', cost: 8, from: 8, image: 'no' },
        { key: 'nano', name: 'Nano', short: 'Nano', desc: 'Быстрые картинки', group: 'image', kind: 'image', cost: 0, free: true, from: 3, image: 'optional' },
        { key: 'wan', name: 'Wan', short: 'Wan', desc: 'Ролик', group: 'video', kind: 'video', cost: 20, from: 20, image: 'required' },
        { key: 'suno', name: 'Suno', short: 'Suno', desc: 'Песня', group: 'music', kind: 'audio', audio: true, cost: 30, from: 30, image: 'forbidden' },
        { key: 'fix', name: 'Резкость', short: 'Резкость', desc: 'Резкость фото', group: 'fix', kind: 'image', cost: 10, from: 10, image: 'required' },
        { key: 'off', name: 'Скрытая', short: 'Скрытая', desc: 'Выключена', group: 'image', cost: 1, from: 1, image: 'optional', enabled: false },
        { key: 'nope', name: 'Нет доступа', short: 'Нет', desc: 'Чужая', group: 'text', cost: 1, from: 1, image: 'forbidden', available: false }
    ];
    const order = ['text', 'text_pro', 'cheap', 'cheap_image', 'image', 'video', 'video_mid', 'video_top', 'music', 'free', 'fix'];
    const titles = { text: '💬 Текст', text_pro: '💬 Текст · сильнее', cheap: '💚 Текст дешевле', image: '🖼 Картинки', video: '🎬 Видео · недорого', music: '🎵 Музыка и голос', free: '🎁 Бесплатные', fix: '✨ Улучшить фото' };
    const all = ny.sheetList({ models: models, groupOrder: order, groupTitles: titles, current: 'flash' });
    assert.deepEqual(all.chips.map(chip => chip.title), ['Текст', 'Картинки', 'Видео', 'Музыка', 'Улучшить фото', 'Бесплатные']);
    assert.deepEqual(all.quick.map(chip => chip.title), ['Текст', 'Картинка', 'Видео', 'Музыка']);
    assert.equal(all.quick[1].id, 'image');
    const names = all.sections.flatMap(section => section.rows.map(row => row.key));
    assert.equal(names.includes('off'), false);
    assert.equal(names.includes('nope'), false);
    assert.equal(names.includes('giga-pro'), false);
    assert.equal(names.includes('giga-max'), false);
    assert.equal(names.includes('giga-ultra'), false);
    assert.deepEqual(all.sections.map(section => section.id), ['text', 'text_pro', 'cheap', 'image', 'video', 'music', 'free', 'fix']);
    assert.equal(all.sections[0].rows[0].current, true);
    assert.equal(all.sections[0].rows[0].mark, 'можно с фото');
    assert.equal(all.sections.find(section => section.id === 'video').rows[0].mark, 'нужно фото');
    assert.equal(all.sections.find(section => section.id === 'cheap').rows[0].mark, 'только текст');
    assert.equal(all.sections.find(section => section.id === 'music').rows[0].mark, 'нужно фото');
    const free = ny.sheetList({ models: models, groupOrder: order, groupTitles: titles, chip: 'free' });
    const freeKeys = free.sections.flatMap(section => section.rows.map(row => row.key));
    assert.deepEqual(freeKeys, ['nano', 'giga-lite']);
    assert.equal(freeKeys.includes('giga-pro'), false);
    const text = ny.sheetList({ models: models, groupOrder: order, groupTitles: titles, chip: 'text' });
    const textKeys = text.sections.flatMap(section => section.rows.map(row => row.key));
    assert.deepEqual(textKeys, ['flash', 'giga-paid', 'pro', 'cheap']);
    const found = ny.sheetList({ models: models, groupOrder: order, groupTitles: titles, query: 'рол' });
    assert.deepEqual(found.sections.flatMap(section => section.rows.map(row => row.key)), ['wan']);
    const none = ny.sheetList({ models: models, groupOrder: order, query: 'нет такой' });
    assert.equal(none.empty, ny.SHEET_EMPTY);
    assert.equal(none.recent.length, 0);
    assert.deepEqual(ny.resetSheetQuery({ query: 'нет', chip: 'video' }), { query: '', chip: 'video' });
    const recent = ny.sheetList({
        models: models,
        groupOrder: order,
        groupTitles: titles,
        recent: ['gone', 'giga-pro', 'off', 'flash', 'wan', 'suno']
    });
    assert.deepEqual(recent.recent.map(row => row.key), ['flash', 'wan', 'suno']);
    const noRecent = ny.sheetList({ models: models, groupOrder: order, recent: ['gone', 'off'] });
    assert.equal(noRecent.recent.length, 0);
    assert.deepEqual(ny.rememberRecent(['wan', 'flash'], 'flash'), ['flash', 'wan']);
    assert.equal(ny.normalizeRecent(['a', '', 'a', 'b', 'c', 'd']).join(','), 'a,b,c');
    const locked = ny.sheetGate({ jobActive: true, busy: false });
    assert.equal(locked.canOpen, false);
    assert.equal(locked.reason, 'Идёт генерация, подождите');
    assert.equal(ny.sheetGate({ busy: true }).canOpen, false);
    assert.equal(ny.sheetGate({}).canOpen, true);
    const failed = ny.applyModelPick('flash', { ok: false });
    assert.equal(failed.changed, false);
    assert.equal(failed.open, true);
    assert.equal(failed.currentKey, 'flash');
    assert.equal(failed.error, ny.SHEET_FAIL);
    const picked = ny.applyModelPick('flash', { ok: true, model: 'wan' });
    assert.equal(picked.changed, true);
    assert.equal(picked.open, false);
    assert.equal(picked.currentKey, 'wan');
    const kept = ny.composerAfterModel({ prompt: 'Привет', photos: ['p'], thumbs: ['t'], voice: 'v', voiceSeconds: 2 }, { image: 'forbidden' });
    assert.equal(kept.prompt, 'Привет');
    assert.deepEqual(kept.photos, []);
    assert.equal(kept.voice, null);
    const still = ny.composerAfterModel({ prompt: 'Привет', photos: ['p'], thumbs: ['t'] }, { image: 'optional' });
    assert.deepEqual(still.photos, ['p']);
    assert.equal(still.prompt, 'Привет');
    const frame = ny.sheetFrame({ vvHeight: 800 });
    assert.equal(frame.maxHeight, '680px');
    assert.match(frame.padBottom, /safe-area-inset-bottom/);
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const form = page.slice(page.indexOf('function viewGenForm()'), page.indexOf('function loadChatRecent()'));
    assert.match(form, /modelPicker\(cur\)/);
    assert.match(page, /<select id="genmodel">/);
    assert.equal(form.includes('modelsheet'), false);
    const chat = page.slice(page.indexOf('function viewGenChat()'), page.indexOf('function userBubble('));
    assert.match(chat, /modelSheetHtml/);
    assert.match(chat, /sheetGate/);
    assert.equal(chat.includes('id="genmodel"'), false);
    assert.match(page, /id="modelsheet"/);
    assert.match(page, /id="sheetclose"/);
    assert.match(page, /Закрыть/);
    assert.match(page, /font-size:16px/);
    assert.match(page, /Escape/);
    assert.match(page, /coarsePointer\(\)/);
    assert.match(page, /applyModelPick/);
    assert.match(page, /composerAfterModel/);
    assert.match(page, /data-quick/);
    assert.match(page, /overflow:hidden/);
});

test('без nyChat экран чата остаётся прежней формой', () => {
    assert.equal(ny.chatReady(null), false);
    assert.equal(ny.chatReady({}), false);
    assert.equal(ny.chatReady(ny), true);
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const chatAt = page.indexOf('<script src="/chat-ui.js"></script>');
    const saveAt = page.indexOf('<script src="/save-work.js"></script>');
    assert.ok(saveAt > 0 && chatAt > saveAt);
    const viewGen = page.slice(page.indexOf('function viewGen()'), page.indexOf('function viewModels()'));
    assert.match(viewGen, /if \(!chatUiOn\(\)\) return viewGenForm\(\)/);
    assert.match(viewGen, /function viewGenForm\(/);
    assert.match(viewGen, /Сгенерировать/);
    assert.match(viewGen, /id="prompt"/);
    assert.match(viewGen, /modelPicker\(cur\)/);
    assert.match(viewGen, /renderResult\(/);
    assert.equal(viewGen.includes('setInterval'), false);
    assert.equal(viewGen.includes('setTimeout'), false);
    const src = page.slice(page.indexOf('function chatUiOn()'), page.indexOf('function viewGen()'));
    const chatUiOn = new Function(src + '\nreturn chatUiOn;')();
    const previous = global.window;
    try {
        global.window = {};
        assert.equal(chatUiOn(), false);
        global.window = { nyChat: { buildFeed() {}, composerState() {}, retryDraft() {}, copyText() {} } };
        assert.equal(chatUiOn(), true);
        global.window = { nyChat: { buildFeed() {} } };
        assert.equal(chatUiOn(), false);
    } finally {
        global.window = previous;
    }
});

test('панель ввода считает кнопку по живому полю', () => {
    const pro = { key: 'pro', name: 'Чат Pro', kind: 'text', image: 'forbidden', cost: 15 };
    const field = { value: '' };
    const base = { model: pro, price: 15, balance: 239, photos: [] };
    const empty = ny.syncComposer(Object.assign({ field: field, draft: '', event: 'input' }, base));
    assert.equal(empty.canSend, false);
    assert.equal(empty.reason, 'Напишите запрос');
    field.value = 'Как твои дела';
    const typed = ny.syncComposer(Object.assign({ field: field, draft: '', event: 'input' }, base));
    assert.equal(typed.canSend, true);
    assert.equal(typed.reason, '');
    assert.equal(typed.prompt, 'Как твои дела');
    field.value = '';
    const cleared = ny.syncComposer(Object.assign({ field: field, draft: 'Как твои дела', event: 'input' }, base));
    assert.equal(cleared.canSend, false);
    assert.equal(cleared.reason, 'Напишите запрос');
    field.value = 'Как твои дела';
    const programmed = ny.syncComposer(Object.assign({ field: field, draft: '', event: 'draft' }, base));
    assert.equal(programmed.canSend, true);
    assert.notEqual(programmed.reason, 'Напишите запрос');
    const other = { key: 'flash', name: 'Флеш', kind: 'text', image: 'forbidden', cost: 4 };
    const moved = ny.syncComposer({
        field: field,
        draft: programmed.prompt,
        model: other,
        price: 4,
        balance: 239,
        photos: [],
        event: 'model'
    });
    assert.equal(moved.prompt, 'Как твои дела');
    assert.equal(moved.canSend, true);
    const running = ny.syncComposer(Object.assign({ field: field, draft: field.value, busy: true, jobActive: true, event: 'job' }, base));
    assert.equal(running.canSend, false);
    assert.equal(running.reason, 'Идёт генерация, подождите');
    const done = ny.syncComposer(Object.assign({ field: field, draft: field.value, busy: false, jobActive: false, event: 'job' }, base));
    assert.equal(done.canSend, true);
    assert.equal(done.prompt, 'Как твои дела');
    field.value = 'вставлено';
    const pasted = ny.syncComposer(Object.assign({ field: field, draft: '', event: 'paste' }, base));
    assert.equal(pasted.canSend, true);
    assert.equal(ny.composerEventPlan('paste').sync, true);
    assert.equal(ny.composerEventPlan('paste').delay, 0);
    field.value = 'диктовка';
    const composed = ny.syncComposer(Object.assign({ field: field, draft: '', event: 'compositionend' }, base));
    assert.equal(composed.canSend, true);
    assert.equal(ny.composerEventPlan('compositionend').sync, true);
    assert.equal(ny.composerEventPlan('keyup').sync, true);
    const poor = ny.syncComposer({ field: { value: 'Как твои дела' }, draft: 'Как твои дела', model: pro, price: 15, balance: 1, event: 'input' });
    assert.equal(poor.canSend, false);
    assert.match(poor.reason, /Недостаточно кредитов/);
    const press = ny.composerPress({ field: { value: 'Как твои дела' }, draft: '', model: pro, price: 15, balance: 239 });
    assert.equal(press.send, true);
    assert.equal(press.state.event, 'click');
    assert.equal(press.state.reason, '');
    const debug = ny.composerDebug({
        field: { value: 'Как твои дела' },
        draft: '',
        model: pro,
        price: 15,
        balance: 239,
        photos: [],
        busy: false,
        jobStatus: 'нет',
        event: 'input',
        time: '09:31:02'
    });
    assert.match(debug.text, /textarea: 13/);
    assert.match(debug.text, /draft: 0/);
    assert.match(debug.text, /busy: false/);
    assert.match(debug.text, /задача: нет/);
    assert.match(debug.text, /фото: 0/);
    assert.match(debug.text, /баланс: 239/);
    assert.match(debug.text, /цена: 15/);
    assert.match(debug.text, /причина: —/);
    assert.match(debug.text, /sync: 09:31:02/);
    assert.match(debug.text, /событие: input/);
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const chat = page.slice(page.indexOf('function viewGenChat()'), page.indexOf('function userBubble('));
    assert.match(chat, /aria-disabled/);
    assert.match(chat, /chatsend/);
    assert.equal(chat.includes("class=\"chatsend\" id=\"go\"'+(gate.canSend ? '' : ' disabled')"), false);
    assert.match(page, /id="composerdbg" hidden/);
    assert.match(page, /composerEventPlan/);
    assert.match(page, /'paste'/);
    assert.match(page, /'compositionend'/);
    assert.match(page, /addEventListener\(name, onField\)/);
    assert.match(page, /getElementById\('view'\)/);
});

test('чипы, строка статуса, подсказка и высота колонки', () => {
    const pro = { key: 'pro', name: 'Чат Pro', kind: 'text', image: 'forbidden', cost: 15 };
    const wan = { key: 'wan', name: 'Wan', kind: 'video', image: 'optional', ratio: true, aspects: ['16:9'], durations: [5, 10] };
    assert.equal(ny.modelChipLabel(pro, '15 кр'), 'Чат Pro · 15 кр ▾');
    assert.equal(ny.settingsChipLabel(pro, {}), '');
    assert.equal(ny.settingsChipLabel(wan, { aspect: '16:9', duration: 5 }), '⚙ 16:9 · 5 сек');
    assert.equal(ny.photoLimit(pro), 'без фото');
    assert.equal(ny.photoLimit(wan), '');
    assert.equal(ny.photoLimit({ audio: true, image: 'required' }), '');
    const priced = ny.statusLine({ priceText: 'К списанию 15 кр', model: pro, reason: '' });
    assert.equal(priced.text, 'К списанию 15 кр · без фото');
    assert.equal(priced.reason, '');
    assert.equal(priced.empty, false);
    const ask = ny.statusLine({ priceText: 'К списанию 15 кр', limit: 'без фото', reason: 'Напишите запрос' });
    assert.equal(ask.reason, '');
    assert.equal(ask.text, 'К списанию 15 кр · без фото');
    const poor = ny.statusLine({ priceText: 'К списанию 15 кр', limit: 'без фото', reason: 'Недостаточно кредитов. На балансе 1, нужно 15.' });
    assert.match(poor.reason, /Недостаточно кредитов/);
    const bare = ny.statusLine({ priceText: '', model: null, reason: '' });
    assert.equal(bare.empty, true);
    assert.equal(bare.text, '');
    const optional = ny.statusLine({ priceText: 'К списанию 4 кр', model: { image: 'optional' }, reason: '' });
    assert.equal(optional.text, 'К списанию 4 кр');
    assert.equal(optional.text.includes('можно с фото'), false);
    const fresh = ny.hintOnce('');
    assert.equal(fresh.show, true);
    assert.equal(fresh.store, '1');
    assert.equal(fresh.hideMs, 6000);
    assert.equal(ny.hintOnce('1').show, false);
    assert.equal(ny.CHAT_LAYOUT_BY_PLATFORM.vk, 'chat');
    assert.equal(ny.CHAT_LAYOUT_BY_PLATFORM.tg, 'chat');
    assert.equal(ny.chatLayout('vk'), 'chat');
    assert.equal(ny.chatLayout('tg'), 'chat');
    assert.equal(ny.chatLayout('web'), 'chat');
    ny.CHAT_LAYOUT_BY_PLATFORM.tg = 'classic';
    assert.equal(ny.chatLayout('tg'), 'classic');
    assert.equal(ny.chatLayout('web'), 'chat');
    ny.CHAT_LAYOUT_BY_PLATFORM.tg = 'chat';
    const tg = ny.columnFrame({ platform: 'tg', tgStable: 700, tgHeight: 700, vvHeight: 800, innerHeight: 800, barHeight: 64, safeBottom: 34, envSafe: 34 });
    assert.equal(tg.keyboard, false);
    assert.equal(tg.height, '700px');
    assert.equal(tg.source, 'tg');
    assert.equal(tg.dock, '64px');
    assert.equal(tg.tabInset, 0);
    const keyed = ny.columnFrame({ platform: 'tg', tgStable: 700, tgHeight: 400, vvHeight: 400, innerHeight: 800, barHeight: 64 });
    assert.equal(keyed.keyboard, true);
    assert.equal(keyed.height, '400px');
    assert.equal(keyed.dock, '8px');
    const web = ny.columnFrame({ platform: 'web', vvHeight: 640, innerHeight: 640, offsetTop: 0, barHeight: 56 });
    assert.equal(web.keyboard, false);
    assert.equal(web.height, '640px');
    assert.equal(web.source, 'vv');
    assert.equal(web.dock, '56px');
    const lifted = ny.columnFrame({ platform: 'web', vvHeight: 420, innerHeight: 800, offsetTop: 96, barHeight: 56 });
    assert.equal(lifted.keyboard, true);
    assert.equal(lifted.height, '420px');
    assert.equal(lifted.dock, '8px');
    const css = ny.columnFrame({ platform: 'web' });
    assert.equal(css.height, '');
    assert.equal(css.source, 'dvh');
    assert.equal(css.dock, 'var(--tab-h, 56px)');
    const inset = ny.columnFrame({ platform: 'tg', tgStable: 700, tgHeight: 700, barHeight: 56, envSafe: 0, safeBottom: 34, contentSafeBottom: 20 });
    assert.equal(inset.tabInset, 34);
    assert.equal(inset.dock, '56px');
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /CHAT_LAYOUT_BY_PLATFORM|chatLayout\(/);
    assert.match(page, /viewportStableHeight/);
    assert.match(page, /viewportChanged/);
    assert.match(page, /max-height:50vh/);
    assert.match(page, /#3a3350/);
    assert.match(page, /id="composerdbg" hidden/);
    const chat = page.slice(page.indexOf('function viewGenChat()'), page.indexOf('function userBubble('));
    assert.equal(chat.includes('Напишите запрос'), false);
    const feed = ny.buildFeed({
        session: [{ id: 'u', role: 'user', prompt: 'ролик', modelName: 'Wan', priceLabel: '20 кр', settings: '16:9 · 5 сек' }],
        worksReady: true,
        works: [],
        limit: 20
    });
    const user = feed.find(item => item.kind === 'user');
    assert.equal(user.caption, 'Wan · 20 кр · 16:9 · 5 сек');
    assert.equal(user.modelName, 'Wan');
    assert.match(page, /item\.modelName \|\| item\.caption/);
});

test('сбой загрузки истории не маскируется приветствием и даёт повтор', () => {
    const failed = ny.buildFeed({ session: [], works: [], worksReady: true, worksFailed: true });
    assert.equal(failed[0].kind, 'histfail');
    assert.equal(failed[0].text, ny.HISTORY_FAIL);
    assert.equal(failed.some(item => item.kind === 'welcome'), false);
    const stale = ny.buildFeed({
        session: [],
        works: [{ id: 3, prompt: 'старое', model: 'Nano', kind: 'image' }],
        worksReady: true,
        worksFailed: true
    });
    assert.equal(stale.some(item => item.kind === 'histfail'), false);
    assert.equal(stale.some(item => item.kind === 'file'), true);
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const chat = page.slice(page.indexOf('function viewGenChat()'), page.indexOf('function userBubble('));
    assert.match(chat, /worksFailed: !!worksFailed,/);
    assert.match(chat, /item\.kind === 'histfail'/);
    assert.match(page, /id="chathistretry"/);
    assert.match(page, /histRetry\.onclick = function\(\)\{ ensureWorks\(true\)/);
});

test('новая генерация не стирает загруженную историю и не теряет перезапрос', () => {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const chatGen = page.slice(page.indexOf('async function generateChat()'), page.indexOf('async function sendTransfer()'));
    assert.equal(chatGen.includes('works = null'), false);
    assert.match(chatGen, /ensureWorks\(true\)/);
    const done = page.slice(page.indexOf('function showGenDone('), page.indexOf('function takeGenPayload('));
    assert.equal(done.includes('works = null'), false);
    assert.match(done, /ensureWorks\(true\)/);
    const works = page.slice(page.indexOf('function ensureWorks('), page.indexOf('function workCard('));
    assert.match(works, /if \(force\) worksAgain = true/);
    assert.match(works, /if \(worksAgain\)/);
    const reloading = ny.buildFeed({
        session: [],
        works: [{ id: 5, prompt: 'был', model: 'Nano', kind: 'image' }],
        worksReady: true
    });
    assert.equal(reloading.some(item => item.text === 'Загружаю историю…'), false);
    assert.equal(reloading.some(item => item.kind === 'file'), true);
    assert.match(chat(page), /worksReady: works != null && \(!worksLoading \|\| works\.length > 0\)/);
});

function chat(page) {
    return page.slice(page.indexOf('function viewGenChat()'), page.indexOf('function userBubble('));
}

test('результат и ошибка задачи после перезагрузки попадают в ленту', () => {
    const rows = ny.lateResultRows({ type: 'video', text: 'Видео готово', workId: 77, cost: 20, balance: 5, modelName: 'Wan', jobPrompt: 'кот на крыше' }, 4);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].role, 'user');
    assert.equal(rows[0].prompt, 'кот на крыше');
    assert.equal(rows[0].workId, 77);
    assert.equal(rows[1].status, 'done');
    assert.equal(rows[1].pair, 'c4');
    const withoutPrompt = ny.lateResultRows({ type: 'image', workId: 8, _prompt: 'чужой черновик', prompt: 'чужой черновик' }, 5);
    assert.equal(withoutPrompt.length, 1);
    assert.equal(withoutPrompt[0].prompt, '');

    const feed = ny.buildFeed({
        session: rows,
        works: [{ id: 77, prompt: 'кот на крыше', model: 'Wan', kind: 'video' }, { id: 70, prompt: 'раньше', model: 'Nano', kind: 'image' }],
        worksReady: true
    });
    assert.equal(feed.filter(item => item.workId === 77 && item.kind === 'file').length, 0);
    assert.equal(feed.filter(item => item.kind === 'user' && item.text === 'кот на крыше').length, 1);
    assert.equal(feed.filter(item => item.kind === 'result').length, 1);
    assert.equal(feed.some(item => item.workId === 70 && item.kind === 'file'), true);

    const fail = ny.lateErrorRow('Сервер перезапущен', 6);
    const errorFeed = ny.buildFeed({ session: [fail], works: [], worksReady: true });
    const error = errorFeed.find(item => item.kind === 'error');
    assert.equal(error.text, 'Сервер перезапущен');
    assert.equal(error.retry, false);
    const normal = ny.buildFeed({ session: [{ id: 'x', role: 'assistant', status: 'error', error: 'Ошибка' }], works: [], worksReady: true });
    assert.equal(normal.find(item => item.kind === 'error').retry, true);

    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const doneFn = page.slice(page.indexOf('function showGenDone('), page.indexOf('function takeGenPayload('));
    assert.match(doneFn, /jobPrompt: job\.prompt \|\| ''/);
    const errFn = page.slice(page.indexOf('function showGenError('), page.indexOf('function showGenDone('));
    assert.match(errFn, /chatLateError\(message\)/);
    assert.match(page, /item\.retry === false \? ''/);
});

test('карточки результата в ленте не сжимаются до нуля при длинной истории', () => {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /\.chatfeed > \*\{flex-shrink:0\}/);
    assert.match(page, /\.chatfeed\{[^}]*overflow:auto;display:flex;flex-direction:column/);
});

test('лента не прыгает при перерисовке: картинки берутся из кэша, низ ленты возвращается', () => {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /const workBlobs=\{\}, workLoads=\{\}, workShape=\{\}/);
    assert.match(page, /if \(workBlobs\[key\]\) \{ el\.src = workBlobs\[key\]; return; \}/);
    assert.match(page, /if \(workShape\[key\]\) el\.style\.aspectRatio = workShape\[key\]/);
    assert.match(page, /if \(chatUiOn\(\)\) applyChatScroll\(\);/);
    assert.match(page, /feed\.addEventListener\('load', keepBottom, true\)/);
});

test('панель размера и качества закрывается по нажатию на ленту и на поле ввода', () => {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /function closeChatOpts\(\)\{[\s\S]*?chatOptsOpen = false;[\s\S]*?box\.hidden = true;/);
    assert.match(page, /feed\.addEventListener\('click', closeChatOpts\)/);
    assert.match(page, /promptBox\.addEventListener\('focus', function\(\)\{\s*closeChatOpts\(\);/);
});

test('tgOnly: браузер, токен ВК и параметры ВК выключены, клиенты Telegram с положительным id включены', () => {
    const browser = { tg: true, initData: '', platform: 'unknown', userId: '501', token: '501.sig' };
    assert.equal(ny.isTgOnly(browser), false);
    assert.equal(ny.isTgOnly(Object.assign({}, browser, { initData: 'query_id=1' })), false);
    assert.equal(ny.isTgOnly(), false);
    assert.equal(ny.isTgOnly({ tg: false, initData: '', platform: 'ios', userId: '501' }), false);
    assert.equal(ny.isTgOnly({ tg: true, platform: 'ios', userId: '501', token: '-77.sig' }), false);
    assert.equal(ny.isTgOnly({ tg: true, platform: 'ios', userId: '-77', token: '' }), false);
    for (const search of ['?vk_app_id=54901511', '?vk_user_id=77', '?vk_platform=mobile_iphone', 'vk_app_id=1&vk_user_id=2&vk_platform=mobile_iphone']) {
        assert.equal(ny.isTgOnly({ tg: true, platform: 'ios', initData: '', userId: '501', search: search }), false);
    }
    assert.equal(ny.isTgOnly({ tg: true, platform: 'ios', userId: '501', nyApi: true }), false);
    assert.equal(ny.isTgOnly({ tg: true, platform: 'ios', userId: '501', vk: true }), false);
    for (const platform of ['ios', 'android', 'macos', 'tdesktop', 'weba']) {
        assert.equal(ny.isTgOnly({ tg: true, platform: platform, initData: '', userId: '501' }), true);
        assert.equal(ny.isTgOnly({ tg: true, platform: platform, initData: '', userId: 501 }), true);
        assert.equal(ny.isTgOnly({ tg: true, platform: platform, initData: '', token: '501.sig' }), true);
    }
    assert.equal(ny.isTgOnly({ tg: true, initData: 'query_id=1', platform: 'ios', userId: '501' }), true);
    assert.equal(ny.isTgOnly({ tg: true, initData: '', platform: 'ios' }), true);
});

test('клавиатура открыта только при фокусе и уменьшении видимой высоты', () => {
    const closed = { focused: true, baseline: 844, vvHeight: 844, innerHeight: 844, tgHeight: 844, tgStable: 844 };
    assert.equal(ny.tgKeyboardOpen(closed), false);
    assert.equal(ny.tgKeyboardOpen(Object.assign({}, closed, { vvHeight: 520 })), true);
    assert.equal(ny.tgKeyboardOpen(Object.assign({}, closed, { innerHeight: 520, vvHeight: 520 })), true);
    assert.equal(ny.tgKeyboardOpen(Object.assign({}, closed, { vvHeight: 520, focused: false })), false);
    assert.equal(ny.tgKeyboardOpen(Object.assign({}, closed, { tgHeight: 520 })), false);
    assert.equal(ny.tgKeyboardOpen({ focused: true, baseline: 844, tgHeight: 480 }), true);
    assert.equal(ny.tgKeyboardOpen(Object.assign({}, closed, { vvHeight: 790 })), false);
});

test('Telegram: закрытая клавиатура, высота по viewportStableHeight, панель вкладок видна', () => {
    const frame = ny.tgFrame({ focused: false, tgStable: 800, tgHeight: 800, vvHeight: 844, innerHeight: 844, barHeight: 104, safeBottom: 34 });
    assert.equal(frame.keyboard, false);
    assert.equal(frame.height, '800px');
    assert.equal(frame.tabs, 'show');
    assert.equal(frame.tabBottom, 44);
    assert.equal(frame.space, '104px');
    assert.equal(frame.inset, 34);
    assert.equal(frame.tabPad, 42);
    assert.equal(frame.baseline, 800);
});

test('Telegram: открытая клавиатура скрывает вкладки и прижимает ввод к клавиатуре', () => {
    const resized = ny.tgFrame({ focused: true, baseline: 844, tgStable: 844, tgHeight: 520, vvHeight: 520, innerHeight: 520, barHeight: 104, safeBottom: 34 });
    assert.equal(resized.keyboard, true);
    assert.equal(resized.height, '520px');
    assert.equal(resized.tabs, 'hide');
    assert.equal(resized.space, '8px');
    assert.equal(resized.top, 0);
    assert.equal(resized.tabBottom, 0);
    assert.equal(resized.baseline, 844);
    const overlay = ny.tgFrame({ focused: true, baseline: 844, tgStable: 844, tgHeight: 844, vvHeight: 480, innerHeight: 844, offsetTop: 30, barHeight: 104 });
    assert.equal(overlay.keyboard, true);
    assert.equal(overlay.height, '480px');
    assert.equal(overlay.top, 30);
});

test('Telegram: «Готово» без blur возвращает высоту и вкладки, даже если viewportHeight отстал', () => {
    const frame = ny.tgFrame({ focused: true, baseline: 844, tgStable: 844, tgHeight: 520, vvHeight: 844, innerHeight: 844, barHeight: 104 });
    assert.equal(frame.keyboard, false);
    assert.equal(frame.height, '844px');
    assert.equal(frame.tabs, 'show');
});

test('Telegram: safe-area не удваивается, contentSafeAreaInset добавляется', () => {
    assert.equal(ny.tgFrame({ tgStable: 844, innerHeight: 844, envSafe: 34, safeBottom: 34 }).inset, 34);
    assert.equal(ny.tgFrame({ tgStable: 844, innerHeight: 844, envSafe: 0, safeBottom: 34, contentSafeBottom: 10 }).inset, 44);
    assert.equal(ny.tgFrame({ tgStable: 844, innerHeight: 844 }).inset, 0);
    assert.equal(ny.tgFrame({ tgStable: 844, innerHeight: 844 }).tabPad, 8);
});

test('Telegram: без viewportStableHeight высота берётся из visualViewport, без данных остаётся 100dvh', () => {
    assert.equal(ny.tgClosedHeight({ vvHeight: 700, innerHeight: 844 }), 700);
    assert.equal(ny.tgClosedHeight({ tgHeight: 760, innerHeight: 844, vvHeight: 844 }), 760);
    assert.equal(ny.tgClosedHeight({ tgStable: 520, tgHeight: 844, innerHeight: 844, vvHeight: 844 }), 844);
    assert.equal(ny.tgClosedHeight({}), 0);
    const empty = ny.tgFrame({ focused: false });
    assert.equal(empty.height, '');
    assert.equal(empty.tabBottom, 0);
    assert.equal(empty.space, '');
});

test('не Telegram: chatFrame отдаёт прежний columnFrame без изменений', () => {
    const cases = [
        { platform: 'vk', vvHeight: 844, innerHeight: 844, barHeight: 72 },
        { platform: 'vk', vvHeight: 520, innerHeight: 520, barHeight: 72 },
        { platform: 'vk', vvHeight: 420, innerHeight: 844, offsetTop: 96, barHeight: 72 },
        { platform: 'web', vvHeight: 640, innerHeight: 640, barHeight: 56 },
        { platform: 'tg', tgStable: 700, tgHeight: 400, vvHeight: 400, innerHeight: 800, barHeight: 64, safeBottom: 34 },
        {}
    ];
    for (const metrics of cases) {
        assert.deepEqual(ny.chatFrame(metrics), ny.columnFrame(metrics));
        assert.deepEqual(ny.chatFrame(Object.assign({ tgOnly: false }, metrics)), ny.columnFrame(metrics));
    }
});

test('страница: новая раскладка Telegram стоит за tgOnly() и стилями html.tg-app', () => {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /function tgOnly\(\)\{[\s\S]*?token: token,[\s\S]*?userId: userId,[\s\S]*?search: location\.search,[\s\S]*?nyApi: !!window\.__nyApi,[\s\S]*?vk: isVk\(\) \|\| inVkApp\(\)/);
    assert.match(page, /function pinChatBar\(\)\{\n  if \(tgOnly\(\)\) \{ pinTgFrame\(\); return; \}/);
    assert.match(page, /function pinSupportBar\(\)\{\n  if \(tgOnly\(\)\) \{ pinTgFrame\(\); return; \}/);
    assert.match(page, /function tgBoot\(\)\{\n  if \(window\.__tgBoot \|\| !tgOnly\(\)\) return;/);
    assert.match(page, /isVersionAtLeast\('7\.7'\)\) w\.disableVerticalSwipes\(\)/);
    const css = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
    const tgRules = css.split('\n').filter(line => /tg-(app|keys|lock|h|top|tab|safe)/.test(line));
    assert.ok(tgRules.length >= 10);
    for (const line of tgRules) assert.match(line, /^html\.tg-app/);
    const head = page.slice(0, page.indexOf('</head>'));
    assert.ok(head.indexOf('telegram-web-app.js') > 0);
    assert.equal(page.split('telegram-web-app.js').length - 1, 1);
    assert.ok(head.indexOf('telegram-web-app.js') < head.indexOf('trades.js'));
    assert.match(page, /<script src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"><\/script>/);
});

test('Telegram: способ сохранения работы зависит от версии и методов клиента', () => {
    assert.equal(ny.tgSaveRoute({ hasDownload: true, version: '8.0', hasOpenLink: true }), 'native');
    assert.equal(ny.tgSaveRoute({ hasDownload: true, version: '9.1', hasOpenLink: true }), 'native');
    assert.equal(ny.tgSaveRoute({ hasDownload: true, version: '7.10', hasOpenLink: true }), 'browser');
    assert.equal(ny.tgSaveRoute({ hasDownload: false, version: '8.0', hasOpenLink: true }), 'browser');
    assert.equal(ny.tgSaveRoute({ hasDownload: false, version: '6.0', hasOpenLink: false }), 'chat');
    assert.equal(ny.tgSaveRoute(), 'chat');
});

test('Telegram: сообщения о сохранении работы', () => {
    assert.equal(ny.tgSaveNote(''), '');
    assert.equal(ny.tgSaveNote('sending'), 'Отправляю…');
    assert.equal(ny.tgSaveNote('sent'), 'Отправлено в чат с ботом.');
    assert.match(ny.tgSaveNote('failed'), /Прислать в чат/);
    assert.equal(ny.tgSaveNote('sendFailed', 'Бот сейчас недоступен'), 'Бот сейчас недоступен');
    assert.equal(ny.tgSaveNote('unknown'), '');
});

test('страница: скачивание и просмотр работ в Telegram стоят за tgOnly()', () => {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /async function downloadWork\(id, kind\)\{\n  if \(tgOnly\(\)\) \{ tgDownload\(id, kind\); return; \}/);
    assert.match(page, /async function sendWorkOut\(id, tile\)\{\n  if \(tgOnly\(\)\) \{ tgSendChat\(id\); return; \}/);
    assert.match(page, /function openWork\(id, kind\)\{\n  if \(tgOnly\(\)\) \{ tgViewWork\(id, kind\); return; \}/);
    assert.match(page, /\n  if \(tgOnly\(\)\) \{ tgBindWorks\(\); tgBindVideos\(\); \}\n/);
    assert.match(page, /: tgOnly\(\)\n      \? '<button type="button" class="dl" data-dl=/);
    assert.match(page, /data-tgw="back">← Назад/);
    assert.match(page, /BackButton/);
    const css = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
    const rules = css.split('\n').filter(line => /tgw/.test(line));
    assert.ok(rules.length >= 8);
    for (const line of rules) assert.match(line, /^html\.tg-app/);
});

test('Telegram: превью видео запрашивает ссылку, когда плитка видна, и обновляет её по сроку', () => {
    assert.deepEqual(ny.tgVideoAction({ visible: false, link: '' }), { fetch: false, fallback: false });
    assert.deepEqual(ny.tgVideoAction({ visible: true, link: '' }), { fetch: true, fallback: false, refresh: false });
    const live = ny.tgVideoAction({ visible: true, link: 'https://app/file?ft=1', expiresIn: 30 * 60 * 1000 });
    assert.equal(live.fetch, false);
    assert.equal(live.fallback, false);
    assert.equal(live.src, 'https://app/file?ft=1');
    assert.equal(live.refreshIn, 30 * 60 * 1000);
    assert.deepEqual(ny.tgVideoAction({ visible: true, link: 'https://app/file?ft=1', expiresIn: 0 }), { fetch: true, fallback: false, refresh: true });
    assert.deepEqual(ny.tgVideoAction({ visible: true, error: true, link: '' }), { fetch: false, fallback: true });
    assert.equal(ny.tgVideoAction().fetch, false);
});

test('страница: превью видео в Telegram без пустого tk, запасные кнопки внутри tgOnly()', () => {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.match(page, /tgOnly\(\)\s*\?\s*'<video data-watch="'\+w\.id\+'" data-tgvideo="1" preload="metadata" playsinline controls><\/video>'\s*:\s*'<video data-watch="'\+w\.id\+'" src="'\+esc\(workWatchUrl\(w\.id\)\)\+'" preload="metadata" playsinline controls><\/video>'/);
    assert.match(page, /function tgBindVideos\(\)\{/);
    assert.match(page, /box\.innerHTML = '<button type="button" class="dl">Открыть<\/button><button type="button" class="tochat">Прислать в чат<\/button>'/);
    assert.match(page, /await tgWorkLink\(id\)/);
    assert.equal(page.split('data-tgvideo').length - 1, 2);
});
