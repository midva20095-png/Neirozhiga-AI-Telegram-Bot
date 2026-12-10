(function(){
  const BANANA = '233239057';
  const pics = { chat: '', rate: '', shop: '' };
  let setupOpen = false;
  let opened = false;
  let note = '';
  let placing = false;

  function param(name){
    const search = new URLSearchParams(location.search).get(name);
    if (search) return search;
    const hash = new URLSearchParams((location.hash || '').replace(/^#/, '')).get(name);
    if (hash) return hash;
    const bag = window.__vkLaunch;
    if (bag && bag.sign && bag.vk_user_id && bag[name]) return String(bag[name]);
    return '';
  }
  function settingsLaunch(value){
    return String(value || '').indexOf('community_installed_app_settings') === 0;
  }
  function groupId(){
    return String(param('vk_group_id') || window.__vkGroup || '').replace(/\D/g, '');
  }
  function isAdmin(){
    const role = param('vk_viewer_group_role');
    return role === 'admin' || role === 'editor';
  }
  function wantsSettings(){
    return (settingsLaunch(param('vk_ref')) || settingsLaunch(param('ref'))) && isAdmin();
  }
  function coverKeys(id){
    return String(id || groupId()) === BANANA ? ['chat'] : ['chat', 'rate', 'shop'];
  }
  function launchFields(){
    const bag = {};
    function put(source){
      if (!source) return;
      if (typeof source.forEach === 'function' && typeof source.get === 'function') {
        source.forEach(function(value, key){
          if (key === 'sign' || key.indexOf('vk_') === 0) bag[key] = value == null ? '' : String(value);
        });
        return;
      }
      Object.keys(source).forEach(function(key){
        if (key === 'sign' || key.indexOf('vk_') === 0) bag[key] = source[key] == null ? '' : String(source[key]);
      });
    }
    put(window.__vkLaunch);
    put(new URLSearchParams(location.search));
    const hash = (location.hash || '').replace(/^#/, '');
    if (hash.indexOf('vk_user_id=') >= 0 || hash.indexOf('sign=') >= 0) put(new URLSearchParams(hash));
    return bag;
  }
  function post(msg){
    try {
      if (typeof window.__nyHost === 'function') { window.__nyHost(msg); return; }
    } catch (e) {}
    try { parent.postMessage(msg, '*'); } catch (e) {}
  }
  function mailOn(){
    try { return typeof window.nyWidgetMail === 'function' && !!window.nyWidgetMail(); }
    catch (e) { return false; }
  }
  function coverCode(groupId, ids){
    const group = String(groupId).replace(/\D/g, '');
    const chat = 'https://vk.com/write-' + group;
    const app = 'https://vk.com/app54901511_-' + group;
    const rows = [
      { title: 'Чат ИИ', button: 'Написать', cover_id: ids.chat, url: chat, button_url: chat, title_url: chat }
    ];
    if (group !== BANANA) {
      rows.push({ title: 'Рейтинг', button: 'Открыть', cover_id: ids.rate, url: app, button_url: app, title_url: app });
      rows.push({ title: 'Магазин', button: 'Открыть', cover_id: ids.shop, url: app, button_url: app, title_url: app });
    }
    return 'return ' + JSON.stringify({ title: 'НейроЯга', rows }) + ';';
  }
  function markup(){
    const banana = groupId() === BANANA;
    const cards = [
      ['chat', 'Чат ИИ', 'Написать'],
      ['rate', 'Рейтинг', 'Открыть'],
      ['shop', 'Магазин', 'Открыть']
    ].filter(function(row){ return !banana || row[0] === 'chat'; }).map(function(row){
      const src = pics[row[0]] || ('/widget/' + row[0] + '.jpg');
      return '<button type="button" class="banner" id="desk-'+row[0]+'"><img alt="'+row[1]+'" src="'+src+'"><span>'+row[2]+'</span></button>';
    }).join('');
    const gear = isAdmin()
      ? '<button type="button" class="sub" id="desk-setup">'+(setupOpen ? 'Скрыть настройки' : 'Настройки')+'</button>'
      : '';
    const setup = isAdmin() && setupOpen
      ? '<div class="setup">'+(banana
        ? '<p class="hint">Чат открывает переписку.</p>'+
          '<label class="filebtn">Своя картинка для чата<input type="file" accept="image/jpeg,image/png,image/webp" data-desk-cover="chat"></label>'
        : '<p class="hint">Чат открывает переписку. Рейтинг и магазин открывают это приложение.</p>'+
          '<label class="filebtn">Своя картинка для чата<input type="file" accept="image/jpeg,image/png,image/webp" data-desk-cover="chat"></label>'+
          '<label class="filebtn">Своя картинка для рейтинга<input type="file" accept="image/jpeg,image/png,image/webp" data-desk-cover="rate"></label>'+
          '<label class="filebtn">Своя картинка для магазина<input type="file" accept="image/jpeg,image/png,image/webp" data-desk-cover="shop"></label>')+
        '<button class="btn" id="desk-pin" type="button"'+(placing ? ' disabled' : '')+'>Поставить на страницу</button></div>'
      : '';
    const mail = mailOn();
    return '<button type="button" class="back" id="desk-back">Кабинет</button>'+
      '<div class="card"><div class="now">Кнопки на странице сообщества</div><div class="banners">'+cards+'</div>'+
      '<button type="button" id="door-sub" class="sub'+(mail ? ' on' : '')+'">'+(mail ? 'Вы подписаны' : 'Подписаться')+'</button>'+
      gear+setup+'<p id="submsg" class="hint"></p></div>';
  }
  function sheet(){
    let node = document.getElementById('ny-widget-desk');
    if (node) return node;
    if (!document.getElementById('ny-widget-desk-style')) {
      const css = document.createElement('style');
      css.id = 'ny-widget-desk-style';
      css.textContent = '#ny-widget-desk{position:fixed;inset:0;z-index:80;overflow:auto;background:#0b0614}#ny-widget-desk[hidden]{display:none!important}#ny-widget-desk .ny-widget-sheet{max-width:620px;margin:0 auto;padding:12px 12px 28px}';
      document.head.appendChild(css);
    }
    node = document.createElement('div');
    node.id = 'ny-widget-desk';
    node.hidden = true;
    document.body.appendChild(node);
    return node;
  }
  function say(text){
    note = text || '';
    try {
      const msg = document.getElementById('submsg');
      if (msg) msg.textContent = note;
    } catch (e) {}
  }
  function bindDesk(node){
    const back = node.querySelector('#desk-back');
    if (back) back.onclick = goBack;
    const gear = node.querySelector('#desk-setup');
    if (gear) gear.onclick = function(){
      if (!isAdmin()) return;
      setupOpen = !setupOpen;
      paint();
    };
    const pin = node.querySelector('#desk-pin');
    if (pin) pin.onclick = placeCovers;
    const sub = node.querySelector('#door-sub');
    if (sub) sub.onclick = function(){
      try { if (typeof window.nyWidgetToggleMail === 'function') window.nyWidgetToggleMail(); }
      catch (e) {}
    };
    const chat = node.querySelector('#desk-chat');
    if (chat) chat.onclick = function(){
      const id = groupId();
      const url = id ? 'https://vk.ru/write-' + id : '';
      if (!url) return;
      try { if (typeof window.nyWidgetOpen === 'function') window.nyWidgetOpen(url); }
      catch (e) {}
    };
    const rate = node.querySelector('#desk-rate');
    if (rate) rate.onclick = function(){ openSection('rate'); };
    const shop = node.querySelector('#desk-shop');
    if (shop) shop.onclick = function(){ openSection('shop'); };
    node.querySelectorAll('[data-desk-cover]').forEach(function(input){
      input.onchange = function(){ onCover(input); };
    });
  }
  function paint(){
    const node = sheet();
    node.hidden = false;
    node.innerHTML = '<div class="ny-widget-sheet">'+markup()+'</div>';
    const msg = node.querySelector('#submsg');
    if (msg) msg.textContent = note;
    bindDesk(node);
  }
  function open(opts){
    try {
      if (opts && opts.setup) setupOpen = true;
      paint();
      opened = true;
      return true;
    } catch (e) {
      opened = false;
      try {
        const node = document.getElementById('ny-widget-desk');
        if (node) {
          node.hidden = false;
          node.textContent = 'Кнопки сообщества не открылись.';
        }
      } catch (e2) {}
      return false;
    }
  }
  function close(){
    try {
      opened = false;
      const node = document.getElementById('ny-widget-desk');
      if (node) { node.hidden = true; node.innerHTML = ''; }
    } catch (e) {}
  }
  function goBack(){
    try {
      if (typeof window.nyWidgetBack === 'function') window.nyWidgetBack();
      else close();
    } catch (e) {}
  }
  function openSection(name){
    try { if (typeof window.nyWidgetSection === 'function') window.nyWidgetSection(name); }
    catch (e) {}
  }
  function onCover(input){
    const key = input.getAttribute('data-desk-cover');
    const file = input.files && input.files[0];
    if (!file || !key) return;
    if (file.size > 6 * 1024 * 1024) { say('Картинка слишком большая.'); return; }
    const reader = new FileReader();
    reader.onload = function(){
      const value = String(reader.result || '');
      if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,[a-z0-9+/=\s]+$/i.test(value)) {
        say('Нужна картинка JPEG, PNG или WebP.');
        return;
      }
      pics[key] = value;
      try { paint(); } catch (e) {}
    };
    reader.readAsDataURL(file);
  }
  function askCommunityToken(){
    return new Promise(function(resolve, reject){
      const timer = setTimeout(function(){
        window.removeEventListener('message', onMsg);
        reject(new Error('ВК не открыл разрешение. Откройте кабинет из сообщества.'));
      }, 20000);
      function onMsg(event){
        const data = event.data || {};
        if (data.type === 'ny-community-token' && data.token) {
          clearTimeout(timer);
          window.removeEventListener('message', onMsg);
          resolve(data.token);
        }
        if (data.type === 'ny-community-token-fail') {
          clearTimeout(timer);
          window.removeEventListener('message', onMsg);
          reject(new Error('Разрешите кнопки сообщества в окне ВК.'));
        }
      }
      window.addEventListener('message', onMsg);
      post({ type: 'ny-community-token', group_id: groupId() });
    });
  }
  function askWidgetPreview(groupId, code){
    return new Promise(function(resolve){
      let settled = false;
      const timer = setTimeout(function(){ finish({ shown: false, reason: 'ВК не открыл окно кнопок.' }); }, 120000);
      function finish(outcome){
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(outcome);
      }
      function onMsg(event){
        const data = event.data || {};
        if (data.type === 'ny-widget-fail') finish({ shown: false, reason: data.reason || 'ВК не установил кнопки.' });
        if (data.type === 'ny-widget-result') {
          if (data.result === true) finish({ shown: true });
          else finish({ shown: false, reason: 'Установка кнопок отменена.' });
        }
      }
      window.addEventListener('message', onMsg);
      post({ type: 'ny-widget-show', group_id: Number(groupId), code: code });
    });
  }
  async function placeCovers(){
    if (placing) return;
    placing = true;
    const pin = document.getElementById('desk-pin');
    if (pin) pin.disabled = true;
    say('Загружаю картинки…');
    try {
      const token = await askCommunityToken();
      const ids = {};
      const keys = coverKeys();
      const id = groupId();
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const r = await fetch('/api/vk/widget-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign(launchFields(), { name: key, token: token, image: pics[key] || '', group_id: id }))
        });
        const d = await r.json();
        if (!r.ok || !d.id) throw new Error(d.error || 'Картинка не загрузилась');
        ids[key] = d.id;
      }
      if (!id) {
        say('Откройте кабинет из этого сообщества и поставьте кнопки ещё раз.');
        return;
      }
      const code = coverCode(id, ids);
      say('Подтвердите кнопки в окне ВК.');
      const preview = await askWidgetPreview(id, code);
      if (!preview.shown) {
        say(preview.reason || 'ВК не открыл окно кнопок.');
        return;
      }
      const placed = await fetch('/api/vk/widget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign(launchFields(), { token: token, group_id: id, ids: ids, keep: true }))
      });
      const placedBody = await placed.json().catch(function(){ return {}; });
      if (!placed.ok || !placedBody.ok) throw new Error(placedBody.error || 'Ключ сообщества не сохранился.');
      say('Окно ВК показано. Кнопки на странице появятся после подтверждения в этом окне.');
    } catch (e) {
      say(e.message || 'Не удалось поставить кнопки.');
    } finally {
      placing = false;
      const live = document.getElementById('desk-pin');
      if (live) live.disabled = false;
    }
  }
  window.nyWidgetDesk = {
    open: open,
    close: close,
    markup: markup,
    coverCode: coverCode,
    coverKeys: coverKeys,
    wantsSettings: wantsSettings,
    isAdmin: isAdmin,
    state: function(){ return { open: opened, setup: setupOpen }; }
  };
})();
