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
  const svgEl = (tag, attrs = {}) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  };

  const PROVIDER_LABELS = {
    antigravity: 'Antigravity',
    codex: 'Codex',
    claude: 'Claude',
    cursor: 'Cursor',
    copilot: 'Copilot',
    gemini: 'Gemini',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    custom: 'AI',
  };

  let data = null, inFlight = false, selected = window.monitorActiveView || 'gpu', shownStatuses = '';
  const historyOpen = new Map(); // sourceId -> days (1|7|30)
  const historyCache = new Map(); // `${sourceId}:${days}` -> payload

  const statusOf = s => {
    if (!Number.isFinite(s.receivedAt)) return 'waiting';
    if (Time.now() - s.receivedAt > Math.max(300, (s.intervalSeconds || 120) * 3) * 1000) return 'offline';
    return s.status === 'error' ? 'error' : s.status === 'warning' ? 'warning' : 'online';
  };
  const statusKey = () => data?.sources.map(statusOf).join('|') || '';
  const statusLabels = () => ({ online: T('在线'), offline: T('离线'), waiting: T('待接入'), error: T('异常'), warning: T('警告') });
  const fmtNum = (v, d = 1) => Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: d }) : '—';
  const fmtTokens = n => !Number.isFinite(n) ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n));

  function fmtShortDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '0m';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${Math.max(1, m)}m`;
  }

  function computePace(w, nowMs) {
    const used = Math.max(0, Math.min(100, Number(w.usedPercent) || 0));
    if (!w.windowSeconds || !w.resetsAt) {
      return { used, expected: null, delta: null, remainingSec: null, tone: used >= 95 ? 'bad' : used >= 80 ? 'warn' : 'good', etaSec: null };
    }
    const remainingSec = Math.max(0, (w.resetsAt - nowMs) / 1000);
    const elapsedSec = Math.max(0, Math.min(w.windowSeconds, w.windowSeconds - remainingSec));
    const expected = Math.max(0, Math.min(100, (elapsedSec / w.windowSeconds) * 100));
    const delta = used - expected;
    const tone = used >= 95 || delta > 15 ? 'bad' : delta > 3 ? 'warn' : 'good';
    let etaSec = null;
    if (elapsedSec >= 60 && used > 0 && used < 100) {
      const rate = used / elapsedSec;
      const toFull = (100 - used) / rate;
      if (toFull < remainingSec) etaSec = toFull;
    }
    return { used, expected, delta, remainingSec, tone, etaSec };
  }

  function renderWindowRow(w, nowMs) {
    const p = computePace(w, nowMs);
    const row = make('div', 'quota-window');

    const top = make('div', 'quota-window-top');
    const left = make('div', 'quota-window-label');
    left.append(make('strong', '', w.label));
    // Short tags (e.g. model pool name) show inline; long sentences stay in tooltip so the row stays crisp.
    if (w.detail && w.detail.length <= 28) left.append(make('span', 'muted quota-detail', w.detail));
    else if (w.detail) row.title = w.detail;
    const right = make('div', 'quota-window-nums');
    right.append(make('strong', 'quota-pct ' + p.tone, `${fmtNum(p.used, 0)}%`));
    if (p.remainingSec !== null) {
      right.append(make('span', 'muted quota-reset', T('{time} 后重置', { time: fmtShortDuration(p.remainingSec) })));
    }
    top.append(left, right);
    row.append(top);

    // CodexBar-style progress bar with the green "on pace" vertical tick ("绿杠")
    const track = make('div', 'quota-bar-track');
    const fill = make('div', 'quota-bar-fill ' + p.tone);
    fill.style.width = `${p.used}%`;
    track.append(fill);
    if (p.expected !== null) {
      const tick = make('div', 'quota-pace-tick');
      tick.style.left = `${p.expected}%`;
      tick.title = T('On pace 基准：{pct}%', { pct: fmtNum(p.expected, 0) });
      track.append(tick);
    }
    row.append(track);

    if (p.expected !== null) {
      const sub = make('div', 'quota-window-sub');
      const sign = p.delta >= 0 ? '+' : '';
      const paceText = p.delta <= -3
        ? T('充裕 ({delta}%)', { delta: `${sign}${fmtNum(p.delta, 0)}` })
        : p.delta <= 3
          ? T('节奏刚好 (On pace)')
          : T('偏快 ({delta}%)', { delta: `${sign}${fmtNum(p.delta, 0)}` });
      const paceSpan = make('span', 'quota-pace-label ' + p.tone, paceText);
      const projSpan = make('span', 'muted', p.used >= 100
        ? T('已达上限')
        : p.etaSec !== null
          ? T('按当前速率约 {time} 后耗尽', { time: fmtShortDuration(p.etaSec) })
          : T('按当前速率可撑到重置'));
      sub.append(paceSpan, projSpan);
      row.append(sub);
    }
    return row;
  }

  function renderHistoryChart(hist) {
    const wrap = make('div', 'quota-history-body');
    if (!hist?.windows?.length) {
      wrap.append(make('p', 'empty', T('暂无历史采样记录')));
      return wrap;
    }
    for (const w of hist.windows) {
      const block = make('div', 'quota-history-win');
      const head = make('div', 'quota-history-win-head');
      head.append(
        make('strong', '', w.label),
        make('span', 'muted', T('峰值 {peak}% · 重置 {resets} 次', { peak: fmtNum(w.peakUsedPercent, 0), resets: w.resets }))
      );
      block.append(head);

      const pts = w.points || [];
      if (pts.length < 2) {
        block.append(make('p', 'queue-note', T('采样点不足，稍后自动绘制曲线')));
        wrap.append(block);
        continue;
      }

      const W = 420, H = 76, padL = 26, padR = 6, padT = 6, padB = 16;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const minTs = pts[0].ts, maxTs = Math.max(pts[pts.length - 1].ts, minTs + 60000);
      const xOf = ts => padL + ((ts - minTs) / (maxTs - minTs)) * plotW;
      const yOf = pct => padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;

      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'quota-chart', role: 'img', 'aria-label': w.label });
      for (const mark of [0, 50, 100]) {
        const y = yOf(mark);
        svg.append(svgEl('line', { x1: padL, x2: W - padR, y1: y, y2: y, class: 'quota-chart-grid' }));
        const lbl = svgEl('text', { x: padL - 4, y: y + 3, 'text-anchor': 'end', class: 'quota-chart-axis' });
        lbl.textContent = `${mark}%`;
        svg.append(lbl);
      }

      // Dashed green on-pace reference polyline
      const expPts = pts.filter(p => Number.isFinite(p.expectedPercent));
      if (expPts.length >= 2) {
        svg.append(svgEl('polyline', {
          fill: 'none',
          class: 'quota-chart-pace',
          points: expPts.map(p => `${xOf(p.ts).toFixed(1)},${yOf(p.expectedPercent).toFixed(1)}`).join(' '),
        }));
      }

      // Used % area + line
      const linePts = pts.map(p => `${xOf(p.ts).toFixed(1)},${yOf(p.usedPercent).toFixed(1)}`).join(' ');
      const areaPts = `${xOf(pts[0].ts).toFixed(1)},${yOf(0).toFixed(1)} ${linePts} ${xOf(pts[pts.length - 1].ts).toFixed(1)},${yOf(0).toFixed(1)}`;
      svg.append(svgEl('polygon', { points: areaPts, class: 'quota-chart-area' }));
      svg.append(svgEl('polyline', { fill: 'none', points: linePts, class: 'quota-chart-line' }));

      const fmtDay = ts => new Date(ts).toLocaleDateString(window.I18n?.locale?.() || 'zh-CN', { month: 'numeric', day: 'numeric' });
      const tStart = svgEl('text', { x: padL, y: H - 2, class: 'quota-chart-axis' }); tStart.textContent = fmtDay(minTs);
      const tEnd = svgEl('text', { x: W - padR, y: H - 2, 'text-anchor': 'end', class: 'quota-chart-axis' }); tEnd.textContent = fmtDay(maxTs);
      svg.append(tStart, tEnd);

      block.append(svg);
      wrap.append(block);
    }
    return wrap;
  }

  async function loadHistory(sourceId, days) {
    const key = `${sourceId}:${days}`;
    if (historyCache.has(key)) return;
    try {
      const res = await fetch(`/api/quotas/history?source=${encodeURIComponent(sourceId)}&days=${days}`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error();
      historyCache.set(key, await res.json());
      render();
    } catch {
      historyCache.set(key, { windows: [] });
      render();
    }
  }

  function renderCard(original, { compact = false, onOpenTab = null } = {}) {
    const nowMs = Time.now();
    const s = { ...original, status: statusOf(original) };
    const provider = s.provider || 'custom';
    const card = make('article', compact ? 'overview-card quota-card compact' : 'queue-card quota-card');

    const head = make('div', compact ? 'overview-card-head' : 'queue-header');
    const title = make('div', compact ? 'overview-card-title' : 'queue-title');
    title.append(
      make('span', 'quota-provider ' + provider, PROVIDER_LABELS[provider] || provider),
      make('strong', '', s.name),
      make('span', 'badge ' + s.status, statusLabels()[s.status])
    );
    if (s.plan) title.append(make('span', 'quota-plan', s.plan));

    const actions = make('div', 'overview-card-actions');
    if (s.link) {
      const a = make('a', 'small-button', T('打开'));
      a.href = s.link; a.target = '_blank'; a.rel = 'noopener noreferrer';
      actions.append(a);
    }
    if (compact && onOpenTab) {
      const more = make('button', 'small-button', T('详情'));
      more.type = 'button';
      more.addEventListener('click', onOpenTab);
      actions.append(more);
    } else if (!compact && s.status !== 'waiting') {
      const isOpen = historyOpen.has(s.id);
      const hBtn = make('button', 'small-button' + (isOpen ? ' active' : ''), T('历史曲线'));
      hBtn.type = 'button';
      hBtn.addEventListener('click', () => {
        if (historyOpen.has(s.id)) historyOpen.delete(s.id);
        else { historyOpen.set(s.id, 7); loadHistory(s.id, 7); }
        render();
      });
      actions.append(hBtn);
    }
    head.append(title, actions);
    card.append(head);

    const body = make('div', compact ? 'overview-card-body' : 'quota-card-body');
    if (s.status === 'waiting') {
      body.append(make('p', 'empty', T('等待首次上报')));
      card.append(body);
      return card;
    }

    const ageRow = make('p', 'queue-note source-age');
    Time.bindAge(ageRow, s.receivedAt, { key: '最近上报 {age} · 每 {seconds} 秒', values: { seconds: s.intervalSeconds || 120 } });
    if (s.account && !compact) {
      const metaRow = make('div', 'quota-subhead');
      metaRow.append(make('span', 'muted custom-subtitle', s.account), ageRow);
      body.append(metaRow);
    } else {
      body.append(ageRow);
    }
    if (s.status === 'offline') body.append(make('p', 'notice', T('上报已超时，下方是最后一次快照。')));
    if (s.message) body.append(make('p', s.status === 'error' || s.status === 'warning' ? 'notice' : 'queue-notice', s.message));

    const windows = s.windows || [];
    if (windows.length) {
      const list = make('div', 'quota-windows');
      for (const w of compact ? windows.slice(0, 4) : windows) list.append(renderWindowRow(w, nowMs));
      body.append(list);
    }

    if (s.credits || s.cost) {
      const foot = make('div', 'quota-meta-strip');
      if (s.credits) {
        const c = s.credits;
        const text = c.limit != null
          ? `${fmtNum(c.used ?? (c.limit - (c.remaining ?? 0)), 2)} / ${fmtNum(c.limit, 2)} ${c.unit}`
          : c.remaining != null ? `${T('剩余')} ${fmtNum(c.remaining, 2)} ${c.unit}` : `${fmtNum(c.used, 2)} ${c.unit}`;
        foot.append(make('span', 'quota-chip', `${T('额度')}: ${text}`));
      }
      if (s.cost?.todayUsd != null) foot.append(make('span', 'quota-chip', `${T('今日')}: $${fmtNum(s.cost.todayUsd, 2)}`));
      if (s.cost?.monthUsd != null) foot.append(make('span', 'quota-chip', `${T('本月')}: $${fmtNum(s.cost.monthUsd, 2)}`));
      if (s.cost?.tokensToday != null) foot.append(make('span', 'quota-chip', `${T('今日 Tokens')}: ${fmtTokens(s.cost.tokensToday)}`));
      body.append(foot);
    }

    if (!compact && historyOpen.has(s.id)) {
      const days = historyOpen.get(s.id) || 7;
      const histBox = make('div', 'quota-history');
      const bar = make('div', 'quota-history-bar');
      bar.append(make('span', 'muted', T('用量历史（绿色虚线为 On pace 基准）')));
      const switcher = make('div', 'layout-switcher');
      for (const d of [1, 7, 30]) {
        const b = make('button', 'small-button' + (days === d ? ' active' : ''), d === 1 ? '24h' : T('{days} 天', { days: d }));
        b.type = 'button';
        b.addEventListener('click', () => { historyOpen.set(s.id, d); loadHistory(s.id, d); render(); });
        switcher.append(b);
      }
      bar.append(switcher);
      histBox.append(bar);
      const cached = historyCache.get(`${s.id}:${days}`);
      if (!cached) histBox.append(make('p', 'empty', T('正在加载…')));
      else histBox.append(renderHistoryChart(cached));
      body.append(histBox);
    }

    card.append(body);
    return card;
  }

  function render() {
    if (!data) return;
    const root = document.createDocumentFragment();
    const search = ($('quotas-search')?.value || '').trim().toLowerCase();
    shownStatuses = statusKey();
    let healthy = data.sources.length > 0;
    const matched = data.sources.filter(s => !search || `${s.name} ${s.provider || ''} ${s.plan || ''} ${s.account || ''}`.toLowerCase().includes(search));
    for (const s of data.sources) healthy &&= statusOf(s) === 'online';

    if (matched.length) {
      const grid = make('div', 'quota-grid');
      for (const s of matched) grid.append(renderCard(s, { compact: false }));
      root.append(grid);
    } else if (data.sources.length) {
      root.append(make('p', 'empty', T('没有符合筛选条件的订阅')));
    } else {
      root.append(make('p', 'empty', T('还没有订阅用量源。在「我的设备」创建一个，然后让采集脚本按文档推送数据。')));
    }
    $('quotas-sources')?.replaceChildren(root);
    const badge = $('quotas-tab-count');
    if (badge) badge.textContent = !data.sources.length ? '—' : healthy ? data.sources.length : '!';
  }

  async function refresh() {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await fetch('/api/quotas', { signal: AbortSignal.timeout(12000) });
      if (res.status === 401) { location.replace('/'); return; }
      if (!res.ok) throw new Error();
      data = await res.json();
      Time.sync(data.serverTime);
      window.monitorQuotasData = data;
      document.dispatchEvent(new CustomEvent('quotas-data', { detail: data }));
      render();
      if ($('quotas-fetch-error')) $('quotas-fetch-error').hidden = true;
    } catch {
      if ($('quotas-fetch-error')) {
        $('quotas-fetch-error').hidden = false;
        window.I18n.bind($('quotas-fetch-error'), '订阅用量数据读取失败，正在重试。');
      }
    } finally {
      inFlight = false;
    }
  }

  window.QuotaUI = { renderCard, computePace, statusOf };

  document.addEventListener('monitor-view', e => { selected = e.detail; if (selected === 'quotas') refresh(); });
  document.addEventListener('ui-language', render);
  document.addEventListener('monitor-tick', () => { if (data && (selected === 'quotas' || statusKey() !== shownStatuses)) render(); });
  $('quotas-search')?.addEventListener('input', render);
  refresh();
  setInterval(() => { if (selected === 'quotas') refresh(); }, 15000);
  setInterval(() => { if (selected !== 'quotas') refresh(); }, 60000);
})();
