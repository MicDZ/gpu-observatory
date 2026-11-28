(() => {
  const T = (key, values) => window.I18n.t(key, values);
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const now = () => window.LiveTime?.now?.() ?? Date.now();

  // Shared formatting, also used by the GPU overview (app.js).
  const pad = n => String(n).padStart(2, '0');
  const fmt = {
    duration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return '—';
      const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60), mm = m % 60;
      return d ? `${d}d ${h}h` : h ? `${h}h ${pad(mm)}m` : m ? `${m}m` : `${Math.max(0, Math.floor(ms / 1000))}s`;
    },
    when(t) {
      if (!Number.isFinite(t)) return '—';
      const d = new Date(t), today = new Date(now());
      const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      if (d.toDateString() === today.toDateString()) return hm;
      return (d.getFullYear() === today.getFullYear() ? '' : d.getFullYear() + '-') + `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
    },
    full: t => Number.isFinite(t) ? new Date(t).toLocaleString(window.I18n.locale(), { hour12: false }) : '—',
    mib: v => !Number.isFinite(v) || v <= 0 ? '—' : v >= 1024 ? `${(v / 1024).toFixed(v >= 10240 ? 0 : 1)} G` : `${Math.round(v)} M`,
    hours: v => !Number.isFinite(v) ? '—' : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2),
    elapsed: j => j.status === 'running' ? now() - j.startedAt : j.durationMs,
    gpuHours: j => j.status === 'running' && j.startedAt && j.gpus?.length ? j.gpus.length * (now() - j.startedAt) / 3600000 : j.gpuHours,
    state: j => j.lost ? 'lost' : j.status,
    stateText: j => T({ queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消', lost: '失联' }[fmt.state(j)]),
    where: j => [j.hostName || j.hostname, j.gpus?.length ? 'GPU ' + j.gpus.join(',') : ''].filter(Boolean).join(' · ') || '—',
  };
  window.JobFormat = fmt;
  if (document.body.dataset.page !== 'dashboard' || !$('jobs-panel')) return;

  let data = { running: [], queued: [], finished: [], next: null, summary: null }, open = new Set(), timer = null, loading = false;
  const query = () => { const q = $('jobs-search').value.trim(), p = $('jobs-project').value; return (q ? '&q=' + encodeURIComponent(q) : '') + (p ? '&project=' + encodeURIComponent(p) : ''); };
  async function get(path) {
    const r = await fetch(path, { cache: 'no-store' });
    if (r.status === 401) { location.replace('/'); throw Error(); }
    const body = await r.json(); if (!r.ok) throw Error(body.error || 'Failed'); return body;
  }
  async function refresh(full = false) {
    if (loading) return; loading = true;
    try {
      const q = query();
      const [running, queued, finished] = await Promise.all([get('/api/jobs?state=running&limit=200' + q), get('/api/jobs?state=queued&limit=200' + q),
        full || !data.finished.length ? get('/api/jobs?state=finished&limit=50' + q) : null]);
      data.running = running.jobs; data.queued = queued.jobs; data.summary = running.summary;
      if (finished) { data.finished = finished.jobs; data.next = finished.next; }
      $('jobs-error').hidden = true; window.monitorJobsData = data; document.dispatchEvent(new CustomEvent('jobs-data', { detail: data })); render();
    } catch (e) { if (e.message) { $('jobs-error').hidden = false; window.I18n.bind($('jobs-error'), e.message === 'Failed' ? '训练任务暂时无法读取' : e.message); } }
    finally { loading = false; }
  }
  async function more() {
    if (!data.next) return;
    const page = await get(`/api/jobs?state=finished&limit=50&before=${data.next}` + query());
    data.finished.push(...page.jobs); data.next = page.next; render();
  }
  async function act(path, method) {
    const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' } });
    if (!r.ok) { const b = await r.json().catch(() => ({})); $('jobs-error').hidden = false; window.I18n.bind($('jobs-error'), b.error || '操作失败'); return; }
    await refresh(true);
  }

  function meter(cls, percent) { const bar = el('i', 'meter-bar ' + cls); bar.style.setProperty('--p', `${Math.max(0, Math.min(100, percent))}%`); return bar; }
  function detail(j) {
    const box = el('div', 'job-detail'), grid = el('dl', 'job-fields');
    const add = (label, value, cls = '') => { if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return; grid.append(el('dt', '', T(label)), el('dd', cls, Array.isArray(value) ? value.join(', ') : String(value))); };
    add('启动脚本', j.script, 'mono'); add('命令', j.command, 'mono'); add('工作目录', j.workdir, 'mono'); add('代码版本', j.gitRef, 'mono');
    add('日志', j.logPath, 'mono'); add('说明', j.notes); add('状态信息', j.message);
    for (const [k, v] of Object.entries(j.extra || {})) { grid.append(el('dt', 'extra-key', k), el('dd', '', String(v))); }
    add('标签', j.tags); add('发起者', j.agent);
    add('创建', fmt.full(j.createdAt)); if (j.plannedAt) add('计划开始', fmt.full(j.plannedAt));
    if (j.startedAt) add('开始', fmt.full(j.startedAt)); if (j.endedAt) add('结束', fmt.full(j.endedAt));
    if (j.avgUtilization !== null) add('平均利用率', `${Math.round(j.avgUtilization)}%`);
    if (j.status === 'running') add('当前内存 / 显存', `${fmt.mib(j.ramMiB)} / ${fmt.mib(j.vramMiB)}`);
    if (j.exitCode !== null) add('退出码', j.exitCode); add('PID', j.pid); add('ID', j.id, 'mono');
    box.append(grid);
    const actions = el('div', 'job-actions');
    const button = (label, fn, cls = 'small-button') => { const b = el('button', cls, T(label)); b.type = 'button'; b.addEventListener('click', fn); actions.append(b); };
    if (j.status === 'queued') button('取消任务', () => confirm(T('取消排队任务「{name}」？', { name: j.name })) && act(`/api/jobs/${j.id}/cancel`, 'POST'));
    if (['succeeded', 'failed', 'cancelled'].includes(j.status)) button('删除记录', () => confirm(T('删除任务记录「{name}」？此操作不可恢复。', { name: j.name })) && act(`/api/jobs/${j.id}`, 'DELETE'), 'small-button danger');
    if (actions.childElementCount) box.append(actions);
    return box;
  }
  function row(j) {
    const state = fmt.state(j), wrap = el('article', 'job ' + state + (open.has(j.id) ? ' open' : '')); wrap.id = 'job-' + j.id;
    const head = el('button', 'job-row'); head.type = 'button'; head.setAttribute('aria-expanded', String(open.has(j.id)));
    const dot = el('span', 'status-dot job-dot ' + state); dot.title = fmt.stateText(j); dot.setAttribute('aria-label', fmt.stateText(j));
    const title = el('span', 'job-title'); title.append(dot, el('span', 'job-name', j.name));
    if (j.project) title.append(el('span', 'job-project', j.project));
    const where = el('span', 'job-where', fmt.where(j));
    const start = el('span', 'job-start', j.status === 'queued' ? (j.plannedAt ? '⏲ ' + fmt.when(j.plannedAt) : fmt.when(j.createdAt)) : fmt.when(j.startedAt));
    start.title = j.status === 'queued' ? T(j.plannedAt ? '计划开始' : '创建') : T('开始');
    const dur = el('span', 'job-duration', j.status === 'queued' ? '' : fmt.duration(fmt.elapsed(j)));
    const queued = j.status === 'queued', gh = fmt.gpuHours(j), hours = el('span', 'job-hours');
    if (!queued) hours.append(el('b', '', fmt.hours(gh)), el('small', '', gh === null || gh === undefined ? '' : ' GPU·h'));
    const ram = el('span', 'job-ram', queued ? '' : fmt.mib(j.peakRamMiB)); ram.title = T('峰值内存');
    const vram = el('span', 'job-vram', queued ? '' : fmt.mib(j.peakVramMiB)); vram.title = T('峰值显存');
    const result = el('span', 'job-result');
    if (j.status === 'running') {
      if (Number.isFinite(j.progress)) { result.append(meter('util', j.progress * 100), el('span', 'job-pct', `${Math.round(j.progress * 100)}%`)); }
      else result.append(el('span', 'job-msg', j.message || (j.lost ? fmt.stateText(j) : '')));
      if (j.lost) result.classList.add('lost');
    } else if (j.status === 'queued') result.append(el('span', 'job-msg', j.notes || ''));
    else { result.append(el('span', 'job-state ' + j.status, fmt.stateText(j) + (j.status === 'failed' && j.exitCode ? ` · ${j.exitCode}` : ''))); if (j.message) result.title = j.message; }
    head.append(title, where, start, dur, hours, ram, vram, result);
    head.addEventListener('click', () => { open.has(j.id) ? open.delete(j.id) : open.add(j.id); render(); });
    wrap.append(head); if (open.has(j.id)) wrap.append(detail(j));
    return wrap;
  }
  function section(id, list, empty) {
    const box = $(id); box.closest('section').hidden = !list.length && id !== 'jobs-finished';
    box.replaceChildren(...(list.length ? list.map(row) : [el('p', 'empty', T(empty))]));
  }
  function render() {
    const s = data.summary; if (!s) return;
    $('jobs-tab-count').textContent = s.running || '—';
    $('jobs-stat-running').textContent = s.running; $('jobs-stat-queued').textContent = s.queued;
    $('jobs-stat-finished').textContent = s.finished; $('jobs-stat-hours').textContent = fmt.hours(s.gpuHours);
    const select = $('jobs-project'), current = select.value, projects = s.projects || [];
    if (select.options.length - 1 !== projects.length || projects.some((p, i) => select.options[i + 1].value !== p)) {
      const first = select.options[0]; select.replaceChildren(first, ...projects.map(p => { const o = el('option', '', p); o.value = p; return o; }));
      select.value = projects.includes(current) ? current : '';
    }
    section('jobs-running', data.running, '');
    section('jobs-queued', data.queued, '');
    section('jobs-finished', data.finished, '还没有训练任务记录。');
    $('jobs-more').hidden = !data.next;
    $('jobs-install').textContent = `${location.origin}/skill`;
    $('jobs-empty-hint').hidden = !!(data.running.length || data.queued.length || data.finished.length) || !!query();
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(async () => { await refresh(window.monitorActiveView === 'jobs'); schedule(); }, window.monitorActiveView === 'jobs' ? 10000 : 30000); }
  let typing; $('jobs-search').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => refresh(true), 250); });
  $('jobs-project').addEventListener('change', () => refresh(true));
  $('jobs-more').addEventListener('click', more);
  document.addEventListener('monitor-view', e => { if (e.detail === 'jobs') { refresh(true); schedule(); } });
  document.addEventListener('ui-language', render);
  // Opened from a GPU's details on the overview.
  document.addEventListener('open-job', async e => {
    open.add(e.detail); $('view-jobs').click(); await refresh(true);
    $('job-' + e.detail)?.scrollIntoView({ block: 'center' });
  });
  refresh(true); schedule();
})();
