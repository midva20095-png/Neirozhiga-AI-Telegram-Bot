require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const vk = require('./vk');

function audioSample(name) {
    return fs.readFileSync(path.join(__dirname, 'fixtures', name));
}

function mp3Copy(mark) {
    const buf = Buffer.from(audioSample('tone-noid3.mp3'));
    buf[buf.length - 1] = mark;
    return buf;
}

test('видео и аудио для чата ВК уходят файлом с верным именем', () => {
    const mp4 = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
    const video = vk.mediaFile('video', mp4);
    assert.equal(video.filename, 'neuroyaga.mp4');
    assert.equal(video.type, 'video/mp4');
    assert.equal(video.title, 'Видео.mp4');
    const ogg = vk.mediaFile('audio', audioSample('tone.ogg'));
    assert.equal(ogg.filename, 'neuroyaga.ogg');
    assert.equal(ogg.type, 'audio/ogg');
    assert.equal(vk.mediaFile('audio', audioSample('tone-id3.mp3')).filename, 'neuroyaga.mp3');
    assert.equal(vk.mediaFile('audio', audioSample('tone-noid3.mp3')).type, 'audio/mpeg');
    assert.equal(vk.mediaFile('audio', audioSample('tone.m4a')).filename, 'neuroyaga.m4a');
    assert.equal(vk.mediaFile('audio', Buffer.from('ID3')), null);
    const wav = audioSample('tone.wav');
    assert.equal(vk.mediaFile('audio', wav).filename, 'neuroyaga.wav');
    assert.equal(vk.mediaFile('audio', wav).type, 'audio/wav');
    assert.equal(vk.mediaFile('audio', Buffer.from('не звук')), null);
    assert.equal(vk.mediaFile('image', mp4), null);
});

test('фото для чата ВК содержит ключ доступа', () => {
    assert.equal(vk.photoAttachment({ owner_id: -5, id: 9, access_key: 'abc' }), 'photo-5_9_abc');
    assert.equal(vk.photoAttachment({ owner_id: -5, id: 9 }), 'photo-5_9');
    assert.equal(vk.photoAttachment(null), '');
});

test('PNG для чата ВК остаётся PNG, JPEG не перекодируется', async () => {
    const png = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 10, b: 40 } }
    }).png().toBuffer();
    const file = await vk.fileForVk(png);
    assert.equal(file.type, 'image/png');
    assert.equal(file.filename, 'neuroyaga.png');
    assert.equal(file.buffer[0], 0x89);
    const jpeg = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } }
    }).jpeg().toBuffer();
    const same = await vk.fileForVk(jpeg);
    assert.equal(same.buffer, jpeg);
    assert.equal(same.type, 'image/jpeg');
    const posted = await vk.messagePhoto(file, 2048);
    assert.equal(posted.type, 'image/jpeg');
    assert.equal(posted.buffer[0], 0xff);
    assert.equal(posted.buffer[1], 0xd8);
    assert.equal(posted.width, 8);
    assert.equal(posted.height, 8);
});

test('чужое фото ВК не совпадает с отправленным кадром', async () => {
    const red = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 220, g: 10, b: 10 } } }).jpeg().toBuffer();
    const blue = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 10, b: 220 } } }).jpeg().toBuffer();
    const again = await sharp(red).jpeg({ quality: 70 }).toBuffer();
    assert.equal(await vk.samePicture(red, again), true);
    assert.equal(await vk.samePicture(red, blue), false);
});

test('пустой ответ загрузки ВК не считается фото', () => {
    assert.equal(vk.uploadPhotoField('[]'), '');
    assert.equal(vk.uploadPhotoField(''), '');
    assert.equal(vk.uploadPhotoField({}), '');
    assert.match(vk.uploadPhotoField([{ photo: 'abc' }]), /abc/);
    assert.match(vk.uploadPhotoField('[{"photo":"abc"}]'), /abc/);
});

test('аккаунт ВК не совпадает с числом Telegram', () => {
    assert.equal(vk.accountId(230706467), -230706467);
    assert.equal(vk.accountId(0), null);
    assert.equal(vk.accountId(-5), null);
    assert.equal(vk.accountId('нет'), null);
});

test('отказ ВК объясняется без ключа', () => {
    assert.match(vk.connectHint({ code: 100, message: 'longpoll for this group is not enabled' }), /Long Poll API/);
    assert.match(vk.connectHint({ code: 15, message: 'Access denied' }), /Управление/);
    assert.match(vk.connectHint({ code: 27, message: 'Group authorization failed' }), /ключ сообщества/);
    assert.match(vk.connectHint({ code: 5, message: 'invalid access_token vk1.a.secret' }), /Ключ сообщества/);
});

test('из события ВК берётся только входящий текст человека', () => {
    const update = {
        type: 'message_new',
        object: { message: { from_id: 10, peer_id: 10, text: '  нарисуй кота ', out: 0 } }
    };
    assert.deepEqual(vk.readIncoming(update), { fromId: 10, peerId: 10, text: 'нарисуй кота', payload: null, photos: [], voice: null, messageId: 0 });
    assert.equal(vk.readIncoming({ type: 'message_new', object: { message: { from_id: 10, text: 'я', out: 1 } } }), null);
    assert.equal(vk.readIncoming({ type: 'message_reply' }), null);
    const shared = vk.readIncoming({
        type: 'message_new',
        object: { message: { from_id: 10, peer_id: 10, text: '', out: 0, attachments: [{ type: 'link', link: { url: 'https://vk.com/club777' } }] } }
    });
    assert.equal(shared.text, 'https://vk.com/club777');
    const wall = vk.readIncoming({
        type: 'message_new',
        object: { message: { from_id: 10, peer_id: 10, text: 'пост', out: 0, attachments: [{ type: 'wall', wall: { owner_id: -42, id: 3 } }] } }
    });
    assert.equal(wall.text, 'пост\nhttps://vk.com/club42');
    const face = vk.readIncoming({
        type: 'message_new',
        object: {
            message: {
                from_id: 10,
                peer_id: 10,
                text: 'это он',
                out: 0,
                attachments: [{
                    type: 'photo',
                    photo: {
                        orig_photo: { url: 'https://cdn.example/face.jpg', width: 800, height: 800 },
                        sizes: [{ url: 'https://cdn.example/small.jpg', width: 10, height: 10 }]
                    }
                }]
            }
        }
    });
    assert.deepEqual(face.photos, ['https://cdn.example/face.jpg']);
    const pair = vk.readIncoming({
        type: 'message_new',
        object: {
            message: {
                id: 77,
                from_id: 10,
                peer_id: 10,
                text: 'оба',
                out: 0,
                attachments: [{ type: 'photo', photo: { orig_photo: { url: 'https://cdn.example/b.jpg' } } }],
                reply_message: { attachments: [{ type: 'photo', photo: { orig_photo: { url: 'https://cdn.example/a.jpg' } } }] }
            }
        }
    });
    assert.deepEqual(pair.photos, ['https://cdn.example/a.jpg', 'https://cdn.example/b.jpg']);
    assert.equal(pair.messageId, 77);
    const files = vk.readIncoming({
        type: 'message_new',
        object: {
            message: {
                id: 80,
                from_id: 10,
                peer_id: 10,
                text: 'две картинки',
                out: 0,
                attachments: [
                    { type: 'photo', photo: { orig_photo: { url: 'https://cdn.example/one.jpg' } } },
                    { type: 'doc', doc: { ext: 'png', title: 'two.png', url: 'https://cdn.example/two.png' } },
                    { type: 'doc', doc: { ext: 'pdf', title: 'note.pdf', url: 'https://cdn.example/note.pdf' } }
                ]
            }
        }
    });
    assert.deepEqual(files.photos, ['https://cdn.example/one.jpg', 'https://cdn.example/two.png']);
    const spoken = vk.readIncoming({
        type: 'message_new',
        object: {
            message: {
                from_id: 10,
                peer_id: 10,
                text: '',
                out: 0,
                attachments: [{ type: 'audio_message', audio_message: { duration: 4, link_ogg: 'https://cdn.example/voice.ogg', link_mp3: 'https://cdn.example/voice.mp3' } }]
            }
        }
    });
    assert.deepEqual(spoken.voice, { url: 'https://cdn.example/voice.mp3', seconds: 4, mime: 'audio/mpeg' });
    assert.deepEqual(vk.keepPhotos(['a'], ['b'], 1000), ['a', 'b']);
    assert.deepEqual(vk.keepPhotos(['a'], ['b'], 3 * 60 * 1000), ['b']);
    assert.deepEqual(vk.keepPhotos(['a'], [], 1000), ['a']);
    assert.deepEqual(vk.keepPhotos(['a'], [], 20 * 60 * 1000), []);
    const burst = vk.joinPhotoBurst({ photos: ['a'], prompt: '' }, { photos: ['b', 'a'], prompt: 'собери коллаж' });
    assert.deepEqual(burst.photos, ['a', 'b']);
    assert.equal(burst.prompt, 'собери коллаж');
    assert.equal(vk.joinPhotoBurst(burst, { photos: ['c', 'd', 'e', 'f', 'g'] }).photos.length, 6);
    assert.equal(vk.isGreeting('Начать'), true);
    assert.equal(vk.isGreeting('нарисуй кота'), false);
});

test('бананаПапа не показывает рейтинг, два других сообщества показывают', async () => {
    const banana = JSON.parse(vk.mainMenu(10, '233239057')).buttons.flat().map(button => button.action.label);
    assert.equal(banana.includes('Рейтинг'), false);
    assert.equal(banana.includes('Баланс'), true);
    assert.equal(banana.includes('Модели'), true);
    const lines = JSON.parse(vk.mainMenu(10, '230706467')).buttons.flat().map(button => button.action.label);
    assert.equal(lines.includes('Рейтинг'), true);
    assert.equal(vk.isBananaCommunity('233239057'), true);
    assert.equal(await vk.publishPrize('233239057', { start: new Date('2026-01-01T00:00:00Z') }, [{ name: 'А' }]), false);
    assert.equal(vk.isBananaCommunity('230706467'), false);
    assert.equal(vk.isBananaCommunity('214554778'), false);
});

test('полный пересчёт стены идёт раз в 12 часов', () => {
    assert.equal(vk.WALL_RECOUNT_MS, 12 * 60 * 60 * 1000);
});

