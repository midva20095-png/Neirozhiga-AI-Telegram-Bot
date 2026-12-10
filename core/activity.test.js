require('./test-secrets');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const activity = require('./activity');

const GROUP = '230706467';
const CLUB = '214554778';
const BANANA = '233239057';

function likeEvent(type, group, postId) {
    return {
        type,
        object: { liker_id: 5, object_type: 'post', object_owner_id: -Number(group), object_id: postId }
    };
}

function storedPoints(events, group, postInMonth) {
    const rows = new Map();
    for (const event of events) {
        const hit = activity.parseCommunityActivity(event, group);
        const step = activity.activityAction(hit, postInMonth);
        if (!hit || step === 'skip') continue;
        const key = [group, hit.kind, hit.objectKey, hit.vkId].join('|');
        if (step === 'remove') rows.delete(key);
        else if (!rows.has(key)) rows.set(key, activity.POINTS[hit.kind] || 0);
    }
    let points = 0;
    for (const value of rows.values()) points += value;
    return points;
}

test('рейтинг складывает лайки и комментарии со стены с баллами бота', () => {
    const rows = activity.mergeRating(
        [{ user_id: '-5', username: 'Аня', bot: 2 }],
        [{ user_id: '-5', likes: 1, comments: 1, reposts: 0 }, { user_id: '-8', likes: 0, comments: 2, reposts: 0 }]
    );
    assert.equal(rows[0].user_id, '-8');
    assert.equal(rows[0].points, 12);
    assert.equal(rows[1].likes, 1);
    assert.equal(rows[1].comments, 1);
    assert.equal(rows[1].bot, 2);
    assert.equal(rows[1].points, 3 + 6 + 2);
});

test('в месяц входят только посты этого месяца', () => {
    const november = activity.monthRange(new Date('2026-11-16T12:00:00.000Z'));
    const novemberPost = Math.floor(new Date('2026-11-02T09:00:00.000Z').getTime() / 1000);
    const octoberPost = Math.floor(new Date('2026-10-15T09:00:00.000Z').getTime() / 1000);
    const posts = activity.postsInRange([
        { id: 11, date: novemberPost },
        { id: 4, date: octoberPost },
        { id: 11, date: novemberPost },
        { id: 0, date: novemberPost }
    ], november.start, november.end);
    assert.deepEqual(posts, [{ id: 11, date: novemberPost }]);
    assert.equal(activity.postIdFromKey('post:11'), 11);
    assert.equal(activity.postIdFromKey('comment:11:3'), 11);
    assert.equal(activity.postIdFromKey('repost:11:8'), 11);
    assert.equal(activity.postIdFromKey('bot:1'), 0);
});

test('месяц начинается первого числа по Москве и бонус считается по местам', () => {
    const november = activity.monthRange(new Date('2026-11-16T12:00:00.000Z'));
    assert.equal(november.start.toISOString(), '2026-10-31T21:00:00.000Z');
    assert.equal(november.end.toISOString(), '2026-11-30T21:00:00.000Z');
    assert.match(november.label, /ноябрь/i);
    const first = new Date('2026-12-01T06:00:00.000Z');
    assert.equal(activity.shouldPublishMonth(first), true);
    assert.equal(activity.shouldPublishMonth(new Date('2026-12-01T05:00:00.000Z')), false);
    assert.equal(activity.shouldPublishMonth(new Date('2026-11-16T12:00:00.000Z')), false);
    const prev = activity.previousMonth(first);
    assert.equal(prev.start.toISOString(), november.start.toISOString());
    const rows = [
        { userId: '-1' },
        { userId: '-2' },
        { userId: '-3' },
        { userId: '-4' }
    ];
    assert.deepEqual(activity.bonusGrants(rows, [100, 50], 10).map(item => item.amount), [100, 50, 10, 10]);
    assert.deepEqual(activity.bonusGrants(rows, [], 20).map(item => item.amount), [20, 20, 20, 20]);
    assert.deepEqual(activity.bonusGrants(rows, [], 0), []);
});

test('неделя начинается в понедельник по Москве', () => {
    const monday = activity.weekRange(new Date('2026-11-08T21:00:00.000Z'));
    assert.equal(monday.start.toISOString(), '2026-11-08T21:00:00.000Z');
    assert.equal(monday.end.toISOString(), '2026-11-15T21:00:00.000Z');
    const sunday = activity.weekRange(new Date('2026-11-08T20:59:00.000Z'));
    assert.equal(sunday.start.toISOString(), '2026-11-01T21:00:00.000Z');
    assert.match(monday.label, /ноября/);
});

