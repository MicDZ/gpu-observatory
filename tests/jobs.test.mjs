import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createMonitor, digest } from '../server.mjs';
import { JobStore, LOST_AFTER_MS } from '../jobs.mjs';

const H = 3600000;

test('job store lifecycle, GPU hours, peaks, telemetry utilization and lost detection', () => {
  let clock = Date.parse('2026-11-14T10:00:00Z');
  const db = new JobStore({ now: () => clock });
  try {
    assert.throws(() => db.create('u1', {}), /name/);
    const queued = db.create('u1', { name: 'sweep-a', project: 'llm', script: 'train.py', gpus: [1, 0, 1], plannedAt: clock + H, clientKey: 'k1' });
    assert.equal(queued.status, 'queued'); assert.deepEqual(queued.gpus, [0, 1]); assert.equal(queued.gpuHours, null);
    assert.equal(db.create('u1', { name: 'dup', clientKey: 'k1' }).id, queued.id, 'clientKey makes creation idempotent');
    assert.throws(() => db.row(queued.id, 'u2'), /不存在/, 'owners are isolated');
    assert.throws(() => db.heartbeat('u1', queued.id, {}), /未在运行/);
    let job = db.start('u1', queued.id, { pid: 4242, pids: [4242, 4243] }, { hostId: 'host-a', hostname: 'alpha' });
    assert.equal(job.status, 'running'); assert.equal(job.hostId, 'host-a');
    const gpus = u => [0, 1].map(index => ({ index, utilization: u, processes: [{ pid: 4243, gpuMemory: 1000 }] }));
    db.observe('host-a', gpus(80), clock);
    clock += 10000; db.observe('host-a', gpus(60), clock);
    clock += 120000; db.observe('host-a', gpus(0), clock); // gap too long: not counted
    job = db.heartbeat('u1', queued.id, { ramMiB: 2048, vramMiB: 1500, progress: 0.5, message: 'epoch 1/2' });
    assert.equal(job.peakRamMiB, 2048); assert.equal(job.peakVramMiB, 2000, 'telemetry saw 1000 MiB on each GPU'); assert.equal(job.avgUtilization, 60);
    db.heartbeat('u1', queued.id, { ramMiB: 1024 });
    clock += LOST_AFTER_MS + 1; assert.equal(db.view(db.row(queued.id, 'u1')).lost, true);
    clock = Date.parse('2026-11-14T12:00:00Z');
    job = db.finish('u1', queued.id, { status: 'succeeded', exitCode: 0 });
    assert.equal(job.peakRamMiB, 2048, 'peak survives lower samples'); assert.equal(job.ramMiB, null);
    assert.ok(Math.abs(job.gpuHours - 4) < 1e-9, '2 GPUs x 2 hours'); assert.equal(job.progress, 1);
    assert.equal(db.finish('u1', queued.id, { status: 'succeeded' }).id, job.id, 'finish is idempotent');
    assert.throws(() => db.finish('u1', queued.id, { status: 'failed' }), /已经结束/);
    const later = db.create('u1', { name: 'eval', status: 'running', gpus: [2] }, { hostId: 'host-a' });
    assert.equal(db.running('u1', 'host-a').length, 1);
    assert.equal(db.list('u1', { state: 'finished' }).jobs[0].id, job.id);
    assert.equal(db.list('u1', { state: 'all', q: 'sweep' }).jobs.length, 1);
    assert.equal(db.list('u1', { q: '%' }).jobs.length, 0, 'LIKE wildcards are escaped');
    const summary = db.summary('u1', Date.parse('2026-11-01T00:00:00Z'));
    assert.equal(summary.running, 1); assert.equal(summary.finished, 1); assert.deepEqual(summary.projects, ['llm']);
    assert.throws(() => db.finish('u1', db.create('u1', { name: 'q' }).id, { status: 'failed' }), /只能取消/);
    clock += 2 * H;
    const late = db.finish('u1', later.id, { status: 'failed', exitCode: 1, message: 'CUDA OOM', endedAt: later.startedAt + H });
    assert.equal(late.endedAt, later.startedAt + H, 'spooled results keep their real end time');
    const early = db.create('u1', { name: 'e', status: 'running', gpus: [0] });
    assert.equal(db.finish('u1', early.id, { status: 'failed', endedAt: early.startedAt - 1 }).endedAt, clock, 'implausible end times fall back to receipt time');
  } finally { db.close(); }
});

