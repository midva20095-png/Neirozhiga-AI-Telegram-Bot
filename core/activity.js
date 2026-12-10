// Баллы активности ВК. Месяц считается по Москве, с первого числа.
// Лайк, комментарий и репост — только на стене сообщества. Запрос — удачная генерация бота.

const POINTS = { like: 3, comment: 6, repost: 10, bot: 1 };

function rulesText() {
    return `Лайк — ${POINTS.like}. Комментарий — ${POINTS.comment}. Репост — ${POINTS.repost}. Запрос боту — ${POINTS.bot}.`;
}

function postIdFromKey(objectKey) {
    const match = /^(?:post|comment|repost):(\d+)/.exec(String(objectKey || ''));
    return match ? Number(match[1]) : 0;
}

function postsInRange(posts, start, end) {
    const from = start instanceof Date ? Math.floor(start.getTime() / 1000) : 0;
    const to = end instanceof Date ? Math.floor(end.getTime() / 1000) : 0;
    const list = [];
    const seen = new Set();
    for (const post of posts || []) {
        const id = Number(post && post.id);
        const date = Number(post && post.date);
        if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
        if (!Number.isInteger(date) || date < from || date >= to) continue;
        seen.add(id);
        list.push({ id, date });
    }
    return list;
}
const MOSCOW = 3 * 60 * 60 * 1000;

function weekRange(now) {
    const date = now instanceof Date ? now : new Date();
    const moscow = new Date(date.getTime() + MOSCOW);
    const weekday = moscow.getUTCDay();
    const back = (weekday + 6) % 7;
    const startUtc = Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth(), moscow.getUTCDate() - back) - MOSCOW;
    const start = new Date(startUtc);
    const end = new Date(startUtc + 7 * 24 * 60 * 60 * 1000);
    const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long' });
    const last = new Date(end.getTime() - 1);
    return { start, end, label: `${fmt.format(start)} — ${fmt.format(last)}` };
}

function previousWeek(now) {
    const current = weekRange(now);
    return weekRange(new Date(current.start.getTime() - 60 * 60 * 1000));
}

function shouldPublishWeek(now) {
    const date = now instanceof Date ? now : new Date();
    const moscow = new Date(date.getTime() + MOSCOW);
    return moscow.getUTCDay() === 1 && moscow.getUTCHours() >= 9;
}

function monthRange(now) {
    const date = now instanceof Date ? now : new Date();
    const moscow = new Date(date.getTime() + MOSCOW);
    const start = new Date(Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth(), 1) - MOSCOW);
    const end = new Date(Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth() + 1, 1) - MOSCOW);
    const label = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', month: 'long', year: 'numeric' }).format(start);
    return { start, end, label };
}

function previousMonth(now) {
    const current = monthRange(now);
    return monthRange(new Date(current.start.getTime() - 60 * 60 * 1000));
}

function shouldPublishMonth(now) {
    const date = now instanceof Date ? now : new Date();
    const moscow = new Date(date.getTime() + MOSCOW);
    return moscow.getUTCDate() === 1 && moscow.getUTCHours() >= 9;
}

function bonusGrants(rows, places, rest) {
    const tail = Math.max(0, Math.round(Number(rest) || 0));
    const top = (Array.isArray(places) ? places : []).map(item => {
        const value = Math.round(Number(item));
        return Number.isFinite(value) && value > 0 ? value : tail;
    });
    const grants = [];
    (Array.isArray(rows) ? rows : []).forEach((row, index) => {
        const amount = index < top.length ? top[index] : tail;
        const userId = String(row && row.userId || '');
        if (amount > 0 && userId) grants.push({ userId, amount, place: index + 1 });
    });
    return grants;
}

function communityId(groupId) {
    const n = Math.abs(Number(String(groupId || '').replace(/\D/g, '')));
    return n ? -n : 0;
}

function person(id) {
    const n = Number(id);
    return Number.isInteger(n) && n > 0 ? n : 0;
}