test('меню ВК открывает кабинет и не считает кнопки запросом', () => {
    const menu = JSON.parse(vk.mainMenu());
    const labels = menu.buttons.flat().map(button => button.action.label);
    assert.deepEqual(labels, ['Кабинет', 'Баланс', 'Модели', 'Пополнить', 'Перенос', 'Справка', 'Рейтинг', 'Поддержка']);
    const colorOf = (label) => menu.buttons.flat().find(button => button.action.label === label).color;
    assert.equal(colorOf('Баланс'), 'primary');
    assert.equal(colorOf('Модели'), 'primary');
    assert.equal(colorOf('Пополнить'), 'positive');
    assert.equal(colorOf('Перенос'), 'primary');
    assert.equal(colorOf('Поддержка'), 'secondary');
    const supportButton = menu.buttons.flat().find(button => button.action.label === 'Поддержка');
    assert.equal(JSON.parse(supportButton.action.payload).a, 'admin');
    for (const row of menu.buttons) {
        const links = row.filter(button => button.action.type === 'open_link');
        if (!links.length) continue;
        assert.equal(row.length, 1);
        assert.equal(links[0].color, undefined);
        assert.match(links[0].action.link, /^https:\/\//);
    }
    assert.equal(menu.buttons[0].length, 1);
    assert.equal(menu.buttons[0][0].action.type, 'open_link');
    assert.equal(menu.buttons[0][0].action.link, 'https://babayagaland.ru');
    process.env.WEBAPP_URL = 'https://bot.example';
    const personal = JSON.parse(vk.mainMenu(10));
    const cabinet = personal.buttons.flat().find(button => button.action.label === 'Кабинет');
    assert.match(cabinet.action.link, /^https:\/\/bot\.example\/vk\.html\?tk=-10\./);
    assert.doesNotMatch(cabinet.action.link, /vk\.com\/app|vk\.ru\/app/);
    assert.doesNotMatch(vk.cabinetLink(-10, 'pack_100'), /yookassa|yoomoney/);
    const pay = JSON.parse(vk.payKeyboard());
    assert.equal(pay.buttons.at(-1)[0].action.label, '← Меню');
    assert.equal(JSON.parse(pay.buttons.at(-1)[0].action.payload).a, 'pay_back');
    if (pay.buttons.length > 1) assert.equal(pay.buttons[0][0].color, 'positive');
    const locked = JSON.parse(vk.payLockKeyboard());
    assert.deepEqual(locked.buttons.map(row => row.map(button => button.action.label)), [['Назад']]);
    assert.equal(JSON.parse(locked.buttons[0][0].action.payload).a, 'pay_back');
    const menuBack = JSON.parse(vk.menuBackKeyboard());
    assert.deepEqual(menuBack.buttons.map(row => row.map(button => button.action.label)), [['← Меню']]);
    assert.equal(JSON.parse(menuBack.buttons[0][0].action.payload).a, 'pay_back');
    assert.equal(vk.spareKeyboard(vk.menuBackKeyboard()), vk.payLockKeyboard());
    process.env.WEBAPP_URL = 'https://bot.example';
    const support = JSON.parse(vk.supportLockKeyboard(-10, '214554778'));
    assert.ok(support.buttons.length <= 10);
    assert.equal(support.buttons[0].length, 1);
    assert.equal(support.buttons[0][0].action.type, 'open_link');
    assert.equal(support.buttons[0][0].action.label, 'Открыть чат поддержки');
    assert.match(support.buttons[0][0].action.link, /^https:\/\/bot\.example\/vk\.html\?tk=-10\./);
    assert.match(support.buttons[0][0].action.link, /goal=help/);
    assert.equal(JSON.parse(support.buttons[1][0].action.payload).a, 'pay_back');
    assert.equal(support.buttons[1][0].action.label, '← Меню');
    assert.equal(vk.spareKeyboard(vk.supportLockKeyboard(-10)), vk.payLockKeyboard());
    assert.equal(JSON.parse(vk.spareKeyboard(vk.payLockKeyboard())).buttons.length, 0);
    const menuLabels = JSON.parse(vk.mainMenu(10)).buttons.flat().map(button => button.action.label);
    assert.equal(menuLabels.includes('Открыть чат поддержки'), false);
    assert.equal(menuLabels.includes('Поддержка'), true);
    const link = JSON.parse(vk.payLinkKeyboard('https://yookassa.ru/checkout/test'));
    assert.deepEqual(link.buttons.map(row => row.map(button => button.action.label)), [['Оплатить'], ['Назад']]);
    assert.equal(link.buttons[0][0].action.type, 'open_link');
    assert.equal(link.buttons[0][0].action.link, 'https://yookassa.ru/checkout/test');
    assert.equal(vk.emailOk('user@example.com'), true);
    assert.equal(vk.emailOk('не почта'), false);
    assert.equal(vk.menuAction('Назад', { a: 'pay_back' }), 'pay_back');
    const help = require('./catalog').clientHelp('vk');
    assert.match(help, /Как пополнить/);
    assert.match(help, /Аудит сообщества/);
    assert.match(help, /https:\/\/vk\.com\/app54901511_-214554778#help/);
    assert.doesNotMatch(help, /vk\.me\/neuroyaga/);
    assert.doesNotMatch(help, /окно ВК|базе бота|админк|братух|kie/i);
    const auth = require('./auth');
    assert.equal(auth.verifyUserToken(auth.signUserId(-10)), '-10');
    assert.equal(auth.verifyUserToken(auth.signUserId(5)), '5');
    assert.equal(auth.verifyUserToken('1.' + 'a'.repeat(32)), null);
    const sections = JSON.parse(vk.sectionKeyboard());
    assert.equal(sections.inline, false);
    assert.ok(sections.buttons.length <= 10);
    assert.equal(sections.buttons.at(-1)[0].action.label, '← Меню');
    assert.equal(JSON.parse(sections.buttons.at(-1)[0].action.payload).a, 'pay_back');
    assert.equal(vk.menuAction('Справка/Рейтинг'), 'more');
    assert.equal(vk.menuAction('Назад'), 'pay_back');
    assert.equal(vk.menuAction('← Меню'), 'pay_back');
    assert.equal(vk.menuAction('Отмена'), 'opt_cancel');
    assert.equal(vk.menuAction('К разделам'), 'models');
    assert.equal(vk.menuAction('← Разделы'), 'models');
    assert.equal(vk.menuAction('Картинки', { g: 'image' }), 'group');
    assert.equal(vk.menuAction('Чат', { m: 'flash' }), 'model');
    assert.equal(vk.menuAction('Пополнить'), 'pay');
    assert.equal(vk.menuAction('Перенос'), 'move');
    assert.equal(vk.menuAction('Рейтинг'), 'rate');
    assert.equal(vk.menuAction('поддержка'), 'admin');
    assert.equal(vk.menuAction('Поддержка'), vk.menuAction('', { a: 'admin' }));
    assert.equal(vk.menuAction('Бот ИИ', { a: 'models' }), 'models');
    assert.equal(vk.menuAction('', { q: 'cheap' }), 'quality');
    assert.equal(vk.menuAction('', { d: 8 }), 'duration');
    assert.equal(vk.menuAction('', { s: '9:16' }), 'size');
    const catalog = require('./catalog');
    const banana = catalog.getModel('nano-banana');
    const priceStep = vk.nextChoice(banana, { quality: '', duration: 0, aspect: '' });
    assert.match(priceStep.text, /Режим/);
    assert.match(priceStep.rows.map(row => row[0].label).join(' '), /Эконом/);
    assert.match(priceStep.rows.map(row => row[0].label).join(' '), /кр/);
    const sizeStep = vk.nextChoice(banana, { quality: 'cheap', duration: 0, aspect: '' });
    assert.match(sizeStep.text, /Размер/);
    assert.ok(sizeStep.rows.flat().some(item => item.payload.s === '9:16'));
    assert.equal(vk.menuAction('', { command: 'start' }), 'hello');
    assert.equal(vk.menuAction('нарисуй кота'), '');
    assert.equal(vk.menuAction('Привет'), '');
    assert.equal(vk.isGreeting('Привет'), false);
    const event = vk.readEvent({
        type: 'message_event',
        object: { user_id: 10, peer_id: 10, event_id: 'e1', payload: '{"m":"flash"}' }
    });
    assert.equal(event.payload.m, 'flash');
});

test('кабинет ВК открывается с сервиса бота', () => {
    process.env.WEBAPP_URL = 'https://bot.example';
    const personal = JSON.parse(vk.mainMenu(10, '230706467'));
    const action = personal.buttons.flat().find(button => button.action.label === 'Кабинет').action;
    assert.equal(action.type, 'open_link');
    assert.match(action.link, /^https:\/\/bot\.example\/vk\.html\?tk=-10\./);
    assert.match(action.link, /vk_group_id=230706467/);
    assert.doesNotMatch(action.link, /vk\.com\/app|vk\.ru\/app/);
});

test('второе сообщество считается отдельно и не подменяет первое', () => {
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2,
        VK_GROUP_ID_3: process.env.VK_GROUP_ID_3,
        VK_GROUP_TOKEN_3: process.env.VK_GROUP_TOKEN_3,
        WEBAPP_URL: process.env.WEBAPP_URL
    };
    process.env.VK_GROUP_ID = '230706467';
    process.env.VK_GROUP_TOKEN = 'token-one';
    delete process.env.VK_GROUP_ID_3;
    delete process.env.VK_GROUP_TOKEN_3;
    process.env.VK_GROUP_ID_2 = '555';
    process.env.VK_GROUP_TOKEN_2 = 'token-two';
    assert.deepEqual(vk.communityList().map(item => item.id), ['230706467', '555']);
    assert.equal(vk.communityId('555'), '555');
    assert.equal(vk.communityId('999'), '999');
    assert.equal(vk.communityId(''), '230706467');
    process.env.WEBAPP_URL = 'https://bot.example';
    assert.match(vk.cabinetLink(-10, '', '555'), /https:\/\/bot\.example\/vk\.html\?tk=-10\./);
    assert.match(vk.cabinetLink(-10, '', '555'), /vk_group_id=555/);
    assert.equal(vk.cabinetLink(-10, '', '555').includes('go=hist'), false);
    const works = vk.worksOpenUrl(-10, '555');
    assert.equal(works.startsWith('https://bot.example/vk.html?tk=-10.'), true);
    assert.equal(works.includes('vk_group_id=555'), true);
    assert.equal(works.endsWith('&goal=hist'), true);
    assert.equal(works.includes('go=hist'), false);
    assert.equal(works.length <= 400, true);
    assert.equal(works.includes('workId'), false);
    const other = vk.worksOpenUrl(-10, '230706467');
    assert.equal(other.includes('vk_group_id=230706467'), true);
    assert.equal(other.endsWith('&goal=hist'), true);
    assert.equal(other.includes('vk_group_id=555'), false);
    const board = JSON.parse(vk.worksOpenKeyboard(-10, 10, '555'));
    assert.equal(board.buttons[0][0].action.label, 'Мои работы');
    assert.equal(board.buttons[0][0].action.link.endsWith('&goal=hist'), true);
    assert.equal(board.buttons[0][0].action.link.includes('vk_group_id=555'), true);
    assert.equal(board.buttons.some(row => row.some(button => button.action.label === 'Кабинет' && button.action.link.includes('/vk.html') && !button.action.link.includes('go=') && !button.action.link.includes('goal='))), true);
    assert.equal(vk.worksOpenKeyboard(null), '');
    assert.equal(vk.confirmedSaves({ saved: [null, 4] }), true);
    assert.equal(vk.confirmedSaves({ saved: [null], workId: 9 }), false);
    process.env.VK_GROUP_ID_2 = '';
    process.env.VK_GROUP_TOKEN_2 = '';
    assert.deepEqual(vk.communityList().map(item => item.id), ['230706467']);
    process.env.VK_GROUP_ID_2 = '230706467';
    process.env.VK_GROUP_TOKEN_2 = 'token-two';
    assert.deepEqual(vk.communityList().map(item => item.id), ['230706467']);
    assert.deepEqual(vk.communityList().map(item => item.id), ['230706467']);
    assert.deepEqual(vk.adminHomes().map(item => item.title), ['Точки и Линии', 'НейроЯга', 'бананаПапа']);
    assert.equal(vk.adminHomes()[2].id, '233239057');
    assert.equal(vk.adminHomes()[2].club, false);
    const club = JSON.parse(vk.mainMenu(10, '214554778'));
    assert.equal(club.buttons.flat().some(button => button.action.label === 'Клуб'), false);
    process.env.VK_GROUP_ID_2 = '214554778';
    process.env.VK_GROUP_TOKEN_2 = 'token-two';
    assert.equal(JSON.parse(vk.mainMenu(10, '214554778')).buttons.flat().some(button => button.action.label === 'Клуб'), true);
    assert.equal(JSON.parse(vk.mainMenu(10, '230706467')).buttons.flat().some(button => button.action.label === 'Клуб'), false);
    process.env.VK_GROUP_ID_3 = '777';
    process.env.VK_GROUP_TOKEN_3 = 'token-three';
    assert.deepEqual(vk.communityList().map(item => item.id), ['230706467', '214554778', '777']);
    const bananaHomes = vk.adminHomes();
    assert.deepEqual(bananaHomes.map(item => item.title), ['Точки и Линии', 'НейроЯга', 'бананаПапа']);
    assert.equal(bananaHomes[2].id, '777');
    assert.equal(bananaHomes[2].club, false);
    assert.equal(bananaHomes[2].audit, false);
    assert.equal(vk.communityTitle('777'), 'бананаПапа');
    assert.equal(vk.communityTitle('233239057'), 'бананаПапа');
    assert.equal(JSON.parse(vk.mainMenu(10, '777')).buttons.flat().some(button => button.action.label === 'Клуб'), false);
    delete process.env.VK_GROUP_TOKEN_3;
    assert.deepEqual(vk.communityList().map(item => item.id), ['230706467', '214554778']);
    delete process.env.VK_GROUP_ID_3;
    assert.deepEqual(vk.adminHomes().map(item => item.title), ['Точки и Линии', 'НейроЯга', 'бананаПапа']);
    assert.equal(vk.adminHomes()[2].id, '233239057');
    assert.equal(vk.adminHomes()[2].club, false);
    assert.equal(vk.adminHomes()[2].audit, false);
    for (const key of Object.keys(saved)) {
        if (saved[key] == null) delete process.env[key];
        else process.env[key] = saved[key];
    }
});

test('уведомление об оплате остаётся в сообществе, где платили', () => {
    const list = [{ id: '230706467' }, { id: '214554778' }];
    assert.deepEqual(vk.communitiesForNotice(list, '230706467').map(item => item.id), ['230706467']);
    assert.deepEqual(vk.communitiesForNotice(list, '214554778').map(item => item.id), ['214554778']);
    assert.equal(vk.communitiesForNotice(list, '214554778').some(item => item.id === '230706467'), false);
    assert.deepEqual(vk.communitiesForNotice(list, '999'), []);
    assert.deepEqual(vk.communitiesForNotice(list, '').map(item => item.id), ['230706467', '214554778']);
});

test('комментарий сообщества сначала уходит от имени ключа, а не чужим номером', () => {
    const reply = vk.communityCommentAttempts('214554778', { postId: 9, replyTo: 4, message: 'урок', guid: 'reply-214554778-4' });
    assert.equal(reply[0].from_group, '1');
    assert.equal(reply[0].owner_id, '-214554778');
    assert.equal(reply[0].reply_to_comment, '4');
    assert.equal(reply[1].from_group, '1');
    assert.equal(reply[1].reply_to_comment, undefined);
    assert.equal(reply[2].from_group, '214554778');
    const note = vk.communityCommentAttempts('214554778', { postId: 12, message: 'навигация', guid: 'lesson-214554778-12' });
    assert.equal(note[0].from_group, '1');
    assert.equal(note[0].reply_to_comment, undefined);
    assert.doesNotMatch(JSON.stringify(reply), /access_token|vk1\.a\./);
});

test('текущая модель помечена, подсказки закрытых режимов на месте', () => {
    assert.equal(vk.place('Модели', '💬 Текст'), 'Меню › Модели › 💬 Текст');
    assert.equal(vk.here('Меню › Поддержка'), 'Вы в разделе: Меню › Поддержка.');
    assert.equal(vk.closedHint('support'), 'Вы в разделе: Меню › Поддержка.\nСейчас открыто окно поддержки. Нажмите «← Меню», чтобы вернуться.');
    assert.equal(vk.closedHint('audit'), 'Вы в разделе: Меню › Аудит.\nСейчас открыт аудит. Нажмите «← Меню», чтобы вернуться.');
    assert.equal(vk.closedHint('club'), 'Вы в разделе: Меню › Клуб.\nСейчас открыт клуб. Нажмите «← Меню», чтобы вернуться.');
    const catalog = require('./catalog');
    let group = '';
    let picked = null;
    for (const name of Object.keys(catalog.GROUPS)) {
        const list = catalog.modelsByGroup(name, 'vk').slice(0, 9);
        if (!list.length) continue;
        group = name;
        picked = list[0];
        break;
    }
    assert.ok(picked);
    const marked = JSON.parse(vk.modelKeyboard(group, picked.key));
    assert.ok(marked.buttons.length <= 10);
    const modelRows = marked.buttons.filter(row => row.some(button => JSON.parse(button.action.payload).m));
    assert.ok(modelRows.length <= 9);
    const hit = marked.buttons.flat().find(button => JSON.parse(button.action.payload).m === picked.key);
    assert.equal(hit.action.label.startsWith('● '), true);
    assert.equal(hit.color, 'primary');
    assert.ok(hit.action.label.length <= 40);
    marked.buttons.flat().forEach(button => {
        const payload = JSON.parse(button.action.payload || '{}');
        if (payload.m && payload.m !== picked.key) {
            assert.equal(String(button.action.label).startsWith('● '), false);
            assert.equal(button.color, 'secondary');
        }
    });
    assert.equal(marked.buttons.at(-1)[0].action.label, '← Разделы');
    assert.equal(JSON.parse(marked.buttons.at(-1)[0].action.payload).a, 'models');
    const plain = JSON.parse(vk.modelKeyboard(group, ''));
    assert.equal(plain.buttons.flat().some(button => String(button.action.label).startsWith('● ')), false);
    assert.equal(plain.buttons.flat().some(button => button.color === 'primary'), false);
    const banana = catalog.getModel('nano-banana');
    const first = vk.choiceKeyboard(banana, { quality: '', duration: 0, aspect: '' });
    assert.equal(JSON.parse(first.keyboard).buttons.at(-1)[0].action.label, '← Меню');
    assert.ok(JSON.parse(first.keyboard).buttons.length <= 10);
    const quality = banana.qualities[0].id;
    const later = vk.choiceKeyboard(banana, { quality, duration: 0, aspect: '' });
    assert.equal(JSON.parse(later.keyboard).buttons.at(-1)[0].action.label, 'Назад');
    assert.equal(JSON.parse(later.keyboard).buttons.at(-1)[0].action.payload.includes('pay_back'), true);
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, 'vk.js'), 'utf8');
    const status = src.slice(src.indexOf('async function sendStatus'), src.indexOf('async function sendHelp'));
    assert.match(status, /Баланс: \$\{balance\} кр\./);
    assert.match(status, /Модель:/);
});

test('справка ВК на всех частях держит главное меню', async () => {
    const fs = require('fs');
    const path = require('path');
    const axios = require('axios');
    const src = fs.readFileSync(path.join(__dirname, 'vk.js'), 'utf8');
    assert.match(src, /await sendParts\(token, peerId, report, board\);/);
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2
    };
    const originalPost = axios.post;
    const sent = [];
    process.env.VK_GROUP_ID = '230706467';
    process.env.VK_GROUP_TOKEN = 'token-one';
    process.env.VK_GROUP_ID_2 = '214554778';
    process.env.VK_GROUP_TOKEN_2 = 'token-two';
    axios.post = async (url, body) => {
        const params = new URLSearchParams(String(body || ''));
        sent.push(params.get('keyboard'));
        return { data: { response: 1 } };
    };
    try {
        const board = vk.mainMenu(10, '214554778');
        const labels = JSON.parse(board).buttons.flat().map(button => button.action.label);
        assert.equal(labels.includes('Аудит'), true);
        assert.equal(labels.includes('Клуб'), true);
        await vk.sendHelp('token', 10, '214554778');
        assert.ok(sent.length >= 2);
        sent.forEach(keyboard => {
            assert.equal(keyboard, board);
            const names = JSON.parse(keyboard).buttons.flat().map(button => button.action.label);
            assert.equal(names.includes('Аудит'), true);
            assert.equal(names.includes('Клуб'), true);
        });
        sent.length = 0;
        const final = vk.payLockKeyboard();
        await vk.sendParts('token', 10, `${'а'.repeat(3500)}\nещё`, final);
        assert.ok(sent.length >= 2);
        sent.slice(0, -1).forEach(keyboard => assert.equal(keyboard, vk.menuBackKeyboard()));
        assert.equal(sent.at(-1), final);
        assert.equal(sent.slice(0, -1).some(keyboard => keyboard === vk.mainMenu(10, '214554778')), false);
    } finally {
        axios.post = originalPost;
        for (const key of Object.keys(saved)) {
            if (saved[key] == null) delete process.env[key];
            else process.env[key] = saved[key];
        }
    }
});

