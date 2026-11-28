#!/usr/bin/env node
// Command-line entry point for the npm package. Hub state lives outside the package
// (default ~/.local/share/gpu-observatory-hub), so upgrading the package never touches it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, chmodSync, readFileSync, writeFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, dirname, resolve, delimiter } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
const manageScript = join(pkgRoot, 'scripts/manage.mjs');
const MANAGE_COMMANDS = ['init', 'add-host', 'add-slurm', 'reset-password', 'set-origin'];

const usage = `GPU Observatory ${pkg.version}

Usage: gpu-observatory <command> [options]

Try it
  demo [--port 8790]                Synthetic local dashboard, no setup needed

Run a hub
  setup [--quick-tunnel | --tunnel-config FILE] [--origin URL] [--username NAME] [--port 8787]
                                    Initialize (first run) and start the hub under a user-space PM2
  start | restart                   Start or restart with the installed package version
  stop                              Stop the hub (and tunnel)
  status                            Show PM2 process status
  logs [gpu-dashboard|gpu-tunnel]   Follow logs
  url                               Print the configured public URL

Manage (same as scripts/manage.mjs)
  init | add-host | add-slurm | reset-password | set-origin   Run "gpu-observatory init --help"

Common options
  --state DIR    Hub state directory (default ~/.local/share/gpu-observatory-hub)
  --local        Allow an http://127.0.0.1 origin for local-only use
  -v, --version  Print version

GPU hosts are added from the dashboard: My devices → Add device → copy the one-time install command.`;

const fail = message => { console.error(`gpu-observatory: ${message}`); process.exit(1); };
const command = process.argv[2];
const rest = process.argv.slice(3);

if (!command || command === 'help' || command === '--help' || command === '-h') { console.log(usage); process.exit(0); }
if (command === '--version' || command === '-v' || command === 'version') { console.log(pkg.version); process.exit(0); }