test('лайк, комментарий и репост считаются только на стене сообщества', () => {
    const like = activity.parseCommunityActivity({
        type: 'like_add',
        object: { liker_id: 5, object_type: 'post', object_owner_id: -230706467, object_id: 9 }
    }, GROUP);
    assert.deepEqual(like, { vkId: 5, kind: 'like', objectKey: 'post:9', remove: false });
    assert.equal(activity.parseCommunityActivity({
        type: 'like_add',
        object: { liker_id: 5, object_owner_id: -1, object_id: 9 }
    }, GROUP), null);
    assert.equal(activity.parseCommunityActivity({
        type: 'like_add',
        object: { liker_id: -230706467, object_owner_id: -230706467, object_id: 9 }
    }, GROUP), null);
    const gone = activity.parseCommunityActivity({
        type: 'like_remove',
        object: { liker_id: 5, object_owner_id: -230706467, post_id: 9 }
    }, GROUP);
    assert.equal(gone.remove, true);
    assert.equal(gone.objectKey, 'post:9');
    const comment = activity.parseCommunityActivity({
        type: 'wall_reply_new',
        object: { from_id: 7, id: 3, post_id: 9, owner_id: -230706467 }
    }, GROUP);
    assert.deepEqual(comment, { vkId: 7, kind: 'comment', objectKey: 'comment:9:3', remove: false });
    assert.equal(activity.parseCommunityActivity({
        type: 'wall_reply_delete',
        object: { from_id: -4, id: 3, owner_id: -230706467 }
    }, GROUP), null);
    const repost = activity.parseCommunityActivity({
        type: 'wall_repost',
        object: { from_id: 8, copy_history: [{ owner_id: -230706467, id: 9 }] }
    }, GROUP);
    assert.deepEqual(repost, { vkId: 8, kind: 'repost', objectKey: 'repost:9:8', remove: false });
    assert.equal(activity.parseCommunityActivity({
        type: 'wall_repost',
        object: { from_id: 8, copy_history: [{ owner_id: -1, id: 9 }] }
    }, GROUP), null);
    assert.equal(activity.parseCommunityActivity({ type: 'message_new', object: {} }, GROUP), null);
    const nested = activity.parseCommunityActivity({
        type: 'wall_reply_new',
        object: { comment: { from_id: 9, id: 4, post_id: 8, owner_id: -230706467 } }
    }, GROUP);
    assert.equal(nested.objectKey, 'comment:8:4');
    const shifted = activity.parseCommunityActivity({
        type: 'wall_reply_new',
        object: { from_id: 7, id: 6, owner_id: 7, post_owner_id: 230706467, post: { id: 16047 } }
    }, GROUP);
    assert.equal(shifted && shifted.objectKey, 'comment:16047:6');
    assert.equal(shifted.vkId, 7);
    const hidden = activity.withoutHidden([
        { user_id: '-5', points: 3 },
        { user_id: '-8', points: 1 }
    ], ['5', '-5']);
    assert.deepEqual(hidden.map(row => row.user_id), ['-8']);
    const first = activity.freshIds(null, [5, 5, -1]);
    assert.deepEqual(first.fresh, []);
    const second = activity.freshIds(first.seen, [5, 6]);
    assert.deepEqual(second.fresh, [6]);
});

test('имя и аватар берутся из профиля ВК', () => {
    const face = activity.faceOf({
        id: 5,
        first_name: 'Анна',
        last_name: 'Смирнова',
        photo_200: 'https://sun1.userapi.com/impg/abc.jpg'
    });
    assert.deepEqual(face, { userId: '-5', name: 'Анна Смирнова', photo: 'https://sun1.userapi.com/impg/abc.jpg' });
    assert.equal(activity.faceOf({ id: 5, first_name: 'Анна', photo_100: 'https://vk.com/images/camera_100.png' }).photo, '');
    const row = activity.present({ user_id: '-5', username: 'vk:5', points: 1, likes: 1, comments: 0, reposts: 0, bot: 0 }, face);
    assert.equal(row.name, 'Анна Смирнова');
    assert.equal(row.photo, face.photo);
});