test('отправка файла ВК сохраняет результат и ту же ошибку', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const file = { buffer: Buffer.from('video'), filename: 'neuroyaga.mp4', type: 'video/mp4', title: 'Видео.mp4' };
    try {
        const calls = [];
        axios.post = async (url) => {
            calls.push(String(url));
            if (String(url).includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (String(url).includes('upload.example')) return { data: { file: 'abc' } };
            if (String(url).includes('docs.save')) return { data: { response: { doc: { id: 7, owner_id: -5 } } } };
            if (String(url).includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + url);
        };
        const result = await vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4');
        assert.equal(result, undefined);
        assert.equal(calls.some(url => url.includes('docs.save')), true);
        assert.equal(calls.some(url => url.includes('messages.send')), true);
        assert.equal(logs.length, 0);

        const boom = new Error('upload broke');
        boom.code = 901;
        axios.post = async (url) => {
            if (String(url).includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            throw boom;
        };
        await assert.rejects(() => vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4'), (error) => error === boom);
        assert.match(logs.at(-1), /\[901\] upload broke/);

        axios.post = async () => ({ data: { error: { error_code: 15, error_msg: 'User authorization failed' } } });
        await assert.rejects(() => vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4'), (error) => {
            assert.equal(error.message, 'User authorization failed');
            assert.equal(error.code, 15);
            return true;
        });
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('отказ video.save пишется один раз, остальные ошибки каждый раз', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2
    };
    process.env.VK_GROUP_ID = '214554778';
    process.env.VK_GROUP_TOKEN = 'token-club';
    delete process.env.VK_GROUP_ID_2;
    delete process.env.VK_GROUP_TOKEN_2;
    try {
        axios.post = async (url) => {
            if (String(url).includes('video.save')) return { data: { error: { error_code: 15, error_msg: 'User authorization failed' } } };
            if (String(url).includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (String(url).includes('upload.example')) return { data: { file: 'abc' } };
            if (String(url).includes('docs.save')) return { data: { response: { doc: { id: 3, owner_id: -214554778 } } } };
            if (String(url).includes('messages.send')) return { data: { response: 1 } };
            return { data: { response: {} } };
        };
        const buffer = Buffer.from('mp4');
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '214554778'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '214554778'), true);
        const videoNotes = logs.filter(line => line.includes('не вставил видео'));
        assert.equal(videoNotes.length, 1);
        assert.match(videoNotes[0], /\[15\] User authorization failed/);

        let audioPosts = 0;
        axios.post = async () => {
            audioPosts += 1;
            return { data: { error: { error_code: 901, error_msg: 'file failed' } } };
        };
        const beforeAudio = logs.filter(line => line.includes('файл в чат не ушёл')).length;
        assert.equal(await vk.sendToUser(-230706467, mp3Copy(21), 'audio/mpeg', 'звук', '214554778'), false);
        assert.equal(await vk.sendToUser(-230706467, mp3Copy(24), 'audio/mpeg', 'звук', '214554778'), false);
        assert.equal(audioPosts, 0);
        assert.equal(logs.filter(line => line.includes('файл в чат не ушёл')).length, beforeAudio);
        axios.post = async () => ({ data: { error: { error_code: 901, error_msg: 'file failed' } } });
        const before = logs.filter(line => line.includes('файл в чат не ушёл')).length;
        assert.equal(await vk.sendToUser(-230706467, Buffer.from('pdf-a'), 'application/pdf', 'файл', '214554778'), false);
        assert.equal(await vk.sendToUser(-230706467, Buffer.from('pdf-b'), 'application/pdf', 'файл', '214554778'), false);
        const chatNotes = logs.filter(line => line.includes('файл в чат не ушёл'));
        assert.equal(chatNotes.length - before, 2);
        assert.match(chatNotes.at(-1), /214554778.*файл в чат не ушёл:.*\[901\] file failed/);
        assert.equal(logs.filter(line => line.includes('не вставил видео')).length, 1);
    } finally {
        axios.post = originalPost;
        console.error = originalError;
        for (const key of Object.keys(saved)) {
            if (saved[key] == null) delete process.env[key];
            else process.env[key] = saved[key];
        }
    }
});

function httpFail(status) {
    const error = new Error('Request failed with status code ' + status);
    error.code = 'ERR_BAD_RESPONSE';
    error.response = { status };
    return error;
}

function formBuffer(body) {
    const streams = body && body._streams;
    if (!Array.isArray(streams)) return null;
    return streams.find(part => Buffer.isBuffer(part)) || null;
}

test('повтор загрузки файла только после HTTP 502, 503 или 504', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const file = { buffer: Buffer.from('same-video-bytes'), filename: 'neuroyaga.mp4', type: 'video/mp4', title: 'Видео.mp4' };
    try {
        const statuses = [502, 504];
        const bodies = [];
        const calls = [];
        axios.post = async (url, body) => {
            const href = String(url);
            calls.push(href);
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) {
                bodies.push(body);
                const status = statuses.shift();
                if (status) throw httpFail(status);
                return { data: { file: 'abc' } };
            }
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 7, owner_id: -5 } } } };
            if (href.includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + href);
        };
        const result = await vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4');
        assert.equal(result, undefined);
        assert.equal(logs.filter(line => line.includes('файл в чат не ушёл')).length, 0);
        assert.equal(bodies.length, 3);
        bodies.forEach(body => assert.equal(formBuffer(body), file.buffer));
        assert.equal(calls.filter(url => url.includes('docs.getMessagesUploadServer')).length, 3);
        assert.equal(calls.filter(url => url.includes('docs.save')).length, 1);
        assert.equal(calls.filter(url => url.includes('messages.send')).length, 1);

        const again = [503];
        const second = [];
        axios.post = async (url, body) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) {
                second.push(body);
                const status = again.shift();
                if (status) throw httpFail(status);
                return { data: { file: 'abc' } };
            }
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 8, owner_id: -5 } } } };
            if (href.includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + href);
        };
        assert.equal(await vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4'), undefined);
        assert.equal(second.length, 2);
        second.forEach(body => assert.equal(formBuffer(body), file.buffer));
        assert.equal(logs.filter(line => line.includes('файл в чат не ушёл')).length, 0);
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('код ВК 5, 901, HTTP 400 и 403 не повторяют загрузку', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const file = { buffer: Buffer.from('video'), filename: 'neuroyaga.mp4', type: 'video/mp4', title: 'Видео.mp4' };
    try {
        let calls = 0;
        axios.post = async () => {
            calls += 1;
            return { data: { error: { error_code: 5, error_msg: 'User authorization failed' } } };
        };
        await assert.rejects(() => vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4'));
        assert.equal(calls, 1);

        calls = 0;
        axios.post = async () => {
            calls += 1;
            return { data: { error: { error_code: 901, error_msg: 'file failed' } } };
        };
        await assert.rejects(() => vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4'));
        assert.equal(calls, 1);

        const denied = httpFail(400);
        const deniedMessage = denied.message;
        let uploads = 0;
        axios.post = async (url) => {
            if (String(url).includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            uploads += 1;
            throw denied;
        };
        await assert.rejects(() => vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4'), (error) => error === denied);
        assert.equal(uploads, 1);
        assert.equal(denied.message, deniedMessage);
        assert.equal(denied.response.status, 400);
        assert.equal(denied.message.includes('logged'), false);
        assert.match(logs.at(-1), /шаг postFile, HTTP 400/);
        assert.equal(logs.at(-1).includes('ERR_BAD_RESPONSE'), false);

        const forbidden = httpFail(403);
        uploads = 0;
        axios.post = async (url) => {
            if (String(url).includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            uploads += 1;
            throw forbidden;
        };
        await assert.rejects(() => vk.sendDoc('token', 11, file, 'Файл', 'Видео.mp4'), (error) => error === forbidden);
        assert.equal(uploads, 1);
        assert.equal(forbidden.response.status, 403);

        let saveCalls = 0;
        let sendCalls = 0;
        uploads = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) {
                uploads += 1;
                return { data: { file: 'abc' } };
            }
            if (href.includes('docs.save')) {
                saveCalls += 1;
                return { data: { error: { error_code: 901, error_msg: 'file failed' } } };
            }
            if (href.includes('messages.send')) {
                sendCalls += 1;
                return { data: { response: 1 } };
            }
            throw new Error('unexpected ' + href);
        };
        await assert.rejects(() => vk.sendDoc('token', 12, file, 'Файл', 'Видео.mp4'));
        assert.equal(uploads, 1);
        assert.equal(saveCalls, 1);
        assert.equal(sendCalls, 0);
        assert.match(logs.at(-1), /шаг docs\.save/);

        const beforeSend = logs.length;
        saveCalls = 0;
        sendCalls = 0;
        uploads = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) {
                uploads += 1;
                return { data: { file: 'abc' } };
            }
            if (href.includes('docs.save')) {
                saveCalls += 1;
                return { data: { response: { doc: { id: 9, owner_id: -5 } } } };
            }
            if (href.includes('messages.send')) {
                sendCalls += 1;
                return { data: { error: { error_code: 15, error_msg: 'User authorization failed' } } };
            }
            throw new Error('unexpected ' + href);
        };
        await assert.rejects(() => vk.sendDoc('token', 13, file, 'Файл', 'Видео.mp4'));
        assert.equal(uploads, 1);
        assert.equal(saveCalls, 1);
        assert.equal(logs.length - beforeSend, 1);
        assert.match(logs.at(-1), /шаг messages\.send/);
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('три ответа 503 оставляют одну строку и ту же ошибку', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const file = { buffer: Buffer.from('video'), filename: 'neuroyaga.mp4', type: 'video/mp4', title: 'Видео.mp4' };
    const boom = httpFail(503);
    const message = boom.message;
    try {
        let uploads = 0;
        let servers = 0;
        axios.post = async (url) => {
            if (String(url).includes('docs.getMessagesUploadServer')) {
                servers += 1;
                return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            }
            uploads += 1;
            throw boom;
        };
        await assert.rejects(() => vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4'), (error) => error === boom);
        assert.equal(uploads, 3);
        assert.equal(servers, 3);
        assert.equal(logs.filter(line => line.includes('файл в чат не ушёл')).length, 1);
        assert.match(logs.filter(line => line.includes('файл в чат не ушёл'))[0], /шаг postFile, HTTP 503/);
        assert.equal(logs[0].includes('ERR_BAD_RESPONSE'), false);
        assert.equal(boom.message, message);
        assert.equal(boom.response.status, 503);
        assert.equal(boom.message.includes('logged'), false);
        assert.equal(boom.logged, true);
        assert.equal(boom.uploadsExhausted, undefined);
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('повтор при 504 берёт новый адрес загрузки, три неудачи оставляют ту же ошибку', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const lines = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args) => { lines.push(args.join(' ')); };
    console.error = (...args) => { lines.push(args.join(' ')); };
    const file = { buffer: Buffer.alloc(2 * 1024 * 1024), filename: 'neuroyaga.mp4', type: 'video/mp4', title: 'Видео.mp4' };
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2
    };
    process.env.VK_GROUP_ID = '214554778';
    process.env.VK_GROUP_TOKEN = 'token-fresh-url';
    delete process.env.VK_GROUP_ID_2;
    delete process.env.VK_GROUP_TOKEN_2;
    try {
        const urls = [];
        let uploads = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) {
                const fresh = 'https://upload.example/doc-' + urls.length + '?act=secret';
                urls.push(fresh);
                return { data: { response: { upload_url: fresh } } };
            }
            if (href.includes('upload.example')) {
                uploads += 1;
                if (uploads < 3) throw httpFail(504);
                return { data: { file: 'abc' } };
            }
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 4, owner_id: -214554778 } } } };
            if (href.includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + href);
        };
        assert.equal(await vk.sendToUser(-230706467, file.buffer, 'video/mp4', 'ролик', '214554778'), true);
        assert.equal(uploads, 3);
        assert.deepEqual(urls, [
            'https://upload.example/doc-0?act=secret',
            'https://upload.example/doc-1?act=secret',
            'https://upload.example/doc-2?act=secret'
        ]);
        const tries = lines.filter(line => line.includes('загрузка файла'));
        assert.equal(tries.length, 3);
        assert.match(tries[0], /ВК 214554778 peer 230706467: загрузка файла 2 МБ, попытка 1\/3: HTTP 504, \d+ с/);
        assert.match(tries[2], /попытка 3\/3: HTTP 200, \d+ с/);
        tries.forEach(line => {
            assert.equal(line.includes('token-fresh-url'), false);
            assert.equal(line.includes('act=secret'), false);
            assert.equal(line.includes('upload.example'), false);
        });

        urls.length = 0;
        uploads = 0;
        const boom = httpFail(504);
        const message = boom.message;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) {
                urls.push('https://upload.example/doc-' + urls.length);
                return { data: { response: { upload_url: urls.at(-1) } } };
            }
            if (href.includes('upload.example')) {
                uploads += 1;
                throw boom;
            }
            throw new Error('unexpected ' + href);
        };
        const before = lines.length;
        assert.equal(await vk.sendToUser(-230706467, file.buffer, 'video/mp4', 'ролик', '214554778'), false);
        assert.equal(uploads, 3);
        assert.equal(new Set(urls).size, 3);
        assert.equal(boom.message, message);
        assert.equal(boom.response.status, 504);
        assert.equal(boom.logged, true);
        const written = lines.slice(before);
        assert.equal(written.filter(line => line.includes('файл в чат не ушёл')).length, 1);
        assert.equal(written.filter(line => line.includes('загрузка файла')).length, 3);

        const reset = new Error('socket hang up');
        reset.code = 'ECONNRESET';
        urls.length = 0;
        uploads = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) {
                urls.push('https://upload.example/doc-' + urls.length);
                return { data: { response: { upload_url: urls.at(-1) } } };
            }
            if (href.includes('upload.example')) {
                uploads += 1;
                if (uploads === 1) throw reset;
                return { data: { file: 'abc' } };
            }
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 5, owner_id: -214554778 } } } };
            if (href.includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + href);
        };
        const mark = lines.length;
        assert.equal(await vk.sendToUser(-230706467, file.buffer, 'video/mp4', 'ролик', '214554778'), true);
        assert.equal(uploads, 2);
        assert.equal(urls.length, 2);
        assert.match(lines.slice(mark).find(line => line.includes('попытка 1/3')), /сеть/);
    } finally {
        axios.post = originalPost;
        console.log = originalLog;
        console.error = originalError;
        for (const key of Object.keys(saved)) {
            if (saved[key] == null) delete process.env[key];
            else process.env[key] = saved[key];
        }
    }
});

