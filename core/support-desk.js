const COURSE_URL = 'https://vk.com/donut/club214554778';
const LESSONS_URL = 'https://vk.com/@neuroyaga-navigator-po-klubu-babki-targetologa';
const DEFAULT_SITE = 'https://babayagaland.ru';
const CHANNEL_URL = 'https://t.me/neuroyaga_AI';
const VK_BOT_URL = 'https://vk.ru/write-230706467';
const MAX_BOT_URL = 'https://max.ru/se14387925_bot';

const FILE_LABEL = {
    photo: 'Скрин',
    voice: 'Голосовое',
    audio: 'Аудио',
    video: 'Видео',
    file: 'Файл'
};

const sessions = new Map();

function menuState() {
    return { step: 'menu', name: '', problem: '', link: '', files: [], fileRefs: [], ticketId: 0, fromLive: false };
}

function liveState(ticketId) {
    const state = menuState();
    state.step = 'live';
    state.ticketId = Number(ticketId) || 0;
    return state;
}

function normalize(state) {
    const source = state && typeof state === 'object' ? state : menuState();
    return {
        step: source.step || 'menu',
        name: String(source.name || ''),
        problem: String(source.problem || ''),
        link: String(source.link || ''),
        files: Array.isArray(source.files) ? source.files.slice() : [],
        fileRefs: Array.isArray(source.fileRefs) ? source.fileRefs.slice() : [],
        ticketId: Number(source.ticketId) || 0,
        fromLive: source.fromLive === true
    };
}

function greeting() {
    return 'Поддержка НейроЯги.\n\nСоберу вопрос целиком и передам оператору: как к вам обращаться, в чём проблема, ссылка и файлы. Можно сразу перейти к оператору или открыть разделы бота.';
}

function rows(step) {
    if (step === 'guide') {
        return [
            [{ id: 'topic:course', label: 'Кафедра' }, { id: 'topic:credits', label: 'Как оплатить кредиты' }],
            [{ id: 'topic:models', label: 'Модели' }, { id: 'topic:templates', label: 'Шаблоны' }],
            [{ id: 'topic:cabinet', label: 'Кабинет' }, { id: 'topic:site', label: 'Сайт' }],
            [{ id: 'operator', label: 'Сразу к оператору' }, { id: 'menu', label: 'В поддержку' }]
        ];
    }
    if (step === 'name' || step === 'problem') {
        return [[{ id: 'operator', label: 'Сразу к оператору' }]];
    }
    if (step === 'link') {
        return [[{ id: 'skip-link', label: 'Без ссылки' }, { id: 'operator', label: 'Сразу к оператору' }]];
    }
    if (step === 'files') {
        return [[{ id: 'skip-files', label: 'Без файлов' }, { id: 'operator', label: 'Сразу к оператору' }]];
    }
    if (step === 'live') {
        return [[{ id: 'guide', label: 'Как пользоваться' }, { id: 'end', label: 'Закончить диалог' }]];
    }
    return [
        [{ id: 'survey', label: 'Пройти опрос' }, { id: 'operator', label: 'Сразу к оператору' }],
        [{ id: 'guide', label: 'Как пользоваться' }]
    ];
}

function fileLabel(kind, ref) {
    const name = FILE_LABEL[kind] || 'Файл';
    const url = ref && typeof ref.url === 'string' ? ref.url.trim() : '';
    return url ? `${name}: ${url}` : name;
}

function briefOf(state) {
    const lines = [];
    if (state.name) lines.push(`Как обращаться: ${state.name}`);
    if (state.problem) lines.push(`Проблема: ${state.problem}`);
    if (state.link) lines.push(`Ссылка: ${state.link}`);
    if (state.files.length) lines.push(`Файлы: ${state.files.join('; ')}`);
    return lines.join('\n');
}

function operatorBody(state) {
    const brief = briefOf(state);
    return brief ? `Клиент просит оператора.\n${brief}` : 'Клиент просит оператора.';
}

function topicText(id, site) {
    const home = site || DEFAULT_SITE;
    if (id === 'course') {
        return `Кафедра — уроки сообщества НейроЯги.\nВступить: ${COURSE_URL}\nУроки: ${LESSONS_URL}\nВо ВК кнопка «Клуб» открывает материалы, если вы уже в сообществе.`;
    }
    if (id === 'credits') {
        return `Кредиты оплачиваются кнопкой «Пополнить»: выберите пакет и напишите почту для чека.\nВо ВК то же самое в чате или в «Кабинет» → баланс.\nСайт: ${home}\nПосле оплаты кредиты приходят в тот чат, где платили.`;
    }
    if (id === 'models') {
        return 'Кнопка «Модель» в Telegram или «Модели» во ВК открывает разделы: текст, картинки, видео, музыка. На кнопке написана цена. Фото прикрепляется, если модель это умеет.';
    }
    if (id === 'templates') {
        return 'Шаблоны — кнопка в кабинете. Откройте карточку, при необходимости прикрепите своё фото и нажмите «Создать». Текст задания не показывается.';
    }
    if (id === 'cabinet') {
        return `Кабинет: баланс, история, шаблоны и работы.\nВ Telegram кнопка «Кабинет». Во ВК тоже «Кабинет».\nКанал: ${CHANNEL_URL}`;
    }
    if (id === 'site') {
        return `Сайт: ${home}\nБот во ВК: ${VK_BOT_URL}\nБот в Макс: ${MAX_BOT_URL}\n«Перенос» переносит кредиты между сайтом, Telegram и ВК.`;
    }
    return 'Выберите раздел.';
}