if (MANAGE_COMMANDS.includes(command)) {
  const r = spawnSync(process.execPath, [manageScript, command, ...rest], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

if (command === 'demo') {
  const { values } = parseArgs({ args: rest, options: { port: { type: 'string' } } });
  if (values.port) process.env.DEMO_PORT = values.port;
  await import(join(pkgRoot, 'demo/server.mjs'));
} else {
  await hubCommand(command, rest);
}

async function hubCommand(cmd, args) {
  const { values: o, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      state: { type: 'string' }, origin: { type: 'string' }, username: { type: 'string' }, port: { type: 'string' },
      'quick-tunnel': { type: 'boolean' }, 'tunnel-config': { type: 'string' }, 'no-tunnel': { type: 'boolean' },
      local: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, lines: { type: 'string' },
    },
  });
  const state = resolve(o.state || join(homedir(), '.local/share/gpu-observatory-hub'));
  const configPath = join(state, 'config.json');
  const hubFile = join(state, 'hub.json'); // remembers the tunnel choice between starts
  const manage = (...a) => {
    const r = spawnSync(process.execPath, [manageScript, ...a, '--state', state], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
  };
  const readHub = () => (existsSync(hubFile) ? JSON.parse(readFileSync(hubFile, 'utf8')) : {});
  const needConfig = () => { if (!existsSync(configPath)) fail(`no hub at ${state}. Run "gpu-observatory setup" first.`); };

  if (cmd === 'url') { needConfig(); return console.log(JSON.parse(readFileSync(configPath, 'utf8')).publicOrigin); }
  if (cmd === 'stop') { needConfig(); return pm2(state, ['stop', join(state, 'ecosystem.json')]); }
  if (cmd === 'status') { needConfig(); return pm2(state, ['status']); }
  if (cmd === 'logs') { needConfig(); return pm2(state, ['logs', ...positionals, '--lines', o.lines || '50']); }

  if (cmd === 'setup') {
    if (o['quick-tunnel'] && o['tunnel-config']) fail('choose either --quick-tunnel or --tunnel-config');
    const tunnel = o['quick-tunnel'] ? { kind: 'quick' } : o['tunnel-config'] ? { kind: 'config', file: resolve(o['tunnel-config']) } : o['no-tunnel'] ? {} : readHub().tunnel || {};
    const port = o.port || '8787';
    if (!existsSync(configPath)) {
      // A quick tunnel's URL is only known after it starts: begin on loopback, then switch.
      const origin = o.origin || `http://127.0.0.1:${port}`;
      const local = o.local || (!o.origin) ? ['--local'] : [];
      manage('init', '--origin', origin, '--port', port, '--username', o.username || 'admin', ...local);
    } else if (o.origin) {
      manage('set-origin', '--origin', o.origin, ...(o.local ? ['--local'] : []));
    }
    writeFileSync(hubFile, JSON.stringify({ tunnel }, null, 2) + '\n', { mode: 0o600 });
    const tunnelLog = join(state, 'logs/gpu-tunnel-error.log');
    const logOffset = existsSync(tunnelLog) ? statSync(tunnelLog).size : 0;
    await start(state, tunnel, o['dry-run']);
    if (o['dry-run']) return;
    if (tunnel.kind === 'quick') {
      process.stdout.write('Waiting for the Cloudflare quick tunnel URL… ');
      const url = await waitForTunnelUrl(tunnelLog, logOffset, 90_000);
      if (!url) { console.log('not found yet.'); console.log('Run "gpu-observatory logs gpu-tunnel", then "gpu-observatory set-origin --origin <URL>" and "gpu-observatory restart".'); }
      else {
        console.log(url);
        manage('set-origin', '--origin', url);
        pm2(state, ['restart', 'gpu-dashboard', '--update-env']);
      }
    }
    const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
    console.log(`\nDashboard: ${cfg.publicOrigin}`);
    if (existsSync(join(state, 'login-credentials.txt'))) console.log(`First login: cat ${join(state, 'login-credentials.txt')}   (kept private, not printed)`);
    if (cfg.publicOrigin.startsWith('http://')) console.log('Local-only mode. Reporters on other machines need HTTPS: rerun with --quick-tunnel, --tunnel-config or --origin https://…');
    if (tunnel.kind === 'quick') console.log('Quick tunnel URLs change when the tunnel restarts; reporters must then be re-enrolled. Use a named tunnel for long-term use.');
    return;
  }
  if (cmd === 'start' || cmd === 'restart') {
    needConfig();
    return start(state, readHub().tunnel || {}, o['dry-run']);
  }
  console.error(`Unknown command "${cmd}".\n`); console.log(usage); process.exit(1);
}

// --- PM2 hub runtime (user space; no boot hooks or system services are changed) ---
function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 16)) fail(`Node.js 22.16+ is required (found ${process.versions.node}).`);
}

function pm2Paths(state) {
  return { bin: join(state, 'runtime/node_modules/pm2/bin/pm2'), home: join(state, 'pm2') };
}
function pm2(state, args, { check = true } = {}) {
  const { bin, home } = pm2Paths(state);
  if (!existsSync(bin)) fail('PM2 runtime is not installed yet. Run "gpu-observatory setup" first.');
  const r = spawnSync(process.execPath, [bin, ...args], { stdio: 'inherit', env: { ...process.env, PM2_HOME: home } });
  if (check && r.status !== 0) process.exit(r.status ?? 1);
}

function which(name) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const p = join(dir, name);
    try { if (statSync(p).isFile()) return p; } catch {}
  }
  return null;
}

