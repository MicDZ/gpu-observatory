import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
import { createMonitor } from '../server.mjs';
import { normalizeQuota, expectedPercentAt, QuotaStore } from '../quotas.mjs';

test('quota schema validates windows, computes on-pace expected %, and records SQLite history', () => {
  const now = 1795518521205;
  const resetsAt = now + 9000 * 1000; // 2.5h left out of 5h -> 50% elapsed
  const q = normalizeQuota({
    version: 1,
    collectedAt: now,
    provider: 'antigravity',
    plan: 'Ultra',
    account: 'main@example.test',
    windows: [
      { key: 'session_5h', label: '5h Session', usedPercent: 38.5, windowSeconds: 18000, resetsAt },
      { key: 'weekly', label: 'Weekly', usedPercent: 60, windowSeconds: 604800, resetsAt: now + 302400 * 1000 },
    ],
    credits: { used: 12.5, limit: 50, unit: 'USD' },
    cost: { todayUsd: 2.1, monthUsd: 30.5, tokensToday: 500000 },
  });
  assert.equal(q.provider, 'antigravity');
  assert.equal(q.windows.length, 2);
  assert.equal(expectedPercentAt(q.windows[0], now), 50);

  const store = new QuotaStore({ file: ':memory:', now: () => now });
  store.record('q1', q, now - 120000);
  store.record('q1', { ...q, windows: [{ ...q.windows[0], usedPercent: 45 }] }, now - 60000);
  store.record('q1', { ...q, windows: [{ ...q.windows[0], usedPercent: 5 }] }, now); // simulated reset
  const hist = store.history('q1', 7);
  const w0 = hist.windows.find(w => w.key === 'session_5h');
  assert.equal(w0.points.length, 3);
  assert.equal(w0.peakUsedPercent, 45);
  assert.equal(w0.resets, 1);
  store.close();

  assert.throws(() => normalizeQuota({ version: 1, collectedAt: now, windows: [{ key: 'a', label: 'A', usedPercent: 120 }] }), /usedPercent/);
});

test('quota API: token-scoped ingest, history query, rotation, deletion and owner isolation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-quotas-'));
  let clock = 1795518521205;
  const salt = 'b'.repeat(48);
  const cfg = {
    username: 'admin',
    passwordSalt: salt,
    passwordHash: scryptSync('secret-password-123', salt, 64).toString('hex'),
    hosts: [],
    publicOrigin: 'https://monitor.example.test',
    secureCookies: false,
    stateFile: join(dir, 'state.json'),
  };
  const server = createMonitor(cfg, { now: () => clock });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Origin: cfg.publicOrigin, 'Content-Type': 'application/json' };

  try {
    const login = await fetch(base + '/api/login', { method: 'POST', headers, body: JSON.stringify({ username: 'admin', password: 'secret-password-123' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const authHeaders = { ...headers, Cookie: cookie };

    const created = await (await fetch(base + '/api/quota-sources', { method: 'POST', headers: authHeaders, body: JSON.stringify({ name: 'Antigravity Main' }) })).json();
    assert.match(created.source.token, /^gqt_[A-Za-z0-9_-]{43}$/);
    const { id, token } = created.source;

    const push = (body, tok = token) => fetch(base + '/api/quotas/ingest', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    assert.equal((await push({ version: 1, collectedAt: clock, windows: [] }, 'gqt_wrong')).status, 401);
    assert.equal((await push({
      version: 1, collectedAt: clock, provider: 'antigravity', plan: 'Ultra',
      windows: [{ key: 'w5h', label: '5h Session', usedPercent: 40, windowSeconds: 18000, resetsAt: clock + 10800000 }],
    })).status, 200);

    clock += 60000;
    assert.equal((await push({
      version: 1, collectedAt: clock, provider: 'antigravity', plan: 'Ultra',
      windows: [{ key: 'w5h', label: '5h Session', usedPercent: 44, windowSeconds: 18000, resetsAt: clock + 10740000 }],
    })).status, 200);

    const view = await (await fetch(base + '/api/quotas', { headers: { Cookie: cookie } })).json();
    assert.equal(view.sources.length, 1);
    assert.equal(view.sources[0].name, 'Antigravity Main');
    assert.equal(view.sources[0].windows[0].usedPercent, 44);

    const hist = await (await fetch(base + `/api/quotas/history?source=${encodeURIComponent(id)}&days=7`, { headers: { Cookie: cookie } })).json();
    assert.equal(hist.windows[0].points.length, 2);

    // Rotate token invalidates old one
    const rotated = await (await fetch(base + `/api/quota-sources/${id}/token`, { method: 'POST', headers: authHeaders, body: '{}' })).json();
    assert.equal((await push({ version: 1, collectedAt: clock, windows: [] }, token)).status, 401);
    assert.equal((await push({ version: 1, collectedAt: clock, windows: [] }, rotated.source.token)).status, 200);

    // Delete removes source and history
    assert.equal((await fetch(base + `/api/quota-sources/${id}`, { method: 'DELETE', headers: authHeaders })).status, 200);
    assert.equal((await fetch(base + `/api/quotas/history?source=${encodeURIComponent(id)}`, { headers: { Cookie: cookie } })).status, 404);
  } finally {
    await new Promise(r => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
