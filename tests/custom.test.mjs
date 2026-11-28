import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createMonitor } from '../server.mjs';
import { normalizeCustom } from '../custom/schema.mjs';

const valid = (extra = {}) => ({ version: 1, collectedAt: Date.now(), ...extra });

test('custom schema validates, clamps and strips unknown fields', () => {
  const s = normalizeCustom(valid({
    title: 'Portal\u0000', link: 'https://portal.example.test/x', status: 'warning', intervalSeconds: 60, secret: 'drop me',
    metrics: [{ key: 'running', label: 'Running', value: 2, max: 8, tone: 'good', extra: 1 }, { key: 'note', label: 'Note', value: 'x'.repeat(200) }],
    tables: [{ key: 'jobs', title: 'Jobs', total: 9, columns: [{ key: 'id', label: 'ID' }, { key: 'sec', label: 'Elapsed', type: 'duration' }, { key: 'st', label: 'State', type: 'state' }],
      rows: [{ id: 7, sec: 90, st: 'RUNNING', other: '<b>' }, { id: 'a', sec: 'bad\u0007' }] }]
  }));
  assert.equal(s.title, 'Portal');
  assert.equal(s.secret, undefined);
  assert.equal(s.metrics[0].extra, undefined);
  assert.equal(s.metrics[1].value.length, 64);
  assert.deepEqual(s.tables[0].rows[0], { id: '7', sec: 90, st: 'RUNNING' });
  assert.deepEqual(s.tables[0].rows[1], { id: 'a', sec: 'bad', st: null });
  assert.equal(s.tables[0].total, 9);
  assert.equal(normalizeCustom(valid()).intervalSeconds, 60);
  for (const bad of [
    {}, valid({ version: 2 }), valid({ collectedAt: -1 }), valid({ link: 'javascript:alert(1)' }), valid({ link: 'http://x.test' }),
    valid({ status: 'meh' }), valid({ intervalSeconds: 1 }), valid({ reportId: 'x' }),
    valid({ metrics: [{ key: 'bad key', label: 'x' }] }), valid({ metrics: [{ key: 'a', label: 'A', value: {} }] }),
    valid({ metrics: [{ key: 'a', label: 'A' }, { key: 'a', label: 'B' }] }),
    valid({ metrics: Array.from({ length: 25 }, (_, i) => ({ key: 'k' + i, label: 'x' })) }),
    valid({ tables: [{ key: 't', title: 'T', columns: [], rows: [] }] }),
    valid({ tables: [{ key: 't', title: 'T', columns: [{ key: 'a', label: 'A', type: 'html' }], rows: [] }] }),
    valid({ tables: [{ key: 't', title: 'T', columns: [{ key: 'a', label: 'A' }], rows: Array(501).fill({}) }] })
  ]) assert.throws(() => normalizeCustom(bad), /Invalid|link|Duplicate/, JSON.stringify(bad).slice(0, 80));
});