function parseCommunityActivity(update, groupId) {
    if (!update || !update.type) return null;
    const group = communityId(groupId);
    const obj = update.object || {};
    if (update.type === 'like_add' || update.type === 'like_remove') {
        const owner = Number(obj.object_owner_id);
        if (!group || owner !== group) return null;
        const vkId = person(obj.liker_id);
        const objectId = obj.object_id || obj.post_id;
        if (!vkId || !objectId) return null;
        return {
            vkId,
            kind: 'like',
            objectKey: `${obj.object_type || 'post'}:${objectId}`,
            remove: update.type === 'like_remove'
        };
    }
    if (update.type === 'wall_reply_new' || update.type === 'wall_reply_delete' || update.type === 'wall_reply_restore') {
        const raw = eventObject(update);
        const comment = raw.comment && typeof raw.comment === 'object' ? raw.comment : raw;
        const owner = Number(comment.post_owner_id || raw.post_owner_id || comment.owner_id || raw.owner_id || 0);
        if (owner && group && Math.abs(owner) !== Math.abs(group)) return null;
        const vkId = person(comment.from_id || raw.from_id || comment.user_id || raw.user_id);
        const nestedPost = comment.post && comment.post.id ? comment.post.id : (raw.post && raw.post.id);
        const postId = Number(comment.post_id || raw.post_id || nestedPost || 0);
        const commentId = comment.id || raw.id || comment.comment_id || raw.comment_id;
        if (!vkId || !commentId || !postId) return null;
        return {
            vkId,
            kind: 'comment',
            objectKey: `comment:${postId}:${commentId}`,
            remove: update.type === 'wall_reply_delete'
        };
    }
    if (update.type === 'wall_repost') {
        const vkId = person(obj.from_id);
        if (!vkId) return null;
        const copy = Array.isArray(obj.copy_history) ? obj.copy_history[0] : null;
        if (copy && group && Number(copy.owner_id) !== group) return null;
        const postId = copy ? copy.id : (obj.id || 0);
        return { vkId, kind: 'repost', objectKey: `repost:${postId}:${vkId}`, remove: false };
    }
    return null;
}

function eventObject(update) {
    const raw = update && update.object;
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') return parsed;
        } catch (error) {}
    }
    return {};
}

function sameWall(owner, group) {
    const left = Math.abs(Number(owner) || 0);
    const right = Math.abs(Number(group) || 0);
    if (!left || !right) return true;
    return left === right;
}

function readWallComment(update, groupId) {
    if (!update || update.type !== 'wall_reply_new') return null;
    const obj = eventObject(update);
    const comment = obj.comment && typeof obj.comment === 'object' ? obj.comment : obj;
    const fromId = Number(comment.from_id || obj.from_id || comment.user_id || obj.user_id);
    if (!Number.isInteger(fromId) || fromId === 0) return null;
    const group = communityId(groupId);
    if (fromId < 0 && !sameWall(fromId, group)) return null;
    const postOwner = Number(comment.post_owner_id || obj.post_owner_id || 0);
    const wallOwner = Number(comment.owner_id || obj.owner_id || 0);
    const owner = postOwner || (wallOwner < 0 ? wallOwner : 0);
    if (owner && !sameWall(owner, group)) return null;
    const nestedPost = comment.post && comment.post.id ? comment.post.id : (obj.post && obj.post.id);
    const postId = Number(comment.post_id || obj.post_id || nestedPost);
    const commentId = Number(comment.id || obj.id || comment.comment_id || obj.comment_id || comment.cid || obj.cid);
    const replyTo = Number(comment.reply_to_comment || obj.reply_to_comment || 0);
    if (!postId || !commentId) return null;
    return {
        fromId,
        postId,
        commentId,
        replyTo: Number.isInteger(replyTo) && replyTo > 0 ? replyTo : 0,
        text: String(comment.text || obj.text || '').trim()
    };
}

function wallCommentIssue(update, groupId) {
    if (!update || update.type !== 'wall_reply_new' || readWallComment(update, groupId)) return '';
    const obj = eventObject(update);
    const comment = obj.comment && typeof obj.comment === 'object' ? obj.comment : obj;
    const fromId = Number(comment.from_id || obj.from_id || comment.user_id || obj.user_id);
    if (!Number.isInteger(fromId) || fromId === 0) return 'нет автора';
    if (fromId < 0) return 'от имени сообщества';
    const postId = Number(comment.post_id || obj.post_id || (comment.post && comment.post.id) || (obj.post && obj.post.id));
    if (!postId) return 'нет номера записи';
    const commentId = Number(comment.id || obj.id || comment.comment_id || obj.comment_id);
    if (!commentId) return 'нет номера комментария';
    return 'чужая стена';
}

function readWallPost(update, groupId) {
    if (!update || update.type !== 'wall_post_new') return null;
    const obj = update.object || {};
    const post = obj.post && typeof obj.post === 'object' ? obj.post : obj;
    const group = communityId(groupId);
    const owner = Number(post.owner_id || obj.owner_id || 0);
    const fromId = Number(post.from_id || obj.from_id || 0);
    if (group && owner && owner !== group) return null;
    if (fromId && group && fromId !== group) return null;
    const postId = Number(post.id || obj.id || post.post_id);
    if (!postId) return null;
    return { postId, text: String(post.text || '').trim() };
}

