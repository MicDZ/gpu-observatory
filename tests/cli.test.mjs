import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const cli = resolve('bin/cli.mjs');
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

test('help, version and unknown commands', () => {
  const help = run('--help');
  assert.equal(help.status, 0);
  for (const word of ['demo', 'setup', 'add-host', 'status']) assert.ok(help.stdout.includes(word));
  assert.equal(run('--version').stdout.trim(), pkg.version);
  assert.notEqual(run('no-such-command').status, 0);
  assert.notEqual(run('start', '--state', join(tmpdir(), 'observatory-missing-state')).status, 0);
});

test('management commands are forwarded without printing secrets', t => {
  const state = mkdtempSync(join(tmpdir(), 'observatory-cli-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  assert.equal(run('init', '--origin', 'https://hub.example.com', '--state', state).status, 0);
  const out = run('add-host', 'gpu-01', '--state', state);
  assert.equal(out.status, 0);
  const token = JSON.parse(readFileSync(join(state, 'enrollment/gpu-01.json'), 'utf8')).token;
  assert.ok(!out.stdout.includes(token));
  assert.equal(run('url', '--state', state).stdout.trim(), 'https://hub.example.com');
});

test('setup without an origin initializes a loopback hub and a PM2 ecosystem for the installed package', t => {
  const state = mkdtempSync(join(tmpdir(), 'obs-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const out = run('setup', '--state', state, '--port', '8899', '--dry-run');
  assert.equal(out.status, 0, out.stderr);
  const config = JSON.parse(readFileSync(join(state, 'config.json'), 'utf8'));
  assert.equal(config.publicOrigin, 'http://127.0.0.1:8899');
  assert.equal(config.secureCookies, false);
  assert.equal(statSync(join(state, 'config.json')).mode & 0o777, 0o600);
  const { apps } = JSON.parse(readFileSync(join(state, 'ecosystem.json'), 'utf8'));
  assert.deepEqual(apps.map(a => a.name), ['gpu-dashboard']);
  assert.equal(apps[0].script, resolve('server.mjs'));
  assert.equal(apps[0].env.GPU_MONITOR_CONFIG, join(state, 'config.json'));
  assert.equal(statSync(join(state, 'ecosystem.json')).mode & 0o777, 0o600);
  // Re-running setup keeps existing credentials.
  const hash = config.passwordHash;
  assert.equal(run('setup', '--state', state, '--dry-run').status, 0);
  assert.equal(JSON.parse(readFileSync(join(state, 'config.json'), 'utf8')).passwordHash, hash);
  assert.ok(existsSync(join(state, 'login-credentials.txt')));
  assert.ok(!out.stdout.includes(readFileSync(join(state, 'login-credentials.txt'), 'utf8').split('Password: ')[1].trim()));
});

test('setup rejects conflicting tunnel options and a missing named-tunnel config', t => {
  const state = mkdtempSync(join(tmpdir(), 'obs-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  assert.notEqual(run('setup', '--state', state, '--quick-tunnel', '--tunnel-config', '/x.yml', '--dry-run').status, 0);
  assert.notEqual(run('setup', '--state', state, '--tunnel-config', join(state, 'missing.yml'), '--dry-run').status, 0);
});

test('demo serves the synthetic dashboard', async t => {
  const port = String(18000 + Math.floor(Math.random() * 1000));
  const child = spawn(process.execPath, [cli, 'demo', '--port', port], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  await new Promise((ok, fail) => {
    child.stdout.on('data', d => String(d).includes('Synthetic demo') && ok());
    child.on('exit', code => fail(new Error(`demo exited ${code}`)));
  });
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('SYNTHETIC DATA'));
  const snap = await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json();
  assert.ok(snap.hosts.length > 0);
});
