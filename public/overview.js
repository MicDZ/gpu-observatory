(() => {
  if (document.body.dataset.page !== 'dashboard') return;
  const T = (key, values) => window.I18n?.t(key, values) ?? key;
  const Time = window.LiveTime;
  const $ = id => document.getElementById(id);
  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };

  const DEFAULT_SECTIONS = ['gpu', 'quotas', 'custom', 'slurm', 'jobs'];
  const LAYOUTS = ['auto', '2', '3', 'list'];
  const DEFAULT_CONFIG = () => ({
    layout: 'auto',
    sections: [...DEFAULT_SECTIONS],
    show: { gpu: true, quotas: true, custom: true, slurm: true, jobs: true },
    hiddenCustom: [],
    hiddenSlurm: [],
    hiddenQuotas: [],
  });

  let username = '';
  let config = DEFAULT_CONFIG();
  let customizerOpen = false;
  let slurmData = window.monitorSlurmData || null;
  let customData = window.monitorCustomData || null;
  let quotasData = window.monitorQuotasData || null;
  let jobsData = window.monitorJobsData || null;
  let hostSnapshot = window.monitorHostSnapshot || null;

  const storageKey = () => `gpu-overview-config:${username}`;

  function normalizeConfig(raw) {
    const base = DEFAULT_CONFIG();
    if (!raw || typeof raw !== 'object') return base;
    if (LAYOUTS.includes(raw.layout)) base.layout = raw.layout;
    if (Array.isArray(raw.sections)) {
      const valid = raw.sections.filter(s => DEFAULT_SECTIONS.includes(s));
      for (const s of DEFAULT_SECTIONS) if (!valid.includes(s)) valid.push(s);
      base.sections = valid;
    }
    if (raw.show && typeof raw.show === 'object') {
      for (const s of DEFAULT_SECTIONS) if (typeof raw.show[s] === 'boolean') base.show[s] = raw.show[s];
    }
    if (Array.isArray(raw.hiddenCustom)) base.hiddenCustom = raw.hiddenCustom.map(String);
    if (Array.isArray(raw.hiddenSlurm)) base.hiddenSlurm = raw.hiddenSlurm.map(String);
    if (Array.isArray(raw.hiddenQuotas)) base.hiddenQuotas = raw.hiddenQuotas.map(String);
    return base;
  }

  function loadConfig() {
    try {
      const saved = localStorage.getItem(storageKey()) || (username ? localStorage.getItem('gpu-overview-config:') : null);
      config = saved ? normalizeConfig(JSON.parse(saved)) : DEFAULT_CONFIG();
    } catch {
      config = DEFAULT_CONFIG();
    }
  }

  function saveConfig() {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(config));
    } catch {}
  }

  const fmtNum = v => typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : (v ?? '—');
  const customStatus = s => {
    if (!Number.isFinite(s.receivedAt)) return 'waiting';
    if (Time.now() - s.receivedAt > Math.max(180, (s.intervalSeconds || 60) * 3) * 1000) return 'offline';
    return s.status === 'error' ? 'error' : s.status === 'warning' ? 'warning' : 'online';
  };
  const slurmStatus = s => Time.sourceStatus(s, Time.now(), Math.max(180, (s.intervalSeconds || 60) * 3));
  const statusLabels = () => ({ online: T('在线'), offline: T('离线'), waiting: T('待接入'), error: T('异常'), warning: T('警告') });
  const slurmStates = () => ({ PENDING: T('排队中'), RUNNING: T('运行中'), COMPLETING: T('完成中'), CONFIGURING: T('准备中'), SUSPENDED: T('暂停') });
  const stateTone = v => {
    const s = String(v || '').toUpperCase();
    if (/^(RUNNING|R|COMPLETED|CD|OK|SUCCESS|SUCCEEDED|ONLINE)$/.test(s)) return 'good';
    if (/^(PENDING|PD|QUEUED|CONFIGURING|CF|COMPLETING|CG|SUSPENDED|S|WARNING)$/.test(s)) return 'warn';
    if (/^(FAILED|F|TIMEOUT|TO|CANCELLED|CA|NODE_FAIL|NF|OUT_OF_MEMORY|OOM|ERROR|PREEMPTED|PR)/.test(s)) return 'bad';
    return '';
  };

  function jumpTo(view) {
    $('view-' + view)?.click();
  }

  function sectionHead(titleKey, countText, targetView) {
    const head = make('div', 'overview-section-head');
    const left = make('div', 'overview-section-title');
    left.append(make('h2', '', T(titleKey)));
    if (countText !== null && countText !== undefined) left.append(make('span', 'count', String(countText)));
    head.append(left);
    if (targetView) {
      const btn = make('button', 'ghost overview-jump', T('查看全部'));
      btn.type = 'button';
      btn.addEventListener('click', () => jumpTo(targetView));
      head.append(btn);
    }
    return head;
  }

  function customCell(value, type) {
    const td = make('td', type === 'number' || type === 'duration' || type === 'time' ? 'number-cell' : '');
    if (value === null || value === undefined || value === '') { td.textContent = '—'; return td; }
    if (type === 'duration') td.textContent = typeof value === 'number' ? Time.formatDuration(value) : value;
    else if (type === 'time') td.textContent = typeof value === 'number' ? new Date(value).toLocaleString() : value;
    else if (type === 'number') td.textContent = fmtNum(value);
    else if (type === 'state') { td.append(make('span', 'custom-state ' + stateTone(value), value)); }
    else td.textContent = value;
    return td;
  }

  function renderCustomCard(original) {
    const s = { ...original, status: customStatus(original) };
    const card = make('article', 'overview-card overview-custom-card');
    const head = make('div', 'overview-card-head');
    const title = make('div', 'overview-card-title');
    title.append(make('span', 'overview-tag custom', T('自定义')), make('strong', '', s.name), make('span', 'badge ' + s.status, statusLabels()[s.status]));
    if (s.title && s.title !== s.name) title.append(make('span', 'muted custom-subtitle', s.title));
    const actions = make('div', 'overview-card-actions');
    if (s.link) {
      const a = make('a', 'small-button', T('打开'));
      a.href = s.link; a.target = '_blank'; a.rel = 'noopener noreferrer';
      actions.append(a);
    }
    const more = make('button', 'small-button', T('详情'));
    more.type = 'button';
    more.addEventListener('click', () => jumpTo('custom'));
    actions.append(more);
    head.append(title, actions);
    card.append(head);

    if (s.status === 'waiting') {
      card.append(make('p', 'empty', T('等待首次上报')));
      return card;
    }

    const body = make('div', 'overview-card-body');
    body.append(Time.bindAge(make('p', 'queue-note source-age'), s.receivedAt, { key: '最近上报 {age} · 每 {seconds} 秒', values: { seconds: s.intervalSeconds || 60 } }));
    if (s.status === 'offline') body.append(make('p', 'notice', T('上报已超时，下方是最后一次快照。')));
    if (s.message) body.append(make('p', s.status === 'error' || s.status === 'warning' ? 'notice' : 'queue-notice', s.message));

    if (s.metrics?.length) {
      const grid = make('div', 'custom-metrics overview-metrics');
      for (const m of s.metrics.slice(0, 8)) {
        const tile = make('div', 'custom-metric' + (m.tone ? ' ' + m.tone : ''));
        if (m.hint) tile.title = m.hint;
        tile.append(make('span', '', m.label));
        const val = make('strong', '', fmtNum(m.value));
        if (m.unit) val.append(make('small', 'unit', m.unit));
        if (m.max && typeof m.value === 'number') val.append(make('small', 'unit', '/ ' + fmtNum(m.max)));
        tile.append(val);
        if (m.max && typeof m.value === 'number') {
          const bar = make('i');
          bar.style.width = Math.max(0, Math.min(100, m.value / m.max * 100)) + '%';
          tile.append(bar);
        }
        grid.append(tile);
      }
      body.append(grid);
    }

    const tables = (s.tables || []).filter(t => t.rows?.length);
    for (const t of tables.slice(0, 2)) {
      const block = make('div', 'overview-mini-table');
      const th = make('div', 'custom-table-head');
      th.append(make('h3', '', t.title), make('span', 'count', String(t.total)));
      block.append(th);
      const wrap = make('div', 'queue-table-wrap');
      const el = make('table', 'queue-table overview-table');
      const thead = make('thead'), hr = make('tr');
      const cols = t.columns.slice(0, 6);
      for (const c of cols) hr.append(make('th', c.type === 'number' || c.type === 'duration' ? 'number-cell' : '', c.label));
      thead.append(hr); el.append(thead);
      const tbody = make('tbody');
      for (const r of t.rows.slice(0, 5)) {
        const tr = make('tr');
        for (const c of cols) tr.append(customCell(r[c.key], c.type));
        tbody.append(tr);
      }
      el.append(tbody); wrap.append(el); block.append(wrap);
      if (t.total > 5) block.append(make('p', 'queue-note', T('概览仅展示前 {shown} 条，共 {total} 条', { shown: Math.min(5, t.rows.length), total: t.total })));
      body.append(block);
    }

    card.append(body);
    return card;
  }

  function renderSlurmCard(original) {
    const source = { ...original, status: slurmStatus(original) };
    const card = make('article', 'overview-card overview-slurm-card');
    const head = make('div', 'overview-card-head');
    const title = make('div', 'overview-card-title');
    title.append(
      make('span', 'overview-tag slurm', 'Slurm'),
      make('strong', '', source.name),
      make('span', 'badge ' + source.status, { online: T('在线'), offline: T('离线'), waiting: T('待接入'), error: T('采集异常') }[source.status])
    );
    const actions = make('div', 'overview-card-actions');
    const more = make('button', 'small-button', T('详情'));
    more.type = 'button';
    more.addEventListener('click', () => jumpTo('slurm'));
    actions.append(more);
    head.append(title, actions);
    card.append(head);

    const body = make('div', 'overview-card-body');
    body.append(Time.bindAge(make('p', 'queue-note source-age'), source.receivedAt, {
      key: '账号 {user} · {scope} · 最近上报 {age} · 每 {seconds} 秒采集',
      values: { user: source.collectorUser, scope: source.scope === 'mine' ? T('仅自己的作业') : T('账号可见队列'), seconds: source.intervalSeconds },
    }));
    if (source.status !== 'online' && source.status !== 'waiting') body.append(make('p', 'notice', source.error || T('上报已超时，下方是历史快照，不代表当前队列。')));
    if (source.warning) body.append(make('p', 'notice', source.warning));

    const stats = make('div', 'custom-metrics overview-metrics');
    for (const [label, key, tone] of [[T('运行'), 'running', 'good'], [T('排队'), 'pending', 'warn'], [T('其他'), 'other', ''], [T('可见作业'), 'visible', 'info']]) {
      const tile = make('div', 'custom-metric' + (tone && source.counts?.[key] ? ' ' + tone : ''));
      tile.append(make('span', '', label), make('strong', '', source.counts ? fmtNum(source.counts[key]) : '—'));
      stats.append(tile);
    }
    body.append(stats);

    const jobs = [...(source.jobs || [])].sort((a, b) => Number(b.state === 'RUNNING') - Number(a.state === 'RUNNING') || Number(b.state === 'PENDING') - Number(a.state === 'PENDING') || (b.priority || 0) - (a.priority || 0));
    if (jobs.length) {
      const wrap = make('div', 'queue-table-wrap');
      const table = make('table', 'queue-table overview-table');
      const thead = make('thead'), hr = make('tr');
      for (const h of [T('作业 ID'), T('用户'), T('分区'), T('状态'), T('运行时长')]) hr.append(make('th', '', h));
      thead.append(hr); table.append(thead);
      const tbody = make('tbody');
      const stateMap = slurmStates();
      for (const job of jobs.slice(0, 6)) {
        const tr = make('tr');
        const stateTd = make('td');
        stateTd.append(make('span', 'custom-state ' + stateTone(job.state), stateMap[job.state] || job.state));
        tr.append(
          make('td', '', job.jobId),
          make('td', 'user-cell', job.username),
          make('td', '', job.partition),
          stateTd,
          Time.bindJob(make('td', 'number-cell time-cell'), job, source, job.state === 'PENDING' ? 'wait' : 'run')
        );
        tbody.append(tr);
      }
      table.append(tbody); wrap.append(table); body.append(wrap);
      if (jobs.length > 6) body.append(make('p', 'queue-note', T('概览仅展示前 {shown} 条，共 {total} 条', { shown: 6, total: jobs.length })));
    } else {
      body.append(make('p', 'empty', source.status === 'waiting' ? T('等待登录节点首次上报') : T('当前账号可见队列为空')));
    }

    card.append(body);
    return card;
  }

  function renderJobsSection() {
    const sec = $('overview-sec-jobs');
    const F = window.JobFormat;
    if (!config.show.jobs || !jobsData || !F) { sec.hidden = true; return; }
    const active = [...(jobsData.running || []), ...(jobsData.queued || [])];
    if (!active.length && !jobsData.summary?.running && !jobsData.summary?.queued) { sec.hidden = true; return; }
    sec.hidden = false;

    const frag = document.createDocumentFragment();
    frag.append(sectionHead('训练任务', active.length, 'jobs'));
    const grid = make('div', 'overview-card-grid');
    for (const j of active.slice(0, 12)) {
      const state = F.state(j);
      const card = make('article', 'overview-card overview-job-card');
      const head = make('div', 'overview-card-head');
      const title = make('div', 'overview-card-title');
      const dot = make('span', 'status-dot ' + state);
      const open = make('button', 'gpu-job-open', j.name);
      open.type = 'button';
      open.addEventListener('click', () => document.dispatchEvent(new CustomEvent('open-job', { detail: j.id })));
      title.append(dot, open);
      if (j.project) title.append(make('span', 'job-project', j.project));
      const actions = make('div', 'overview-card-actions');
      actions.append(make('span', 'badge ' + (state === 'running' ? 'online' : state === 'lost' ? 'error' : 'waiting'), F.stateText(j)));
      head.append(title, actions);
      card.append(head);

      const body = make('div', 'overview-card-body');
      const stats = make('div', 'gpu-job-stats');
      stats.append(make('span', '', F.where(j)));
      if (j.status === 'running') {
        stats.append(make('span', '', F.duration(F.elapsed(j))), make('span', '', `${F.hours(F.gpuHours(j))} GPU·h`));
      } else if (j.plannedAt || j.createdAt) {
        stats.append(make('span', '', F.when(j.plannedAt || j.createdAt)));
      }
      body.append(stats);
      if (Number.isFinite(j.progress) || j.message) {
        const prog = make('div', 'gpu-job-progress');
        if (Number.isFinite(j.progress)) {
          const bar = make('i', 'meter-bar');
          bar.style.setProperty('--p', `${Math.round(j.progress * 100)}%`);
          prog.append(bar, make('span', 'job-pct', `${Math.round(j.progress * 100)}%`));
        }
        if (j.message) prog.append(make('span', 'job-msg', j.message));
        body.append(prog);
      }
      card.append(body);
      grid.append(card);
    }
    frag.append(grid);
    sec.replaceChildren(frag);
  }

  function renderQuotasSection() {
    const sec = $('overview-sec-quotas');
    if (!sec) return;
    const sources = (quotasData?.sources || []).filter(s => !config.hiddenQuotas.includes(String(s.id)));
    if (!config.show.quotas || !sources.length || !window.QuotaUI) { sec.hidden = true; return; }
    sec.hidden = false;
    const frag = document.createDocumentFragment();
    frag.append(sectionHead('订阅用量', sources.length, 'quotas'));
    const grid = make('div', 'overview-card-grid');
    for (const s of sources) grid.append(window.QuotaUI.renderCard(s, { compact: true, onOpenTab: () => jumpTo('quotas') }));
    frag.append(grid);
    sec.replaceChildren(frag);
  }

  function renderCustomSection() {
    const sec = $('overview-sec-custom');
    const sources = (customData?.sources || []).filter(s => !config.hiddenCustom.includes(String(s.id)));
    if (!config.show.custom || !sources.length) { sec.hidden = true; return; }
    sec.hidden = false;
    const frag = document.createDocumentFragment();
    frag.append(sectionHead('自定义接口', sources.length, 'custom'));
    const grid = make('div', 'overview-card-grid');
    for (const s of sources) grid.append(renderCustomCard(s));
    frag.append(grid);
    sec.replaceChildren(frag);
  }

  function renderSlurmSection() {
    const sec = $('overview-sec-slurm');
    const sources = (slurmData?.sources || []).filter(s => !config.hiddenSlurm.includes(String(s.id)));
    if (!config.show.slurm || !sources.length) { sec.hidden = true; return; }
    sec.hidden = false;
    const frag = document.createDocumentFragment();
    frag.append(sectionHead('Slurm 队列', sources.length, 'slurm'));
    const grid = make('div', 'overview-card-grid');
    for (const s of sources) grid.append(renderSlurmCard(s));
    frag.append(grid);
    sec.replaceChildren(frag);
  }

  function renderCustomizer() {
    const panel = $('overview-customizer');
    const btn = $('overview-customize-btn');
    if (!panel || !btn) return;
    panel.hidden = !customizerOpen;
    btn.classList.toggle('active', customizerOpen);
    btn.setAttribute('aria-expanded', String(customizerOpen));
    if (!customizerOpen) return;

    const frag = document.createDocumentFragment();
    const header = make('div', 'customizer-head');
    header.append(make('strong', '', T('自定义概览视图')));
    const reset = make('button', 'small-button', T('恢复默认'));
    reset.type = 'button';
    reset.addEventListener('click', () => { config = DEFAULT_CONFIG(); saveConfig(); applyAll(); });
    header.append(reset);
    frag.append(header);

    const grid = make('div', 'customizer-grid');

    // Layout selector
    const layoutBox = make('div', 'customizer-block');
    layoutBox.append(make('span', 'customizer-label', T('卡片布局')));
    const seg = make('div', 'layout-switcher');
    for (const [val, label] of [['auto', T('自动多列')], ['2', T('2 列')], ['3', T('3 列')], ['list', T('单列列表')]]) {
      const b = make('button', 'small-button' + (config.layout === val ? ' active' : ''), label);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(config.layout === val));
      b.addEventListener('click', () => { config.layout = val; saveConfig(); applyAll(); });
      seg.append(b);
    }
    layoutBox.append(seg);
    grid.append(layoutBox);

    // Sections visibility & ordering
    const secBox = make('div', 'customizer-block');
    secBox.append(make('span', 'customizer-label', T('显示模块与顺序')));
    const list = make('div', 'customizer-sections');
    const secLabels = {
      gpu: T('GPU 主机'),
      quotas: T('订阅用量'),
      custom: T('自定义接口'),
      slurm: T('Slurm 队列'),
      jobs: T('训练任务'),
    };
    const secCounts = {
      gpu: hostSnapshot?.hosts?.length ?? 0,
      quotas: quotasData?.sources?.length ?? 0,
      custom: customData?.sources?.length ?? 0,
      slurm: slurmData?.sources?.length ?? 0,
      jobs: (jobsData?.running?.length ?? 0) + (jobsData?.queued?.length ?? 0),
    };
    config.sections.forEach((key, idx) => {
      const row = make('div', 'customizer-section-row');
      const label = make('label', 'checkbox');
      const cb = make('input'); cb.type = 'checkbox'; cb.checked = !!config.show[key];
      cb.addEventListener('change', () => { config.show[key] = cb.checked; saveConfig(); applyAll(); });
      label.append(cb, make('span', '', secLabels[key]), make('span', 'count', String(secCounts[key])));
      const move = make('div', 'customizer-move');
      const up = make('button', 'small-button', '↑'); up.type = 'button'; up.disabled = idx === 0;
      up.setAttribute('aria-label', T('上移'));
      up.addEventListener('click', () => {
        [config.sections[idx - 1], config.sections[idx]] = [config.sections[idx], config.sections[idx - 1]];
        saveConfig(); applyAll();
      });
      const down = make('button', 'small-button', '↓'); down.type = 'button'; down.disabled = idx === config.sections.length - 1;
      down.setAttribute('aria-label', T('下移'));
      down.addEventListener('click', () => {
        [config.sections[idx + 1], config.sections[idx]] = [config.sections[idx], config.sections[idx + 1]];
        saveConfig(); applyAll();
      });
      move.append(up, down);
      row.append(label, move);
      list.append(row);
    });
    secBox.append(list);
    grid.append(secBox);

    // Individual Quota sources toggles
    if (quotasData?.sources?.length) {
      const qBox = make('div', 'customizer-block');
      qBox.append(make('span', 'customizer-label', T('订阅用量项')));
      const pills = make('div', 'customizer-pills');
      for (const s of quotasData.sources) {
        const id = String(s.id);
        const label = make('label', 'checkbox customizer-pill');
        const cb = make('input'); cb.type = 'checkbox'; cb.checked = !config.hiddenQuotas.includes(id);
        cb.addEventListener('change', () => {
          config.hiddenQuotas = cb.checked ? config.hiddenQuotas.filter(x => x !== id) : [...new Set([...config.hiddenQuotas, id])];
          saveConfig(); applyAll();
        });
        label.append(cb, make('span', '', s.name));
        pills.append(label);
      }
      qBox.append(pills);
      grid.append(qBox);
    }

    // Individual Custom sources toggles
    if (customData?.sources?.length) {
      const cBox = make('div', 'customizer-block');
      cBox.append(make('span', 'customizer-label', T('自定义接口项')));
      const pills = make('div', 'customizer-pills');
      for (const s of customData.sources) {
        const id = String(s.id);
        const label = make('label', 'checkbox customizer-pill');
        const cb = make('input'); cb.type = 'checkbox'; cb.checked = !config.hiddenCustom.includes(id);
        cb.addEventListener('change', () => {
          config.hiddenCustom = cb.checked ? config.hiddenCustom.filter(x => x !== id) : [...new Set([...config.hiddenCustom, id])];
          saveConfig(); applyAll();
        });
        label.append(cb, make('span', '', s.name));
        pills.append(label);
      }
      cBox.append(pills);
      grid.append(cBox);
    }

    // Individual Slurm sources toggles
    if (slurmData?.sources?.length) {
      const sBox = make('div', 'customizer-block');
      sBox.append(make('span', 'customizer-label', T('Slurm 数据源项')));
      const pills = make('div', 'customizer-pills');
      for (const s of slurmData.sources) {
        const id = String(s.id);
        const label = make('label', 'checkbox customizer-pill');
        const cb = make('input'); cb.type = 'checkbox'; cb.checked = !config.hiddenSlurm.includes(id);
        cb.addEventListener('change', () => {
          config.hiddenSlurm = cb.checked ? config.hiddenSlurm.filter(x => x !== id) : [...new Set([...config.hiddenSlurm, id])];
          saveConfig(); applyAll();
        });
        label.append(cb, make('span', '', s.name));
        pills.append(label);
      }
      sBox.append(pills);
      grid.append(sBox);
    }

    frag.append(grid);
    panel.replaceChildren(frag);
  }

  function applyAll() {
    const panel = $('gpu-panel');
    if (!panel) return;
    panel.classList.toggle('overview-card-mode', config.layout !== 'list');
    panel.dataset.overviewLayout = config.layout;

    const gpuSec = $('overview-sec-gpu');
    if (gpuSec) gpuSec.hidden = !config.show.gpu;

    renderQuotasSection();
    renderCustomSection();
    renderSlurmSection();
    renderJobsSection();

    const container = $('overview-sections');
    if (container) {
      for (const key of config.sections) {
        const node = $('overview-sec-' + key);
        if (node) container.append(node);
      }
    }

    renderCustomizer();
  }

  // Expose helper for tests / debugging.
  window.OverviewConfig = {
    get: () => config,
    normalize: normalizeConfig,
    set(next) { config = normalizeConfig(next); saveConfig(); applyAll(); },
  };

  $('overview-customize-btn')?.addEventListener('click', () => {
    customizerOpen = !customizerOpen;
    renderCustomizer();
  });

  document.addEventListener('host-snapshot', e => {
    hostSnapshot = e.detail;
    const nextUser = e.detail?.username || '';
    if (nextUser !== username) { username = nextUser; loadConfig(); }
    applyAll();
  });
  document.addEventListener('slurm-data', e => { slurmData = e.detail; applyAll(); });
  document.addEventListener('custom-data', e => { customData = e.detail; applyAll(); });
  document.addEventListener('quotas-data', e => { quotasData = e.detail; applyAll(); });
  document.addEventListener('jobs-data', e => { jobsData = e.detail; applyAll(); });
  document.addEventListener('ui-language', applyAll);
  document.addEventListener('monitor-tick', () => {
    if (window.monitorActiveView === 'gpu') { renderQuotasSection(); renderCustomSection(); renderSlurmSection(); }
  });

  loadConfig();
  applyAll();
})();
