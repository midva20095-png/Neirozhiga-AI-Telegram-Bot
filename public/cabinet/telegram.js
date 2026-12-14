/* Optional presentation layer. Host owns the account, controls, requests and state. */
(function () {
  'use strict';
  const available = () => tgOnly() && !inVkApp() && me && Number(me.user_id) > 0 &&
    !me.blocked && !me.error && !me.channel && !me.maintenance;
  if (!available() || window.nyCabinet) return;
  const account = String(me.user_id);
  const key = 'nyCabinet.v1.' + account;
  const covers = {main:'Город', ai:'Сфера', design:'Студия'};
  const walls = {orbit:'Орбиты', dusk:'Закат', night:'Ночь'};
  const has = (labels,id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(labels,id);
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(key)) || {}; } catch (_) {}
  let classic = prefs.classic === true;
  let cover = has(covers, prefs.cover) ? prefs.cover : 'main';
  let wall = has(walls, prefs.wall) ? prefs.wall : 'orbit';
  function save() {
    try { localStorage.setItem(key, JSON.stringify({classic, cover, wall})); } catch (_) {}
  }
  const svg = {
    crown:'M3 6l5 5 4-8 4 8 5-5-2 12H5ZM6 21h12',
    gen:'M10 3l2.5 6.5L19 12l-6.5 2.5L10 21l-2.5-6.5L1 12l6.5-2.5ZM19 2v6m-3-3h6M19 16v5m-2.5-2.5h5',
    tpl:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    hist:'M3 5h7l2 3h9v12H3zM3 11h18',
    cab:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2c0-7 16-7 16 0v2Z',
    help:'M7 20l-4 1 1-5a9 9 0 1 1 3 4ZM9.5 9a2.5 2.5 0 1 1 4 2c-1 .65-1.5 1-1.5 2.25M12 16h.01',
    text:'M4 4h16v13h-6l-4 4v-4H4ZM8 9h8M8 13h5',
    image:'M3 4h18v16H3zM3 16l5-5 5 5 3-3 5 5M16 8h.01',
    video:'M2 5h14v14H2zM16 10l6-4v12l-6-4',
    music:'M9 17V6l11-3v12M9 17a3.5 3 0 1 1-7 0 3.5 3 0 0 1 7 0ZM20 15a3.5 3 0 1 1-7 0 3.5 3 0 0 1 7 0Z',
    top:'M3 6h17v14H3ZM3 6l13-4v4m4 4h-6v5h6',
    models:'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4',
    palette:'M12 3a9 9 0 0 0 0 18c5 0-2-6 4-6 8 0 6-12-4-12ZM7 11h.1M10 7h.1M15 7h.1M18 11h.1'
  };
  const icon = id => '<svg width="22" height="22" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+svg[id]+'"/></svg>';
  const nav = {gen:'Создать', tpl:'Шаблоны', hist:'Работы', cab:'Профиль'};
  const tabs = document.getElementById('tabs');
  const top = document.querySelector('.app > .top');
  const balance = document.getElementById('bal');
  const view = document.getElementById('view');
  const root = document.documentElement;
  const buttons = {};
  const old = {};
  for (const b of tabs.querySelectorAll('button[data-t]')) {
    buttons[b.dataset.t] = b;
    old[b.dataset.t] = b.innerHTML;
  }
  const go = id => buttons[id].click();
  const control = (name, label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ny-' + name;
    b.setAttribute('aria-label', label);
    b.title = label;
    b.innerHTML = icon(name);
    return b;
  };
  const support = control('help', 'Помощь');
  const restore = control('palette', 'Включить оформление Кафедры');
  const marker = document.createElement('span');
  marker.className = 'ny-crown';
  marker.innerHTML = icon('crown');
  const wallet = document.createElement('button');
  wallet.type = 'button';
  wallet.className = 'ny-wallet';
  wallet.title = 'Баланс и пополнение';
  support.onclick = () => go('help');
  wallet.onclick = () => go('top');
  restore.onclick = () => {
    classic = false;
    save();
    paint();
    pinChatBar();
  };
  function unread(on) {
    support.classList.toggle('ny-unread', !!on);
    support.setAttribute('aria-label', on ? 'Помощь, новое сообщение' : 'Помощь');
  }
  function theme() {
    root.dataset.nyCover = cover;
    root.dataset.nyWall = wall;
    for (const b of view.querySelectorAll('[data-ny-option]')) {
      b.setAttribute('aria-pressed', String(b.value === (b.dataset.nyOption === 'cover' ? cover : wall)));
    }
  }
  function mount() {
    restore.remove();
    if (!wallet.isConnected) {
      balance.before(wallet);
      wallet.append(balance);
      top.prepend(marker);
      top.append(support);
      unread(buttons.help.querySelector('.sdot'));
      root.classList.add('ny-cabinet');
      tabs.setAttribute('aria-label','Разделы кабинета');
    }
    const current = tab === 'models' ? 'gen' : ['help','top'].includes(tab) ? 'cab' : tab;
    for (const [id,label] of Object.entries(nav)) {
      const b = buttons[id];
      if (!b.querySelector('svg')) b.innerHTML = icon(id) + '<span>'+label+'</span>';
      b.classList.toggle('on', id === current);
      if (id === current) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
    if (root.dataset.nyTab !== tab) window.scrollTo(0,0);
    root.dataset.nyTab = tab;
    theme();
  }
  function unmount() {
    restore.remove();
    if (!wallet.isConnected) return;
    wallet.replaceWith(balance);
    marker.remove();
    support.remove();
    root.classList.remove('ny-cabinet');
    delete root.dataset.nyCover;
    delete root.dataset.nyWall;
    delete root.dataset.nyTab;
    tabs.removeAttribute('aria-label');
    for (const id of Object.keys(nav)) {
      buttons[id].innerHTML = old[id];
      buttons[id].removeAttribute('aria-current');
    }
    paintTabs(tab, false);
  }
  const headings = {gen:'Что создадим сегодня?', tpl:'Шаблоны', hist:'Мои работы', cab:'Мой профиль', top:'Баланс', models:'Модели', help:'Помощь'};
  function poster(id) {
    const kicker = id === 'gen' ? 'ИИ-СТУДИЯ' : 'НЕЙРОЯГА AI';
    return '<div class="ny-poster"><div class="ny-kicker">'+kicker+'</div><h1>'+headings[id]+'</h1></div>';
  }
  function options(name, items, value) {
    return '<div class="ny-options">'+Object.entries(items).map(([k,label]) =>
      '<button type="button" data-ny-option="'+name+'" value="'+k+'" aria-pressed="'+(value === k)+'"><span class="ny-sample ny-'+k+'"></span>'+label+'</button>'
    ).join('')+'</div>';
  }
  function profile() {
    const links = {top:'Баланс и пополнение',hist:'Работы и история операций',models:'Все модели',help:'Помощь'};
    return '<div class="ny-links">'+Object.entries(links).map(([id,label]) =>
      '<button type="button" data-ny-link="'+id+'">'+icon(id)+label+'<span aria-hidden="true">›</span></button>').join('')+
      '</div><section class="ny-style"><h2>Обложка</h2>'+options('cover', covers, cover)+
      '<h2>Обои</h2>'+options('wall', walls, wall)+
      '<button type="button" class="ny-classic">'+icon('palette')+'Вернуть прежний вид</button></section>';
  }
  function home() {
    const feed = document.getElementById('chatfeed');
    const welcome = view.querySelector('.welcome');
    if (feed && !welcome) {
      if (!feed.querySelector('.ny-poster')) feed.insertAdjacentHTML('afterbegin', poster('gen'));
      return;
    }
    if (!welcome) return;
    const card = welcome.closest('.bubble');
    if (!card || card.classList.contains('ny-home')) return;
    card.classList.add('ny-home');
    card.insertAdjacentHTML('afterbegin', poster('gen'));
    const chips = welcome.querySelector('.quickchips');
    if (chips) {
      for (const b of chips.querySelectorAll('[data-quick]')) {
        const id = b.dataset.quick;
        if (id === 'image') b.textContent = 'Фото';
        if (svg[id]) b.insertAdjacentHTML('afterbegin',icon(id));
      }
      card.insertBefore(chips,welcome);
    }
    const picker = welcome.querySelector('#chatwelcome');
    if (!picker) return;
    welcome.replaceChildren(picker);
    welcome.insertAdjacentHTML('afterbegin','<h2>С чего начать?</h2><p>Выберите модель для своей задачи или возьмите готовый шаблон.</p>');
    welcome.insertAdjacentHTML('beforeend','<button type="button" data-ny-link="tpl">Взять шаблон '+icon('tpl')+'</button>');
  }
  function paintShell() {
    try {
      if (!available() || String(me.user_id) !== account) return unmount();
      if (classic) {
        unmount();
        if (!restore.isConnected) top.append(restore);
        return;
      }
      mount();
      if (!headings[tab]) return;
      if (tab === 'cab') view.innerHTML = profile();
      if (tab === 'gen' && document.body.classList.contains('chat-open')) return home();
      if (!document.body.classList.contains('sup-open') && !view.querySelector('.ny-poster')) {
        view.insertAdjacentHTML('afterbegin',poster(tab));
      }
    } catch (_) { unmount(); }
  }
  let editorRequested = false;
  function paint() {
    paintShell();
    if (classic || !root.classList.contains('ny-cabinet') || !available() || String(me.user_id) !== account) return;
    if (!editorRequested) {
      editorRequested = true;
      const script = document.createElement('script');
      script.src = '/cabinet/editor.js';
      document.head.appendChild(script);
    }
    // Draft support is optional. A storage or script failure must never block host navigation.
    if (window.nyCabinet.editor) {
      try { window.nyCabinet.editor(); } catch (_) {}
    }
  }
  view.addEventListener('click', event => {
    if (!root.classList.contains('ny-cabinet') || !available()) return;
    const b = event.target.closest('button');
    if (!b) return;
    if (['gen','hist','models','tpl','top','help'].includes(b.dataset.nyLink)) return go(b.dataset.nyLink);
    if (tab !== 'cab') return;
    if (b.classList.contains('ny-classic')) {
      classic = true;
      save();
      unmount();
      go('gen');
      return;
    }
    if (b.dataset.nyOption === 'cover' && has(covers,b.value)) cover = b.value;
    else if (b.dataset.nyOption === 'wall' && has(walls,b.value)) wall = b.value;
    else return;
    theme();
    save();
  });
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = '/cabinet/telegram.css';
  css.onload = () => {
    if (!available() || String(me.user_id) !== account) return;
    window.nyCabinet = {paint, unread};
    paint();
    pinChatBar();
  };
  document.head.appendChild(css);
})();