test('рейтинг показывает место и правила без служебных адресов', () => {
    const rows = [
        activity.present({ user_id: '-5', username: 'Аня', points: 8, likes: 1, comments: 1, reposts: 0, bot: 1 }),
        activity.present({ user_id: '-8', username: 'vk:8', points: 3, likes: 0, comments: 0, reposts: 1, bot: 0 })
    ];
    const text = activity.formatRating(rows, '-8', activity.weekRange(new Date('2026-11-14T12:00:00Z')));
    assert.match(text, /1\. Аня — 8 б\./);
    assert.match(text, /Ваши баллы: 3\. Место: 2\./);
    assert.match(text, /Лайк — 3/);
    assert.match(text, /Репост — 10/);
    assert.ok(activity.POINTS.repost > activity.POINTS.comment);
    assert.ok(activity.POINTS.comment > activity.POINTS.like);
    assert.ok(activity.POINTS.like > activity.POINTS.bot);
    assert.doesNotMatch(text, /https?:|vk\.com|error/i);
    const empty = activity.formatRating([], '-5', activity.weekRange(new Date('2026-11-14T12:00:00Z')));
    assert.match(empty, /пока тихо/);
    assert.match(empty, /Вас пока нет/);
});

test('итог недели публикуется в понедельник утром и не включает чужие комментарии', () => {
    const monday = new Date('2026-11-16T06:00:00.000Z');
    assert.equal(activity.shouldPublishWeek(monday), true);
    assert.equal(activity.shouldPublishWeek(new Date('2026-11-16T05:00:00.000Z')), false);
    assert.equal(activity.shouldPublishWeek(new Date('2026-11-14T12:00:00.000Z')), false);
    const prev = activity.previousWeek(monday);
    assert.equal(prev.start.toISOString(), '2026-11-08T21:00:00.000Z');
    assert.equal(prev.end.toISOString(), '2026-11-15T21:00:00.000Z');
    const text = activity.prizePost([
        { name: 'Анна', points: 30, amount: 100 },
        { name: 'Борис', points: 20, amount: 50 },
        { name: 'Вера', points: 10, amount: 30 },
        { name: 'Глеб', points: 5, amount: 0 }
    ], prev);
    assert.match(text, /1\. Анна — 30 б\., приз 100 кр\./);
    assert.match(text, /3\. Вера — 10 б\./);
    assert.doesNotMatch(text, /Глеб/);
    assert.match(text, /Новый месяц уже начался/);
    assert.doesNotMatch(text, /Ваши баллы|access_token|vk1\.a\./);
    assert.match(activity.prizePost([], prev), /приз никому не начислен/);
    assert.deepEqual(activity.quoteCredits(25), { credits: 2, spend: 20, left: 5 });
    assert.equal(activity.quoteCredits(9).credits, 0);
    assert.deepEqual(activity.planSpend([{ month: '2026-10-01', points: 12, spent: 10 }, { month: '2026-11-01', points: 30, spent: 0 }], 20), [
        { month: '2026-10-01', amount: 2 },
        { month: '2026-11-01', amount: 18 }
    ]);
    assert.equal(activity.planSpend([{ month: '2026-11-01', points: 5, spent: 0 }], 10), null);
    const own = activity.readWallComment({
        type: 'wall_reply_new',
        object: { from_id: -230706467, id: 3, post_id: 9, text: '#как сделать обложку?', owner_id: -230706467 }
    }, GROUP);
    assert.equal(own.text, '#как сделать обложку?');
    assert.equal(activity.parseCommunityActivity({
        type: 'wall_reply_new',
        object: { from_id: -230706467, id: 3, post_id: 9, owner_id: -230706467 }
    }, GROUP), null);
    const human = activity.readWallComment({
        type: 'wall_reply_new',
        object: { comment: { from_id: 7, id: 4, post_id: 9, text: 'сколько стоит?', owner_id: -230706467 } }
    }, GROUP);
    assert.equal(human.text, 'сколько стоит?');
    const shifted = activity.readWallComment({
        type: 'wall_reply_new',
        object: { from_id: 7, id: 6, text: 'обложка', owner_id: 7, post_owner_id: -230706467, post: { id: 16047 } }
    }, GROUP);
    assert.equal(shifted.postId, 16047);
    assert.equal(shifted.text, 'обложка');
    const positiveOwner = activity.readWallComment({
        type: 'wall_reply_new',
        object: { from_id: 7, id: 8, post_id: 16047, text: '#обложка', post_owner_id: 230706467 }
    }, GROUP);
    assert.equal(positiveOwner.text, '#обложка');
    assert.equal(activity.readWallComment({
        type: 'wall_reply_new',
        object: { from_id: -230706467, id: 9, post_id: 16047, text: '#урок', owner_id: -230706467 }
    }, GROUP).text, '#урок');
    assert.equal(activity.wallCommentIssue({
        type: 'wall_reply_new',
        object: { from_id: -1, id: 9, post_id: 16047, text: '#урок', owner_id: -230706467 }
    }, GROUP), 'от имени сообщества');
    assert.equal(activity.readWallPost({
        type: 'wall_post_new',
        object: { id: 11, owner_id: -230706467, from_id: 7, text: 'Новый урок' }
    }, GROUP), null);
    const lesson = activity.readWallPost({
        type: 'wall_post_new',
        object: { id: 12, owner_id: -230706467, from_id: -230706467, text: 'Новый урок по обложке' }
    }, GROUP);
    assert.equal(lesson.postId, 12);
});

