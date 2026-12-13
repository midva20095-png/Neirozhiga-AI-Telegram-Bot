(function(){
'use strict';
let current = null;
function hasVkAccount() {
  return isVk() && me && /^-[1-9]\d*$/.test(String(me.user_id)) && !!authHeaders()['X-User-Token'];
}
if (typeof viewCab === 'function') {
  const plainCab = viewCab;
  viewCab = function(){
    const html = plainCab();
    if (!hasVkAccount() || me.blocked || html.includes('data-ny-academy')) return html;
    return html + '<button type="button" class="cabrow" data-ny-academy>Кафедра НЕЙРОЯГА AI</button>';
  };
}
const messages = {
  subscription_required: 'Кафедра доступна подписчикам сообщества НейроЯга.',
  membership_unavailable: 'Не удалось проверить подписку. Повторите попытку.',
  account_unavailable: 'Доступ к аккаунту ограничен.',
  vk_only: 'Откройте кабинет ВКонтакте.',
  auth_required: 'Откройте кабинет заново.',
  academy_unavailable: 'Сервис временно недоступен.',
  content_unavailable: 'Сервис временно недоступен.',
  content_busy: 'Сервис временно недоступен.',
  academy_busy: 'Сервис временно недоступен.',
  progress_too_large: 'Не удалось сохранить прогресс. Повторите попытку.'
};
function say(s, text) { s.status.textContent = text; }
function request(s, url, options) {
  const headers = authHeaders();
  if (String(me && me.user_id) !== s.account || !s.token || headers['X-User-Token'] !== s.token) {
    throw new Error('Аккаунт изменился. Закройте и откройте Кафедру заново.');
  }
  const ctrl = new AbortController();
  s.controllers.push(ctrl);
  const timer = setTimeout(function(){ ctrl.abort(); }, 20000);
  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    const at = s.controllers.indexOf(ctrl);
    if (at >= 0) s.controllers.splice(at, 1);
  }
  function read(method, response) {
    return Promise.resolve(response[method]()).then(function(value){ finish(); return value; }, function(error){ finish(); throw error; });
  }
  const next = Object.assign({}, options || {}, { headers: headers, signal: ctrl.signal });
  return fetch(url, next).then(function(response){
    if (!response.ok) {
      return read('json', response).catch(function(){ return {}; }).then(function(data){
        finish();
        const error = new Error(messages[data.error] || 'Не удалось выполнить запрос. Повторите попытку.');
        error.conflict = response.status === 409;
        throw error;
      });
    }
    const text = response.text.bind(response);
    const json = response.json.bind(response);
    response.text = function(){ return read('text', { text: text }); };
    response.json = function(){ return read('json', { json: json }); };
    return response;
  }, function(error){
    finish();
    throw error;
  });
}
function unlisten() {
  window.removeEventListener('message', onMessage);
  window.removeEventListener('beforeunload', onLeave);
}
function close(s, force) {
  if (current !== s) return;
  if (!force && s.dirty) {
    if (s.closeConfirm) return;
    s.closeConfirm = true;
    say(s, 'Есть несохранённый прогресс. Закрыть Кафедру?');
    const yes = document.createElement('button');
    const no = document.createElement('button');
    yes.textContent = 'Закрыть без сохранения';
    no.textContent = 'Остаться';
    yes.type = no.type = 'button';
    s.status.after(yes, no);
    yes.onclick = function(){ close(s, true); };
    no.onclick = function(){ s.closeConfirm = false; yes.remove(); no.remove(); say(s, ''); };
    return;
  }
  s.controllers.splice(0).forEach(function(ctrl){ ctrl.abort(); });
  current = null;
  unlisten();
  s.root.remove();
  if (s.button) s.button.focus();
}
async function load(s) {
  if (s.loading) return;
  s.loading = true;
  s.retry.hidden = true;
  s.frame.hidden = true;
  say(s, 'Открываю Кафедру…');
  try {
    const pair = await Promise.all([request(s, '/api/academy/content'), request(s, '/api/academy/progress')]);
    const html = await pair[0].text();
    const data = await pair[1].json();
    if (current !== s) return;
    if (!html.includes('<!--NY_ACADEMY_BOOT-->') || !Number.isSafeInteger(data.revision) || !data.state) {
      throw new Error('Некорректный ответ сервера.');
    }
    const boot = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    s.frame.srcdoc = html.replace('<!--NY_ACADEMY_BOOT-->', function(){
      return '<script>window.__academyBoot=' + boot + ';<\/script>';
    });
    s.dirty = false;
    s.frame.hidden = false;
    say(s, '');
  } catch (error) {
    if (current === s) { say(s, error.message); s.retry.hidden = false; }
  } finally {
    s.loading = false;
  }
}
function open(button) {
  if (current) return;
  if (!hasVkAccount()) return;
  const root = document.createElement('div');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Кафедра НЕЙРОЯГА AI');
  root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#10091d;color:white;display:flex;flex-direction:column;';
  root.innerHTML = '<div style="display:flex;align-items:center;gap:8px;padding:8px;flex-wrap:wrap"><button type="button" class="cabrow" data-academy-close style="width:auto;margin:0">← Кабинет</button><span role="status"></span><button type="button" data-academy-retry hidden>Повторить</button></div><iframe title="Кафедра НейроЯга AI" sandbox="allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox" style="border:0;width:100%;flex:1;min-height:0" hidden></iframe>';
  const s = {
    root: root,
    button: button,
    account: String(me.user_id),
    token: authHeaders()['X-User-Token'],
    frame: root.querySelector('iframe'),
    status: root.querySelector('[role=status]'),
    retry: root.querySelector('[data-academy-retry]'),
    dirty: false,
    loading: false,
    controllers: []
  };
  current = s;
  root.querySelector('[data-academy-close]').onclick = function(){ close(s); };
  s.retry.onclick = function(){ load(s); };
  document.body.append(root);
  window.addEventListener('message', onMessage);
  window.addEventListener('beforeunload', onLeave);
  root.querySelector('[data-academy-close]').focus();
  if (me.blocked) { say(s, messages.account_unavailable); return; }
  load(s);
}
function onClick(event) {
  const button = event.target && event.target.closest && event.target.closest('[data-ny-academy]');
  if (!button) return;
  event.preventDefault();
  open(button);
}
async function onMessage(event) {
  const s = current;
  if (!s || event.source !== s.frame.contentWindow || event.origin !== 'null' || !event.data || typeof event.data !== 'object') return;
  const data = event.data;
  if (data.type === 'ny-academy-dirty') { s.dirty = data.dirty === true; return; }
  if (data.type === 'ny-academy-reload') { if (!s.loading) load(s); return; }
  if (data.type !== 'ny-academy-save' || !Number.isSafeInteger(data.id) || !Number.isSafeInteger(data.revision) || !data.state) return;
  const target = event.source;
  let result;
  try {
    const response = await request(s, '/api/academy/progress', { method: 'POST', body: JSON.stringify({ revision: data.revision, state: data.state }) });
    const saved = await response.json();
    result = { ok: true, revision: saved.revision };
  } catch (error) {
    result = { ok: false, conflict: !!error.conflict, message: error.message };
  }
  if (current === s && s.frame.contentWindow === target) target.postMessage({ type: 'ny-academy-result', id: data.id, ok: result.ok, conflict: result.conflict, revision: result.revision, message: result.message }, '*');
}
function onLeave(event) {
  if (current && current.dirty) { event.preventDefault(); event.returnValue = ''; }
}
document.addEventListener('click', onClick);
})();
