// Local text only. The existing composer owns prices, attachments, validation and submission.
(function () {
  'use strict';
  const cabinet = window.nyCabinet;
  if (!cabinet || cabinet.editor || !me || !(Number(me.user_id) > 0)) return;
  const owner = String(me.user_id);
  const view = document.getElementById('view');
  const root = document.documentElement;
  const key = 'nyEditor.v1.' + owner + '.';
  const enabled = () => root.classList.contains('ny-cabinet') && tgOnly() && !inVkApp() &&
    me && String(me.user_id) === owner && !me.blocked && !me.error && !me.channel && !me.maintenance;
  const occupied = () => busy || genJobActive() || chatSheetBusy;
  const hasFiles = () => !!(genVoice || genPhoto || genPhotos.length);
  const MAX = 12;
  let unavailable = false;
  function read(name, fallback) {
    try {
      const value = localStorage.getItem(key + name);
      if (value) return JSON.parse(value);
    } catch (err) { if (err.name !== 'SyntaxError') unavailable = true; }
    return fallback;
  }
  function write(name, value) {
    try {
      if (value == null) localStorage.removeItem(key + name);
      else localStorage.setItem(key + name, JSON.stringify(value));
      return true;
    } catch (_) { return false; }
  }
  const valid = x => x && typeof x.text === 'string' && !!x.text.trim() && typeof x.model === 'string';
  const records = name => {
    const list = read(name, []);
    return Array.isArray(list) ? list.filter(valid) : [];
  };
  // Never rewrite another document's snapshot of the user's entire draft list.
  // Each draft has its own storage key. A freshly opened page forks on first edit.
  const uid = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('-');
  const writer = uid();
  const draftKey = id => 'draft.' + id + '.saved';
  const rememberFocus = id => {
    try { sessionStorage.setItem(key + 'focus', id || ''); } catch (_) {}
  };
  let focus = null;
  try { focus = sessionStorage.getItem(key + 'focus'); } catch (_) {}
  function getDraft(id) {
    const row = read(draftKey(id), null);
    return valid(row) ? {...row, id} : null;
  }
  function allDrafts() {
    try {
      const ids = Object.keys(localStorage).filter(k => k.startsWith(key + 'draft.') && k.endsWith('.saved'))
        .map(k => k.slice(key.length + 6,-6));
      return ids.map(getDraft).filter(Boolean).sort((a,b) => b.updated - a.updated || b.id.localeCompare(a.id));
    } catch (_) { unavailable = true; return []; }
  }
  // Deterministic keys make importing the old list repeatable if two windows start together.
  // Retain the old data until every record has been written successfully.
  function importLegacy() {
    const old = read('active', null);
    const archive = records('saved');
    const rows = archive.map((item,i) => ({...item, id:'legacy-'+i, parked:true}));
    if (valid(old)) rows.push({...old,id:'legacy-current',parked:false});
    for (const row of rows) {
      // A tab running the previous release can have written a newer legacy copy.
      const previous = getDraft(row.id);
      if (previous && same(row,previous)) continue;
      if (previous) row.id = uid();
      if (!write(draftKey(row.id),row)) return false;
    }
    if (archive.length && !write('saved', null)) return false;
    if (valid(old) && !write('active', null)) return false;
    return true;
  }
  const imported = importLegacy();
  if (!imported) unavailable = true;
  const initial = imported ? allDrafts() : records('saved').map((row,i)=>({...row,id:'legacy-'+i,parked:true}));
  const oldActive = imported ? null : read('active',null);
  let active = valid(oldActive) ? {...oldActive,id:'legacy-current'} :
    initial.find(r => !r.parked && (focus === null || r.id === focus)) || null;
  let saved = initial.filter(r => r.id !== active?.id);
  let missingFiles = false;
  function refreshList() {
    if (imported) saved = allDrafts().filter(r => r.id !== active?.id);
  }
  function live(row) {
    const other = row?.id && getDraft(row.id);
    return !!other && other.version === row.version;
  }
  function ours(row) {
    return row && (row.writer === writer || row.id === focus || !row.writer);
  }
  function forget(row) {
    return !row || !live(row) || write(draftKey(row.id),null);
  }
  function storeDraft(record, parked, previous) {
    if (!imported) return null;
    const reuse = previous && previous.writer === writer && live(previous);
    const id = reuse ? previous.id : uid();
    const row = {text:record.text, model:record.model, aspect:record.aspect, duration:record.duration,
      quality:record.quality, files:!!record.files, jobId:record.jobId,
      id,writer,parked,version:uid(),updated:Date.now()};
    if (!write(draftKey(id),row)) return null;
    // Never remove an older copy until the replacement is durable.
    if (!reuse && ours(previous)) {
      forget(previous);
    }
    return row;
  }
  function select(row) {
    active = row;
    rememberFocus(row?.id);
    unavailable = false;
    refreshList();
  }
  let recent = records('recent').slice(0, 30);
  let started = false;
  let notice = '';
  let inFlight = null;
  let confirmId = '';
  const node = (tag, cls, label) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (label) el.textContent = label;
    return el;
  };
  function button(cls, label, click) {
    const el = node('button', cls, label);
    el.type = 'button';
    el.addEventListener('click', () => { if (enabled()) click(el); });
    return el;
  }
  function snapshot(text) {
    return {text, model: String(me.current_model || ''), aspect: pickedAspect, duration: pickedDuration,
      quality: pickedQuality, files: hasFiles() || missingFiles, updated: Date.now()};
  }
  function same(a, b) {
    return a === b || !!(a && b && a.jobId === b.jobId && a.text === b.text && a.model === b.model && a.aspect === b.aspect &&
      a.duration === b.duration && a.quality === b.quality && a.files === b.files);
  }
  function keep(next, completed = false) {
    if (same(active,next) && !unavailable) return;
    if (!next) {
      // Clearing an inherited field in a new window must not delete the original.
      if ((completed || ours(active)) && !forget(active)) { unavailable = true; return; }
      missingFiles = false;
      select(null);
      return;
    }
    const row = storeDraft(next,false,active);
    if (row) {
      active = row;
      unavailable = false;
      rememberFocus(row.id);
    } else {
      // Keep the live text even when storage is disabled. Never claim that it was saved.
      active = {...active,...next};
      unavailable = true;
    }
  }
  function park() {
    refreshList();
    if (saved.length >= MAX) return 'В «Работах» уже 12 черновиков. Удалите один.';
    const row = storeDraft(active,true,active);
    if (!row) return 'Не удалось сохранить черновик. Текст остался в «Создать».';
    return '';
  }
  function tell(text) {
    let status = view.querySelector('.ny-editor-note');
    if (!status) {
      status = node('p', 'ny-editor-note');
      status.setAttribute('role','status');
      const title = view.querySelector('.ny-poster');
      if (title) title.after(status);
      else view.prepend(status);
    }
    status.textContent = text;
    status.scrollIntoView({block:'nearest'});
  }
  function findModel(name) {
    if (!name || !cfgReady) return null;
    const byKey = modelOf(name);
    if (byKey) return byKey;
    const matches = cfg.models.filter(m => m.name === name);
    return matches.length === 1 ? matches[0] : null;
  }
  function setComposer(record, reason) {
    const model = findModel(record.model);
    const hints = [];
    if (reason) hints.push(reason);
    if (model) {
      me.current_model = model.key;
      pickedAspect = Array.isArray(model.aspects) && model.aspects.includes(record.aspect) ? record.aspect : null;
      pickedDuration = typeof record.duration === 'number' ? record.duration : null;
      pickedQuality = typeof record.quality === 'string' ? record.quality : null;
      syncPicks(model);
    } else if (record.model) {
      hints.push('Прежняя модель недоступна. Проверьте выбранную модель.');
    }
    missingFiles = !!record.files && !hasFiles();
    notice = hints.join(' ');
    draft = record.text;
    const input = document.getElementById('prompt');
    if (input) input.value = draft;
    chatCaret = draft.length;
    chatStick = true;
    chatSheetOpen = false;
    composerCause = 'retry';
  }
  function mayReplace() {
    if (occupied()) { tell('Дождитесь завершения текущей операции.'); return false; }
    if (hasFiles()) { tell('В «Создать» есть вложения. Уберите их перед сменой запроса.'); return false; }
    if (!cfgReady) { tell('Дождитесь загрузки моделей.'); return false; }
    return true;
  }
  function edit(record, reason, fromList = false) {
    if (!mayReplace()) return;
    if (active !== record) {
      if (fromList && !live(record)) {
        draftList();
        return tell('Этот черновик изменился в другом окне. Выберите его заново.');
      }
      // Stage a new copy before touching either the current text or the selected entry.
      // If any write fails the composer, model, and previous drafts remain untouched.
      refreshList();
      if (active && !fromList && saved.length >= MAX) return tell('Удалите один из сохранённых черновиков, чтобы освободить место.');
      const next = record.text.trim() ? storeDraft(record,false,null) : null;
      if (!next && record.text.trim()) return tell('Не удалось сохранить черновик. Текст остался в «Создать».');
      if (active && !storeDraft(active,true,active)) {
        forget(next);
        return tell('Не удалось сохранить черновик. Текст остался в «Создать».');
      }
      if (fromList && record.parked) forget(record);
      select(next);
    }
    setComposer(record, reason);
    window.__tune = {};
    confirmId = '';
    document.querySelector('#tabs [data-t="gen"]').click();
    const field = document.getElementById('prompt');
    if (field) field.setSelectionRange(draft.length,draft.length);
  }
  function openWork(w) {
    if (occupied()) return tell('Дождитесь завершения текущей операции.');
    if (w.template_id) {
      if (!templatesReady) return tell('Шаблоны ещё загружаются. Откройте «Шаблоны» и попробуйте снова.');
      const id = String(w.template_id);
      const hit = templates.find(t => String(t.id) === id || String(t.id) === 'local:' + id);
      if (!hit) return tell('Этот шаблон больше недоступен.');
      openSharedTpl(hit.id);
      return;
    }
    const text = String(w.prompt || '');
    recent = records('recent').slice(0,30);
    const cached = recent.find(x => x.id === String(w.id) && x.text.replace(/\s+/g,' ').trim().slice(0,280) === text);
    const reason = cached ? 'Запрос из работы.' : !text ? 'Добавьте описание работы.' :
      text.length >= 280 ? 'Текст может быть обрезан до 280 символов.' : 'Запрос из работы.';
    const model = findModel(w.model);
    edit(cached || {text,model:w.model || '',files:!!(model && (model.audio || model.image === 'required'))},reason);
  }
  function remember(record, workId) {
    if (!workId || !valid(record)) return;
    const id = String(workId);
    recent = [{...record,id},...records('recent').filter(x => x.id !== id)].slice(0,30);
    while (!write('recent', recent) && recent.length > 1) recent.pop();
  }
  // The host resumes a long job after reload. Link the text to its exact job, never just its model.
  cabinet.queued = jobId => {
    if (!enabled() || !jobId || !inFlight || !active || active !== inFlight.original ||
        active.text.trim() !== inFlight.record.text || active.jobId === jobId) return;
    keep({...active,jobId});
    inFlight.original = active;
  };
  // Match the exact chat send to its result, never a template, a balance refresh or another job.
  function followSend() {
    const pending = chatPending && chatWaitItem();
    if (pending && (!inFlight || inFlight.id !== pending.id)) {
      const p = chatPending;
      inFlight = {id:pending.id, original:active, record:{text:p.prompt,model:p.modelKey,quality:p.quality,
        duration:p.duration,aspect:p.aspect,files:!!(p.voice || p.photos.length)}};
    }
    if (!inFlight) return;
    const row = chatItems.find(item => item.id === inFlight.id);
    if (row && row.status === 'wait') return;
    const sent = inFlight;
    inFlight = null;
    if (!row || row.status !== 'done') return;
    remember(sent.record,row.workId);
    if (active === sent.original && !draft.trim()) keep(null,true);
    notice = '';
  }
  function status() {
    const input = document.getElementById('prompt');
    if (!input || tab !== 'gen') return;
    let row = view.querySelector('.ny-draft-line');
    if (!input.value.trim() && !notice) { if (row) row.remove(); return; }
    if (!row) {
      row = node('div','ny-draft-line');
      const label = node('span');
      label.setAttribute('role','status');
      const fresh = button('ny-fresh','Новый запрос',() => {
        if (!active || occupied()) return;
        if (hasFiles()) { notice = 'Уберите вложения перед сменой запроса.'; status(); return; }
        const error = park();
        if (error) { notice = error; status(); return; }
        select(null);
        missingFiles = false;
        notice = '';
        draft = input.value = '';
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.focus();
      });
      fresh.title = 'Оставить черновик в «Работах» и начать новый запрос';
      row.append(label,fresh);
      (input.closest('.chatbar') || input).after(row);
    }
    row.firstElementChild.textContent = unavailable ? 'Не удалось сохранить на устройстве' :
      [notice, missingFiles && !hasFiles() ? 'Прикрепите файлы заново.' : ''].filter(Boolean).join(' ') ||
      (hasFiles() ? 'Сохранён только текст' : 'Черновик на устройстве');
    row.lastElementChild.hidden = !input.value.trim() || occupied();
  }
  function draftList() {
    refreshList();
    const previous = view.querySelector('.ny-drafts');
    const expanded = previous?.open;
    previous?.remove();
    const rows = active ? [active,...saved] : saved;
    if (!rows.length) return;
    const panel = node('details','ny-drafts');
    panel.open = expanded ?? (rows.length <= 3);
    const head = node('summary');
    head.append(node('strong','','Черновики'), node('span','',String(rows.length)));
    panel.append(head,node('p','',unavailable ? 'Хранилище недоступно. Скопируйте текст до закрытия.' :
      'На этом устройстве сохраняются текст и настройки. Файлы нужно прикрепить заново.'));
    rows.forEach(entry => {
      const current = entry === active;
      const row = node('div','ny-draft');
      const open = button('ny-resume','',() => edit(entry,'Черновик открыт.',!current));
      const model = findModel(entry.model);
      open.append(node('small','',(current ? 'В редакторе · ' : '') + (model?.name || 'Черновик')),
        node('span','',entry.text));
      open.title = 'Открыть в редакторе';
      const id = entry.id || 'unsaved';
      const del = button('ny-remove','Удалить', b => {
        if (occupied()) return tell('Дождитесь завершения текущей операции.');
        if (confirmId !== id) {
          for (const other of panel.querySelectorAll('.ny-remove')) other.textContent = 'Удалить';
          confirmId = id;
          b.textContent = 'Удалить?';
          return;
        }
        confirmId = '';
        if (!imported || !forget(entry)) return tell('Не удалось удалить черновик с устройства.');
        if (current) { select(null); missingFiles = false; draft = ''; notice = ''; }
        draftList();
      });
      row.append(open,del);
      panel.append(row);
    });
    const title = view.querySelector('.ny-poster');
    if (title) title.after(panel);
    else view.prepend(panel);
  }
  function localData() {
    refreshList();
    const panel = node('details','ny-drafts ny-data');
    const title = node('summary');
    title.append(node('strong','','Данные редактора'));
    panel.append(title,node('p','','Здесь хранятся черновики и запросы к 30 последним работам с этого устройства. Фото и голосовые в черновики не попадают.'));
    if (active || saved.length || recent.length) {
      let confirm = false;
      panel.append(button('ny-remove','Очистить данные редактора', b => {
        if (occupied()) return tell('Дождитесь завершения текущей операции.');
        if (!confirm) {
          confirm = true;
          b.textContent = 'Удалить черновики и копии запросов?';
          return;
        }
        const removed = ['active','saved','recent',...allDrafts().map(r => draftKey(r.id))].map(k => write(k,null));
        if (!removed.every(Boolean)) { tell('Не удалось очистить все данные.'); return; }
        select(null);
        missingFiles = false;
        saved = [];
        recent = [];
        notice = draft = '';
        b.replaceWith(node('p','','Локальные данные удалены. Работы остались в кабинете.'));
      }));
    }
    view.append(panel);
  }
  function render() {
    if (!enabled()) return;
    if (hasFiles()) missingFiles = false;
    followSend();
    if (!started && cfgReady) {
      if (active && active.jobId && last && last.jobId === active.jobId) {
        remember(active,last.workId);
        keep(null,true);
      }
      const stored = active && active.jobId && readGenStore();
      started = !occupied() && !(stored && stored.jobId === active.jobId);
      if (started && active && !draft && !hasFiles()) {
        setComposer(active,'Черновик восстановлен.');
        if (tab === 'gen') queueMicrotask(() => { if (enabled() && tab === 'gen') draw(); });
      }
    }
    if (tab === 'gen') {
      if (started && draft.trim() && !occupied()) keep(snapshot(draft));
      status();
    }
    if (tab === 'cab') localData();
    if (tab !== 'hist') return;
    confirmId = '';
    draftList();
    for (const tile of view.querySelectorAll('.gallery [data-workid]')) {
      const work = (works || []).find(w => String(w.id) === tile.dataset.workid);
      if (!work || tile.querySelector('.ny-edit')) continue;
      const editButton = button('ny-edit',work.template_id ? 'К шаблону' : 'В редактор',() => openWork(work));
      tile.querySelector('.cap')?.after(editButton);
    }
  }
  view.addEventListener('input',e => {
    if (e.target.id !== 'prompt' || tab !== 'gen' || !enabled()) return;
    const text = e.target.value;
    notice = '';
    keep(text.trim() ? snapshot(text) : null);
    status();
  });
  window.addEventListener('storage', event => {
    if (!enabled() || !event.key?.startsWith(key + 'draft.')) return;
    if (tab === 'hist') {
      confirmId = '';
      draftList();
    }
  });
  cabinet.editor = render;
  cabinet.paint();
})();