test('видео вызывает video.save один раз и не начинает второй цикл загрузки', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const boom = httpFail(503);
    try {
        let saves = 0;
        let uploads = 0;
        let docs = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('video.save')) {
                saves += 1;
                return { data: { response: { upload_url: 'https://upload.example/video', video_id: 4, owner_id: -8 } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) {
                docs += 1;
                return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            }
            if (href.includes('upload.example')) {
                uploads += 1;
                throw boom;
            }
            throw new Error('unexpected ' + href);
        };
        await assert.rejects(
            () => vk.sendMedia('user-token-video', 15, Buffer.from('mp4'), 'video', 'ролик'),
            (error) => error === boom
        );
        assert.equal(saves, 1);
        assert.equal(uploads, 3);
        assert.equal(docs, 0);
        assert.equal(boom.uploadsExhausted, true);
        assert.equal(boom.logged, true);
        assert.equal(boom.message.includes('logged'), false);
        assert.equal(boom.message.includes('uploadsExhausted'), false);
        assert.equal(JSON.stringify(boom.response).includes('logged'), false);
        assert.equal(JSON.stringify(boom.response).includes('uploadsExhausted'), false);
        assert.equal(logs[0].includes('logged'), false);
        assert.equal(logs[0].includes('uploadsExhausted'), false);
        assert.equal(logs.length, 1);
        assert.match(logs[0], /шаг postFile, HTTP 503/);
        assert.equal(logs[0].includes('ERR_BAD_RESPONSE'), false);

        const saved = {
            VK_GROUP_ID: process.env.VK_GROUP_ID,
            VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
            VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
            VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2
        };
        process.env.VK_GROUP_ID = '214554778';
        process.env.VK_GROUP_TOKEN = 'token-video-exhaust';
        delete process.env.VK_GROUP_ID_2;
        delete process.env.VK_GROUP_TOKEN_2;
        try {
        const chat = httpFail(503);
        const chatMessage = chat.message;
        let chatUploads = 0;
        let chatDocs = 0;
        let chatSaves = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('video.save')) {
                chatSaves += 1;
                return { data: { response: { upload_url: 'https://upload.example/video', video_id: 6, owner_id: -8 } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) {
                chatDocs += 1;
                return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            }
            if (href.includes('upload.example')) {
                chatUploads += 1;
                throw chat;
            }
            throw new Error('unexpected ' + href);
        };
        const before = logs.length;
        assert.equal(await vk.sendToUser(-230706467, Buffer.from('mp4'), 'video/mp4', 'ролик', '214554778'), false);
        const written = logs.slice(before);
        assert.equal(chatSaves, 1);
        assert.equal(chatUploads, 3);
        assert.equal(chatDocs, 0);
        assert.equal(written.length, 1);
        assert.match(written[0], /шаг postFile, HTTP 503/);
        assert.equal(written[0].includes('ERR_BAD_RESPONSE'), false);
        assert.equal(chat.logged, true);
        assert.equal(chat.uploadsExhausted, true);
        assert.equal(chat.message, chatMessage);
        assert.equal(chat.response.status, 503);
        assert.equal(chat.message.includes('logged'), false);
        assert.equal(chat.message.includes('uploadsExhausted'), false);
        assert.equal(JSON.stringify(chat.response).includes('logged'), false);
        assert.equal(JSON.stringify(chat.response).includes('uploadsExhausted'), false);
        assert.equal(written[0].includes('logged'), false);
        assert.equal(written[0].includes('uploadsExhausted'), false);
        } finally {
            for (const key of Object.keys(saved)) {
                if (saved[key] == null) delete process.env[key];
                else process.env[key] = saved[key];
            }
        }
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('sendDoc не ставит uploadsExhausted документу и картинке', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const files = [
        { buffer: Buffer.from('pdf'), filename: 'file.pdf', type: 'application/pdf', title: 'Файл.pdf' },
        { buffer: Buffer.from('jpeg'), filename: 'photo.jpg', type: 'image/jpeg', title: 'Картинка.jpg' }
    ];
    try {
        for (const file of files) {
            const boom = httpFail(503);
            const message = boom.message;
            let uploads = 0;
            let saves = 0;
            let sends = 0;
            axios.post = async (url) => {
                const href = String(url);
                if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
                if (href.includes('upload.example')) {
                    uploads += 1;
                    throw boom;
                }
                if (href.includes('docs.save')) {
                    saves += 1;
                    return { data: { response: { doc: { id: 1, owner_id: -5 } } } };
                }
                if (href.includes('messages.send')) {
                    sends += 1;
                    return { data: { response: 1 } };
                }
                throw new Error('unexpected ' + href);
            };
            await assert.rejects(() => vk.sendDoc('token', 20, file, 'Файл', file.title), (error) => error === boom);
            assert.equal(uploads, 3);
            assert.equal(saves, 0);
            assert.equal(sends, 0);
            assert.equal(boom.uploadsExhausted, undefined);
            assert.equal(boom.message, message);
            assert.equal(boom.response.status, 503);
            assert.equal(boom.logged, true);
        }
        assert.equal(logs.length, 2);
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('общий срок не начинает новую попытку и оставляет ту же ошибку', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const file = { buffer: Buffer.from('video'), filename: 'neuroyaga.mp4', type: 'video/mp4', title: 'Видео.mp4' };
    const boom = httpFail(504);
    const message = boom.message;
    try {
        let uploads = 0;
        axios.post = async (url) => {
            if (String(url).includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            uploads += 1;
            throw boom;
        };
        const started = Date.now();
        await assert.rejects(
            () => vk.sendDoc('token', 10, file, 'Файл', 'Видео.mp4', started + 40),
            (error) => error === boom
        );
        assert.equal(uploads, 1);
        assert.ok(Date.now() - started < 800);
        assert.equal(boom.message, message);
        assert.equal(boom.response.status, 504);
        assert.equal(boom.logged, true);
        assert.equal(boom.deadlineSpent, true);
        assert.match(logs[0], /HTTP 504/);
        assert.equal(logs[0].includes('ERR_BAD_RESPONSE'), false);

        const late = httpFail(504);
        let videoUploads = 0;
        let docs = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('video.save')) {
                return { data: { response: { upload_url: 'https://upload.example/video', video_id: 5, owner_id: -8 } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) {
                docs += 1;
                return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            }
            if (href.includes('upload.example')) {
                videoUploads += 1;
                throw late;
            }
            throw new Error('unexpected ' + href);
        };
        const mark = Date.now();
        await assert.rejects(
            () => vk.sendMedia('user-deadline', 16, Buffer.from('mp4'), 'video', 'ролик', mark + 40),
            (error) => error === late
        );
        assert.equal(videoUploads, 1);
        assert.equal(docs, 0);
        assert.equal(late.deadlineSpent, true);
        assert.equal(late.uploadsExhausted, undefined);
        assert.equal(late.message, 'Request failed with status code 504');
        assert.equal(late.response.status, 504);
        assert.ok(Date.now() - mark < 800);
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('e.logged не даёт второй строке и остаётся подстраховкой', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2
    };
    process.env.VK_GROUP_ID = '214554778';
    process.env.VK_GROUP_TOKEN = 'token-logged';
    delete process.env.VK_GROUP_ID_2;
    delete process.env.VK_GROUP_TOKEN_2;
    try {
        axios.post = async () => ({ data: { error: { error_code: 901, error_msg: 'file failed' } } });
        assert.equal(await vk.sendToUser(-230706467, mp3Copy(22), 'audio/mpeg', 'звук', '214554778'), false);
        const missed = logs.filter(line => line.includes('файл в чат не ушёл'));
        assert.equal(missed.length, 0);

        logs.length = 0;
        const bare = new Error('text failed');
        bare.code = 901;
        axios.post = async () => { throw bare; };
        assert.equal(await vk.sendToUser(-230706467, Buffer.from('pdf'), 'application/pdf', 'файл', '214554778'), false);
        assert.equal(logs.length, 1);
        assert.equal(logs[0], 'ВК 214554778: файл в чат не ушёл: [901] text failed');
        assert.equal(logs[0].includes('шаг'), false);
        assert.equal(bare.logged, undefined);
        assert.equal(bare.message, 'text failed');
    } finally {
        axios.post = originalPost;
        console.error = originalError;
        for (const key of Object.keys(saved)) {
            if (saved[key] == null) delete process.env[key];
            else process.env[key] = saved[key];
        }
    }
});

test('заблокированный ключ сообщества не зовёт video.save, токен пользователя зовёт всегда', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2
    };
    process.env.VK_GROUP_ID = '214554778';
    process.env.VK_GROUP_TOKEN = 'community-block-key';
    delete process.env.VK_GROUP_ID_2;
    delete process.env.VK_GROUP_TOKEN_2;
    try {
        const saves = [];
        axios.post = async (url, body) => {
            const href = String(url);
            if (href.includes('video.save')) {
                saves.push(new URLSearchParams(String(body || '')).get('access_token'));
                return { data: { error: { error_code: 5, error_msg: 'User authorization failed' } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) return { data: { file: 'abc' } };
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 3, owner_id: -214554778 } } } };
            if (href.includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + href);
        };
        const buffer = Buffer.from('mp4');
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '214554778'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '214554778'), true);
        assert.equal(await vk.sendMedia('user-access-token', 77, buffer, 'video', 'ролик'), undefined);
        assert.equal(await vk.sendMedia('user-access-token', 77, buffer, 'video', 'ролик'), undefined);
        assert.equal(await vk.sendMedia('foreign-key', 78, buffer, 'video', 'ролик'), undefined);
        assert.equal(await vk.sendMedia('foreign-key', 78, buffer, 'video', 'ролик'), undefined);
        assert.deepEqual(saves, [
            'community-block-key',
            'user-access-token',
            'user-access-token',
            'foreign-key',
            'foreign-key'
        ]);
    } finally {
        axios.post = originalPost;
        console.error = originalError;
        for (const key of Object.keys(saved)) {
            if (saved[key] == null) delete process.env[key];
            else process.env[key] = saved[key];
        }
    }
});

test('служебные поля не попадают в message, response и строку лога', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const file = { buffer: Buffer.from('pdf'), filename: 'file.pdf', type: 'application/pdf', title: 'Файл.pdf' };
    function staysOut(error, line) {
        assert.equal(String(error && error.message || '').includes('logged'), false);
        assert.equal(String(error && error.message || '').includes('uploadsExhausted'), false);
        const responseText = JSON.stringify(error && error.response != null ? error.response : null);
        assert.equal(responseText.includes('logged'), false);
        assert.equal(responseText.includes('uploadsExhausted'), false);
        assert.equal(String(line).includes('logged'), false);
        assert.equal(String(line).includes('uploadsExhausted'), false);
    }
    try {
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) return { data: { file: 'abc' } };
            if (href.includes('docs.save')) return { data: { error: { error_code: 901, error_msg: 'file failed' } } };
            throw new Error('unexpected ' + href);
        };
        await assert.rejects(() => vk.sendDoc('token', 30, file, 'Файл', file.title), (error) => {
            staysOut(error, 'шаг docs.save');
            assert.equal(error.message, 'file failed');
            assert.equal(error.logged, true);
            assert.equal(error.response, undefined);
            return true;
        });
        assert.match(logs.at(-1), /шаг docs\.save/);
        staysOut(null, logs.at(-1));

        logs.length = 0;
        const uploadError = httpFail(400);
        axios.post = async (url) => {
            if (String(url).includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            throw uploadError;
        };
        await assert.rejects(() => vk.sendDoc('token', 31, file, 'Файл', file.title), (error) => error === uploadError);
        assert.match(logs.at(-1), /шаг postFile/);
        assert.equal(uploadError.logged, true);
        assert.equal(uploadError.uploadsExhausted, undefined);
        assert.equal(uploadError.response.status, 400);
        staysOut(uploadError, logs.at(-1));

        logs.length = 0;
        axios.post = async (url) => {
            const href = String(url);
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) return { data: { file: 'abc' } };
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 4, owner_id: -5 } } } };
            if (href.includes('messages.send')) return { data: { error: { error_code: 15, error_msg: 'User authorization failed' } } };
            throw new Error('unexpected ' + href);
        };
        await assert.rejects(() => vk.sendDoc('token', 32, file, 'Файл', file.title), (error) => {
            staysOut(error, logs.at(-1));
            assert.equal(error.message, 'User authorization failed');
            assert.equal(error.logged, true);
            assert.equal(error.response, undefined);
            return true;
        });
        assert.match(logs.at(-1), /шаг messages\.send/);
        assert.equal(logs.length, 1);
        staysOut(null, logs.at(-1));
    } finally {
        axios.post = originalPost;
        console.error = originalError;
    }
});

test('большая картинка шаблона для стены остаётся тем же файлом', async () => {
    const jpeg = await sharp({
        create: { width: 600, height: 400, channels: 3, background: { r: 9, g: 8, b: 7 } }
    }).jpeg().toBuffer();
    const file = await vk.prepareCover(jpeg);
    assert.equal(file.buffer, jpeg);
    assert.equal(file.type, 'image/jpeg');
});

const BOTH_SENT = 'Готово! Обе композиции отправлены.';
const ONE_KEPT = 'В чат пришла часть композиций. Оставшиеся композиции можно прослушать и скачать в разделе \u201eМои работы\u201c.';
const NONE_KEPT = '🎵 Ваши композиции готовы!\n\nПрослушать и скачать их можно в разделе \u201eМои работы\u201c.';

function musicPair(over) {
    return Object.assign({
        type: 'audio',
        buffer: mp3Copy(1),
        extra: [mp3Copy(2)],
        cost: 30,
        balance: 70,
        saved: [11, 12]
    }, over || {});
}

function formMeta(body) {
    const streams = body && body._streams;
    if (!Array.isArray(streams)) return '';
    return streams.map(part => Buffer.isBuffer(part) ? '' : String(part)).join('\n');
}

function serveDocs(spec) {
    const plan = spec.uploads || [];
    const sendPlan = spec.sends || [];
    const urls = [];
    const forms = [];
    const sends = [];
    let upload = 0;
    const handler = async (url, body) => {
        const href = String(url);
        if (href.includes('docs.getMessagesUploadServer')) {
            const fresh = 'https://upload.example/doc-' + urls.length;
            urls.push(fresh);
            return { data: { response: { upload_url: fresh } } };
        }
        if (href.includes('upload.example/photo')) return { data: { photo: 'p', server: 1, hash: 'h' } };
        if (href.includes('upload.example/video')) return { data: { ok: 1 } };
        if (href.includes('upload.example')) {
            const step = plan[upload];
            upload += 1;
            forms.push(body);
            if (step === 504 || step === 400) throw httpFail(step);
            if (step === 'bad') return { data: 'not-json' };
            if (step === 'reset') {
                const error = new Error('socket hang up');
                error.code = 'ECONNRESET';
                throw error;
            }
            return { data: { file: 'file-' + upload } };
        }
        if (href.includes('docs.save')) return { data: { response: { doc: { id: upload, owner_id: -5 } } } };
        if (href.includes('video.save')) {
            return { data: { response: { upload_url: 'https://upload.example/video', video_id: 3, owner_id: -5, access_key: 'k' } } };
        }
        if (href.includes('photos.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/photo' } } };
        if (href.includes('photos.saveMessagesPhoto')) return { data: { response: [{ id: 4, owner_id: -5 }] } };
        if (href.includes('messages.send')) {
            const params = new URLSearchParams(typeof body === 'string' ? body : '');
            const mode = sendPlan[sends.length] || 'ok';
            sends.push({
                message: params.get('message') || '',
                attachment: params.get('attachment') || '',
                keyboard: params.get('keyboard') || '',
                random: params.get('random_id') || ''
            });
            if (mode === 'reset') {
                const error = new Error('socket hang up');
                error.code = 'ECONNRESET';
                throw error;
            }
            return { data: { response: sends.length } };
        }
        throw new Error('unexpected ' + href);
    };
    return { handler, urls, forms, sends, stats: () => ({ upload, servers: urls.length }) };
}

async function withDocs(spec, fn) {
    const axios = require('axios');
    const original = axios.post;
    const docs = serveDocs(spec);
    const logs = [];
    const originalError = console.error;
    const originalLog = console.log;
    console.error = (...args) => { logs.push(args.join(' ')); };
    console.log = (...args) => { logs.push(args.join(' ')); };
    axios.post = docs.handler;
    try {
        await fn(docs, logs);
    } finally {
        axios.post = original;
        console.error = originalError;
        console.log = originalLog;
    }
}

function summary(sends) {
    return sends.filter(item => !item.attachment).map(item => item.message).at(-1) || '';
}

function keyboardFacts(keyboard) {
    const board = JSON.parse(keyboard);
    const labels = [];
    const links = [];
    board.buttons.forEach(row => row.forEach(button => {
        labels.push(button.action && button.action.label);
        if (button.action && button.action.link) links.push({ label: button.action.label, link: button.action.link });
    }));
    return { labels, links };
}

function assertCabinet(keyboard) {
    const facts = keyboardFacts(keyboard);
    assert.equal(facts.labels.includes('Кабинет'), true);
    assert.equal(facts.labels.includes('Мои работы'), false);
    assert.equal(facts.links.length > 0, true);
    facts.links.forEach(item => {
        assert.equal(item.link.includes('/vk.html'), true);
        assert.equal(item.link.includes('go='), false);
        assert.equal(item.link.includes('hist'), false);
    });
}

function assertWorksCabinet(keyboard) {
    const facts = keyboardFacts(keyboard);
    assert.equal(facts.labels.includes('Кабинет'), true);
    assert.equal(facts.labels.filter(label => label === 'Мои работы').length, 1);
    const works = facts.links.filter(item => item.label === 'Мои работы');
    const cabinet = facts.links.filter(item => item.label === 'Кабинет');
    assert.equal(works.length, 1);
    assert.equal(cabinet.length, 1);
    assert.equal(works[0].link.length <= 400, true);
    assert.equal(works[0].link.includes('/vk.html?'), true);
    assert.equal(works[0].link.endsWith('&goal=hist'), true);
    assert.equal(works[0].link.includes('go=hist'), false);
    assert.equal(works[0].link.includes('workId'), false);
    assert.equal(cabinet[0].link.includes('/vk.html'), true);
    assert.equal(cabinet[0].link.includes('go='), false);
    assert.equal(cabinet[0].link.includes('goal='), false);
}

test('аудиовложение в чат ВК не загружается', async () => {
    await withDocs({ uploads: ['ok'] }, async (docs) => {
        await assert.rejects(
            () => vk.sendMedia('music-stop', 42, audioSample('tone-id3.mp3'), 'audio', ''),
            (error) => error && error.code === 'vk_audio_in_app'
        );
        assert.equal(docs.stats().upload, 0);
        assert.equal(docs.sends.length, 0);
    });
});