async function start(state, tunnel, dryRun) {
  checkNode();
  const sqlite = await import('node:sqlite').catch(() => null);
  if (typeof sqlite?.DatabaseSync !== 'function' || typeof sqlite?.backup !== 'function') fail('This hub needs Node.js 22.16+ with built-in SQLite.');
  if (Buffer.byteLength(join(state, 'pm2/interactor.sock')) > 100) fail('State directory path is too long for PM2 Unix sockets; choose a shorter --state path.');
  const configPath = join(state, 'config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const cloudflared = tunnel.kind ? which('cloudflared') : null;
  if (tunnel.kind && !cloudflared) fail('cloudflared is not on PATH. Install it first: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
  if (tunnel.kind === 'config' && !existsSync(tunnel.file)) fail(`named tunnel configuration not found: ${tunnel.file}`);
  for (const d of [state, join(state, 'pm2'), join(state, 'logs')]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
  chmodSync(configPath, 0o600);

  // Resolve the server from the *installed* package every time, so upgrades take effect on restart.
  const apps = [{ name: 'gpu-dashboard', script: join(pkgRoot, 'server.mjs'), interpreter: process.execPath, cwd: pkgRoot,
    env: { GPU_MONITOR_CONFIG: configPath }, autorestart: true, restart_delay: 3000, max_memory_restart: '300M' }];
  if (tunnel.kind) {
    let tunnelArgs;
    if (tunnel.kind === 'quick') {
      // Explicit isolated config; leave existing Cloudflare deployments untouched.
      const empty = join(state, 'quick-tunnel.yml');
      writeFileSync(empty, '{}\n', { mode: 0o600 });
      tunnelArgs = ['tunnel', '--config', empty, '--no-autoupdate', '--url', `http://127.0.0.1:${config.port || 8787}`];
    } else tunnelArgs = ['tunnel', '--config', tunnel.file, '--no-autoupdate', 'run'];
    apps.push({ name: 'gpu-tunnel', script: cloudflared, interpreter: 'none', args: tunnelArgs, autorestart: true, restart_delay: 10000 });
  }
  for (const app of apps) Object.assign(app, { time: true, out_file: join(state, `logs/${app.name}-out.log`), error_file: join(state, `logs/${app.name}-error.log`) });
  const ecosystem = join(state, 'ecosystem.json');
  const hadTunnel = existsSync(ecosystem) && JSON.parse(readFileSync(ecosystem, 'utf8')).apps?.some(a => a.name === 'gpu-tunnel');
  writeFileSync(ecosystem, JSON.stringify({ apps }, null, 2) + '\n', { mode: 0o600 });
  chmodSync(ecosystem, 0o600);
  if (dryRun) { console.log(`Wrote ${ecosystem} (dry run; PM2 not started).`); return; }

  const { bin, home } = pm2Paths(state);
  if (!existsSync(bin)) {
    const npm = which(process.platform === 'win32' ? 'npm.cmd' : 'npm');
    if (!npm) fail('npm must be on PATH to install the isolated PM2 runtime.');
    console.log('Installing an isolated PM2 runtime (one time)…');
    const r = spawnSync(npm, ['install', '--prefix', join(state, 'runtime'), 'pm2@6', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { stdio: 'inherit' });
    if (r.status !== 0) fail('installing PM2 failed.');
  }
  const helper = join(state, 'pm2.sh');
  const q = s => `'${s.replace(/'/g, `'\\''`)}'`;
  writeFileSync(helper, `#!/bin/sh\nexport PATH=${q(dirname(process.execPath) + ':/usr/local/bin:/usr/bin:/bin')}\nexport PM2_HOME=${q(home)}\nexec ${q(process.execPath)} ${q(bin)} "$@"\n`, { mode: 0o700 });
  chmodSync(helper, 0o700);
  // Remove apps no longer in the ecosystem (e.g. a tunnel that was turned off).
  if (!tunnel.kind && hadTunnel) pm2(state, ['delete', 'gpu-tunnel'], { check: false });
  pm2(state, ['startOrRestart', ecosystem, '--update-env']);
  pm2(state, ['save']);
  console.log(`Hub ${pkg.version} running under user PM2 (state: ${state}). No boot hooks or system services were changed.`);
}

async function waitForTunnelUrl(file, offset, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (existsSync(file) && statSync(file).size > offset) {
      const fd = openSync(file, 'r'), size = statSync(file).size, buf = Buffer.alloc(size - offset);
      readSync(fd, buf, 0, buf.length, offset); closeSync(fd);
      const m = buf.toString('utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m) return m[0];
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  return null;
}
