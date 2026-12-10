// Чистые куски админки: экран, вкладка, предупреждение об уходе и строка журнала.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.adminCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TAB_LABEL = {
    stats: 'Статистика',
    desk: 'Аналитика',
    auditdesk: 'Аудит',
    business: 'Сравнение',
    financeDesk: 'Финансы',
    links: 'Подключения',
    backup: 'Копии',
    users: 'Клиенты',
    ban: 'ЧС',
    tickets: 'Поддержка',
    broadcast: 'Рассылка',
    tpl: 'Шаблоны',
    models: 'Модели',
    packages: 'Пакеты',
    journal: 'Журнал',
    database: 'База данных',
    genfail: 'Сбои генерации',
    settings: 'Настройки',
    assist: 'Кафедра',
    home: 'Главная',
    rate: 'Рейтинг',
    shop: 'Магазин',
    donut: 'Донат'
  };
  const SYSTEM = ['genfail', 'journal', 'database', 'links', 'backup', 'settings'];
  const AI_GROUPS = [
    ['Обзор и аналитика', ['stats', 'desk', 'auditdesk', 'business']],
    ['Клиенты', ['users', 'ban']],
    ['Финансы', ['financeDesk', 'packages']],
    ['Нейросети', ['models', 'tpl']],
    ['Коммуникации', ['tickets', 'broadcast']],
    ['Система', SYSTEM]
  ];
  const ALL_GROUPS = [
    ['Обзор и аналитика', ['desk', 'business', 'auditdesk', 'stats']],
    ['Система', SYSTEM]
  ];
  const VK_GROUPS = [
    ['Обзор и аналитика', ['stats', 'desk', 'auditdesk', 'business']],
    ['Клиенты', ['users', 'ban']],
    ['Финансы', ['financeDesk', 'packages']],
    ['Нейросети', ['models', 'tpl']],
    ['Коммуникации', ['tickets', 'broadcast']],
    ['Сообщество', ['assist']],
    ['Система', SYSTEM]
  ];
  const HOME_GROUPS = [
    ['Обзор и аналитика', ['home', 'stats', 'desk', 'auditdesk', 'business']],
    ['Клиенты', ['users', 'ban']],
    ['Финансы', ['financeDesk', 'packages']],
    ['Нейросети', ['models', 'tpl']],
    ['Коммуникации', ['tickets', 'broadcast']],
    ['Сообщество', ['rate', 'shop', 'donut', 'assist']],
    ['Система', SYSTEM]
  ];
  const BANANA_ID = '233239057';
  const BANANA_GROUPS = [
    ['Обзор и аналитика', ['home', 'stats', 'desk', 'auditdesk', 'business']],
    ['Клиенты', ['users', 'ban']],
    ['Финансы', ['financeDesk', 'packages']],
    ['Нейросети', ['models', 'tpl']],
    ['Коммуникации', ['tickets', 'broadcast']],
    ['Сообщество', ['rate', 'shop']],
    ['Система', SYSTEM]
  ];

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function numId(value) {
    const text = String(value == null ? '' : value).trim();
    if (!/^-?\d+$/.test(text)) return null;
    const number = Number(text);
    return Number.isSafeInteger(number) ? number : null;
  }

  function copyGroups(groups) {
    return groups.map(group => [group[0], group[1].slice()]);
  }

  function groupsFor(place, home) {
    if (place === 'all') return copyGroups(ALL_GROUPS);
    if (place === 'vk' && String(home || '') === BANANA_ID) return copyGroups(BANANA_GROUPS);
    if (place === 'vk' && /^\d+$/.test(String(home || ''))) return copyGroups(HOME_GROUPS);
    if (place === 'vk') return copyGroups(VK_GROUPS);
    return copyGroups(AI_GROUPS);
  }

  function tabsFor(place, home) {
    const keys = [];
    groupsFor(place, home).forEach(group => group[1].forEach(key => keys.push(key)));
    return keys;
  }

  function tabLabel(key) {
    return TAB_LABEL[key] || key;
  }

  const TG_TABS = tabsFor('tg', '');
  const VK_TABS = tabsFor('vk', 'shared');
  const HOME_TABS = tabsFor('vk', '1');

  function tabFromHash(hash, place, home) {
    const name = String(hash || '').replace(/^#/, '').split('&')[0];
    const allowed = tabsFor(place, home);
    if (allowed.indexOf(name) >= 0) return name;
    return place === 'vk' && /^\d+$/.test(String(home || '')) ? 'home' : 'stats';
  }

  function restorePlace(opts) {
    const input = opts || {};
    if (!input.tokenOk) return { mode: 'door' };
    if (input.door === 'tg' || input.door === 'vk') return { mode: 'door-param', door: input.door };
    if (input.place === 'tg') return { mode: 'cabinet', place: 'tg', home: '', tab: tabFromHash(input.hash, 'tg', '') };
    if (input.place === 'vk') {
      if (input.home === 'shared') return { mode: 'cabinet', place: 'vk', home: 'shared', tab: tabFromHash(input.hash, 'vk', 'shared') };
      const homes = input.homes || [];
      const known = input.home && homes.some((item) => String(item.id) === String(input.home));
      if (known) return { mode: 'cabinet', place: 'vk', home: String(input.home), tab: tabFromHash(input.hash, 'vk', input.home) };
      return { mode: 'communities' };
    }
    return { mode: 'door' };
  }

  function guardDirty(dirty) {
    return { warn: !!dirty };
  }

  function adminWho(who) {
    const raw = who && typeof who === 'object' ? String(who.sub || '') : String(who || '');
    if (raw === 'password' || !/^\d{1,20}$/.test(raw)) return 'пароль';
    return raw;
  }

  function scrub(value) {
    return String(value == null ? '' : value)
      .replace(/bearer\s+\S+/gi, 'bearer …')
      .replace(/(password|token|secret|initData|init_data)\s*[:=]\s*\S+/gi, '$1 …')
      .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '…')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
  }

  function adminLine(who, action, target, detail) {
    const parts = ['админ ' + adminWho(who), scrub(action)];
    const over = scrub(target);
    const extra = scrub(detail);
    if (over) parts.push(over);
    if (extra) parts.push(extra);
    return parts.join(' · ').slice(0, 500);
  }

  return {
    TG_TABS, VK_TABS, HOME_TABS,
    esc, numId, groupsFor, tabLabel, tabsFor, tabFromHash, restorePlace, guardDirty, adminWho, scrub, adminLine
  };
});
