const fs = require('fs');
const path = require('path');

const api = String(process.env.NY_API || 'https://neirozhiga-ai-telegram-bot-production-7ae5.up.railway.app').replace(/\/$/, '');
const root = path.join(__dirname, '..', 'public');
const buildDir = path.join(__dirname, 'build');

const host = `<script>
window.__nyApi = ${JSON.stringify(api)};
(function(){
  const orig = window.fetch;
  window.fetch = function(input, init){
    if (typeof input === 'string' && input.charAt(0) === '/' && input.charAt(1) !== '/') input = window.__nyApi + input;
    return orig.call(this, input, init);
  };
})();
if (window.vkBridge && vkBridge.subscribe && (window.AndroidBridge || (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.VKWebAppClose))) {
  var echoing = false;
  vkBridge.subscribe(function(event){
    if (echoing) return;
    var detail = event && event.detail ? event.detail : {};
    if (!detail.type || String(detail.type).indexOf('VKWebApp') !== 0) return;
    echoing = true;
    try {
      window.dispatchEvent(new MessageEvent('message', { data: { type: detail.type, data: detail.data || {} } }));
    } finally {
      echoing = false;
    }
  });
}
function vkSend(handler, params){
  if (window.vkBridge && vkBridge.send) {
    vkBridge.send(handler, params || {}).catch(function(){});
    return;
  }
  try { parent.postMessage({ handler: handler, params: params || {}, type: 'vk-connect', connectVersion: '2.15.8', sendTime: Date.now() }, '*'); }
  catch (e) {}
}
if (!window.__nyVkBoot) {
  window.__nyVkBoot = true;
  vkSend('VKWebAppInit');
  vkSend('VKWebAppGetLaunchParams');
}
function tell(msg){
  window.dispatchEvent(new MessageEvent('message', { data: msg }));
}
function goalOf(value){
  const goal = String(value || '').replace(/^#/, '').split('&')[0].split('?')[0];
  return goal === 'rate' || goal === 'site' || goal === 'shop' || goal === 'sub' || goal === 'help' ? goal : '';
}
function tplOf(value){
  const text = String(value || '');
  const query = text.indexOf('?') >= 0 ? text.slice(text.indexOf('?') + 1) : text;
  const mark = query.lastIndexOf('hash=');
  let carried = '';
  if (mark >= 0 && (mark === 0 || query.charAt(mark - 1) === '&')) {
    carried = query.slice(mark + 5);
    try { carried = decodeURIComponent(carried.replace(/\\+/g, ' ')); } catch (e) {}
    carried = carried.replace(/^#/, '');
  }
  const chunks = carried ? [carried, text] : [text];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const direct = chunk.match(/tpl=(?:local:)?(\\d{1,12})(?!\\d)/);
    if (direct) return direct[1];
    const ref = chunk.match(/(?:^|[?&#]|vk_ref=|ref=)tpl_?(\\d{1,12})(?!\\d)/);
    if (ref) return ref[1];
    const short = chunk.match(/(?:^|[#?&])t(\\d{1,12})(?!\\d)/);
    if (short) return short[1];
  }
  return '';
}
window.__nyTpl = tplOf(location.href) || '';
if (window.vkBridge && vkBridge.subscribe) {
  vkBridge.subscribe(function(event){
    var detail = event && event.detail ? event.detail : {};
    var data = detail.data || {};
    var id = '';
    if (detail.type === 'VKWebAppChangeFragment' || detail.type === 'VKWebAppLocationChanged') id = tplOf(data.location) || tplOf(data.hash);
    if (detail.type === 'VKWebAppGetLaunchParamsResult') id = tplOf(data.hash) || tplOf(data.location) || tplOf(location.href);
    if (!id) return;
    window.__nyTpl = id;
    tell({ type: 'ny-tpl', id: id });
  });
}
window.__nyHost = function(msg){
  if (!msg || !msg.type) return;
  if (msg.type === 'ny-goal-ask') {
    const goal = goalOf(location.hash);
    if (goal) tell({ type: 'ny-goal', goal: goal });
    const tpl = tplOf(location.href) || tplOf(window.__nyTpl);
    if (tpl) tell({ type: 'ny-tpl', id: tpl });
    return;
  }
  if (msg.type === 'ny-group-ask') {
    const id = new URLSearchParams(location.search).get('vk_group_id') || '';
    if (id) tell({ type: 'ny-group', id: id });
    return;
  }
  if (msg.type === 'ny-community-token') {
    const id = String(msg.group_id || new URLSearchParams(location.search).get('vk_group_id') || '').replace(/\\D/g, '');
    if (!id) { tell({ type: 'ny-community-token-fail' }); return; }
    vkSend('VKWebAppGetCommunityToken', { app_id: 54901511, group_id: Number(id), scope: 'app_widget' });
    return;
  }
  if (msg.type === 'ny-widget-show') {
    const id = String(msg.group_id || '').replace(/\\D/g, '');
    const body = String(msg.code || '');
    if (!id || body.indexOf('cover_id') < 0 || body.length > 12000) { tell({ type: 'ny-widget-fail' }); return; }
    const box = { group_id: Number(id), type: 'cover_list', code: body };
    const sent = window.vkBridge && vkBridge.send
      ? vkBridge.send('VKWebAppShowCommunityWidgetPreviewBox', box)
      : Promise.reject(new Error('Нет окна ВК'));
    Promise.resolve(sent).then(function(data){
      tell({ type: 'ny-widget-preview', shown: !!(data && data.result === true) });
    }).catch(function(error){
      const reason = error && (error.error_reason || (error.error_data && error.error_data.error_reason) || error.message) || '';
      tell({ type: 'ny-widget-fail', reason: String(reason).replace(/access_token=[^&\\s]+/g, '').slice(0, 180) });
    });
    return;
  }
  if (msg.type === 'ny-user-ask') {
    vkSend('VKWebAppGetAuthToken', { app_id: 54901511, scope: '' });
    return;
  }
  if ((msg.type === 'ny-open' || msg.type === 'ny-pay') && /^https:\\/\\//.test(String(msg.url || ''))) {
    vkSend('VKWebAppOpenLink', { url: msg.url });
  }
};
window.addEventListener('message', function(event){
  let data = event.data || {};
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (e) { data = {}; }
  }
  if (data.type && String(data.type).indexOf('ny-') === 0) return;
  let bridgeType = (data.data && data.data.type) || data.handler || '';
  let bridgeData = (data.data && data.data.data) || data.params || {};
  if (!bridgeType && String(data.type || '').indexOf('VKWebApp') === 0) {
    bridgeType = data.type;
    bridgeData = data.data || {};
  }
  if (bridgeType === 'VKWebAppChangeFragment' || bridgeType === 'VKWebAppLocationChanged') {
    const where = (bridgeData && (bridgeData.location || bridgeData.hash)) || (data.data && data.data.location) || '';
    const goal = goalOf(where);
    if (goal) tell({ type: 'ny-goal', goal: goal });
    const tpl = tplOf(where);
    if (tpl) tell({ type: 'ny-tpl', id: tpl });
    return;
  }
  if (bridgeType === 'VKWebAppGetLaunchParamsResult') {
    const bag = {};
    [bridgeData, bridgeData && bridgeData.params, bridgeData && bridgeData.data].forEach(function(level){
      if (!level || typeof level !== 'object') return;
      Object.keys(level).forEach(function(key){
        if (key === 'sign' || key === 'ref' || key.indexOf('vk_') === 0) bag[key] = level[key];
      });
    });
    const id = String(bag.vk_group_id || (bridgeData && bridgeData.group_id) || '').replace(/\\D/g, '');
    if (id) tell({ type: 'ny-group', id: id });
    const opened = tplOf(location.href) || tplOf(window.__nyTpl) || tplOf(bag.vk_ref) || tplOf(bridgeData && bridgeData.location) || tplOf(bridgeData && bridgeData.hash);
    if (opened) tell({ type: 'ny-tpl', id: opened });
    tell({ type: 'ny-launch', params: bag });
    return;
  }
  if (bridgeType === 'VKWebAppGetCommunityTokenResult' && bridgeData.access_token) {
    tell({ type: 'ny-community-token', token: bridgeData.access_token });
    return;
  }
  if (bridgeType === 'VKWebAppGetCommunityTokenFailed') {
    tell({ type: 'ny-community-token-fail' });
    return;
  }
  if (bridgeType === 'VKWebAppGetAuthTokenResult' && bridgeData.access_token) {
    tell({ type: 'ny-user-token', token: bridgeData.access_token });
    return;
  }
  if (bridgeType === 'VKWebAppGetAuthTokenFailed') {
    tell({ type: 'ny-user-token-fail' });
    return;
  }
  if (bridgeType === 'VKWebAppShowCommunityWidgetPreviewBoxResult') {
    tell({ type: 'ny-widget-preview', shown: !!(bridgeData && bridgeData.result === true) });
    return;
  }
  if (String(bridgeType).indexOf('WidgetPreviewBoxFailed') >= 0) {
    const reason = bridgeData && (bridgeData.error_reason || (bridgeData.error_data && bridgeData.error_data.error_reason) || '');
    tell({ type: 'ny-widget-fail', reason: String(reason || '').replace(/access_token=[^&\\s]+/g, '').slice(0, 180) });
  }
});
</script>
`;