test('две сохранённые композиции не загружаются в чат ВК', async () => {
    await withDocs({ uploads: ['ok', 'ok'] }, async (docs) => {
        const sent = await vk.deliverAudioTracks('music-a', 42, musicPair());
        assert.deepEqual(sent, []);
        assert.equal(docs.stats().upload, 0);
        assert.equal(docs.sends.filter(item => item.attachment).length, 0);
        const text = summary(docs.sends);
        assert.equal(text.startsWith('🎵 Ваши композиции готовы! Прослушать и скачать их можно в разделе \u201eМои работы\u201c.'), true);
        assert.equal(text.includes('Списано 30 кр. Осталось 70.'), true);
        assert.equal(text.includes('ft='), false);
        const downloads = keyboardFacts(docs.sends.at(-1).keyboard).links.filter(item => String(item.label).startsWith('Скачать'));
        assert.deepEqual(downloads.map(item => item.label), ['Скачать композицию №1', 'Скачать композицию №2']);
        assert.equal(downloads[0].link.includes('/api/works/11/file?ft='), true);
        assert.equal(downloads[1].link.includes('/api/works/12/file?ft='), true);
        assert.equal(downloads[0].link.includes('/api/works/12/'), false);
        assert.equal(downloads[1].link.includes('/api/works/11/'), false);
        assertWorksCabinet(docs.sends.at(-1).keyboard);
    });
});

test('бесплатная пара композиций не сообщает о списании', async () => {
    await withDocs({ uploads: ['ok', 'ok'] }, async (docs) => {
        await vk.deliverAudioTracks('music-free', 42, musicPair({ cost: 0, balance: 10, saved: [1, 2] }));
        assert.equal(summary(docs.sends), '🎵 Ваши композиции готовы! Прослушать и скачать их можно в разделе \u201eМои работы\u201c.');
        assert.equal(docs.stats().upload, 0);
    });
});

test('сохранённые композиции не получают прямую ссылку и не грузятся в чат', async () => {
    await withDocs({ uploads: [400, 'ok'] }, async (docs, logs) => {
        const sent = await vk.deliverAudioTracks('music-b', 42, musicPair());
        assert.deepEqual(sent, []);
        assert.equal(docs.stats().upload, 0);
        assert.equal(docs.sends.filter(item => item.attachment).length, 0);
        const text = summary(docs.sends);
        assert.equal(text.includes('Ваши композиции готовы'), true);
        assert.equal(text.includes('Списано 30 кр. Осталось 70.'), true);
        assert.equal(text.includes('не принял'), false);
        assertWorksCabinet(docs.sends.at(-1).keyboard);
        const links = keyboardFacts(docs.sends.at(-1).keyboard).links;
        const downloads = links.filter(item => String(item.label).startsWith('Скачать'));
        assert.deepEqual(downloads.map(item => item.label), ['Скачать композицию №1', 'Скачать композицию №2']);
        assert.equal(downloads[0].link.includes('/api/works/11/file?ft='), true);
        assert.equal(downloads[1].link.includes('/api/works/12/file?ft='), true);
        assert.equal(logs.some(line => line.includes('postFile')), false);
    });
});

test('HTTP 504 берёт новый адрес и затем принимает mp3', { timeout: 12000 }, async () => {
    await withDocs({ uploads: [504, 'ok'] }, async (docs) => {
        const started = Date.now();
        const file = { buffer: Buffer.from([1, 2, 3]), filename: 'neuroyaga.mp3', type: 'audio/mpeg', title: 'Аудио.mp3' };
        await vk.sendDoc('music-504', 42, file, '', 'Аудио.mp3');
        assert.equal(docs.stats().upload, 2);
        assert.equal(docs.stats().servers, 2);
        assert.notEqual(docs.urls[0], docs.urls[1]);
        assert.equal(formMeta(docs.forms[0]).includes('audio/mpeg'), true);
        assert.equal(docs.sends.length, 1);
        assert.equal(Date.now() - started < 8000, true);
        assert.equal(Date.now() - started >= 2500, true);
    });
});

test('нечитаемый ответ загрузки повторяется и затем проходит', { timeout: 12000 }, async () => {
    await withDocs({ uploads: ['bad', 'ok'] }, async (docs, logs) => {
        const file = { buffer: Buffer.from([1, 2, 3]), filename: 'neuroyaga.mp3', type: 'audio/mpeg', title: 'Аудио.mp3' };
        await vk.sendDoc('music-bad', 42, file, '', 'Аудио.mp3');
        assert.equal(docs.stats().upload, 2);
        assert.notEqual(docs.urls[0], docs.urls[1]);
        assert.equal(docs.sends.length, 1);
        assert.equal(logs.some(line => line.includes('нечитаемый ответ')), true);
        assert.equal(logs.some(line => line.includes('файл в чат не ушёл')), false);
    });
});

test('три нечитаемых ответа заканчиваются без четвёртой попытки', { timeout: 25000 }, async () => {
    await withDocs({ uploads: ['bad', 'bad', 'bad', 'ok'] }, async (docs, logs) => {
        const started = Date.now();
        const file = { buffer: Buffer.from([9]), filename: 'neuroyaga.mp3', type: 'audio/mpeg', title: 'Аудио.mp3' };
        await assert.rejects(() => vk.sendDoc('music-end', 42, file, '', 'Аудио.mp3'), (error) => {
            assert.equal(error.message, 'ВК не принял файл');
            assert.equal(error.uploadUnreadable, true);
            assert.equal(error.stage, 'postFile');
            return true;
        });
        const elapsed = Date.now() - started;
        assert.equal(docs.stats().upload, 3);
        assert.equal(docs.stats().servers, 3);
        assert.equal(elapsed < 20000, true);
        assert.equal(elapsed >= 10000, true);
        assert.equal(logs.filter(line => line.includes('файл в чат не ушёл') && line.includes('нечитаемый ответ')).length, 1);
    });
});

test('готовые композиции не зависят от исхода загрузки файла', async () => {
    await withDocs({ uploads: ['ok', 'ok'] }, async (docs) => {
        const sent = await vk.deliverAudioTracks('music-e', 42, musicPair());
        assert.deepEqual(sent, []);
        assert.equal(docs.stats().upload, 0);
        assert.equal(docs.sends.filter(item => item.attachment).length, 0);
        const text = summary(docs.sends);
        assert.equal(text.includes('Отправку в чат подтвердить не удалось.'), false);
        assert.equal(text.includes('\u201eМои работы\u201c'), true);
        assert.equal(text.includes('Списано 30 кр. Осталось 70.'), true);
        const downloads = keyboardFacts(docs.sends.at(-1).keyboard).links.filter(item => String(item.label).startsWith('Скачать'));
        assert.equal(downloads[0].link.includes('/api/works/11/file?ft='), true);
        assert.equal(downloads[1].link.includes('/api/works/12/file?ft='), true);
    });
});

test('сохранённые композиции открываются кнопкой кабинета без прямой ссылки', async () => {
    await withDocs({ uploads: [400, 400] }, async (docs) => {
        await vk.deliverAudioTracks('music-links', 42, musicPair({ saved: [11, 12] }), '230706467');
        const text = summary(docs.sends);
        assert.equal(text.includes('Ваши композиции готовы'), true);
        assert.equal(text.includes('ft='), false);
        assert.equal(text.includes('api/works'), false);
        assert.equal(docs.stats().upload, 0);
        const links = keyboardFacts(docs.sends.at(-1).keyboard).links;
        const downloads = links.filter(item => String(item.label).startsWith('Скачать'));
        assert.deepEqual(downloads.map(item => item.label), ['Скачать композицию №1', 'Скачать композицию №2']);
        assert.equal(downloads[0].link.includes('/api/works/11/file?ft='), true);
        assert.equal(downloads[1].link.includes('/api/works/12/file?ft='), true);
        assertWorksCabinet(docs.sends.at(-1).keyboard);
        const savedLink = links.find(item => item.label === 'Мои работы').link;
        assert.equal(savedLink.includes('vk_group_id=230706467'), true);
        assert.equal(vk.workFileUrl(-42, null), '');
        assert.equal(vk.workFileUrl(null, 11), '');
    });
});

test('ссылка на сохранённый файл не загружает его в ВК повторно', async () => {
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN
    };
    process.env.VK_GROUP_ID = '214554778';
    process.env.VK_GROUP_TOKEN = 'token-club';
    try {
        await withDocs({ uploads: [] }, async (docs, logs) => {
            assert.equal(await vk.sendSavedLink(-42, 11, 'audio/mpeg', '214554778'), false);
            assert.equal(docs.stats().upload, 0);
            assert.equal(docs.sends.length, 0);
            assert.equal(logs.some(line => line.includes('ft=')), false);
            assert.equal(await vk.sendSavedLink(-42, null, 'audio/mpeg', '214554778'), false);
            assert.equal(await vk.sendSavedLink(-42, 11, 'image/png', '214554778'), false);
        });
    } finally {
        if (saved.VK_GROUP_ID == null) delete process.env.VK_GROUP_ID;
        else process.env.VK_GROUP_ID = saved.VK_GROUP_ID;
        if (saved.VK_GROUP_TOKEN == null) delete process.env.VK_GROUP_TOKEN;
        else process.env.VK_GROUP_TOKEN = saved.VK_GROUP_TOKEN;
    }
});

test('озвучка получает ссылку на сохранённый файл, успешное видео её не подменяет', async () => {
    const gen = require('./generate');
    const saved = { prepare: gen.prepare, run: gen.run, isBusy: gen.isBusy };
    gen.isBusy = () => false;
    try {
        await withDocs({ uploads: [400] }, async (docs) => {
            gen.prepare = async () => ({ model: { kind: 'audio', name: 'Озвучка', image: 'no', key: 'qwen3-tts' }, plugin: {} });
            gen.run = async () => ({ type: 'audio', buffer: audioSample('tone-id3.mp3'), cost: 100, balance: 5, workId: 6 });
            await vk.runJob('voice-link', 84, -84, { modelKey: 'qwen3-tts', prompt: 'текст', groupId: '214554778' });
            const text = summary(docs.sends);
            assert.equal(text.includes('🎙️ Ваша озвучка готова!'), true);
            assert.equal(text.includes('Списано 100 кр. Осталось 5.'), true);
            assert.equal(text.includes('ft='), false);
            assert.equal(docs.stats().upload, 0);
            const voiceFile = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Скачать файл');
            assert.equal(voiceFile.link.includes('/api/works/6/file?ft='), true);
            assertWorksCabinet(docs.sends.at(-1).keyboard);
        });
        await withDocs({ uploads: ['ok'] }, async (docs) => {
            gen.prepare = async () => ({ model: { kind: 'video', name: 'Видео', image: 'no', key: 'kling' }, plugin: {} });
            gen.run = async () => ({ type: 'video', buffer: Buffer.from('clip'), cost: 40, balance: 10, workId: 21 });
            await vk.runJob('video-ok', 86, -86, { modelKey: 'kling', prompt: 'ролик', groupId: '214554778' });
            assert.equal(docs.sends.some(item => String(item.keyboard || '').includes('/api/works/')), false);
            assert.equal(docs.sends.some(item => item.attachment), true);
        });
        await withDocs({ uploads: ['ok'], sends: ['ok', 'reset'] }, async (docs) => {
            gen.prepare = async () => ({ model: { kind: 'video', name: 'Видео', image: 'no', key: 'kling' }, plugin: {} });
            gen.run = async () => ({ type: 'video', buffer: Buffer.from('clip'), cost: 40, balance: 10, workId: 21 });
            await vk.runJob('video-miss', 87, -87, { modelKey: 'kling', prompt: 'ролик', groupId: '214554778' });
            const file = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Скачать файл');
            assert.equal(file.link.includes('/api/works/21/file?ft='), true);
            assert.equal(docs.stats().upload, 0);
        });
    } finally {
        gen.prepare = saved.prepare;
        gen.run = saved.run;
        gen.isBusy = saved.isBusy;
    }
});

test('подтверждено сохранение только одной композиции', async () => {
    await withDocs({ uploads: [400, 400] }, async (docs) => {
        await vk.deliverAudioTracks('music-one', 42, musicPair({ saved: [5, null] }), '230706467');
        const text = summary(docs.sends);
        assert.equal(text.includes('Обе доступны'), false);
        assert.equal(text.includes('Ваша композиция готова'), true);
        assert.equal(text.includes('Ваши композиции готовы'), false);
        assert.equal(docs.stats().upload, 0);
        assert.equal(text.includes('Списано 30 кр.'), true);
        assertWorksCabinet(docs.sends.at(-1).keyboard);
        const oneFile = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Скачать файл');
        assert.equal(oneFile.link.includes('/api/works/5/file?ft='), true);
        assert.equal(keyboardFacts(docs.sends.at(-1).keyboard).links.some(item => String(item.label).startsWith('Скачать композицию')), false);
        const savedLink = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Мои работы').link;
        assert.equal(savedLink.includes('vk_group_id=230706467'), true);
    });
});

test('неподтверждённое сохранение не обещает кабинет', async () => {
    await withDocs({ uploads: [400, 400] }, async (docs) => {
        await vk.deliverAudioTracks('music-none', 42, musicPair({ saved: [null, null], workId: null }));
        const text = summary(docs.sends);
        assert.equal(text, 'Результат сейчас недоступен. Напишите в поддержку. Списано 30 кр. Осталось 70.');
        assert.equal(/мои работы/i.test(text), false);
        assert.equal(/кабинет/i.test(text), false);
        assert.equal(/истори/i.test(text), false);
        assert.equal(keyboardFacts(docs.sends.at(-1).keyboard).labels.includes('Открыть чат поддержки'), true);
    });
});

test('без списка сохранений известен только первый workId', async () => {
    await withDocs({ uploads: [400, 'ok'] }, async (docs) => {
        await vk.deliverAudioTracks('music-wid', 42, musicPair({ saved: undefined, workId: 9 }));
        const text = summary(docs.sends);
        assert.equal(text.includes('Обе доступны'), false);
        assert.equal(text.includes('Ваша композиция готова'), true);
        assert.equal(text.includes('Ваши композиции готовы'), false);
        assert.equal(text.includes('Оставшиеся композиции'), false);
        assert.equal(docs.stats().upload, 0);
        const only = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Скачать файл');
        assert.equal(only.link.includes('/api/works/9/file?ft='), true);
    });
});

test('сохранение совпадает с доставкой и не обещает остальные композиции', () => {
    const pay = { cost: 30, balance: 70 };
    const bothSaved = vk.musicDeliveryText(pay, [false, false], [1, 2]);
    assert.equal(bothSaved.startsWith('🎵 Ваши композиции готовы!'), true);
    assert.equal(bothSaved.includes('Списано 30 кр. Осталось 70.'), true);
    const oneSaved = vk.musicDeliveryText(pay, [false, false], [1, null]);
    assert.equal(oneSaved.includes('Ваше аудио готово'), true);
    assert.equal(oneSaved.includes('Оставшиеся'), false);
    const onlyDeliveredSaved = vk.musicDeliveryText(pay, [true, false], [5, null]);
    assert.equal(onlyDeliveredSaved.includes('Ваше аудио готово'), true);
    assert.equal(onlyDeliveredSaved.includes('Оставшиеся'), false);
    assert.equal(onlyDeliveredSaved.includes('Списано 30 кр.'), true);
    const undeliveredSaved = vk.musicDeliveryText(pay, [true, false], [null, 8]);
    assert.equal(undeliveredSaved.includes('Оставшиеся композиции'), true);
    const none = vk.musicDeliveryText(pay, [false, false], [null, null]);
    assert.equal(none.includes('Результат сейчас недоступен'), true);
    assert.equal(/мои работы/i.test(none), false);
    const unknownKept = vk.musicDeliveryText(pay, ['unknown', false], [4, null]);
    assert.equal(unknownKept.includes('Отправку в чат подтвердить не удалось.'), true);
    assert.equal(unknownKept.includes('Ваше аудио готово'), true);
    assert.equal(unknownKept.includes('попробу'), false);
    const unknownDeliveredOnly = vk.musicDeliveryText(pay, ['unknown', true], [null, 6]);
    assert.equal(unknownDeliveredOnly.includes('Отправку в чат подтвердить не удалось.'), true);
    assert.equal(unknownDeliveredOnly.includes('Оставшиеся'), false);
    assert.equal(unknownDeliveredOnly.includes('Ваши композиции готовы'), false);
    const unknownNone = vk.musicDeliveryText(pay, ['unknown', false], [null, null]);
    assert.equal(unknownNone.includes('Результат сейчас недоступен'), true);
    assert.equal(unknownNone.includes('попробу'), false);
    const sent = vk.musicDeliveryText(pay, [true, true], [1, 2]);
    assert.equal(sent.startsWith('Готово! Обе композиции отправлены.'), true);
    assert.equal(sent.includes('Мои работы'), false);
    assert.equal(sent.includes('Списано 30 кр. Осталось 70.'), true);
});

