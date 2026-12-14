// Browser-only layer for the sandboxed edition. The host still owns login and sync.
(function installDashboard() {
  const icon = name => {
    const paths = {
      home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
      catalog: 'M3 5q5-2 9 1 4-3 9-1v15q-4-2-9 1-4-3-9-1ZM12 6v15',
      tools: 'M4 3h16v18H4ZM8 7h8M8 12h.1M12 12h.1M16 12h.1M8 16h.1M12 16h.1M16 16h.1',
      library: 'M4 4v16M9 4v16M14 5l5 15M2 21h20',
      progress: 'M4 20v-5M11 20V9M18 20V4M2 21h20',
      saved: 'M6 3h12v18l-6-4-6 4Z', club: 'M3 6l5 5 4-8 4 8 5-5-2 12H5ZM6 21h12',
      finance: 'M3 7h18v13H3ZM3 7l14-4v4M21 12h-6v4h6',
      ads: 'M3 10h5l11-6v16L8 14H3ZM7 14l2 6M22 10v4',
      business: 'M3 7h18v13H3ZM8 7V4h8v3M3 12h18M12 11v3',
      design: 'M3 3h18v18H3ZM3 9h18M10 9v12',
      ai: 'M12 2l2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7Z'
    };
    return `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[name]}"/></svg>`;
  };
  const nav = document.querySelector('.nav');
  nav.querySelector('[data-page="club"]').remove();
  const labels = {home:'Главная', catalog:'Уроки', tools:'Практика', library:'Материалы', progress:'Прогресс'};
  for (const b of nav.querySelectorAll('button')) {
    b.innerHTML = icon(b.dataset.page) + labels[b.dataset.page];
  }
  const status = document.getElementById('academy-sync');
  const retry = document.getElementById('academy-retry');
  const sync = status.parentElement;
  sync.removeAttribute('style');
  sync.className = 'sync-line';
  const paintStatus = () => {
    retry.hidden = !academyPending || academyBusy;
    retry.textContent = academyConflict ? 'Загрузить с сервера' : 'Повторить';
    sync.classList.toggle('pending', academyPending);
  };
  paintStatus();
  new MutationObserver(paintStatus).observe(status, {childList:true});
  document.querySelector('.top').append(sync);
  document.querySelector('.footer').textContent = 'НЕЙРОЯГА AI  /  КАФЕДРА  ·  Материалы редакции 96';
  const chunks = {catalog:0, library:0, progress:0};
  let track = 'started', group = '', tool = '', query = '', origin, kit = '';
  const started = l => !state.done[l.id] && (Object.values(state.checks[l.id] || {}).some(Boolean) ||
    Object.keys(state.answers[l.id] || {}).length > 0);
  const section = (title, text) => `<div class="desk-heading"><h2>${title}</h2><span>${text}</span></div>`;
  const listPage = (all, format, size = 9) => {
    if (!all.length) return '<div class="empty">Здесь пока пусто. <button class="ghost" data-page="catalog">Открыть все уроки</button></div>';
    const last = Math.ceil(all.length / size) - 1;
    const n = chunks[page] = Math.max(0, Math.min(last, chunks[page]));
    const controls = last ? `<div class="desk-pager"><button class="ghost" data-chunk="${n-1}" ${!n?'disabled':''} aria-label="Предыдущая страница">←</button>
      <span>${n+1} / ${last+1}</span><button class="ghost" data-chunk="${n+1}" ${n===last?'disabled':''} aria-label="Следующая страница">→</button></div>` : '';
    return `<div class="page-bar"><span role="status">Главы ${n*size+1}–${Math.min(all.length,(n+1)*size)} из ${all.length}</span>${controls}</div>` +
      format(all.slice(n*size, (n+1)*size)) + controls;
  };
  const lessonList = list => listPage(list, cards);
  home = function () {
    const partial = lessons.find(started);
    // Follow the faculty order, prioritizing a course already in progress.
    const current = lessons.find(l => l.id === active);
    const order = [current?.cat, ...fac.map(f => f[0])].filter(Boolean);
    const course = order.find(id => lessons.some(l => l.cat === id && state.done[l.id]) &&
      lessons.some(l => l.cat === id && !state.done[l.id]));
    const next = (current && started(current) && current) || partial ||
      [course, ...order].filter(Boolean).map(id => lessons.find(l => l.cat === id && !state.done[l.id])).find(Boolean);
    const saved = lessons.filter(l => state.saved[l.id]).length;
    return `<section class="desk-hero">
      <img src="${ART}" alt=""><div class="desk-copy">
      <div class="desk-over">${partial?'Продолжить обучение':!completed()?'Первый урок':next?'Следующий урок':'Обучение завершено'}</div>
      <h1>${next ? esc(next.title) : 'Все главы пройдены'}</h1>
      <div class="desk-meta">${next?esc(cat(next.cat))+' · '+next.mins+' мин':'Выберите любую главу для повторения'}</div>
      ${next?`<button class="btn" data-lesson="${next.id}">${partial?'Продолжить':'Начать урок'} &nbsp; →</button>`:'<button class="btn" data-page="catalog">Повторить</button>'}
      </div></section>
      <button data-page="progress" class="desk-track"><strong>${rank()}</strong><span>${completed()} из ${lessons.length} глав</span>
      <progress value="${completed()}" max="${lessons.length}" aria-label="Завершено глав"></progress><strong>${xp()} XP &nbsp; ›</strong></button>
      <div class="desk-links"><button data-favorites>${icon('saved')}Избранное · ${saved}</button>
      <button data-page="tools">${icon('tools')}Инструменты</button><button data-page="library">${icon('library')}Шаблоны</button>
      <button data-page="club">${icon('club')}Уроки клуба</button></div>
      ${section('Факультеты', '<button data-page="catalog" class="desk-text">Все уроки →</button>')}
      <div class="desk-fac">${fac.map(([id,title,,desc]) => {
        const list = lessons.filter(l => l.cat === id);
        return `<button data-cat="${id}"><img src="${FACULTY_ART[id]}" alt="" loading="lazy">
        <span><strong>${esc(title)}</strong><small>${esc(desc)}</small><em>${list.filter(l => state.done[l.id]).length} / ${list.length} глав</em></span></button>`;
      }).join('')}</div>`;
  };
  const normalize = s => s.toLowerCase().replaceAll('ё','е').trim();
  filtered = function () {
    const term = normalize(q);
    return lessonList(lessons.filter(l => (!filter || l.cat === filter) && (!term ||
      normalize([l.title, l.lead, cat(l.cat), ...l.steps.flat()].join(' ')).includes(term))));
  };
  catalog = function () {
    return section('Уроки', fac.length + ' факультетов') + `<div class="desk-filters">
      <input id="search" type="search" value="${esc(q)}" placeholder="Найти урок или тему" aria-label="Поиск по урокам">
      <select id="desk-faculty" aria-label="Факультет"><option value="">Все факультеты</option>${fac.map(([id,t]) =>
        `<option value="${id}" ${id===filter?'selected':''}>${esc(t)}</option>`).join('')}</select></div><div id="results">${filtered()}</div>`;
  };
  myProgress = function () {
    const groups = {started: ['В работе', started], saved:['Избранное', l => state.saved[l.id]], done:['Завершено', l => state.done[l.id]]};
    return section('Мой прогресс','') + progress() +
      '<p class="minor">Ответы и избранное сохраняются в аккаунте ВК после подтверждения сервера. За пройденную главу начисляется 100 учебных XP.</p>' +
      `<div class="desk-pills">${Object.entries(groups).map(([id,[label,test]]) =>
        `<button data-track="${id}" aria-pressed="${track===id}">${label} · ${lessons.filter(test).length}</button>`).join('')}</div>
      ${lessonList(lessons.filter(groups[track][1]))}
      <details class="desk-reset"><summary>Управление прогрессом</summary><p>Очистить ответы, отметки и избранное во всех главах.</p>
      <button class="ghost" data-reset>Сбросить прогресс</button></details>`;
  };
  library95Results = function () {
    const found = lessons.filter(library95Matches);
    const choices = fac.filter(([id]) => found.some(l => l.cat === id));
    if (!choices.length) return '<p class="panel">Материалы не найдены. Измените запрос или факультет.</p>';
    if (!choices.some(([id]) => id === kit)) kit = choices[0][0];
    return `<details class="desk-kits" ${choices.length===1?'open':''}><summary>Шаблоны и примеры · ${choices.length}</summary>
      <select id="desk-kit" aria-label="Выберите комплект">${choices.map(([id,t]) =>
        `<option value="${id}" ${id===kit?'selected':''}>${esc(t)}</option>`).join('')}</select>
      <div id="kit-card">${library95KitCard(library95Kits[kit])}</div></details>
      ${section('Задания и чек-листы','')}
      ${listPage(found, list => `<section class="panel">${list.map(l =>
        `<details class="lib95-item" data-lib95-item="${esc(l.id)}"><summary>${esc(l.title)} <span class="minor">· ${esc(cat(l.cat))}</span></summary>
         <h4>Задание</h4>${paragraphs(l.practice)}<h4>Чек-лист</h4><ul>${l.check.map(t=>`<li>${esc(t)}</li>`).join('')}</ul>
         <h4>Источники</h4><ul>${(l.sources || []).map(([t,url])=>`<li>${/^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>` : esc(t)}</li>`).join('')}</ul>
         <button class="ghost" data-lesson="${l.id}">Открыть урок →</button></details>`).join('')}</section>`, 12)}`;
  };

  // Reuse the two original mini calculators, methodology and links. Other labs
  // have their own render functions and are created only when actually selected.
  const editionTools = tools;
  let shared;
  function resources() {
    if (!shared) {
      const template = document.createElement('template');
      template.innerHTML = editionTools();
      const find = selector => template.content.querySelector(selector);
      const notes = find('details');
      notes.querySelector('summary').textContent = 'Методика расчётов и источники';
      shared = {notes:notes.outerHTML, profit:find('#profit').closest('.panel').outerHTML,
        ads:find('#cpa').closest('.panel').outerHTML,
        practice:find('section.section').outerHTML};
    }
    return shared;
  }
  const groups = {finance:'Личные финансы', business:'Бизнес', ads:'Реклама', design:'Сайты и дизайн', ai:'ИИ и сервисы'};
  const items = [
    ['debt','finance','Долговая нагрузка','Платежи, ПДН и запас денег',debtTool,'finance-debt'],
    ['savings','finance','Накопления','Взносы, проценты и инфляция',savingsTool,'finance-savings'],
    ['insurance','finance','Сравнение полисов','Ущерб, франшиза и выплата',insuranceTool,'finance-insurance'],
    ['profit','business','Прибыль с товара','Комиссия, доставка и налог',()=>resources().profit,'market-assortment'],
    ['price','business','Цена и скидка','Вклад на заказ и порог цены',priceTool,'wb-pricing-promotions'],
    ['estimate','business','Смета проекта','Часы, резерв и маржа',estimateTool,'business-estimation'],
    ['ads','ads','Стоимость заявки','CPA, CTR, CPC и CPM',()=>resources().ads,'direct'],
    ['campaign','ads','Окупаемость рекламы','Продажи с учётом возвратов',campaignTool,'direct-reports'],
    ['contrast','design','Контраст цветов','Текст и фон по WCAG 2.2',contrastTool,'site-accessibility'],
    ['grid','design','Сетка каталога','Ширина и число колонок',grid38Lab,'design-responsive-grid'],
    ['form','design','Форма заявки','Проверка полей и дубли',formLab,'site-form-quality'],
    ['economy','ai','Экономика ИИ','Заказы и точка безубыточности',()=>lab92Tool('economy'),labs92.economy.lesson],
    ['queue','ai','Очередь запросов','Лимиты модели и ожидание',()=>lab92Tool('queue'),labs92.queue.lesson],
    ['slo','ai','Надёжность сервиса','SLI, SLO и бюджет ошибок',()=>lab92Tool('slo'),labs92.slo.lesson]
  ];
  function results() {
    const filteredTools = items.filter(([,id,t,d]) => (!group || id===group) &&
      normalize([groups[id],t,d].join(' ')).includes(normalize(query)));
    if (!filteredTools.length) return '<p class="empty">Ничего не найдено. <button class="ghost" data-clear-tools>Сбросить фильтры</button></p>';
    return Object.entries(groups).map(([id,t]) => {
      const matches = filteredTools.filter(x => x[1]===id);
      if (!matches.length) return '';
      return `<section>${section(t, '')}<div class="desk-directory">${matches.map(([key,,title,desc]) =>
        `<button data-tool="${key}">${icon(id)}<span><strong>${title}</strong><small>${desc}</small></span><b>›</b></button>`).join('')}</div></section>`;
    }).join('');
  }
  tools = function () {
    if (tool) {
      const [key,id,title,,create,lessonId] = items.find(x=>x[0]===tool);
      return `<div class="desk-detail"><button class="ghost" data-tools-back>← Все инструменты</button>
        <div class="desk-hint">${groups[id]} · Учебный пример</div>
        <div class="desk-lab" data-lab="${key}" aria-label="${title}">${create()}</div>
        <button class="btn" data-lesson="${lessonId}">К уроку по теме →</button>${resources().notes}</div>`;
    }
    return section('Инструменты',items.length + ' тренажёров') +
      `<input class="desk-search" type="search" id="desk-query" placeholder="Например, скидка или CPA" aria-label="Поиск инструментов" value="${esc(query)}">
      <div class="desk-pills">${Object.entries({'':'Все',...groups}).map(([id,t]) =>
        `<button data-group="${id}" aria-pressed="${group===id}">${t}</button>`).join('')}</div>
      <div id="desk-results">${results()}</div>
      <details class="desk-kits"><summary>Все практикумы в уроках</summary>${resources().practice}</details>`;
  };
  calc = function () {
    if (!['profit','ads'].includes(tool)) return;
    const fields = [...app.querySelectorAll('[data-calc]')];
    const valid = fields.every(el => el.validity.valid && Number.isFinite(el.valueAsNumber));
    const output = app.querySelector('.result');
    const note = output.nextElementSibling;
    if (!valid) {
      output.textContent = 'Проверьте ввод';
      note.textContent = tool==='profit'?'Заполните все суммы. Комиссия от 0 до 100%.':'Укажите расходы и целые неотрицательные количества.';
      return;
    }
    const values = Object.fromEntries(fields.map(el => [el.id,el.valueAsNumber]));
    if (tool === 'profit') {
      const {scale:s,ints:[p,c,r,d,a,t]} = decimalScale(['price','cost','commission','delivery','adcost','tax'].map(k=>values[k]));
      const h = 100n*s;
      const profit = decimalNumber(p*(h-r)-(c+d+a+t)*h, s*h);
      output.textContent = rub(profit);
      const ratio = profit / values.price * 100;
      note.textContent = 'Маржинальность ' + (Number.isFinite(ratio) ? ratio.toFixed(1)+'%' : '—');
    } else {
      const {budget:b,impressions:i,clicks:c,leads:l} = values;
      output.textContent = 'CPA ' + (l ? rub(b/l) : '—');
      note.textContent = 'CTR ' + (i ? (100*c/i).toFixed(2)+'%' : '—') + ' · CPC ' + (c ? rub(b/c) : '—') +
        ' · CPM ' + (i ? rub(1000*b/i) : '—') + (c>i ? ' · Кликов больше, чем показов. Проверьте повторные клики.' : '');
    }
  };
  const draw = render;
  render = function (scroll = true) {
    draw(scroll);
    if (page === 'lesson' && !app.querySelector('.desk-jumps')) {
      const back = app.querySelector('.lesson > [data-page="catalog"]');
      if (back) back.outerHTML = `<div class="desk-jumps"><button data-return>← Назад</button>
        <a href="#part-0">Тема</a><a href="#practice">Практика</a><a href="#quiz">Тест</a></div>`;
    }
    for (const b of nav.querySelectorAll('button')) {
      const selected = b.dataset.page === (page === 'lesson' ? origin?.page || 'catalog' : page);
      b.classList.toggle('active', selected);
      if (selected) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
  };
  let toolsOffset = 0;
  // Keep a single in-memory snapshot while visiting the related lesson.
  // No calculator inputs are included in the student's server state.
  function snapshot() {
    return Array.from(app.querySelectorAll('.desk-lab input,.desk-lab select'), el =>
      el.type === 'checkbox' ? el.checked : el.value);
  }
  function restore(values) {
    app.querySelectorAll('.desk-lab input,.desk-lab select').forEach((el, i) => {
      if (values[i] === undefined) return;
      if (el.type === 'checkbox') el.checked = values[i];
      else el.value = values[i];
      el.dispatchEvent(new Event('input', {bubbles:true}));
    });
  }
  document.addEventListener('input', e => {
    if (e.target.id === 'search') chunks.catalog = 0;
    if (e.target.id === 'lib95-search') { chunks.library = 0; kit = ''; }
    if (e.target.id === 'desk-query') {
      query = e.target.value;
      document.getElementById('desk-results').innerHTML = results();
    }
  }, true);
  document.addEventListener('change', e => {
    if (e.target.id === 'lib95-cat') { chunks.library = 0; kit = ''; }
    if (e.target.id === 'desk-kit') {
      kit = e.target.value;
      document.getElementById('kit-card').innerHTML = library95KitCard(library95Kits[kit]);
    }
    if (e.target.id === 'desk-faculty') {
      filter = e.target.value;
      chunks.catalog = 0;
      document.getElementById('results').innerHTML = filtered();
    }
  }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.page === 'tools') { tool = ''; query = ''; group = ''; }
    if (d.page === 'catalog' || 'cat' in d) chunks.catalog = 0;
    if (d.lesson && page !== 'lesson') {
      const expanded = b.closest('[data-lib95-item]');
      origin = {page, offset:window.scrollY, expanded:expanded?.dataset.lib95Item,
        fields:page==='tools' && tool ? snapshot() : null,
        open:app.querySelector('.desk-kits')?.open};
    }
    if ('return' in d) {
      page = origin?.page || 'catalog';
      render();
      if (origin?.fields) restore(origin.fields);
      const details = app.querySelector('.desk-kits');
      if (details && origin) details.open = !!origin.open;
      if (origin?.expanded) {
        const item = app.querySelector('[data-lib95-item="'+CSS.escape(origin.expanded)+'"]');
        if (item) item.open = true;
      }
      window.scrollTo(0,origin?.offset || 0);
    } else if ('favorites' in d || d.track) {
      track = d.track || 'saved';
      chunks.progress = 0;
      page = 'progress';
      render();
    } else if ('chunk' in d) {
      chunks[page] = Number(d.chunk);
      render();
      app.querySelector('.page-bar')?.scrollIntoView({block:'start'});
    } else if ('group' in d || 'clearTools' in d) {
      group = d.group || '';
      if ('clearTools' in d) query = '';
      render();
    } else if (d.tool) {
      toolsOffset = window.scrollY;
      tool = d.tool;
      render();
    } else if ('toolsBack' in d) {
      tool = '';
      render();
      window.scrollTo(0,toolsOffset);
    }
  }, true);
})();