function faceOf(user) {
    const id = Number(user && user.id);
    if (!Number.isInteger(id) || id <= 0) return null;
    const name = [user.first_name, user.last_name].map(part => String(part || '').trim()).filter(Boolean).join(' ');
    let photo = String(user.photo_200 || user.photo_100 || '').trim();
    if (!/^https:\/\/([a-z0-9-]+\.)?(userapi\.com|vk\.com|vkuser\.net)\//i.test(photo) || /camera_|deactivated|\/images\//i.test(photo)) photo = '';
    return { userId: String(-id), name: name || `ВК ${id}`, photo };
}

function present(row, face) {
    const id = String(row.user_id);
    const num = id.replace(/^-/, '');
    const raw = String(row.username || '').trim();
    const stored = raw && raw !== `vk:${num}` ? raw.replace(/^@/, '') : '';
    const faceName = face && face.name && face.name !== `ВК ${num}` ? String(face.name).trim() : '';
    const photo = face && face.photo ? String(face.photo) : '';
    return {
        userId: id,
        name: faceName || stored || `ВК ${num}`,
        photo,
        points: Number(row.points) || 0,
        likes: Number(row.likes) || 0,
        comments: Number(row.comments) || 0,
        reposts: Number(row.reposts) || 0,
        bot: Number(row.bot) || 0
    };
}

function formatRating(rows, meId, range) {
    const lines = [
        `Рейтинг · ${range.label}`,
        rulesText(),
        'Лайк, комментарий и репост считаются только на постах этого месяца. Записи прошлых месяцев не входят.',
        'В первый день месяца баллы начинаются заново. Приз получают первые три места.',
        'После закрытия месяца баллы становятся бонусами магазина. Текущий месяц в магазине не тратится.',
        ''
    ];
    if (!rows.length) {
        lines.push('В этом месяце пока тихо. Лайкайте записи сообщества, комментируйте, делайте репосты и пишите боту.');
    } else {
        rows.slice(0, 10).forEach((row, index) => {
            lines.push(`${index + 1}. ${row.name} — ${row.points} б.`);
            lines.push(`лайки ${row.likes} · комментарии ${row.comments} · репосты ${row.reposts} · бот ${row.bot}`);
        });
    }
    const place = rows.findIndex(row => String(row.userId) === String(meId));
    lines.push('');
    lines.push(place >= 0
        ? `Ваши баллы: ${rows[place].points}. Место: ${place + 1}.`
        : 'Вас пока нет в списке этого месяца.');
    return lines.join('\n').slice(0, 3500);
}

function prizePost(rows, range) {
    const lines = [
        `Призы месяца · ${range.label}`,
        'Приз получают первые три места.',
        ''
    ];
    const list = (Array.isArray(rows) ? rows : []).slice(0, 3);
    if (!list.length) {
        lines.push('В этом месяце приз никому не начислен.');
    } else {
        list.forEach((row, index) => {
            const prize = Number(row.amount) > 0 ? `, приз ${Math.round(Number(row.amount))} кр.` : '';
            lines.push(`${index + 1}. ${row.name} — ${Math.round(Number(row.points) || 0)} б.${prize}`);
        });
    }
    if (range && range.end instanceof Date && range.end.getTime() <= Date.now()) {
        lines.push('');
        lines.push('Новый месяц уже начался, баллы считаются заново.');
    }
    return lines.join('\n').slice(0, 3500);
}

function wallSummary(rows, range) {
    return prizePost(rows, range);
}

const CREDIT_RATE = 10;

function quoteCredits(bonuses) {
    const asked = Math.max(0, Math.round(Number(bonuses) || 0));
    const credits = Math.floor(asked / CREDIT_RATE);
    const spend = credits * CREDIT_RATE;
    return { credits, spend, left: asked - spend };
}

function monthKey(value) {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value || '').slice(0, 10);
}

function planSpend(lots, amount) {
    let need = Math.round(Number(amount) || 0);
    if (need <= 0) return [];
    const takes = [];
    for (const lot of lots || []) {
        const free = Math.max(0, Math.round(Number(lot.points) || 0) - Math.round(Number(lot.spent) || 0));
        if (free <= 0) continue;
        const take = Math.min(free, need);
        takes.push({ month: monthKey(lot.month), amount: take });
        need -= take;
        if (need === 0) return takes;
    }
    return null;
}