test('готовые композиции не ждут загрузочный сервер', async () => {
    await withDocs({ uploads: [504, 504, 504, 504, 504, 504] }, async (docs) => {
        const started = Date.now();
        const sent = await vk.deliverAudioTracks('music-time', 42, musicPair({ deliveryDeadline: Date.now() + 4500 }));
        const elapsed = Date.now() - started;
        assert.deepEqual(sent, []);
        assert.equal(docs.stats().upload, 0);
        assert.equal(docs.stats().servers, 0);
        assert.equal(elapsed < 1000, true);
        assert.equal(summary(docs.sends).includes('Ваши композиции готовы'), true);
        assert.equal(summary(docs.sends).includes('Списано 30 кр. Осталось 70.'), true);
    });
});

test('runJob отправляет две композиции независимо от подписи первого файла', async () => {
    const gen = require('./generate');
    const saved = { prepare: gen.prepare, run: gen.run, isBusy: gen.isBusy };
    gen.isBusy = () => false;
    gen.prepare = async () => ({ model: { kind: 'audio', name: 'Suno', image: 'forbidden', key: 'suno' }, plugin: {} });
    let runs = 0;
    gen.run = async () => {
        runs += 1;
        return musicPair();
    };
    try {
        await withDocs({ uploads: ['ok', 'ok'] }, async (docs) => {
            await vk.runJob('music-job', 77, 'music-job-user', { modelKey: 'suno', prompt: 'песня' });
            assert.equal(runs, 1);
            assert.equal(docs.sends.filter(item => item.attachment).length, 0);
            assert.equal(docs.stats().upload, 0);
            const text = summary(docs.sends);
            assert.equal(text.includes('Ваши композиции готовы'), true);
            assert.equal(text.includes('Прослушать и скачать их можно'), true);
            assert.equal(text.includes('Списано 30 кр. Осталось 70.'), true);
            assert.equal(docs.sends.some(item => item.message.includes('Генерирую музыку')), true);
        });
    } finally {
        gen.prepare = saved.prepare;
        gen.run = saved.run;
        gen.isBusy = saved.isBusy;
    }
});

test('одиночные фото, видео и озвучка остаются прежними', async () => {
    const gen = require('./generate');
    const saved = { prepare: gen.prepare, run: gen.run, isBusy: gen.isBusy };
    const png = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 4, g: 5, b: 6 } }
    }).png().toBuffer();
    gen.isBusy = () => false;
    try {
        await withDocs({ uploads: [] }, async (docs) => {
            gen.prepare = async () => ({ model: { kind: 'image', name: 'Картинка', image: 'optional', key: 'flash' }, plugin: {} });
            gen.run = async () => ({ type: 'image', buffer: png, cost: 20, balance: 80, workId: 3 });
            await vk.runJob('img-token', 81, 'music-image-user', { modelKey: 'flash', prompt: 'кот' });
            const photo = docs.sends.find(item => item.attachment.startsWith('photo'));
            assert.equal(photo.message, 'Готово. Списано 20 кр. Осталось 80.');
        });
        await withDocs({ uploads: [] }, async (docs) => {
            gen.prepare = async () => ({ model: { kind: 'video', name: 'Видео', image: 'optional', key: 'wan' }, plugin: {} });
            gen.run = async () => ({ type: 'video', buffer: Buffer.from('ftyp'), cost: 40, balance: 10, workId: 4 });
            await vk.runJob('video-token-fresh', 82, 'music-video-user', { modelKey: 'wan', prompt: 'море' });
            const video = docs.sends.find(item => item.attachment.startsWith('video'));
            assert.equal(video.message, 'Готово. Списано 40 кр. Осталось 10.');
            assert.equal(docs.sends.some(item => item.message.includes('композиции')), false);
            assert.equal(docs.sends.some(item => item.message.includes('Генерирую видео')), true);
            assert.equal(docs.urls.length, 0);
        });
        await withDocs({ uploads: ['ok'] }, async (docs) => {
            gen.prepare = async () => ({ model: { kind: 'audio', name: 'Озвучка', image: 'no', key: 'qwen3-tts' }, plugin: {} });
            gen.run = async () => ({ type: 'audio', buffer: audioSample('tone-id3.mp3'), cost: 100, balance: 5, workId: 5 });
            await vk.runJob('voice-token', 83, 'music-voice-user', { modelKey: 'qwen3-tts', prompt: 'текст' });
            const text = summary(docs.sends);
            assert.equal(docs.sends.some(item => item.attachment), false);
            assert.equal(docs.stats().upload, 0);
            assert.equal(text.includes('🎙️ Ваша озвучка готова!'), true);
            assert.equal(docs.sends.some(item => item.message.includes('Озвучиваю текст')), true);
            assert.equal(docs.sends.some(item => /Около \d+%/.test(item.message)), true);
            assert.equal(docs.sends.some(item => item.message.includes('100%')), false);
            assert.equal(text.includes('Списано 100 кр. Осталось 5.'), true);
            assert.equal(text.includes('композиции'), false);
        });
        await withDocs({ uploads: [400] }, async (docs) => {
            gen.prepare = async () => ({ model: { kind: 'audio', name: 'Озвучка', image: 'no', key: 'qwen3-tts' }, plugin: {} });
            gen.run = async () => ({ type: 'audio', buffer: audioSample('tone-id3.mp3'), cost: 100, balance: 5, workId: 6 });
            await vk.runJob('voice-fail-token', 84, 'music-voice-fail', { modelKey: 'qwen3-tts', prompt: 'текст', groupId: '214554778' });
            const text = summary(docs.sends);
            assert.equal(text.includes('🎙️ Ваша озвучка готова!'), true);
            assert.equal(text.includes('Ваше аудио готово'), false);
            assert.equal(docs.stats().upload, 0);
            assert.equal(text.includes('\u201eМои работы\u201c'), true);
            assert.equal(text.includes('Списано 100 кр. Осталось 5.'), true);
            assert.equal(text.includes('не принял файлы'), false);
            assert.equal(text.includes('Возврат'), false);
            assertWorksCabinet(docs.sends.at(-1).keyboard);
            const savedLink = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Мои работы').link;
            assert.equal(savedLink.includes('vk_group_id=214554778'), true);
            assert.equal(savedLink.includes('/vk.html?'), true);
            assert.equal(text.includes('ft='), false);
            const voiceFile = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Скачать файл');
            assert.equal(voiceFile.link.includes('/api/works/6/file?ft='), true);
        });
        await withDocs({ uploads: [400] }, async (docs) => {
            const logs = [];
            const prevError = console.error;
            console.error = (line) => { logs.push(String(line)); };
            try {
                gen.prepare = async () => ({ model: { kind: 'audio', name: 'Озвучка', image: 'no', key: 'qwen3-tts' }, plugin: {} });
                gen.run = async () => ({ type: 'audio', buffer: audioSample('tone-id3.mp3'), cost: 100, balance: 5, saved: [], workId: null });
                await vk.runJob('voice-miss-token', 85, 'music-voice-miss', { modelKey: 'qwen3-tts', prompt: 'текст', groupId: '230706467' });
            } finally {
                console.error = prevError;
            }
            const text = summary(docs.sends);
            assert.equal(text.includes('Результат сейчас недоступен.'), true);
            assert.equal(text.includes('поддержку'), true);
            assert.equal(text.includes('лежит'), false);
            assert.equal(text.includes('История'), false);
            assert.equal(text.includes('Возврат'), false);
            assert.equal(text.includes('не принял'), false);
            assert.equal(text.includes('Списано 100 кр. Осталось 5.'), true);
            const support = keyboardFacts(docs.sends.at(-1).keyboard).links.find(item => item.label === 'Открыть чат поддержки').link;
            assert.equal(support.includes('vk_group_id=230706467'), true);
            assert.equal(support.includes('goal=help'), true);
            const joined = logs.join('\n');
            assert.equal(joined.includes('tk='), false);
            assert.equal(joined.includes('ft='), false);
            assert.equal(joined.includes('goal=hist'), false);
            assert.equal(String(docs.sends.at(-1).keyboard).includes('/api/works/'), false);
        });
    } finally {
        gen.prepare = saved.prepare;
        gen.run = saved.run;
        gen.isBusy = saved.isBusy;
    }
});

test('пустой буфер не сдвигает идентификатор следующей композиции', async () => {
    const first = mp3Copy(4);
    const third = mp3Copy(6);
    await withDocs({ uploads: ['ok', 400] }, async (docs) => {
        const sent = await vk.deliverAudioTracks('music-gap', 42, {
            type: 'audio',
            buffer: first,
            extra: [Buffer.alloc(0), third],
            saved: [4, null, 6],
            cost: 30,
            balance: 70
        });
        assert.deepEqual(sent, []);
        assert.equal(docs.stats().upload, 0);
        assert.equal(summary(docs.sends).includes('Ваши композиции готовы'), true);
        assert.equal(summary(docs.sends).includes('Списано 30 кр. Осталось 70.'), true);
    });
});

test('три композиции сообщают число доставленных и сохранённых', async () => {
    await withDocs({ uploads: ['ok', 'ok', 400] }, async (docs) => {
        const sent = await vk.deliverAudioTracks('music-three', 42, {
            type: 'audio',
            buffer: mp3Copy(7),
            extra: [mp3Copy(8), mp3Copy(9)],
            saved: [1, 2, 3],
            cost: 30,
            balance: 40
        });
        assert.deepEqual(sent, []);
        assert.equal(docs.stats().upload, 0);
        const text = summary(docs.sends);
        assert.equal(text.includes('Ваши композиции готовы'), true);
        assert.equal(text.includes('В чат пришла часть композиций.'), false);
        assert.equal(text.includes('\u201eМои работы\u201c'), true);
        assert.equal(text.includes('не принял'), false);
        assert.equal(text.includes('Списано 30 кр. Осталось 40.'), true);
        assert.equal(text.includes('не принял'), false);
        assertWorksCabinet(docs.sends.at(-1).keyboard);
    });
    const partial = vk.musicDeliveryText({ cost: 0 }, [true, true, true], [1, null, 3]);
    assert.equal(partial.includes('отправлено 3 из 3 композиций'), true);
    assert.equal(partial.includes('Сохранено 2 из 3'), true);
    assert.equal(partial.includes('Все доступны'), false);
    assert.equal(partial.includes('Мои работы'), false);
    assert.equal(partial.includes('Списано'), false);
});

test('последовательные запросы доставки не выходят за общий срок', { timeout: 15000 }, async () => {
    const axios = require('axios');
    const original = axios.post;
    const steps = [];
    const texts = [];
    const started = Date.now();
    const limit = started + 1500;
    async function pace(config) {
        const timeout = Number(config && config.timeout) || 30000;
        const want = 600;
        await new Promise(resolve => setTimeout(resolve, Math.min(want, timeout)));
        if (timeout < want) {
            const error = new Error('timeout of ' + timeout + 'ms exceeded');
            error.code = 'ECONNABORTED';
            throw error;
        }
    }
    axios.post = async (url, body, config) => {
        const href = String(url);
        const params = typeof body === 'string' ? new URLSearchParams(body) : null;
        const fileSend = href.includes('messages.send') && params && params.get('attachment');
        const stage = href.includes('docs.getMessagesUploadServer') ? 'url'
            : href.includes('docs.save') ? 'save'
                : href.includes('messages.send') ? 'send'
                    : href.includes('upload.example') ? 'upload' : '';
        if (!stage) throw new Error('unexpected ' + href);
        if (stage === 'send' && !fileSend && params) texts.push(params.get('message') || '');
        if (stage !== 'send' || fileSend) {
            steps.push(stage);
            await pace(config);
        }
        if (stage === 'url') return { data: { response: { upload_url: 'https://upload.example/doc-' + steps.length } } };
        if (stage === 'upload') return { data: { file: 'f' } };
        if (stage === 'save') return { data: { response: { doc: { id: 1, owner_id: -5 } } } };
        return { data: { response: 1 } };
    };
    try {
        const sent = await vk.deliverAudioTracks('music-budget', 42, musicPair({ deliveryDeadline: limit }));
        const elapsed = Date.now() - started;
        assert.deepEqual(sent, []);
        assert.deepEqual(steps, []);
        assert.equal(elapsed < 1000, true);
        const text = texts.at(-1) || '';
        assert.equal(text.includes('Ваши композиции готовы'), true);
        assert.equal(text.includes('не начали'), false);
        assert.equal(text.includes('не принял файлы'), false);
    } finally {
        axios.post = original;
    }
});

test('повтор одного буфера не отправляется дважды и не считается двумя работами', async () => {
    const same = mp3Copy(23);
    await withDocs({ uploads: ['ok', 'ok'] }, async (docs) => {
        const sent = await vk.deliverAudioTracks('music-same', 42, {
            type: 'audio',
            buffer: same,
            extra: [same],
            saved: [11, 11],
            cost: 30,
            balance: 70
        });
        assert.deepEqual(sent, []);
        assert.equal(docs.stats().upload, 0);
        assert.equal(docs.sends.filter(item => item.attachment).length, 0);
        assert.equal(summary(docs.sends).includes('Ваша композиция готова'), true);
        assert.equal(summary(docs.sends).includes('Ваши композиции готовы'), false);
    });
    const counted = vk.musicDeliveryText({ cost: 30, balance: 70 }, [false, false], [11, 11]);
    assert.equal(counted.includes('Обе доступны'), false);
    assert.equal(counted.includes('Ваше аудио готово'), true);
    const pgIds = vk.musicDeliveryText({ cost: 30, balance: 70 }, [false, false], ['15', 16]);
    assert.equal(pgIds.startsWith(NONE_KEPT), true);
});

test('обычное сообщение не дублируется, запасная клавиатура остаётся', async () => {
    const axios = require('axios');
    const original = axios.post;
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN
    };
    process.env.VK_GROUP_ID = '214554778';
    process.env.VK_GROUP_TOKEN = 'menu-token';
    let mode = 'reset';
    let sends = 0;
    axios.post = async (url) => {
        const href = String(url);
        if (!href.includes('messages.send')) throw new Error('unexpected ' + href);
        sends += 1;
        if (mode === 'reset') {
            const error = new Error('socket hang up');
            error.code = 'ECONNRESET';
            throw error;
        }
        if (mode === '911' && sends === 1) return { data: { error: { error_code: 911, error_msg: 'Keyboard format is invalid' } } };
        return { data: { response: sends } };
    };
    try {
        assert.equal(await vk.notify(-230706467, 'Баланс пополнен', '214554778'), false);
        assert.equal(sends, 1);
        mode = '911';
        sends = 0;
        assert.equal(await vk.notify(-230706467, 'Баланс пополнен', '214554778'), true);
        assert.equal(sends > 1, true);
    } finally {
        axios.post = original;
        if (saved.VK_GROUP_ID == null) delete process.env.VK_GROUP_ID;
        else process.env.VK_GROUP_ID = saved.VK_GROUP_ID;
        if (saved.VK_GROUP_TOKEN == null) delete process.env.VK_GROUP_TOKEN;
        else process.env.VK_GROUP_TOKEN = saved.VK_GROUP_TOKEN;
    }
});