let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
html = html.replace(/<script src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"(?: defer)?><\/script>\n?/g, '');
html = html.replace(/<link href="https:\/\/fonts\.googleapis\.com[^"]*" rel="stylesheet">\n?/g, '');
const saver = fs.readFileSync(path.join(root, 'save-work.js'), 'utf8');
if (!html.includes('<script src="/save-work.js"></script>')) throw new Error('В кабинете нет сохранения работ');
html = html.replace('<script src="/save-work.js"></script>', '<script>\n' + saver + '\n</script>');
for (const name of ['gen-client.js', 'chat-ui.js']) {
    const tag = '<script src="/' + name + '"></script>';
    if (!html.includes(tag)) throw new Error('В кабинете нет скрипта ' + name);
    const code = fs.readFileSync(path.join(root, name), 'utf8');
    if (code.includes('</script')) throw new Error('В ' + name + ' закрывающий тег скрипта');
    html = html.replace(tag, () => '<script>\n' + code + '\n</script>');
}
if (!html.includes('function nyPost(')) throw new Error('В кабинете нет связи с приложением ВК');
const at = html.indexOf('<script>');
if (at < 0) throw new Error('В кабинете нет скрипта');
const bridge = '<script src="https://cdn.jsdelivr.net/npm/@vkontakte/vk-bridge/dist/browser.min.js"></script>\n';
html = html.slice(0, at) + bridge + host + html.slice(at);
if (html.includes('location.replace')) throw new Error('Приложение ВК не должно уходить с адреса ВК');

const academyHost = fs.readFileSync(path.join(__dirname, '..', 'academy', 'host.js'), 'utf8');
if (academyHost.includes('</script')) throw new Error('Закрывающий тег в скрипте Кафедры');
const academyButton = '<button type="button" class="cabrow" data-ny-academy>Кафедра НЕЙРОЯГА AI</button>';
const academyBoot = '<script>\n(function(){\n  if (typeof viewCab !== \'function\') return;\n  var plainCab = viewCab;\n  viewCab = function(){\n    var cabinet = plainCab();\n    if (cabinet.indexOf(\'data-ny-academy\') >= 0) return cabinet;\n    return cabinet + \'' + academyButton + '\';\n  };\n})();\n</script>\n<script>\n' + academyHost + '\n</script>\n';
if (html.split('</body>').length !== 2) throw new Error('Не найдена точка скрипта Кафедры');
html = html.replace('</body>', academyBoot + '</body>');
if (!html.includes(academyButton)) throw new Error('В кабинете ВК нет кнопки Кафедры');

fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(path.join(buildDir, 'widget'), { recursive: true });
for (const name of ['chat', 'rate', 'shop']) {
    fs.copyFileSync(path.join(root, 'widget', name + '.jpg'), path.join(buildDir, 'widget', name + '.jpg'));
}
fs.copyFileSync(path.join(root, 'cover.jpg'), path.join(buildDir, 'cover.jpg'));
fs.writeFileSync(path.join(buildDir, 'index.html'), html);