test('поставленный и затем снятый лайк', () => {
    const added = likeEvent('like_add', BANANA, 15);
    const removed = likeEvent('like_remove', BANANA, 15);
    assert.equal(storedPoints([added], BANANA, true), activity.POINTS.like);
    assert.equal(storedPoints([added, removed], BANANA, true), 0);
    const gone = activity.parseCommunityActivity(removed, BANANA);
    assert.equal(activity.activityAction(gone, false), 'remove');
    assert.equal(gone.objectKey, 'post:15');
    const comment = activity.parseCommunityActivity({
        type: 'wall_reply_delete',
        object: { from_id: 5, id: 4, post_id: 15, owner_id: -Number(BANANA) }
    }, BANANA);
    assert.equal(activity.activityAction(comment, false), 'remove');
    assert.equal(comment.objectKey, 'comment:15:4');
    const saved = [
        { userId: '-5', groupId: BANANA, kind: 'like', objectKey: 'post:15' },
        { userId: '-5', groupId: BANANA, kind: 'comment', objectKey: 'comment:15:4' },
        { userId: '-5', groupId: BANANA, kind: 'repost', objectKey: 'repost:15:5' }
    ];
    assert.equal(activity.syncPost(saved, BANANA, 'like', 15, [], true).remove[0].objectKey, 'post:15');
    assert.equal(activity.syncPost(saved, BANANA, 'comment', 15, [], true).remove[0].objectKey, 'comment:15:4');
    assert.equal(activity.syncPost(saved, BANANA, 'repost', 15, [], true).remove[0].objectKey, 'repost:15:5');
    const vkSrc = fs.readFileSync(path.join(__dirname, 'vk.js'), 'utf8');
    const start = vkSrc.indexOf('async function noteActivity');
    const body = vkSrc.slice(start, vkSrc.indexOf('async function attachFaces'));
    assert.match(body, /activityAction/);
    assert.match(body, /step === 'remove'/);
});

test('пропущенное событие like_remove', () => {
    const saved = [{ userId: '-5', groupId: BANANA, kind: 'like', objectKey: 'post:15' }];
    const missed = activity.syncPost(saved, BANANA, 'like', 15, [], true);
    assert.equal(missed.remove.length, 1);
    assert.equal(missed.remove[0].userId, '-5');
    assert.deepEqual(missed.add, []);
    const shown = activity.mergeRating([], []);
    assert.equal(shown.length, 0);
});

test('повторное событие без дублирования баллов', () => {
    const added = likeEvent('like_add', BANANA, 15);
    assert.equal(storedPoints([added, added, added], BANANA, true), activity.POINTS.like);
    const again = activity.syncPost(
        [{ userId: '-5', groupId: BANANA, kind: 'like', objectKey: 'post:15' }],
        BANANA, 'like', 15, [5, 5, -5], true
    );
    assert.deepEqual(again.add, []);
    assert.deepEqual(again.remove, []);
    const shown = activity.mergeRating([], [{ user_id: '-5', likes: 1 }]);
    assert.equal(shown[0].likes, 1);
    assert.equal(shown[0].points, activity.POINTS.like);
});