test('runJob после успешного gen.run не возвращает кредиты при отказе ВК', async () => {
    const db = require('./db');
    const brat = require('../ai_plugins/bratukha_plugin');
    const prev = {
        getUser: db.getUser,
        beginGenCharge: db.beginGenCharge,
        markGenSucceeded: db.markGenSucceeded,
        scheduleGenMark: db.scheduleGenMark,
        recordGeneration: db.recordGeneration,
        setCurrentModel: db.setCurrentModel,
        saveWork: db.saveWork,
        refundGenCharge: db.refundGenCharge,
        markGenRefundDue: db.markGenRefundDue,
        updateBalance: db.updateBalance,
        processRequest: brat.processRequest
    };
    const state = { provider: 0, charges: 0, refunds: 0, saves: 0, status: '' };
    db.getUser = async () => ({ blocked: false, balance: 100 });
    db.beginGenCharge = async () => {
        state.charges += 1;
        return { ok: true, created: true, status: 'open', balance: 70 };
    };
    db.markGenSucceeded = async () => {
        state.status = 'succeeded';
        return { ok: true, status: 'succeeded' };
    };
    db.scheduleGenMark = () => {};
    db.recordGeneration = async () => {};
    db.setCurrentModel = async () => {};
    db.updateBalance = async () => 70;
    db.markGenRefundDue = async () => {
        state.refunds += 1;
        return { ok: true, status: 'refund_due' };
    };
    db.refundGenCharge = async () => {
        state.refunds += 1;
        return { ok: true, status: 'refunded' };
    };
    db.saveWork = async () => {
        state.saves += 1;
        return state.saves;
    };
    brat.processRequest = async () => {
        state.provider += 1;
        return { type: 'audio', buffer: mp3Copy(11), extra: [mp3Copy(12)] };
    };
    try {
        await withDocs({ uploads: [400, 400] }, async (docs) => {
            await vk.runJob('refund-token', 90, 'music-refund-user', { modelKey: 'suno', prompt: 'песня', quality: 'song' });
            const text = summary(docs.sends);
            assert.equal(text.includes('Ваши композиции готовы'), true);
            assert.equal(text.includes('Прослушать и скачать их можно'), true);
            assert.equal(text.includes('Возврат'), false);
            assert.equal(docs.stats().upload, 0);
        });
        assert.equal(state.provider, 1);
        assert.equal(state.charges, 1);
        assert.equal(state.refunds, 0);
        assert.equal(state.status, 'succeeded');
        assert.equal(state.saves, 2);
    } finally {
        db.getUser = prev.getUser;
        db.beginGenCharge = prev.beginGenCharge;
        db.markGenSucceeded = prev.markGenSucceeded;
        db.scheduleGenMark = prev.scheduleGenMark;
        db.recordGeneration = prev.recordGeneration;
        db.setCurrentModel = prev.setCurrentModel;
        db.saveWork = prev.saveWork;
        db.refundGenCharge = prev.refundGenCharge;
        db.markGenRefundDue = prev.markGenRefundDue;
        db.updateBalance = prev.updateBalance;
        brat.processRequest = prev.processRequest;
    }
});

function restoreEnv(saved) {
    for (const key of Object.keys(saved)) {
        if (saved[key] == null) delete process.env[key];
        else process.env[key] = saved[key];
    }
}

function communityEnv(pairs) {
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2
    };
    delete process.env.VK_GROUP_ID;
    delete process.env.VK_GROUP_TOKEN;
    delete process.env.VK_GROUP_ID_2;
    delete process.env.VK_GROUP_TOKEN_2;
    if (pairs[0]) {
        process.env.VK_GROUP_ID = pairs[0].id;
        process.env.VK_GROUP_TOKEN = pairs[0].token;
    }
    if (pairs[1]) {
        process.env.VK_GROUP_ID_2 = pairs[1].id;
        process.env.VK_GROUP_TOKEN_2 = pairs[1].token;
    }
    return saved;
}

test('отказ video.save с кодом 5 отправляет документ и больше не вызывает video.save', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    const originalLog = console.log;
    console.error = (...args) => { logs.push(args.join(' ')); };
    console.log = (...args) => { logs.push(args.join(' ')); };
    const saved = communityEnv([{ id: '515000001', token: 'community-code5-key' }]);
    try {
        let saves = 0;
        const attachments = [];
        axios.post = async (url, body) => {
            const href = String(url);
            const params = typeof body === 'string' ? new URLSearchParams(body) : null;
            if (href.includes('video.save')) {
                saves += 1;
                return { data: { error: { error_code: 5, error_msg: 'Ошибка авторизации пользователя' } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc?sig=secret-code5' } } };
            if (href.includes('upload.example')) return { data: { file: 'abc' } };
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 41, owner_id: -515000001 } } } };
            if (href.includes('messages.send')) {
                attachments.push(params ? params.get('attachment') : '');
                return { data: { response: 1 } };
            }
            throw new Error('unexpected ' + href);
        };
        const buffer = Buffer.from('mp4');
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000001'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000001'), true);
        assert.equal(saves, 1);
        assert.equal(attachments.length, 2);
        assert.equal(attachments[0].startsWith('doc'), true);
        assert.equal(attachments[1].startsWith('doc'), true);
        const refusal = logs.filter(line => line.includes('не вставил видео'));
        assert.equal(refusal.length, 1);
        assert.match(refusal[0], /метод video\.save, \[5\] Ошибка авторизации пользователя, тип авторизация/);
        assert.equal(logs.some(line => line.includes('резерв документом отправлен')), true);
        logs.forEach(line => {
            assert.equal(line.includes('community-code5-key'), false);
            assert.equal(line.includes('sig=secret-code5'), false);
            assert.equal(line.includes('upload.example'), false);
        });
    } finally {
        axios.post = originalPost;
        console.error = originalError;
        console.log = originalLog;
        restoreEnv(saved);
    }
});

test('HTTP 504 загрузки видео повторяется и не блокирует video.save', { timeout: 15000 }, async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args) => { logs.push(args.join(' ')); };
    console.error = (...args) => { logs.push(args.join(' ')); };
    const saved = communityEnv([{ id: '515000002', token: 'community-504-key' }]);
    try {
        let saves = 0;
        let uploads = 0;
        const attachments = [];
        axios.post = async (url, body) => {
            const href = String(url);
            const params = typeof body === 'string' ? new URLSearchParams(body) : null;
            if (href.includes('video.save')) {
                saves += 1;
                return { data: { response: { upload_url: 'https://upload.example/video?sig=secret-504', video_id: 9, owner_id: -515000002 } } };
            }
            if (href.includes('upload.example')) {
                uploads += 1;
                if (uploads === 1) throw httpFail(504);
                return { data: { size: 1 } };
            }
            if (href.includes('messages.send')) {
                attachments.push(params ? params.get('attachment') : '');
                return { data: { response: 1 } };
            }
            throw new Error('unexpected ' + href);
        };
        const buffer = Buffer.from('mp4');
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000002'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000002'), true);
        assert.equal(saves, 2);
        assert.equal(uploads, 3);
        assert.equal(attachments[0], 'video-515000002_9');
        assert.equal(attachments[1], 'video-515000002_9');
        logs.forEach(line => {
            assert.equal(line.includes('community-504-key'), false);
            assert.equal(line.includes('sig=secret-504'), false);
            assert.equal(line.includes('upload.example'), false);
        });
    } finally {
        axios.post = originalPost;
        console.log = originalLog;
        console.error = originalError;
        restoreEnv(saved);
    }
});

test('ключ другого сообщества не блокируется отказом video.save', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const saved = communityEnv([
        { id: '515000003', token: 'community-blocked-key' },
        { id: '515000004', token: 'community-open-key' }
    ]);
    try {
        const saves = [];
        axios.post = async (url, body) => {
            const href = String(url);
            const params = typeof body === 'string' ? new URLSearchParams(body) : null;
            if (href.includes('video.save')) {
                const token = params ? params.get('access_token') : '';
                saves.push(token);
                if (token === 'community-blocked-key') return { data: { error: { error_code: 27, error_msg: 'Group authorization failed' } } };
                return { data: { response: { upload_url: 'https://upload.example/video', video_id: 3, owner_id: -515000004 } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) return { data: { file: 'abc' } };
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 8, owner_id: -515000003 } } } };
            if (href.includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + href);
        };
        const buffer = Buffer.from('mp4');
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000003'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000003'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000004'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000004'), true);
        assert.deepEqual(saves, [
            'community-blocked-key',
            'community-open-key',
            'community-open-key'
        ]);
    } finally {
        axios.post = originalPost;
        restoreEnv(saved);
    }
});

test('ECONNRESET у video.save не включает постоянную блокировку', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const saved = communityEnv([{ id: '515000005', token: 'community-reset-key' }]);
    try {
        let saves = 0;
        const attachments = [];
        axios.post = async (url, body) => {
            const href = String(url);
            const params = typeof body === 'string' ? new URLSearchParams(body) : null;
            if (href.includes('video.save')) {
                saves += 1;
                if (saves === 1) {
                    const error = new Error('socket hang up');
                    error.code = 'ECONNRESET';
                    throw error;
                }
                return { data: { response: { upload_url: 'https://upload.example/video', video_id: 12, owner_id: -515000005 } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example/video')) return { data: { size: 1 } };
            if (href.includes('upload.example')) return { data: { file: 'abc' } };
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 12, owner_id: -515000005 } } } };
            if (href.includes('messages.send')) {
                attachments.push(params ? params.get('attachment') : '');
                return { data: { response: 1 } };
            }
            throw new Error('unexpected ' + href);
        };
        const buffer = Buffer.from('mp4');
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000005'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000005'), true);
        assert.equal(saves, 2);
        assert.equal(attachments[0].startsWith('doc'), true);
        assert.equal(attachments[1], 'video-515000005_12');
    } finally {
        axios.post = originalPost;
        restoreEnv(saved);
    }
});

test('код 28 блокирует только свой ключ сообщества', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const saved = communityEnv([
        { id: '515000006', token: 'community-app-key' },
        { id: '515000007', token: 'community-other-key' }
    ]);
    try {
        const saves = [];
        axios.post = async (url, body) => {
            const href = String(url);
            const params = typeof body === 'string' ? new URLSearchParams(body) : null;
            if (href.includes('video.save')) {
                const token = params ? params.get('access_token') : '';
                saves.push(token);
                if (token === 'community-app-key') return { data: { error: { error_code: 28, error_msg: 'Application authorization failed' } } };
                return { data: { response: { upload_url: 'https://upload.example/video', video_id: 4, owner_id: -515000007 } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc' } } };
            if (href.includes('upload.example')) return { data: { file: 'abc' } };
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 6, owner_id: -515000006 } } } };
            if (href.includes('messages.send')) return { data: { response: 1 } };
            throw new Error('unexpected ' + href);
        };
        const buffer = Buffer.from('mp4');
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000006'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000007'), true);
        assert.equal(await vk.sendToUser(-230706467, buffer, 'video/mp4', 'ролик', '515000006'), true);
        const refusal = logs.filter(line => line.includes('515000006') && line.includes('не вставил видео'));
        assert.equal(refusal.length, 1);
        assert.match(refusal[0], /метод video\.save, \[28\] Application authorization failed, тип ключ приложения/);
        assert.deepEqual(saves, ['community-app-key', 'community-other-key']);
        logs.forEach(line => assert.equal(line.includes('community-app-key') || line.includes('community-other-key'), false));
    } finally {
        axios.post = originalPost;
        console.error = originalError;
        restoreEnv(saved);
    }
});