test('custom sources: token-scoped ingest, owner isolation, rotation, deletion and restart recovery', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-custom-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = Date.now();
  const salt = 'b'.repeat(48), password = 'test-password-only';
  const config = { username: 'admin', passwordSalt: salt, passwordHash: scryptSync(password, salt, 64).toString('hex'),
    secureCookies: true, publicOrigin: 'https://gpus.example.test', stateFile: join(dir, 'state.json'), hosts: [] };
  const servers = [];
  t.after(() => { for (const s of servers) if (s.listening) s.close(); });
  async function start() {
    const server = createMonitor(config, { now: () => clock });
    servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }
  let base = await start();
  const O = { Origin: config.publicOrigin };
  const send = (path, method, body, headers = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  async function login(username, pw) {
    const r = await send('/api/login', 'POST', { username, password: pw }, O);
    assert.equal(r.status, 200);
    return { ...O, Cookie: r.headers.get('set-cookie').split(';')[0] };
  }
  const admin = await login('admin', password);

  // Management requires a session and the exact origin.
  assert.equal((await send('/api/custom-sources', 'POST', { name: 'x' })).status, 401);
  assert.equal((await send('/api/custom-sources', 'POST', { name: 'x' }, { Cookie: admin.Cookie, Origin: 'https://evil.test' })).status, 403);
  assert.equal((await send('/api/custom-sources', 'POST', { name: '' }, admin)).status, 400);
  const created = await (await send('/api/custom-sources', 'POST', { name: 'Portal' }, admin)).json();
  assert.match(created.source.token, /^gct_[A-Za-z0-9_-]{43}$/);
  assert.equal(created.ingestUrl, config.publicOrigin + '/api/custom/ingest');
  const token = created.source.token, id = created.source.id;

  // The token is never stored or returned again.
  const accountsFile = readFileSync(join(dir, 'accounts.json'), 'utf8');
  assert.ok(!accountsFile.includes(token));
  const listed = await (await fetch(base + '/api/custom-sources', { headers: admin })).json();
  assert.equal(listed.sources[0].status, 'waiting');
  assert.ok(!JSON.stringify(listed).includes(token));

  // Ingest authentication and validation.
  const push = (body, tok = token) => send('/api/custom/ingest', 'POST', body, { Authorization: 'Bearer ' + tok });
  assert.equal((await push(valid(), 'gct_wrong')).status, 401);
  assert.equal((await send('/api/custom/ingest', 'POST', valid())).status, 401);
  assert.equal((await push({ version: 1 })).status, 400);
  const snapshot = valid({ reportId: 'report-0001', title: 'Cluster Portal', metrics: [{ key: 'running', label: 'Running', value: 1 }],
    tables: [{ key: 'jobs', title: 'Jobs', columns: [{ key: 'id', label: 'ID' }], rows: [{ id: '19061' }] }] });
  assert.equal((await push(snapshot)).status, 200);
  assert.equal((await push(snapshot)).status, 409, 'duplicate reportId');
  assert.equal((await fetch(base + '/api/custom')).status, 401);
  let view = await (await fetch(base + '/api/custom', { headers: admin })).json();
  assert.equal(view.sources.length, 1);
  assert.equal(view.sources[0].status, 'online');
  assert.equal(view.sources[0].tables[0].rows[0].id, '19061');
  assert.equal(view.sources[0].name, 'Portal');

  // Another user sees nothing and cannot manage the source.
  assert.equal((await send('/api/users', 'POST', { username: 'bob', password: 'bob-password-long', role: 'user' }, admin)).status, 201);
  const bob = await login('bob', 'bob-password-long');
  assert.deepEqual((await (await fetch(base + '/api/custom', { headers: bob })).json()).sources, []);
  assert.equal((await send('/api/custom-sources/' + id, 'PATCH', { name: 'mine' }, bob)).status, 404);
  assert.equal((await send('/api/custom-sources/' + id, 'DELETE', undefined, bob)).status, 404);

  // Stale after three intervals (minimum three minutes); warning/error statuses are surfaced.
  clock += 181000;
  view = await (await fetch(base + '/api/custom', { headers: admin })).json();
  assert.equal(view.sources[0].status, 'offline');
  assert.equal((await push(valid({ status: 'error', message: 'Portal session expired' }))).status, 200);
  view = await (await fetch(base + '/api/custom', { headers: admin })).json();
  assert.equal(view.sources[0].status, 'error');
  assert.equal(view.sources[0].message, 'Portal session expired');

  // Rate limit: 12 reports per minute per source.
  let limited = false;
  for (let i = 0; i < 14 && !limited; i++) limited = (await push(valid())).status === 429;
  assert.ok(limited);
  clock += 61000;
  assert.equal((await push(valid({ status: 'warning', message: 'Portal session expired' }))).status, 200);

  // Snapshots survive a restart.
  servers[0].close();
  base = await start();
  const admin2 = await login('admin', password);
  view = await (await fetch(base + '/api/custom', { headers: admin2 })).json();
  assert.equal(view.sources[0].message, 'Portal session expired');

  // Rotation revokes the old token; rename and delete work for the owner.
  const rotated = await (await send('/api/custom-sources/' + id + '/token', 'POST', {}, admin2)).json();
  assert.notEqual(rotated.source.token, token);
  assert.equal((await push(valid(), token)).status, 401);
  assert.equal((await push(valid(), rotated.source.token)).status, 200);
  assert.equal((await send('/api/custom-sources/' + id, 'PATCH', { name: 'Portal HPC' }, admin2)).status, 200);
  assert.equal((await (await fetch(base + '/api/custom', { headers: admin2 })).json()).sources[0].name, 'Portal HPC');
  assert.equal((await send('/api/custom-sources/' + id, 'DELETE', undefined, admin2)).status, 200);
  assert.equal((await push(valid(), rotated.source.token)).status, 401);
  assert.deepEqual((await (await fetch(base + '/api/custom', { headers: admin2 })).json()).sources, []);
  assert.ok(!readFileSync(join(dir, 'custom-sources.json'), 'utf8').includes(id));

  // Disabling the owner stops ingestion.
  const again = await (await send('/api/custom-sources', 'POST', { name: 'bob source' }, await login('bob', 'bob-password-long'))).json();
  const bobId = (await (await fetch(base + '/api/users', { headers: admin2 })).json()).users.find(u => u.username === 'bob').id;
  assert.equal((await send('/api/users/' + bobId, 'PATCH', { disabled: true }, admin2)).status, 200);
  assert.equal((await push(valid(), again.source.token)).status, 401);
});