function mergeRating(botRows, wallRows) {
    const map = new Map();
    function slot(id, username) {
        const key = String(id || '');
        if (!key) return null;
        if (!map.has(key)) {
            map.set(key, { user_id: key, username: username || '', likes: 0, comments: 0, reposts: 0, bot: 0, points: 0 });
        }
        const row = map.get(key);
        if (username && !row.username) row.username = username;
        return row;
    }
    for (const row of botRows || []) {
        const item = slot(row.user_id || row.userId, row.username);
        if (!item) continue;
        item.bot += Number(row.bot) || 0;
    }
    for (const row of wallRows || []) {
        const item = slot(row.user_id || row.userId, row.username);
        if (!item) continue;
        item.likes += Number(row.likes) || 0;
        item.comments += Number(row.comments) || 0;
        item.reposts += Number(row.reposts) || 0;
    }
    const list = [];
    for (const item of map.values()) {
        item.points = item.likes * POINTS.like + item.comments * POINTS.comment + item.reposts * POINTS.repost + item.bot * POINTS.bot;
        if (item.points > 0) list.push(item);
    }
    list.sort((a, b) => b.points - a.points || String(a.user_id).localeCompare(String(b.user_id)));
    return list;
}

function ratingAccount(value) {
    const n = Math.abs(Number(String(value || '').replace(/[^\d]/g, '')));
    return n ? String(-n) : '';
}

function withoutHidden(rows, hidden) {
    const skip = new Set((hidden || []).map(ratingAccount).filter(Boolean));
    return (Array.isArray(rows) ? rows : []).filter(row => !skip.has(ratingAccount(row.user_id || row.userId)));
}

function activityAction(hit, postInMonth) {
    if (!hit || !hit.kind || !hit.objectKey || !hit.vkId) return 'skip';
    if (hit.remove) return 'remove';
    if (!postInMonth) return 'skip';
    return 'record';
}

function reactionListComplete(state) {
    if (!state || state.failed) return false;
    if (state.shortPage) return true;
    const fetched = Number(state.fetched);
    const total = Number(state.total);
    return Number.isInteger(total) && total >= 0 && Number.isInteger(fetched) && fetched >= total;
}

function sameActivityPost(kind, objectKey, postId) {
    const key = String(objectKey || '');
    const post = String(postId || '').replace(/\D/g, '');
    if (!post) return false;
    if (kind === 'like') return key === `post:${post}`;
    if (kind === 'comment') return key.startsWith(`comment:${post}:`);
    if (kind === 'repost') return key.startsWith(`repost:${post}:`);
    return false;
}

function activityIdentity(kind, value, objectKey) {
    if (kind === 'comment') {
        const parts = String(objectKey || value || '').split(':');
        return parts.length > 2 ? parts[2].replace(/\D/g, '') : String(value || '').replace(/\D/g, '');
    }
    const digits = String(value || '').replace(/\D/g, '');
    return digits || '';
}

function syncPost(rows, groupId, kind, postId, freshIds, complete) {
    const group = String(groupId || '').replace(/\D/g, '');
    const fresh = [];
    const freshSet = new Set();
    for (const id of freshIds || []) {
        const key = activityIdentity(kind, id, kind === 'comment' ? `comment:${postId}:${id}` : '');
        if (!key || freshSet.has(key)) continue;
        freshSet.add(key);
        fresh.push(key);
    }
    const mine = (Array.isArray(rows) ? rows : []).filter(row =>
        String(row && row.groupId || '').replace(/\D/g, '') === group
        && row.kind === kind
        && sameActivityPost(kind, row.objectKey, postId)
    );
    const saved = new Set(mine.map(row => activityIdentity(kind, row.userId, row.objectKey)).filter(Boolean));
    const add = fresh.filter(id => !saved.has(id));
    if (!complete) return { add, remove: [] };
    const remove = mine.filter(row => !freshSet.has(activityIdentity(kind, row.userId, row.objectKey)));
    return { add, remove };
}

function freshIds(seen, ids) {
    const next = seen || new Set();
    const first = !seen;
    const fresh = [];
    for (const item of ids || []) {
        const id = Number(item && item.id ? item.id : item);
        if (!Number.isInteger(id) || id <= 0 || next.has(id)) continue;
        next.add(id);
        if (!first) fresh.push(id);
    }
    return { seen: next, fresh };
}

module.exports = {
    POINTS, rulesText, postIdFromKey, postsInRange, weekRange, previousWeek, shouldPublishWeek,
    monthRange, previousMonth, shouldPublishMonth, bonusGrants,
    parseCommunityActivity, readWallComment, wallCommentIssue, readWallPost,
    faceOf, present, formatRating, prizePost, wallSummary, mergeRating, ratingAccount, withoutHidden, freshIds,
    activityAction, reactionListComplete, sameActivityPost, syncPost,
    CREDIT_RATE, quoteCredits, planSpend
};