test('потерянный ответ messages.send не отправляет то же видео документом', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    const originalLog = console.log;
    console.error = (...args) => { logs.push(args.join(' ')); };
    console.log = (...args) => { logs.push(args.join(' ')); };
    const saved = communityEnv([{ id: '515000008', token: 'community-lost-send' }]);
    try {
        let saves = 0;
        let sends = 0;
        let docs = 0;
        axios.post = async (url, body) => {
            const href = String(url);
            if (href.includes('video.save')) {
                saves += 1;
                return { data: { response: { upload_url: 'https://upload.example/video?sig=lost-send', video_id: 21, owner_id: -515000008, access_key: 'secret-access' } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) {
                docs += 1;
                return { data: { response: { upload_url: 'https://upload.example/doc?sig=lost-doc' } } };
            }
            if (href.includes('upload.example')) return { data: { size: 1 } };
            if (href.includes('messages.send')) {
                sends += 1;
                const error = new Error('socket hang up');
                error.code = 'ECONNRESET';
                throw error;
            }
            throw new Error('unexpected ' + href);
        };
        assert.equal(await vk.sendToUser(-230706467, Buffer.from('mp4'), 'video/mp4', 'ролик', '515000008'), 'unknown');
        assert.equal(saves, 1);
        assert.equal(sends, 1);
        assert.equal(docs, 0);
        assert.equal(logs.some(line => line.includes('метод messages.send, результат не подтверждён')), true);
        assert.equal(logs.some(line => line.includes('отказ подтверждён')), false);
        assert.equal(logs.some(line => line.includes('резерв документом отправлен')), false);
        logs.forEach(line => {
            assert.equal(line.includes('community-lost-send'), false);
            assert.equal(line.includes('sig='), false);
            assert.equal(line.includes('secret-access'), false);
            assert.equal(line.includes('upload.example'), false);
        });
    } finally {
        axios.post = originalPost;
        console.error = originalError;
        console.log = originalLog;
        restoreEnv(saved);
    }
});

test('подтверждённый отказ messages.send отправляет видео документом один раз', async () => {
    const axios = require('axios');
    const originalPost = axios.post;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => { logs.push(args.join(' ')); };
    const saved = communityEnv([{ id: '515000009', token: 'community-send-refused' }]);
    try {
        let saves = 0;
        let uploads = 0;
        const sent = [];
        axios.post = async (url, body) => {
            const href = String(url);
            const params = typeof body === 'string' ? new URLSearchParams(body) : null;
            if (href.includes('video.save')) {
                saves += 1;
                return { data: { response: { upload_url: 'https://upload.example/video?sig=refused-send', video_id: 22, owner_id: -515000009 } } };
            }
            if (href.includes('docs.getMessagesUploadServer')) return { data: { response: { upload_url: 'https://upload.example/doc?sig=refused-doc' } } };
            if (href.includes('upload.example')) {
                uploads += 1;
                if (uploads === 1) return { data: { size: 1 } };
                return { data: { file: 'abc' } };
            }
            if (href.includes('docs.save')) return { data: { response: { doc: { id: 22, owner_id: -515000009 } } } };
            if (href.includes('messages.send')) {
                const attachment = params ? params.get('attachment') || '' : '';
                sent.push(attachment);
                if (attachment.startsWith('video')) return { data: { error: { error_code: 901, error_msg: 'message rejected' } } };
                return { data: { response: 1 } };
            }
            throw new Error('unexpected ' + href);
        };
        assert.equal(await vk.sendToUser(-230706467, Buffer.from('mp4'), 'video/mp4', 'ролик', '515000009'), true);
        assert.equal(saves, 1);
        assert.equal(sent.filter(item => item.startsWith('video')).length, 2);
        assert.equal(sent.filter(item => item.startsWith('doc')).length, 1);
        assert.equal(logs.some(line => line.includes('метод messages.send, код 901, отказ подтверждён')), true);
        assert.equal(logs.some(line => line.includes('результат не подтверждён')), false);
        logs.forEach(line => {
            assert.equal(line.includes('community-send-refused'), false);
            assert.equal(line.includes('sig='), false);
            assert.equal(line.includes('upload.example'), false);
        });
    } finally {
        axios.post = originalPost;
        console.error = originalError;
        restoreEnv(saved);
    }
});
function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

const READ_METHODS = new Set(['wall.getComments', 'wall.get']);
const WRITE_METHODS = ['wall.post', 'wall.edit', 'wall.pin', 'wall.createComment', 'wall.repost'];

function installLessonRead(options) {
    const axios = require('axios');
    const db = require('./db');
    const audit = require('./vk-audit');
    const originalPost = axios.post;
    const originalError = console.error;
    const saved = {
        VK_GROUP_ID: process.env.VK_GROUP_ID,
        VK_GROUP_TOKEN: process.env.VK_GROUP_TOKEN,
        VK_GROUP_ID_2: process.env.VK_GROUP_ID_2,
        VK_GROUP_TOKEN_2: process.env.VK_GROUP_TOKEN_2,
        VK_AUDIT_TOKEN: process.env.VK_AUDIT_TOKEN,
        getSettings: db.getSettings,
        setSetting: db.setSetting,
        readerTokens: audit.readerTokens,
        serviceToken: audit.serviceToken
    };
    process.env.VK_GROUP_ID = '214554778';
    process.env.VK_GROUP_TOKEN = 'club-read-token';
    process.env.VK_GROUP_ID_2 = '230706467';
    process.env.VK_GROUP_TOKEN_2 = 'other-community-token';
    delete process.env.VK_AUDIT_TOKEN;
    const logs = [];
    console.error = (...args) => { logs.push(args.join(' ')); };
    const seen = [];
    const allowed = new Set(['reader-stub', 'service-stub', 'club-read-token']);
    audit.readerTokens = () => options.readers || ['reader-stub'];
    audit.serviceToken = async () => options.service == null ? '' : options.service;
    db.getSettings = async (keys) => {
        const key = Array.isArray(keys) ? keys[0] : '';
        if (key === 'vk_lesson_pin_214554778') return { [key]: { postId: 20527, published: true } };
        if (key === 'vk_lesson_pin_999000111') return { [key]: { postId: 7, published: true } };
        return {};
    };
    db.setSetting = async () => {};
    axios.post = async (url, body) => {
        const href = String(url);
        const method = href.includes('/method/') ? href.split('/method/')[1] : '';
        const params = typeof body === 'string' ? new URLSearchParams(body) : null;
        const token = params ? params.get('access_token') : '';
        if (token && !allowed.has(token)) throw new Error('лишний ключ чтения');
        seen.push({ method, token });
        if (options.fail) return options.fail(method, token);
        return { data: { response: { items: [] } } };
    };
    return {
        logs,
        seen,
        restore() {
            axios.post = originalPost;
            console.error = originalError;
            db.getSettings = saved.getSettings;
            db.setSetting = saved.setSetting;
            audit.readerTokens = saved.readerTokens;
            audit.serviceToken = saved.serviceToken;
            const groups = Array.isArray(options.groups) ? options.groups : ['214554778', '999000111'];
            groups.forEach(id => vk.stopLessonWatch(id));
            vk.setLessonReadPauseMs(15 * 60 * 1000);
            if (saved.VK_GROUP_ID == null) delete process.env.VK_GROUP_ID;
            else process.env.VK_GROUP_ID = saved.VK_GROUP_ID;
            if (saved.VK_GROUP_TOKEN == null) delete process.env.VK_GROUP_TOKEN;
            else process.env.VK_GROUP_TOKEN = saved.VK_GROUP_TOKEN;
            if (saved.VK_GROUP_ID_2 == null) delete process.env.VK_GROUP_ID_2;
            else process.env.VK_GROUP_ID_2 = saved.VK_GROUP_ID_2;
            if (saved.VK_GROUP_TOKEN_2 == null) delete process.env.VK_GROUP_TOKEN_2;
            else process.env.VK_GROUP_TOKEN_2 = saved.VK_GROUP_TOKEN_2;
            if (saved.VK_AUDIT_TOKEN == null) delete process.env.VK_AUDIT_TOKEN;
            else process.env.VK_AUDIT_TOKEN = saved.VK_AUDIT_TOKEN;
        }
    };
}

test('постоянный отказ чтения ставит паузу и возобновляет опрос', async () => {
    let opened = false;
    const harness = installLessonRead({
        service: 'service-stub',
        fail(method) {
            if (!READ_METHODS.has(method)) return { data: { response: { items: [] } } };
            if (!opened) return { data: { error: { error_code: 27, error_msg: 'Group authorization failed' } } };
            return { data: { response: { items: [] } } };
        }
    });
    try {
        vk.setLessonReadPauseMs(200);
        vk.watchLessonPin('club-read-token', '214554778', { firstDelayMs: 0, pollMs: 30 });
        await wait(80);
        const first = harness.seen.filter(item => item.method === 'wall.getComments').length;
        assert.equal(first, 3);
        await wait(40);
        assert.equal(harness.seen.filter(item => item.method === 'wall.getComments').length, first);
        const refusal = harness.logs.filter(line => line.includes('Пауза этого метода'));
        assert.equal(refusal.filter(line => line.includes('wall.getComments')).length, 3);
        assert.equal(refusal.filter(line => line.includes('метод wall.get,')).length, 3);
        assert.equal(refusal.some(line => line.includes('метод wall.getComments') && line.includes('тип ключа читатель') && line.includes('код 27')), true);
        assert.equal(refusal.some(line => line.includes('тип ключа сервисный')), true);
        assert.equal(refusal.some(line => line.includes('тип ключа сообщество')), true);
        harness.logs.forEach(line => {
            assert.equal(line.includes('reader-stub'), false);
            assert.equal(line.includes('service-stub'), false);
            assert.equal(line.includes('club-read-token'), false);
            assert.equal(line.includes('other-community-token'), false);
        });
        opened = true;
        await wait(280);
        assert.equal(harness.seen.filter(item => item.method === 'wall.getComments').length > first, true);
        WRITE_METHODS.forEach(method => assert.equal(harness.seen.some(item => item.method === method), false));
    } finally {
        harness.restore();
    }
});

test('сетевой сбой чтения не отключает наблюдатель', async () => {
    let opened = false;
    const harness = installLessonRead({
        fail(method) {
            if (opened || !READ_METHODS.has(method)) return { data: { response: { items: [] } } };
            const error = new Error('socket hang up');
            error.code = 'ECONNRESET';
            throw error;
        }
    });
    try {
        vk.watchLessonPin('club-read-token', '214554778', { firstDelayMs: 0, pollMs: 40 });
        await wait(50);
        const during = harness.seen.filter(item => item.method === 'wall.getComments').length;
        assert.equal(during >= 2, true);
        await wait(80);
        assert.equal(harness.seen.filter(item => item.method === 'wall.getComments').length > during, true);
        assert.equal(harness.logs.some(line => line.includes('тип сеть') && line.includes('продолжит опрос')), true);
        harness.logs.forEach(line => {
            assert.equal(line.includes('reader-stub'), false);
            assert.equal(line.includes('club-read-token'), false);
        });
        opened = true;
        const mark = harness.seen.length;
        await wait(80);
        assert.equal(harness.seen.length > mark, true);
        WRITE_METHODS.forEach(method => assert.equal(harness.seen.some(item => item.method === method), false));
    } finally {
        harness.restore();
    }
});

test('пауза чтения одного ключа не блокирует другой ключ и другое сообщество', async () => {
    const harness = installLessonRead({
        fail(method, token) {
            if (method === 'wall.getComments' && token === 'reader-stub') {
                return { data: { error: { error_code: 5, error_msg: 'User authorization failed' } } };
            }
            return { data: { response: { items: [] } } };
        }
    });
    const lesson = require('./vk-lesson');
    const prevClub = lesson.isClub;
    lesson.isClub = (id) => {
        const clean = String(id || '').replace(/\D/g, '');
        return clean === '214554778' || clean === '999000111';
    };
    try {
        vk.setLessonReadPauseMs(60000);
        const first = await vk.loadLessonComments('club-read-token', '214554778');
        assert.equal(first.postId, 20527);
        const used = harness.seen.map(item => item.token);
        assert.equal(used.includes('reader-stub'), true);
        assert.equal(used.includes('club-read-token'), true);
        harness.seen.length = 0;
        await vk.loadLessonComments('club-read-token', '214554778');
        assert.deepEqual(harness.seen.map(item => item.token), ['club-read-token']);
        await vk.loadLessonComments('club-read-token', '999000111');
        assert.equal(harness.seen.some(item => item.token === 'reader-stub'), true);
        WRITE_METHODS.forEach(method => assert.equal(harness.seen.some(item => item.method === method), false));
    } finally {
        lesson.isClub = prevClub;
        harness.restore();
    }
});

test('отказ комментариев 15 и 27 не останавливает wall.get того же ключа', async () => {
    const harness = installLessonRead({
        service: 'service-stub',
        fail(method, token) {
            if (method === 'wall.getComments' && token === 'reader-stub') {
                return { data: { error: { error_code: 15, error_msg: 'Access denied' } } };
            }
            if (method === 'wall.getComments' && token === 'club-read-token') {
                return { data: { error: { error_code: 27, error_msg: 'Group authorization failed' } } };
            }
            if (method === 'wall.getComments' && token === 'service-stub') {
                return { data: { error: { error_code: 15, error_msg: 'Access denied' } } };
            }
            if (method === 'wall.get' && token !== 'club-read-token') {
                const error = new Error('socket hang up');
                error.code = 'ECONNRESET';
                throw error;
            }
            if (method === 'wall.get') return { data: { response: { items: [{ id: 20527, is_pinned: 1 }] } } };
            return { data: { response: { items: [] } } };
        }
    });
    try {
        vk.setLessonReadPauseMs(15 * 60 * 1000);
        await assert.rejects(() => vk.loadLessonComments('club-read-token', '214554778'));
        const wall = harness.seen.filter(item => item.method === 'wall.get').map(item => item.token);
        assert.equal(wall.includes('reader-stub'), true);
        assert.equal(wall.includes('service-stub'), true);
        assert.equal(wall.includes('club-read-token'), true);
        const commentPause = vk.lessonReadPauseLeft('214554778', 'reader-stub', 'wall.getComments');
        assert.equal(commentPause > 14 * 60 * 1000 && commentPause <= 15 * 60 * 1000, true);
        assert.equal(vk.lessonReadPauseLeft('214554778', 'reader-stub', 'wall.get'), 0);
        assert.equal(vk.lessonReadPauseLeft('214554778', 'club-read-token', 'wall.get'), 0);
        const stored = vk.lessonReadPauseCount();
        assert.equal(stored, 3);
        harness.seen.length = 0;
        for (let i = 0; i < 12; i += 1) await assert.rejects(() => vk.loadLessonComments('club-read-token', '214554778'));
        assert.equal(vk.lessonReadPauseCount(), stored);
        assert.equal(harness.seen.some(item => item.method === 'wall.getComments'), false);
        assert.equal(harness.seen.filter(item => item.method === 'wall.get' && item.token === 'reader-stub').length, 24);
        assert.equal(harness.seen.filter(item => item.method === 'wall.get' && item.token === 'club-read-token').length, 12);
        harness.logs.forEach(line => {
            assert.equal(line.includes('reader-stub'), false);
            assert.equal(line.includes('service-stub'), false);
            assert.equal(line.includes('club-read-token'), false);
        });
        WRITE_METHODS.forEach(method => assert.equal(harness.seen.some(item => item.method === method), false));
        vk.stopLessonWatch('214554778');
        assert.equal(vk.lessonReadPauseCount(), 0);
        vk.setLessonReadPauseMs(40);
        await assert.rejects(() => vk.loadLessonComments('club-read-token', '214554778'));
        assert.equal(vk.lessonReadPauseCount(), stored);
        await wait(60);
        harness.seen.length = 0;
        await assert.rejects(() => vk.loadLessonComments('club-read-token', '214554778'));
        assert.equal(harness.seen.some(item => item.method === 'wall.getComments' && item.token === 'reader-stub'), true);
        assert.equal(vk.lessonReadPauseCount(), stored);
    } finally {
        harness.restore();
    }
});

test('сетевой сбой не пишет паузу чтения', async () => {
    const harness = installLessonRead({
        fail(method) {
            if (!READ_METHODS.has(method)) return { data: { response: { items: [] } } };
            const error = new Error('socket hang up');
            error.code = 'ECONNRESET';
            throw error;
        }
    });
    try {
        await assert.rejects(() => vk.loadLessonComments('club-read-token', '214554778'));
        assert.equal(vk.lessonReadPauseCount(), 0);
        assert.equal(harness.seen.some(item => item.method === 'wall.get'), true);
        WRITE_METHODS.forEach(method => assert.equal(harness.seen.some(item => item.method === method), false));
    } finally {
        harness.restore();
    }
});

test('наблюдатель держит один таймер и останавливается без хвоста', async () => {
    const lesson = require('./vk-lesson');
    const prevClub = lesson.isClub;
    lesson.isClub = (id) => String(id || '').replace(/\D/g, '') === '999000333';
    const harness = installLessonRead({
        groups: ['999000333'],
        fail() {
            return { data: { response: { items: [] } } };
        }
    });
    try {
        const before = vk.lessonWatchTimerCount();
        vk.watchLessonPin('club-read-token', '999000333', { firstDelayMs: 50, pollMs: 50 });
        vk.watchLessonPin('club-read-token', '999000333', { firstDelayMs: 0, pollMs: 10 });
        assert.equal(vk.lessonWatchTimerCount(), before + 1);
        vk.stopLessonWatch('999000333');
        assert.equal(vk.lessonWatchTimerCount(), before);
        const mark = harness.seen.length;
        await wait(80);
        assert.equal(harness.seen.length, mark);
        WRITE_METHODS.forEach(method => assert.equal(harness.seen.some(item => item.method === method), false));
    } finally {
        lesson.isClub = prevClub;
        harness.restore();
    }
});

test('неизвестный исход не переключает сообщество, нулевой random_id не выдаётся', () => {
    assert.equal(vk.maySwitchSender({ stage: 'messages.send', code: 901 }, ''), false);
    assert.equal(vk.maySwitchSender({ stage: 'messages.send', code: 902 }, ''), false);
    assert.equal(vk.maySwitchSender({ stage: 'messages.send', code: 911 }, ''), false);
    assert.equal(vk.maySwitchSender({ stage: 'messages.send', code: 912 }, ''), true);
    assert.equal(vk.maySwitchSender({ stage: 'messages.send', code: 912 }, '214554778'), false);
    assert.equal(vk.sendUncertain({ stage: 'messages.send' }), true);
    assert.equal(vk.sendUncertain({ stage: 'messages.send', code: 901 }), false);
    assert.equal(vk.sendUncertain({ stage: 'postFile', code: 504 }), false);
    for (let i = 0; i < 20; i += 1) {
        const id = Number(vk.deliveryRandomId());
        assert.equal(id >= 1 && id <= 2147483646, true);
    }
});

test('незавершённый запрос одного сообщества не ловит кнопки другого', async () => {
    const db = require('./db');
    const axios = require('axios');
    const account = -424242;
    const moved = -424243;
    const previous = {
        post: axios.post,
        getVkDialog: db.getVkDialog,
        setVkDialog: db.setVkDialog,
        claimLegacyVkMode: db.claimLegacyVkMode,
        clearDonutSurvey: db.clearDonutSurvey,
        getCurrentModel: db.getCurrentModel,
        createTicket: db.createTicket
    };
    const dialogs = [];
    const tickets = [];
    let legacy = '';
    axios.post = async () => ({ data: { response: 1 } });
    db.getVkDialog = async () => '';
    db.setVkDialog = async (userId, groupId, mode) => { dialogs.push({ userId, groupId, mode }); };
    db.claimLegacyVkMode = async (userId) => {
        if (String(userId) !== String(moved)) return '';
        const mode = legacy;
        legacy = '';
        return mode;
    };
    db.clearDonutSurvey = async () => {};
    db.getCurrentModel = async () => 'nano-banana';
    db.createTicket = async (userId, name, text) => { tickets.push({ userId, text }); };
    try {
        assert.notEqual(vk.chatKey(account, '111'), vk.chatKey(account, '222'));
        await vk.reply('token', 10, account, '', { a: 'pack', p: 'pack_100' }, '111');
        assert.equal(vk.chatHolds(account, '111').pay, true);
        assert.equal(vk.chatHolds(account, '222').pay, false);
        await vk.reply('token', 10, account, '', { a: 'pay_back' }, '222');
        assert.equal(vk.chatHolds(account, '111').pay, true);
        assert.equal(vk.chatHolds(account, '222').pay, false);
        await vk.reply('token', 10, account, '', { a: 'pay_back' }, '111');
        assert.equal(vk.chatHolds(account, '111').pay, false);

        await vk.reply('token', 10, account, '', { a: 'admin' }, '111');
        assert.equal(vk.chatHolds(account, '111').admin, true);
        assert.equal(vk.chatHolds(account, '222').admin, false);
        await vk.reply('token', 10, account, '', { a: 'pay_back' }, '222');
        assert.equal(vk.chatHolds(account, '111').admin, true);
        await vk.reply('token', 11, account, 'привет', null, '111');
        assert.equal(tickets.length, 1);
        assert.equal(tickets[0].text, 'привет');
        await vk.reply('token', 11, account, '', null, '222');
        assert.equal(tickets.length, 1);
        assert.equal(dialogs.some(item => String(item.groupId) === '111' && item.mode === 'admin'), true);
        legacy = 'admin';
        await vk.reply('token', 12, moved, 'старое окно', null, '111');
        assert.equal(vk.chatHolds(moved, '111').admin, true);
        assert.equal(vk.chatHolds(moved, '222').admin, false);
        assert.equal(tickets.some(item => item.text === 'старое окно'), true);
        await vk.reply('token', 12, moved, '', null, '222');
        assert.equal(tickets.filter(item => item.userId === moved).length, 1);
    } finally {
        await vk.reply('token', 10, account, '', { a: 'pay_back' }, '111').catch(() => {});
        await vk.reply('token', 10, account, '', { a: 'pay_back' }, '222').catch(() => {});
        await vk.reply('token', 12, moved, '', { a: 'pay_back' }, '111').catch(() => {});
        axios.post = previous.post;
        db.getVkDialog = previous.getVkDialog;
        db.setVkDialog = previous.setVkDialog;
        db.claimLegacyVkMode = previous.claimLegacyVkMode;
        db.clearDonutSurvey = previous.clearDonutSurvey;
        db.getCurrentModel = previous.getCurrentModel;
        db.createTicket = previous.createTicket;
    }
});
