import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../public/overview.js', import.meta.url), 'utf8');

function makeNode(tag, id = '') {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    textContent: '',
    title: '',
    dataset: {},
    style: { setProperty() {} },
    children: [],
    className: '',
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      contains: c => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => attrs.get(k),
    addEventListener: (ev, fn) => { listeners.set(ev, fn); },
    click: () => listeners.get('click')?.(),
    append(...items) {
      for (const item of items) {
        if (item?.tagName === 'FRAGMENT') this.children.push(...item.children);
        else if (item) {
          const idx = this.children.indexOf(item);
          if (idx >= 0) this.children.splice(idx, 1);
          this.children.push(item);
        }
      }
    },
    replaceChildren(...items) { this.children = []; this.append(...items); },
  };
  return node;
}

function loadOverview(storage = new Map()) {
  const nodes = new Map();
  for (const id of ['gpu-panel', 'overview-customize-btn', 'overview-customizer', 'overview-sections', 'overview-sec-gpu', 'overview-sec-custom', 'overview-sec-slurm', 'overview-sec-jobs', 'view-custom', 'view-slurm', 'view-jobs']) {
    nodes.set(id, makeNode('div', id));
  }
  const docListeners = new Map();
  const doc = {
    body: { dataset: { page: 'dashboard' } },
    getElementById: id => nodes.get(id) || null,
    createElement: tag => makeNode(tag),
    createDocumentFragment: () => makeNode('fragment'),
    addEventListener: (ev, fn) => docListeners.set(ev, fn),
    dispatchEvent: ev => docListeners.get(ev.type)?.(ev),
  };
  const win = {
    I18n: { t: k => k },
    LiveTime: {
      now: () => 1795518521205,
      sourceStatus: () => 'online',
      bindAge: node => node,
      bindJob: node => node,
      formatDuration: s => `${s}s`,
    },
    JobFormat: {
      state: j => j.status,
      stateText: j => j.status,
      where: j => j.hostName || '—',
      duration: ms => `${ms}ms`,
      elapsed: () => 1000,
      gpuHours: () => 1.5,
      hours: v => String(v),
      when: () => '12:00',
    },
    monitorActiveView: 'gpu',
  };
  const ctx = {
    window: win,
    document: doc,
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  };
  vm.runInNewContext(code, ctx);
  return { win, doc, nodes, storage };
}

test('overview defaults to card mode, renders custom & slurm cards, and persists customization', () => {
  const storage = new Map();
  const { win, doc, nodes } = loadOverview(storage);

  assert.equal(nodes.get('gpu-panel').classList.contains('overview-card-mode'), true);
  assert.equal(nodes.get('gpu-panel').dataset.overviewLayout, 'auto');

  doc.dispatchEvent({ type: 'host-snapshot', detail: { username: 'alice', hosts: [{ id: 'h1', name: 'Node1' }] } });
  doc.dispatchEvent({
    type: 'custom-data',
    detail: { sources: [{ id: 'c1', name: 'Colab', receivedAt: 1795518520000, intervalSeconds: 60, status: 'ok', metrics: [{ key: 'bal', label: 'Balance', value: 42 }], tables: [] }] },
  });
  doc.dispatchEvent({
    type: 'slurm-data',
    detail: { sources: [{ id: 's1', name: 'HPC', receivedAt: 1795518520000, intervalSeconds: 60, collectorUser: 'u1', scope: 'visible', counts: { running: 2, pending: 1, other: 0, visible: 3 }, jobs: [] }] },
  });

  assert.equal(nodes.get('overview-sec-custom').hidden, false);
  assert.equal(nodes.get('overview-sec-slurm').hidden, false);

  win.OverviewConfig.set({ layout: '3', sections: ['custom', 'gpu', 'slurm', 'jobs'], show: { gpu: true, custom: true, slurm: false, jobs: false }, hiddenCustom: [], hiddenSlurm: [] });
  assert.equal(nodes.get('gpu-panel').dataset.overviewLayout, '3');
  assert.equal(nodes.get('overview-sec-slurm').hidden, true);
  assert.equal(nodes.get('overview-sections').children[0].id, 'overview-sec-custom');
  assert.ok(storage.get('gpu-overview-config:alice'));

  // Reload restores saved layout and section order
  const reloaded = loadOverview(storage);
  reloaded.doc.dispatchEvent({ type: 'host-snapshot', detail: { username: 'alice', hosts: [] } });
  assert.equal(reloaded.win.OverviewConfig.get().layout, '3');
  assert.equal(reloaded.win.OverviewConfig.get().sections[0], 'custom');
});
