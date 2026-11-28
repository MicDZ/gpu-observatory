(() => {
  const T = (key, values) => window.I18n?.t(key, values) ?? key;
  if (document.body.dataset.page !== 'dashboard') return;
  const Time = window.LiveTime;
  const $ = id => document.getElementById(id);
  const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const ROWS = 15;
  let data = null, inFlight = false, selected = window.monitorActiveView || 'gpu', shownStatuses = '';
  const pages = new Map();
  // Same staleness rule as the hub: three missed intervals, at least three minutes.
  const status = s => {
    if (!Number.isFinite(s.receivedAt)) return 'waiting';
    if (Time.now() - s.receivedAt > Math.max(180, (s.intervalSeconds || 60) * 3) * 1000) return 'offline';
    return s.status === 'error' ? 'error' : s.status === 'warning' ? 'warning' : 'online';
  };
  const statusKey = () => data?.sources.map(status).join('|') || '';
  const labels = () => ({ online: T('在线'), offline: T('离线'), waiting: T('待接入'), error: T('异常'), warning: T('警告') });
  const fmt = v => typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : (v ?? '—');
  const stateTone = v => {
    const s = String(v || '').toUpperCase();
    if (/^(RUNNING|R|COMPLETED|CD|OK|SUCCESS|SUCCEEDED|ONLINE)$/.test(s)) return 'good';
    if (/^(PENDING|PD|QUEUED|CONFIGURING|CF|COMPLETING|CG|SUSPENDED|S|WARNING)$/.test(s)) return 'warn';
    if (/^(FAILED|F|TIMEOUT|TO|CANCELLED|CA|NODE_FAIL|NF|OUT_OF_MEMORY|OOM|ERROR|PREEMPTED|PR)/.test(s)) return 'bad';
    return '';
  };
  function cell(value, type) {
    const td = make('td', type === 'number' || type === 'duration' || type === 'time' ? 'number-cell' : '');
    if (value === null || value === undefined || value === '') { td.textContent = '—'; return td; }
    if (type === 'duration') td.textContent = typeof value === 'number' ? Time.formatDuration(value) : value;
    else if (type === 'time') td.textContent = typeof value === 'number' ? new Date(value).toLocaleString() : value;
    else if (type === 'number') td.textContent = fmt(value);
    else if (type === 'state') { const tone = stateTone(value); td.append(make('span', 'custom-state ' + tone, value)); }
    else td.textContent = value;
    return td;
  }
  function metrics(source) {
    if (!source.metrics?.length) return null;
    const grid = make('div', 'custom-metrics');
    for (const m of source.metrics) {
      const tile = make('div', 'custom-metric' + (m.tone ? ' ' + m.tone : ''));
      if (m.hint) tile.title = m.hint;
      tile.append(make('span', '', m.label));
      const value = make('strong', '', fmt(m.value));
      if (m.unit) value.append(make('small', 'unit', m.unit));
      if (m.max && typeof m.value === 'number') value.append(make('small', 'unit', '/ ' + fmt(m.max)));
      tile.append(value);
      if (m.max && typeof m.value === 'number') { const bar = make('i'); bar.style.width = Math.max(0, Math.min(100, m.value / m.max * 100)) + '%'; tile.append(bar); }
      grid.append(tile);
    }
    return grid;
  }
  function table(source, t, search) {
    const block = make('section', 'custom-table');
    const rows = t.rows.filter(r => !search || t.columns.some(c => String(r[c.key] ?? '').toLowerCase().includes(search)));
    const head = make('div', 'custom-table-head');
    head.append(make('h3', '', t.title), make('span', 'count', search ? `${rows.length} / ${t.total}` : String(t.total)));
    block.append(head);
    if (!rows.length) { block.append(make('p', 'empty', search && t.rows.length ? T('没有符合筛选条件的记录') : t.empty || T('暂无记录'))); return block; }
    const key = source.id + '/' + t.key, page = Math.min(pages.get(key) || 0, Math.floor((rows.length - 1) / ROWS)); pages.set(key, page);
    const wrap = make('div', 'queue-table-wrap'), el = make('table', 'queue-table'), thead = make('thead'), tr = make('tr');
    for (const c of t.columns) tr.append(make('th', c.type === 'number' || c.type === 'duration' ? 'number-cell' : '', c.label));
    thead.append(tr); el.append(thead);
    const tbody = make('tbody');
    for (const r of rows.slice(page * ROWS, (page + 1) * ROWS)) { const row = make('tr'); for (const c of t.columns) row.append(cell(r[c.key], c.type)); tbody.append(row); }
    el.append(tbody); wrap.append(el); block.append(wrap);
    if (rows.length > ROWS) {
      const pager = make('div', 'queue-pager'), prev = make('button', 'small-button', T('上一页')), next = make('button', 'small-button', T('下一页'));
      prev.disabled = page === 0; next.disabled = (page + 1) * ROWS >= rows.length;
      prev.addEventListener('click', () => { pages.set(key, page - 1); render(); });
      next.addEventListener('click', () => { pages.set(key, page + 1); render(); });
      pager.append(make('span', '', T('{count} 条 · 第 {page} / {pages} 页', { count: rows.length, page: page + 1, pages: Math.ceil(rows.length / ROWS) })), prev, next);
      block.append(pager);
    }
    if (t.total > t.rows.length) block.append(make('p', 'queue-note', T('仅上报了前 {shown} 条，共 {total} 条', { shown: t.rows.length, total: t.total })));
    return block;
  }
  function render() {
    if (!data) return;
    const root = document.createDocumentFragment(), search = $('custom-search').value.trim().toLowerCase();
    shownStatuses = statusKey();
    let healthy = data.sources.length > 0;
    for (const original of data.sources) {
      const s = { ...original, status: status(original) };
      healthy &&= s.status === 'online';
      const card = make('article', 'queue-card custom-card'), header = make('div', 'queue-header'), title = make('div', 'queue-title');
      title.append(make('strong', '', s.name), make('span', 'badge ' + s.status, labels()[s.status]));
      if (s.title && s.title !== s.name) title.append(make('span', 'muted custom-subtitle', s.title));
      header.append(title);
      if (s.link) { const a = make('a', 'small-button', T('打开')); a.href = s.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; header.append(a); }
      card.append(header);
      if (s.status === 'waiting') { card.append(make('p', 'empty queue-empty', T('等待首次上报'))); root.append(card); continue; }
      card.append(Time.bindAge(make('p', 'queue-note source-age'), s.receivedAt, { key: '最近上报 {age} · 每 {seconds} 秒', values: { seconds: s.intervalSeconds || 60 } }));
      if (s.status === 'offline') card.append(make('p', 'notice', T('上报已超时，下方是最后一次快照。')));
      if (s.message) card.append(make('p', s.status === 'error' || s.status === 'warning' ? 'notice' : 'queue-notice', s.message));
      const m = metrics(s); if (m) card.append(m);
      for (const t of s.tables || []) card.append(table(s, t, search));
      root.append(card);
    }
    if (!data.sources.length) {
      const empty = make('p', 'empty', T('还没有自定义接口。在「我的设备」创建一个，然后让脚本按文档推送数据。'));
      root.append(empty);
    }
    $('custom-sources').replaceChildren(root);
    $('custom-tab-count').textContent = !data.sources.length ? '—' : healthy ? data.sources.length : '!';
  }
  async function refresh() {
    if (inFlight) return; inFlight = true;
    try {
      const response = await fetch('/api/custom', { signal: AbortSignal.timeout(12000) });
      if (response.status === 401) { location.replace('/'); return; }
      if (!response.ok) throw new Error();
      data = await response.json(); Time.sync(data.serverTime); window.monitorCustomData = data; document.dispatchEvent(new CustomEvent('custom-data', { detail: data })); render(); $('custom-fetch-error').hidden = true;
    } catch { $('custom-fetch-error').hidden = false; window.I18n.bind($('custom-fetch-error'), '自定义接口数据读取失败，正在重试。'); }
    finally { inFlight = false; }
  }
  document.addEventListener('monitor-view', event => { selected = event.detail; if (selected === 'custom') refresh(); });
  document.addEventListener('ui-language', render);
  document.addEventListener('monitor-tick', () => { if (data && statusKey() !== shownStatuses) render(); });
  $('custom-search').addEventListener('input', () => { pages.clear(); render(); });
  refresh();
  setInterval(() => { if (selected === 'custom') refresh(); }, 15000);
  setInterval(() => { if (selected !== 'custom') refresh(); }, 60000);
})();