test('job API: account tokens write, sessions read, hosts resolve by hostname and snapshots carry running jobs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-jobs-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const salt = 'a'.repeat(48), password = 'test-password-only', origin = 'https://gpus.example.test';
  const config = { username: 'admin', passwordSalt: salt, passwordHash: scryptSync(password, salt, 64).toString('hex'), secureCookies: false,
    publicOrigin: origin, stateFile: join(dir, 'state.json'), hosts: [{ id: 'host-a', name: 'Host A', tokenHash: digest('agent-a') }] };
  const server = createMonitor(config);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (path, method, body, headers = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const login = await send('/api/login', 'POST', { username: 'admin', password }, { Origin: origin });
  const Cookie = login.headers.get('set-cookie').split(';')[0], session = { Cookie, Origin: origin };
  // Every script and stylesheet the dashboard references must be served by the hub.
  for (const page of ['index.html', 'devices.html']) for (const [, ref] of readFileSync(new URL('../public/' + page, import.meta.url), 'utf8').matchAll(/(?:src|href)="(\/[^"?]+\.(?:js|css))/g))
    assert.equal((await fetch(base + ref)).status, 200, `${page} references ${ref}`);
  const guide = await fetch(base + '/skill');
  assert.equal(guide.status, 200, 'skill install guide is public'); assert.match(guide.headers.get('content-type'), /markdown/);
  const guideText = await guide.text();
  assert.ok(guideText.includes(origin + '/skills/gpu-jobs/SKILL.md') && guideText.includes(origin + '/gpujob.py'));
  const skillText = await (await fetch(base + '/skills/gpu-jobs/SKILL.md')).text();
  assert.ok(skillText.startsWith('---\nname: gpu-jobs') && skillText.includes(origin + '/gpujob.py') && !skillText.includes('https://HUB'), 'SKILL.md is pinned to this hub');
  assert.match(await (await fetch(base + '/gpujob.py')).text(), /^#!\/usr\/bin\/env python3/);
  assert.equal((await send('/api/jobs', 'GET')).status, 401);
  assert.equal((await send('/api/jobs', 'GET', null, { Authorization: 'Bearer gjt_wrong' })).status, 401);
  assert.equal((await send('/api/job-tokens', 'POST', { name: 'claude' }, { Cookie, Origin: 'https://evil.example' })).status, 403);
  const created = await (await send('/api/job-tokens', 'POST', { name: 'claude' }, session)).json();
  const token = created.token.token, agent = { Authorization: 'Bearer ' + token };
  for (const path of ['/skill', '/skills/gpu-jobs/SKILL.md', '/gpujob.py']) assert.ok(!(await (await fetch(base + path)).text()).includes(token), 'public skill files never contain tokens');
  assert.match(token, /^gjt_/);
  const listed = await (await send('/api/job-tokens', 'GET', null, session)).json();
  assert.ok(!JSON.stringify(listed).includes(token), 'token is shown only once');
  assert.ok(statSync(join(dir, 'jobs.sqlite')).mode % 0o1000 === 0o600);
  assert.equal((await send('/api/jobs', 'POST', { name: 'x' }, session)).status, 403, 'sessions cannot register jobs');
  assert.equal((await send('/api/jobs', 'GET', null, { Authorization: 'Bearer ' + 'agent-a' })).status, 401, 'reporter tokens are not job tokens');

  const packet = { version: 1, hostId: 'host-a', reportId: randomUUID(), collectedAt: Date.now(), hostname: 'alpha.lab',
    gpus: [{ uuid: 'GPU-a', index: 0, name: 'NVIDIA Test', utilization: 90, memoryUsed: 2048, memoryTotal: 8192, processesAvailable: true, processes: [{ pid: 77, username: 'me', command: 'python', gpuMemory: 2048 }] }] };
  assert.equal((await send('/api/ingest', 'POST', packet, { Authorization: 'Bearer agent-a', 'X-Host-Id': 'host-a' })).status, 200);

  let r = await send('/api/jobs', 'POST', { name: 'llama-ft', project: 'nlp', script: 'train.py', host: 'alpha', gpus: [0], status: 'running', pid: 77, pids: [77] }, agent);
  assert.equal(r.status, 201); let { job } = await r.json();
  assert.equal(job.hostId, 'host-a', 'short hostname resolves to the enrolled device'); assert.equal(job.hostName, 'Host A');
  assert.equal((await send(`/api/jobs/${job.id}/heartbeat`, 'POST', { ramMiB: 3000 }, agent)).status, 200);
  const snap = await (await send('/api/snapshot', 'GET', null, { Cookie })).json();
  assert.equal(snap.hosts[0].jobs[0].name, 'llama-ft');
  const queued = (await (await send('/api/jobs', 'POST', { name: 'next' }, agent)).json()).job;
  assert.equal((await send(`/api/jobs/${queued.id}/cancel`, 'POST', null, { Cookie, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await (await send(`/api/jobs/${queued.id}/cancel`, 'POST', null, session)).json()).job.status, 'cancelled');
  r = await send(`/api/jobs/${job.id}/finish`, 'POST', { status: 'succeeded', exitCode: 0 }, agent);
  job = (await r.json()).job; assert.equal(job.status, 'succeeded'); assert.equal(job.peakRamMiB, 3000);
  const list = await (await send('/api/jobs?state=finished', 'GET', null, { Cookie })).json();
  assert.equal(list.jobs.length, 2); assert.equal(list.summary.finished, 2);
  assert.equal((await send(`/api/jobs/${job.id}`, 'DELETE', null, session)).status, 200);
  const tokenId = listed.tokens[0].id;
  assert.equal((await send('/api/job-tokens/' + tokenId, 'DELETE', null, session)).status, 200);
  assert.equal((await send('/api/jobs', 'GET', null, agent)).status, 401, 'revoked tokens stop working');
});

test('desktop app login issues a read-only token that can read snapshots and jobs but not write', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-app-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const salt = 'b'.repeat(48), password = 'test-password-only', origin = 'https://gpus.example.test';
  const config = { username: 'admin', passwordSalt: salt, passwordHash: scryptSync(password, salt, 64).toString('hex'), secureCookies: false,
    publicOrigin: origin, stateFile: join(dir, 'state.json'), hosts: [{ id: 'host-a', name: 'Host A', tokenHash: digest('agent-a') }] };
  const server = createMonitor(config);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (path, method, body, headers = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  assert.equal((await send('/api/app/login', 'POST', { username: 'admin', password: 'wrong-password' })).status, 401);
  assert.equal((await send('/api/app/login', 'POST', { username: 'admin', password }, { Origin: 'https://evil.example' })).status, 403, 'browsers on other sites cannot mint tokens');
  const r = await send('/api/app/login', 'POST', { username: 'admin', password, device: 'MacBook\u0007' });
  assert.equal(r.status, 200); const { token, user } = await r.json();
  assert.match(token, /^gvt_/); assert.equal(user.username, 'admin'); assert.equal(user.passwordHash, undefined);
  const app = { Authorization: 'Bearer ' + token };
  const snap = await send('/api/snapshot', 'GET', null, app);
  assert.equal(snap.status, 200); assert.equal((await snap.json()).hosts[0].id, 'host-a');
  assert.equal((await send('/api/jobs?state=running', 'GET', null, app)).status, 200);
  assert.equal((await send('/api/jobs', 'POST', { name: 'x' }, app)).status, 401, 'read tokens cannot write jobs');
  assert.equal((await send('/api/snapshot', 'GET', null, { Authorization: 'Bearer gvt_wrong' })).status, 401);
  assert.equal((await send('/api/devices', 'GET', null, app)).status, 401, 'read tokens do not reach account management');
  // Job tokens cannot read snapshots.
  const login = await send('/api/login', 'POST', { username: 'admin', password }, { Origin: origin });
  const session = { Cookie: login.headers.get('set-cookie').split(';')[0], Origin: origin };
  const listed = (await (await send('/api/job-tokens', 'GET', null, session)).json()).tokens;
  assert.deepEqual(listed.map(t => [t.scope, t.name]), [['read', 'Mac · MacBook']], 'control characters are stripped from the device name');
  const jobToken = (await (await send('/api/job-tokens', 'POST', { name: 'agent' }, session)).json()).token.token;
  assert.equal((await send('/api/snapshot', 'GET', null, { Authorization: 'Bearer ' + jobToken })).status, 401);
  assert.equal((await send('/api/app/logout', 'POST', null, app)).status, 200);
  assert.equal((await send('/api/snapshot', 'GET', null, app)).status, 401, 'sign-out revokes the token');
});