function say(state, text, extra) {
    return Object.assign({ state, text, close: false, handoff: null }, extra || {});
}

function goLive(state, handoff, text) {
    const next = normalize(state);
    next.step = 'live';
    next.fromLive = false;
    return say(next, text, { handoff });
}

function applyChoice(state, choice, site) {
    if (choice === 'survey') {
        const next = normalize(state);
        next.step = 'name';
        return say(next, 'Как к вам обращаться?');
    }
    if (choice === 'operator') {
        return goLive(state, { kind: 'operator', body: operatorBody(state) }, 'Вы у оператора. Напишите сообщение. Диалог открыт, пока вы или оператор его не закончите.');
    }
    if (choice === 'guide') {
        const next = normalize(state);
        next.fromLive = state.step === 'live' || state.fromLive === true;
        next.step = 'guide';
        return say(next, 'Разделы бота.');
    }
    if (choice === 'menu') {
        const next = normalize(state);
        if (state.fromLive || state.step === 'live') {
            next.step = 'live';
            next.fromLive = false;
            return say(next, 'Диалог с поддержкой открыт. Можно писать дальше.');
        }
        next.step = 'menu';
        next.fromLive = false;
        return say(next, greeting());
    }
    if (choice === 'skip-link') {
        const next = normalize(state);
        next.step = 'files';
        return say(next, 'Можно прикрепить скрин, аудио, голосовое или видео. Или нажмите «Без файлов».');
    }
    if (choice === 'skip-files') {
        return goLive(state, { kind: 'brief', body: briefOf(state) }, 'Перевёл оператору. Диалог открыт: пишите сюда, пока вы или оператор его не закончите.');
    }
    if (choice === 'end') {
        const next = menuState();
        next.ticketId = state.ticketId;
        return say(next, 'Диалог закрыт.', { close: true });
    }
    if (choice.indexOf('topic:') === 0) {
        const next = normalize(state);
        next.step = 'guide';
        return say(next, topicText(choice.slice(6), site));
    }
    return say(normalize(state), greeting());
}

function apply(state, input) {
    const current = normalize(state);
    const source = input && typeof input === 'object' ? input : {};
    const choice = String(source.choice || '');
    const text = String(source.text || '').trim().slice(0, 2000);
    const file = String(source.file || '');
    const site = String(source.site || '') || DEFAULT_SITE;
    if (choice) return applyChoice(current, choice, site);
    if (current.step === 'name') {
        if (!text) return say(current, 'Напишите, как к вам обращаться.');
        const next = normalize(current);
        next.name = text.slice(0, 80);
        next.step = 'problem';
        return say(next, 'В чём именно проблема?');
    }
    if (current.step === 'problem') {
        if (!text) return say(current, 'Напишите, в чём именно проблема.');
        const next = normalize(current);
        next.problem = text;
        next.step = 'link';
        return say(next, 'Если нужно, пришлите ссылку. Или нажмите «Без ссылки».');
    }
    if (current.step === 'link') {
        if (!text) return say(current, 'Пришлите ссылку или нажмите «Без ссылки».');
        const next = normalize(current);
        next.link = text.slice(0, 500);
        next.step = 'files';
        return say(next, 'Можно прикрепить скрин, аудио, голосовое или видео. Или нажмите «Без файлов».');
    }
    if (current.step === 'files') {
        if (file) {
            const next = normalize(current);
            next.files.push(fileLabel(file, source.ref));
            if (source.ref) next.fileRefs.push(source.ref);
            return say(next, 'Принял. Можно прислать ещё или нажать «Без файлов».');
        }
        if (!text) return say(current, 'Прикрепите файл или нажмите «Без файлов».');
        const next = normalize(current);
        next.problem = next.problem ? `${next.problem}\n${text}` : text;
        return goLive(next, { kind: 'brief', body: briefOf(next) }, 'Перевёл оператору. Диалог открыт: пишите сюда, пока вы или оператор его не закончите.');
    }
    if (current.step === 'live') {
        if (!text && !file) return say(current, 'Напишите сообщение или нажмите кнопку.');
        const next = normalize(current);
        const parts = [];
        if (text) parts.push(text);
        if (file) {
            const label = fileLabel(file, source.ref);
            parts.push(label);
            next.files.push(label);
            if (source.ref) next.fileRefs.push(source.ref);
        }
        return say(next, 'Передал оператору.', { handoff: { kind: 'line', body: parts.join('\n') } });
    }
    if (current.step === 'guide') return say(current, 'Выберите раздел кнопкой.');
    return say(current, greeting());
}

function get(userId) {
    return sessions.get(String(userId)) || null;
}

function save(userId, state) {
    sessions.set(String(userId), normalize(state));
}

function clear(userId) {
    sessions.delete(String(userId));
}

function markLive(userId, ticketId) {
    save(userId, liveState(ticketId));
}

module.exports = {
    COURSE_URL,
    LESSONS_URL,
    greeting,
    rows,
    menuState,
    liveState,
    apply,
    briefOf,
    get,
    save,
    clear,
    markLive
};