test('ошибка VK API без потери данных', () => {
    const saved = [
        { userId: '-5', groupId: BANANA, kind: 'like', objectKey: 'post:15' },
        { userId: '-5', groupId: BANANA, kind: 'comment', objectKey: 'comment:15:4' },
        { userId: '-8', groupId: BANANA, kind: 'repost', objectKey: 'repost:15:8' }
    ];
    assert.deepEqual(activity.syncPost(saved, BANANA, 'like', 15, [], false).remove, []);
    assert.deepEqual(activity.syncPost(saved, BANANA, 'comment', 15, [], false).remove, []);
    assert.deepEqual(activity.syncPost(saved, BANANA, 'repost', 15, [], false).remove, []);
    assert.equal(activity.reactionListComplete({ failed: true, shortPage: true, fetched: 0, total: 0 }), false);
    assert.equal(activity.reactionListComplete({ failed: false, shortPage: false, fetched: 1000, total: 5000 }), false);
    assert.equal(activity.reactionListComplete({ failed: false, shortPage: true, fetched: 0, total: 0 }), true);
    assert.equal(activity.reactionListComplete({ failed: false, shortPage: false, fetched: 20, total: 20 }), true);
    const partial = activity.syncPost(saved, BANANA, 'like', 15, [8], false);
    assert.deepEqual(partial.remove, []);
    assert.deepEqual(partial.add, ['8']);
});

test('один пользователь в трёх сообществах без смешивания активности', () => {
    const rows = [
        { userId: '-5', groupId: GROUP, kind: 'like', objectKey: 'post:9' },
        { userId: '-5', groupId: CLUB, kind: 'like', objectKey: 'post:9' },
        { userId: '-5', groupId: BANANA, kind: 'like', objectKey: 'post:15' },
        { userId: '-5', groupId: BANANA, kind: 'like', objectKey: 'post:16' },
        { userId: '-5', groupId: BANANA, kind: 'bot', objectKey: 'bot:1' }
    ];
    const banana = activity.syncPost(rows, BANANA, 'like', 15, [], true);
    assert.equal(banana.remove.length, 1);
    assert.equal(banana.remove[0].groupId, BANANA);
    assert.equal(banana.remove[0].objectKey, 'post:15');
    assert.equal(activity.syncPost(rows, GROUP, 'like', 9, [5], true).remove.length, 0);
    assert.equal(activity.syncPost(rows, CLUB, 'like', 9, [], false).remove.length, 0);
    assert.equal(activity.sameActivityPost('like', 'post:15', 150), false);
    assert.equal(activity.sameActivityPost('comment', 'comment:150:4', 15), false);
    assert.equal(activity.sameActivityPost('bot', 'bot:1', 15), false);
});

test('соответствие рейтинга данным для начисления призов', () => {
    const saved = [
        { userId: '-5', groupId: BANANA, kind: 'like', objectKey: 'post:15' },
        { userId: '-5', groupId: BANANA, kind: 'bot', objectKey: 'bot:1' }
    ];
    const dropped = activity.syncPost(saved, BANANA, 'like', 15, [], true);
    assert.equal(dropped.remove.length, 1);
    const shown = activity.mergeRating([{ user_id: '-5', username: 'Аня', bot: 1 }], []).map(row => activity.present(row));
    const grants = activity.bonusGrants(shown, [100, 50, 30], 0);
    assert.equal(shown[0].likes, 0);
    assert.equal(shown[0].bot, 1);
    assert.equal(shown[0].points, activity.POINTS.bot);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].userId, shown[0].userId);
    assert.equal(grants[0].amount, 100);
    const kept = activity.mergeRating(
        [{ user_id: '-5', bot: 1 }],
        [{ user_id: '-5', likes: 1, comments: 0, reposts: 0 }]
    ).map(row => activity.present(row));
    const keptGrants = activity.bonusGrants(kept, [100], 0);
    assert.equal(kept[0].points, activity.POINTS.like + activity.POINTS.bot);
    assert.equal(keptGrants[0].userId, kept[0].userId);
    const server = fs.readFileSync(path.join(__dirname, '../ui_modules/webapp_server.js'), 'utf8');
    const prize = server.slice(server.indexOf("app.post('/api/admin/vk/rating-bonus'"), server.indexOf("app.get('/api/admin/vk/shop'"));
    assert.match(prize, /body\.period === 'current' \? \{ sync: true \}/);
    const vkSrc = fs.readFileSync(path.join(__dirname, 'vk.js'), 'utf8');
    assert.match(vkSrc.slice(vkSrc.indexOf('async function sealPreviousMonth'), vkSrc.indexOf('async function sendShop')), /reconcileClosedMonth/);
    assert.match(vkSrc.slice(vkSrc.indexOf('async function sealPreviousMonth'), vkSrc.indexOf('async function sendShop')), /monthSealed/);
    assert.match(vkSrc.slice(vkSrc.indexOf('async function publishWeeklyRatings'), vkSrc.indexOf('async function prepareCover')), /reconcileClosedMonth/);
});
