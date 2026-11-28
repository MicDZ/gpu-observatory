const T = (key, values) => window.I18n.t(key, values);
const Time = window.LiveTime;
const $ = id => document.getElementById(id);
const el = (tag, cls, content) => { const node = document.createElement(tag); if (cls) node.className = cls; if (content !== undefined) node.textContent = content; return node; };
const format = (n, digits = 0) => Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: digits }) : '—';
const gib = n => Number.isFinite(n) ? format(n / 1024, 1) : '—';
if (document.body.dataset.page === 'login') {
  $('login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector('button');
    button.disabled = true; $('login-error').removeAttribute('data-i18n'); $('login-error').textContent = '';
    try {
      const response = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error('Sign-in failed'), { userMessage: result.error || '登录失败' });
      location.replace(location.pathname==='/devices'||result.onboarding?'/devices':'/');
    } catch (error) { window.I18n.bind($('login-error'), error.userMessage || '连接失败，请重试'); }
    finally { button.disabled = false; }
  });
} else if (document.body.dataset.page === 'dashboard') {
  let snapshot = null, shownStatuses = '';
  const statusKey = () => snapshot?.hosts.map(h => Time.sourceStatus(h, Time.now())).join('|') || '';
  const stored = name => { try { return new Set(JSON.parse(sessionStorage.getItem(name)) || []); } catch { return new Set(); } };
  const expanded = stored('gpu-expanded'), collapsed = stored('gpu-host-collapsed');
  const remember = () => { try { sessionStorage.setItem('gpu-expanded', JSON.stringify([...expanded])); sessionStorage.setItem('gpu-host-collapsed', JSON.stringify([...collapsed])); } catch {} };
  const isFree = g => g.processesAvailable && g.processes.length === 0 && g.utilization !== null && g.utilization < 5;
  const keyFor = (h, g) => `${h.id}/${g.uuid}`;
  const clamp = n => Math.max(0, Math.min(100, n));
  const pct = (v, max) => Number.isFinite(v) && max ? clamp(v / max * 100) : null;
  // A meter is value + bar; the colour and unit identify the metric, so no label is needed.
  function meter(kind, label, percent, value, limit, unit) {
    const box = el('div', 'meter ' + kind), text = el('span', 'meter-value', value);
    if (limit) text.append(el('span', 'meter-limit', limit));
    if (unit) text.append(el('span', 'meter-unit', unit));
    const bar = el('i', 'meter-bar'); bar.style.setProperty('--p', `${percent ?? 0}%`);
    box.title = `${label} ${value}${limit || ''}${unit ? ' ' + unit : ''}`;
    box.setAttribute('role', 'meter'); box.setAttribute('aria-label', box.title);
    box.setAttribute('aria-valuemin', '0'); box.setAttribute('aria-valuemax', '100'); box.setAttribute('aria-valuenow', String(Math.round(percent ?? 0)));
    box.append(text, bar); return box;
  }
  const heat = t => !Number.isFinite(t) ? '' : t >= 85 ? ' hot' : t >= 75 ? ' warm' : t < 45 ? ' cool' : '';
  // Training jobs (from the gpu-jobs skill) currently placed on this GPU.
  function jobCard(j) {
    const F = window.JobFormat, card = el('div', 'gpu-job' + (j.lost ? ' lost' : '')), head = el('div', 'gpu-job-head');
    const dot = el('span', 'status-dot ' + (j.lost ? 'lost' : 'running')); dot.title = F.stateText(j);
    const open = el('button', 'gpu-job-open', j.name); open.type = 'button'; open.title = T('在训练任务中查看');
    open.addEventListener('click', () => document.dispatchEvent(new CustomEvent('open-job', { detail: j.id })));
    head.append(dot, open);
    if (j.project) head.append(el('span', 'job-project', j.project));
    if (j.lost) head.append(el('span', 'badge offline', F.stateText(j)));
    const stats = el('div', 'gpu-job-stats');
    const stat = (label, value) => { const s = el('span'); if (label) s.append(el('small', '', T(label) + ' ')); s.append(value); stats.append(s); };
    if (j.script) { const s = el('span', 'mono', j.script); s.title = j.command || j.script; stats.append(s); }
    stat('', `${F.when(j.startedAt)} · ${F.duration(F.elapsed(j))}`);
    stat('', `${F.hours(F.gpuHours(j))} GPU·h`);
    stat('内存', `${F.mib(j.ramMiB)}${j.peakRamMiB && F.mib(j.peakRamMiB) !== F.mib(j.ramMiB) ? ' / ' + F.mib(j.peakRamMiB) : ''}`);
    stat('显存', F.mib(j.vramMiB ?? j.peakVramMiB));
    card.append(head, stats);
    if (Number.isFinite(j.progress) || j.message) {
      const progress = el('div', 'gpu-job-progress');
      if (Number.isFinite(j.progress)) { const bar = el('i', 'meter-bar'); bar.style.setProperty('--p', `${Math.round(j.progress * 100)}%`); progress.append(bar, el('span', 'job-pct', `${Math.round(j.progress * 100)}%`)); }
      if (j.message) progress.append(el('span', 'job-msg', j.message));
      card.append(progress);
    }
    return card;
  }
  function details(h, g, id, jobs = []) {
    const content = el('div', 'gpu-details'); content.id = id;
    for (const j of jobs) content.append(jobCard(j));
    const meta = el('div', 'detail-meta');
    for (const value of [`${g.name || 'GPU'} · GPU ${g.index}`, `Driver ${h.driverVersion || '—'}`, g.uuid]) meta.append(el('span', '', value));
    content.append(meta);
    if (g.processes.length) {
      const wrap = el('div', 'process-table-wrap'), table = el('table', 'process-table');
      table.setAttribute('aria-label', T('{host} GPU {index} 进程详情',{host:h.name,index:g.index}));
      const head = el('thead'), headRow = el('tr');
      for (const label of [T("用户"), 'PID', T("进程"), T("显存 MiB")]) { const th = el('th', '', label); th.scope = 'col'; headRow.append(th); }
      head.append(headRow); table.append(head); const body = el('tbody');
      for (const p of g.processes) {
        const r = el('tr'); r.append(el('td', 'user-cell', p.username || T("未知 / 无权限")), el('td', 'pid-cell', p.pid), el('td', 'process-command', p.command || T("不可读取")), el('td', 'number-cell', format(p.gpuMemory))); body.append(r);
      }
      table.append(body); wrap.append(table); content.append(wrap);
    } else content.append(el('p', 'process-empty', g.processesAvailable ? T("当前未检测到 GPU 进程。") : T("进程信息不可读取，请检查权限或驱动支持。")));
    return content;
  }
  function gpuRows(h, g) {
    const key = keyFor(h, g), open = expanded.has(key), detailId = `detail-${h.id}-${g.index}`, free = h.status === 'online' && isFree(g);
    const row = el('div', 'gpu-row' + (h.status !== 'online' ? ' stale' : '') + (open ? ' expanded' : '') + (free ? ' free' : ''));
    const name = el('div', 'gpu-name'); name.title = `${g.name}\n${g.uuid}`;
    name.append(el('span', 'gpu-index', g.index), el('span', 'model', (g.name || T("未知 GPU")).replace(/^NVIDIA (GeForce )?/, '')));
    const temp = el('div', 'gpu-temp' + heat(g.temperature), Number.isFinite(g.temperature) ? `${format(g.temperature)}°` : '—');
    temp.title = `${T('温度')} ${format(g.temperature)} °C`;
    const users = [...new Set(g.processes.map(p => p.username || T("未知 / 无权限")))];
    const userCell = el('div', 'gpu-users truncate', users.join(', ') || (free ? T("空闲") : g.processesAvailable ? '—' : T("不可读取")));
    userCell.title = users.join('\n');
    const button = el('button', 'process-toggle');
    button.id = `toggle-${h.id}-${g.index}`; button.setAttribute('aria-expanded', String(open)); button.setAttribute('aria-controls', detailId);
    button.setAttribute('aria-label', T('{action} {host} GPU {index} 的进程详情',{action:open?T('收起'):T('展开'),host:h.name,index:g.index}));
    const commands = [...new Set(g.processes.map(p => p.command || T("不可读取")))].join(', ');
    const jobsHere = (h.jobs || []).filter(j => j.gpus?.includes(g.index));
    button.title = g.processes.map(p => `${p.username || '?'} · ${p.pid} · ${p.command || '?'} · ${format(p.gpuMemory)} MiB`).join('\n') || T("查看 GPU 详情");
    button.append(el('span', 'chevron', open ? '▾' : '▸'));
    if (g.processes.length) button.append(el('span', 'process-count', g.processes.length));
    if (jobsHere.length) { const label = el('span', 'truncate job-label', jobsHere.map(j => j.name).join(', ')); label.title = jobsHere.map(j => `${j.name}${j.project ? ' · ' + j.project : ''}`).join('\n'); button.append(label); }
    else button.append(el('span', 'truncate', commands || (h.status !== 'online' ? T("历史快照") : !g.processesAvailable ? T("不可读取") : '')));
    button.addEventListener('click', () => { open ? expanded.delete(key) : expanded.add(key); remember(); render(); });
    row.append(name,
      meter('util', T('利用率'), Number.isFinite(g.utilization) ? clamp(g.utilization) : null, `${format(g.utilization)}`, '', '%'),
      meter('memory', T('显存'), pct(g.memoryUsed, g.memoryTotal), gib(g.memoryUsed), `/${gib(g.memoryTotal)}`, 'G'),
      meter('power', T('功耗'), pct(g.powerDraw, g.powerLimit), format(g.powerDraw), Number.isFinite(g.powerLimit) ? `/${format(g.powerLimit)}` : '', 'W'),
      temp, userCell, button);
    return open ? [row, details(h, g, detailId, jobsHere)] : [row];
  }
  // Host order is a per-browser preference: drag the grip (or use arrow keys on it) to reorder.
  let hostOrder = [], dragState = null;
  const orderKey = () => `gpu-host-order:${snapshot?.username || ''}`;
  const loadOrder = () => { try { const v = JSON.parse(localStorage.getItem(orderKey())); hostOrder = Array.isArray(v) ? v.map(String) : []; } catch { hostOrder = []; } };
  function sortHosts(list) {
    const rank = new Map(hostOrder.map((id, i) => [id, i]));
    return list.map((h, i) => [h, rank.has(String(h.id)) ? rank.get(String(h.id)) : hostOrder.length + i]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
  }
  function saveOrder(visibleIds) {
    // Hosts hidden by a filter keep their slots; only the visible ones are permuted.
    const all = sortHosts(snapshot.hosts).map(h => String(h.id)), visible = new Set(visibleIds), queue = [...visibleIds];
    hostOrder = all.map(id => visible.has(id) ? queue.shift() : id);
    try { localStorage.setItem(orderKey(), JSON.stringify(hostOrder)); } catch {}
    snapshot.hosts = sortHosts(snapshot.hosts);
    document.dispatchEvent(new CustomEvent('host-snapshot', { detail: snapshot }));
  }
  const groupIds = () => [...$('hosts').querySelectorAll('.host-group')].map(g => g.dataset.hostId);
  function flipMove(container, skip, moveFn) {
    const cards = [...container.querySelectorAll('.host-group')];
    for (const c of cards) { c.style.transition = 'none'; c.style.transform = ''; }
    const first = new Map(cards.map(c => [c, c.getBoundingClientRect()]));
    moveFn();
    for (const c of cards) {
      if (c === skip) continue;
      const a = first.get(c), b = c.getBoundingClientRect();
      if (!a) continue;
      const dx = a.left - b.left, dy = a.top - b.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) { c.style.transition = ''; continue; }
      c.style.transition = 'none';
      c.style.transform = `translate(${dx}px,${dy}px)`;
      c.getBoundingClientRect();
      c.style.transition = 'transform 180ms cubic-bezier(.2,0,0,1)';
      c.style.transform = '';
      c.addEventListener('transitionend', () => { c.style.transition = ''; }, { once: true });
    }
  }
  function dragHandle(h) {
    const handle = el('span', 'drag-handle', '⠿'); handle.tabIndex = 0; handle.id = `drag-${h.id}`;
    handle.setAttribute('role', 'button'); handle.title = T('拖动调整顺序');
    handle.setAttribute('aria-label', T('调整 {host} 的显示顺序（方向键移动）', { host: h.name }));
    handle.addEventListener('keydown', event => {
      const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key]; if (!step) return;
      event.preventDefault();
      const ids = groupIds(), i = ids.indexOf(String(h.id)), j = i + step;
      if (i < 0 || j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]]; saveOrder(ids); render();
    });
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || dragState) return;
      event.preventDefault();
      const group = handle.closest('.host-group'), rect = group.getBoundingClientRect();
      const ghost = group.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.classList.add('drag-ghost');
      ghost.style.width = `${rect.width}px`;
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      ($('gpu-panel') || document.body).append(ghost);
      group.classList.add('dragging', 'drag-placeholder');
      document.body.classList.add('is-dragging-host');
      dragState = {
        group, ghost, lastTarget: null, lockUntil: 0, lastSwapX: event.clientX, lastSwapY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
      };
      const onMove = ev => {
        if (!dragState) return;
        const { group: g, ghost: gh, offsetX, offsetY } = dragState;
        const x = ev.clientX, y = ev.clientY;
        gh.style.left = `${x - offsetX}px`;
        gh.style.top = `${y - offsetY}px`;
        if (y < 56) scrollBy(0, -14); else if (y > innerHeight - 56) scrollBy(0, 14);
        const nowTs = performance.now();
        if (nowTs < dragState.lockUntil) return;
        const hostsEl = $('hosts');
        const cards = [...hostsEl.querySelectorAll('.host-group')];
        const hit = cards.find(card => {
          if (card === g) return false;
          const r = card.getBoundingClientRect();
          return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
        });
        if (!hit) {
          dragState.lastTarget = null;
        } else if (hit !== dragState.lastTarget && Math.hypot(x - dragState.lastSwapX, y - dragState.lastSwapY) >= 14) {
          const from = cards.indexOf(g), to = cards.indexOf(hit);
          if (from >= 0 && to >= 0 && from !== to) {
            flipMove(hostsEl, g, () => { if (from < to) hit.after(g); else hit.before(g); });
            dragState.lastTarget = hit;
            dragState.lastSwapX = x;
            dragState.lastSwapY = y;
            dragState.lockUntil = nowTs + 220;
          }
        }
      };
      const finish = () => {
        if (!dragState) return;
        const { group: g, ghost: gh } = dragState;
        dragState = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('blur', finish);
        window.removeEventListener('keydown', onKey);
        gh.remove();
        g.classList.remove('dragging', 'drag-placeholder');
        document.body.classList.remove('is-dragging-host');
        saveOrder(groupIds());
        render();
      };
      const onKey = ev => { if (ev.key === 'Escape') finish(); };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
      window.addEventListener('keydown', onKey);
    });
    return handle;
  }
  // Reachable addresses help reconnect over SSH after DHCP or network changes.
  function copyText(value) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
    const area = el('textarea'); area.value = value; area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.append(area); area.select();
    try { document.execCommand('copy'); return Promise.resolve(); } catch (error) { return Promise.reject(error); } finally { area.remove(); }
  }
  function addressChips(h) {
    const wrap = el('span', 'host-addresses'), list = Array.isArray(h.network) ? h.network : [];
    const primary = list.filter(n => n.up !== false).flatMap(n => n.ipv4.map(ip => ({ name: n.name, ip })));
    if (!primary.length) return wrap;
    const details = list.map(n => [`${n.name}${n.up === false ? ' (down)' : ''}${n.speedMbps ? ` · ${n.speedMbps} Mb/s` : ''}`,
      ...n.ipv4.map(ip => `  ${ip}`), ...n.ipv6.map(ip => `  ${ip}`), ...(n.mac ? [`  MAC ${n.mac}`] : [])].join('\n')).join('\n');
    const shown = primary.slice(0, 2);
    for (const a of shown) {
      const chip = el('button', 'ip-chip'); chip.type = 'button';
      chip.append(el('span', 'ip-iface', a.name), el('span', 'ip-value', a.ip));
      chip.title = `${T('点击复制 IP')}\n\n${details}`;
      chip.setAttribute('aria-label', T('复制 {host} 的 IP {ip}', { host: h.name, ip: a.ip }));
      chip.addEventListener('click', event => {
        event.stopPropagation();
        copyText(a.ip).then(() => { chip.classList.add('copied'); chip.lastChild.textContent = T('已复制'); setTimeout(() => { chip.classList.remove('copied'); chip.lastChild.textContent = a.ip; }, 1200); }).catch(() => {});
      });
      wrap.append(chip);
    }
    if (primary.length > shown.length) { const more = el('span', 'ip-more', `+${primary.length - shown.length}`); more.title = details; wrap.append(more); }
    return wrap;
  }
  function render() {
    if (!snapshot || dragState) return;
    const focusId = document.activeElement?.id;
    const query = $('search').value.trim().toLowerCase(), freeOnly = $('free-only').checked;
    const hosts = snapshot.hosts.map(h => ({...h, status:Time.sourceStatus(h, Time.now())}));
    shownStatuses = hosts.map(h => h.status).join('|');
    const online = hosts.filter(h => h.status === 'online'), gpus = online.flatMap(h => h.gpus || []);
    $('stat-hosts').textContent = `${online.length}/${snapshot.hosts.length}`;
    $('stat-gpus').textContent = gpus.length;
    $('stat-users').textContent = new Set(gpus.flatMap(g => g.processes.map(p => p.username).filter(Boolean))).size;
    const sum = (key, list = gpus.filter(g => Number.isFinite(g[key]))) => list.length ? list.reduce((s, g) => s + g[key], 0) : null;
    const memUsed = sum('memoryUsed'), memTotal = sum('memoryTotal'), power = sum('powerDraw'), powerLimit = sum('powerLimit');
    $('stat-memory').textContent = gib(memUsed); $('stat-memory-total').textContent = `/ ${gib(memTotal)} GiB`;
    $('stat-memory-bar').style.setProperty('--p', `${pct(memUsed, memTotal) ?? 0}%`);
    const kw = n => Number.isFinite(n) ? format(n / 1000, 2) : '—';
    $('stat-power').textContent = kw(power); $('stat-power-total').textContent = `/ ${kw(powerLimit)} kW`;
    $('stat-power-bar').style.setProperty('--p', `${pct(power, powerLimit) ?? 0}%`);
    $('account').textContent = snapshot.username;
    const fragment = document.createDocumentFragment(); let count = 0;
    for (const h of hosts) {
      const matchesHost = `${h.name} ${h.hostname || ''} ${(h.network || []).flatMap(n => n.ipv4).join(' ')}`.toLowerCase().includes(query);
      const matching = (h.gpus || []).filter(g => (!query || matchesHost || `${g.name} ${g.index} ${g.processes.map(p => `${p.username} ${p.pid} ${p.command}`).join(' ')} ${(h.jobs || []).filter(j => j.gpus?.includes(g.index)).map(j => `${j.name} ${j.project || ''}`).join(' ')}`.toLowerCase().includes(query)) && (!freeOnly || h.status === 'online' && isFree(g)));
      if ((freeOnly || query && !matchesHost) && !matching.length) continue;
      count++;
      // Search reveals matches even if their host was previously collapsed.
      const isCollapsed = collapsed.has(h.id) && !query && !freeOnly;
      const head = el('div', 'host-row'), button = el('button', 'host-toggle');
      button.id = `host-toggle-${h.id}`; button.setAttribute('aria-expanded', String(!isCollapsed));
      const statusText = {online:T("在线"),offline:T("离线"),waiting:T("待接入"),error:T("异常")}[h.status];
      const dot = el('span', 'status-dot ' + h.status); dot.title = statusText; dot.setAttribute('aria-label', statusText);
      button.append(el('span', 'chevron', isCollapsed ? '▸' : '▾'), dot, el('span', 'host-name', h.name));
      if (isCollapsed && matching.length) button.append(el('span', 'host-gpu-count', `× ${matching.length}`));
      button.addEventListener('click', () => { collapsed.has(h.id) ? collapsed.delete(h.id) : collapsed.add(h.id); remember(); render(); });
      const info = el('div', 'host-info');
      if (h.status !== 'online') info.append(el('span', 'badge ' + h.status, statusText));
      if (Math.abs(h.clockSkewSeconds || 0) > 120) { const warning = el('span', 'clock-warning', T("时钟偏差")); warning.title = T('主机时钟偏差约 {minutes} 分钟；在线状态按服务器接收时间判断。',{minutes:Math.round(Math.abs(h.clockSkewSeconds)/60)}); info.append(warning); }
      info.append(addressChips(h), Time.bindAge(el('span', 'report-age'), h.receivedAt));
      const title = el('div', 'host-title'); title.append(dragHandle(h), button);
      head.append(title, info);
      const group = el('section', 'host-group' + (isCollapsed ? ' collapsed' : '')); group.dataset.hostId = String(h.id); group.append(head); fragment.append(group);
      if (isCollapsed) continue;
      if (h.error || !matching.length) group.append(el('p', 'empty', h.error || (h.status === 'waiting' ? T("等待首次上报") : T("暂无 GPU 数据"))));
      for (const g of matching) group.append(...gpuRows(h, g));
    }
    if (!count) fragment.append(el('p', 'empty', T("没有符合筛选条件的 GPU")));
    $('hosts').replaceChildren(fragment);
    if (focusId && /^(toggle-|host-toggle-|drag-)/.test(focusId)) $(focusId)?.focus({ preventScroll: true });
  }
  async function refresh() {
    try {
      const response = await fetch('/api/snapshot', { signal: AbortSignal.timeout(12000) });
      if (response.status === 401) { location.replace('/'); return; }
      if (!response.ok) throw new Error('Failed');
      snapshot = await response.json(); loadOrder(); snapshot.hosts = sortHosts(snapshot.hosts); Time.sync(snapshot.serverTime); render();
      window.monitorHostSnapshot = snapshot;
      document.dispatchEvent(new CustomEvent('host-snapshot', { detail: snapshot }));
      Time.bindClock($('refresh-state'));
      $('live-dot').classList.remove('bad'); $('connection-error').hidden = true;
    } catch {
      Time.unbind($('refresh-state')); window.I18n.bind($('refresh-state'),'连接中断'); $('live-dot').classList.add('bad');
      $('connection-error').hidden = false; window.I18n.bind($('connection-error'),'连接中断，当前数据可能已过期，正在自动重连…');
    } finally { setTimeout(refresh, 5000); }
  }
  $('search').addEventListener('input', render); $('free-only').addEventListener('change', render);
  $('expand-all').addEventListener('click', () => { collapsed.clear(); for (const h of snapshot?.hosts || []) for (const g of h.gpus || []) expanded.add(keyFor(h,g)); remember(); render(); });
  $('collapse-all').addEventListener('click', () => { expanded.clear(); collapsed.clear(); remember(); render(); });
  $('logout').addEventListener('click', async () => {
    try { const response = await fetch('/api/logout', { method: 'POST' }); if (response.ok) location.replace('/'); else throw new Error(); }
    catch { $('connection-error').hidden = false; window.I18n.bind($('connection-error'),'退出失败，请检查网络后重试。'); }
  });
  document.addEventListener('ui-language',render);
  document.addEventListener('monitor-tick',()=>{if(snapshot&&statusKey()!==shownStatuses)render();});
  refresh();
}
