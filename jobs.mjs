import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync, chmodSync, existsSync, openSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';

// Training-job ledger. Agents register jobs through the token API; the hub adds
// GPU utilization from host telemetry. Separate file so the history schema stays independent.
export const JOB_STATES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];
const FINAL = new Set(['succeeded', 'failed', 'cancelled']);
export const LOST_AFTER_MS = 180000;
const MAX_TELEMETRY_GAP_MS = 30000;
const bad = message => Object.assign(new Error(message), { status: 400 });
const missing = () => Object.assign(new Error('任务不存在'), { status: 404 });
const conflict = message => Object.assign(new Error(message), { status: 409 });
const clean = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max) || null : null;
const line = (v, max) => clean(typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ') : v, max);
const amount = (v, max = 1e9) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null;
const time = v => Number.isSafeInteger(v) && v > 0 ? v : null;

function gpuList(v) {
  if (v == null) return null;
  if (!Array.isArray(v) || v.length > 64 || v.some(i => !Number.isInteger(i) || i < 0 || i > 1023)) throw bad('gpus 需要是 GPU 编号数组');
  return [...new Set(v)].sort((a, b) => a - b);
}
function pidList(v) {
  if (v == null) return null;
  if (!Array.isArray(v) || v.length > 512 || v.some(p => !Number.isInteger(p) || p <= 0)) throw bad('pids 无效');
  return [...new Set(v)];
}
function extraMap(v) {
  if (v == null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw bad('extra 需要是键值对象');
  const entries = Object.entries(v).slice(0, 32).map(([k, x]) => [line(k, 64), typeof x === 'number' || typeof x === 'boolean' ? x : line(String(x ?? ''), 500)]).filter(([k]) => k);
  return entries.length ? Object.fromEntries(entries) : null;
}
function tagList(v) {
  if (v == null) return null;
  if (!Array.isArray(v)) throw bad('tags 需要是字符串数组');
  const tags = [...new Set(v.map(t => line(t, 40)).filter(Boolean))].slice(0, 16);
  return tags.length ? tags : null;
}
// Fields an agent may describe. Measured values come from heartbeats or telemetry.
function describe(body, partial = false) {
  const out = {};
  const set = (key, value) => { if (!partial || body[key] !== undefined) out[key] = value; };
  set('name', line(body.name, 160)); set('project', line(body.project, 120)); set('script', line(body.script, 500));
  set('command', clean(body.command, 4000)); set('workdir', line(body.workdir, 500)); set('notes', clean(body.notes, 4000));
  set('agent', line(body.agent, 80)); set('logPath', line(body.logPath, 500)); set('gitRef', line(body.gitRef, 120));
  set('tags', tagList(body.tags)); set('extra', extraMap(body.extra)); set('plannedAt', time(body.plannedAt));
  if (!partial && !out.name) throw bad('需要提供任务名称 name');
  return out;
}

export class JobStore {
  constructor({ file = ':memory:', now = Date.now } = {}) {
    this.now = now;
    if (file !== ':memory:') {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if (!existsSync(file)) closeSync(openSync(file, 'wx', 0o600));
      chmodSync(file, 0o600);
    }
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    if (this.db.prepare('PRAGMA user_version').get().user_version > 1) { this.db.close(); throw Error('Jobs database was created by a newer version'); }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs(
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, client_key TEXT,
        name TEXT NOT NULL, project TEXT, script TEXT, command TEXT, workdir TEXT, notes TEXT, agent TEXT,
        log_path TEXT, git_ref TEXT, tags TEXT, extra TEXT,
        host_id TEXT, hostname TEXT, gpus TEXT, pid INTEGER, pids TEXT,
        status TEXT NOT NULL, created_at INTEGER NOT NULL, planned_at INTEGER, started_at INTEGER, ended_at INTEGER,
        heartbeat_at INTEGER, exit_code INTEGER, message TEXT, progress REAL,
        ram_mib REAL, peak_ram_mib REAL, vram_mib REAL, peak_vram_mib REAL,
        util_ms REAL NOT NULL DEFAULT 0, util_observed_ms REAL NOT NULL DEFAULT 0, util_at INTEGER,
        UNIQUE(owner_id, client_key));
      CREATE INDEX IF NOT EXISTS jobs_owner_status ON jobs(owner_id, status);
      CREATE INDEX IF NOT EXISTS jobs_host_running ON jobs(host_id, status);
      CREATE INDEX IF NOT EXISTS jobs_owner_ended ON jobs(owner_id, ended_at);
      PRAGMA user_version=1;`);
    if (file !== ':memory:') for (const suffix of ['', '-wal', '-shm']) if (existsSync(file + suffix)) chmodSync(file + suffix, 0o600);
    this.get = this.db.prepare('SELECT * FROM jobs WHERE id=? AND owner_id=?');
  }
  close() { this.db.close(); }

  row(id, ownerId) { const r = this.get.get(String(id), ownerId); if (!r) throw missing(); return r; }

  create(ownerId, body, { hostId = null, hostname = null } = {}) {
    const status = body.status ?? 'queued';
    if (!['queued', 'running'].includes(status)) throw bad('新任务状态只能是 queued 或 running');
    const d = describe(body), at = this.now(), clientKey = line(body.clientKey, 128);
    if (clientKey) {
      const existing = this.db.prepare('SELECT id FROM jobs WHERE owner_id=? AND client_key=?').get(ownerId, clientKey);
      if (existing) return this.view(this.row(existing.id, ownerId));
    }
    const queued = this.db.prepare("SELECT COUNT(*) n FROM jobs WHERE owner_id=? AND status='queued'").get(ownerId).n;
    if (status === 'queued' && queued >= 1000) throw bad('排队任务数量已达上限');
    const id = 'job_' + randomBytes(9).toString('hex');
    const gpus = gpuList(body.gpus), pids = pidList(body.pids), pid = Number.isInteger(body.pid) && body.pid > 0 ? body.pid : null;
    const startedAt = status === 'running' ? Math.min(time(body.startedAt) ?? at, at) : null;
    this.db.prepare(`INSERT INTO jobs(id,owner_id,client_key,name,project,script,command,workdir,notes,agent,log_path,git_ref,tags,extra,host_id,hostname,gpus,pid,pids,status,created_at,planned_at,started_at,heartbeat_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, ownerId, clientKey, d.name, d.project, d.script, d.command, d.workdir, d.notes, d.agent, d.logPath, d.gitRef,
      d.tags && JSON.stringify(d.tags), d.extra && JSON.stringify(d.extra), hostId, line(hostname, 160), gpus && JSON.stringify(gpus), pid, pids && JSON.stringify(pids),
      status, at, d.plannedAt, startedAt, status === 'running' ? at : null);
    return this.view(this.row(id, ownerId));
  }

  start(ownerId, id, body, { hostId, hostname } = {}) {
    const r = this.row(id, ownerId);
    if (r.status !== 'queued') throw conflict('只有排队中的任务可以启动');
    const d = describe(body, true), at = this.now();
    const gpus = body.gpus !== undefined ? gpuList(body.gpus) : r.gpus && JSON.parse(r.gpus);
    const pids = body.pids !== undefined ? pidList(body.pids) : null;
    this.db.prepare(`UPDATE jobs SET status='running',started_at=?,heartbeat_at=?,host_id=COALESCE(?,host_id),hostname=COALESCE(?,hostname),gpus=?,pid=COALESCE(?,pid),pids=COALESCE(?,pids),
      command=COALESCE(?,command),script=COALESCE(?,script),workdir=COALESCE(?,workdir),log_path=COALESCE(?,log_path),git_ref=COALESCE(?,git_ref) WHERE id=?`)
      .run(Math.min(time(body.startedAt) ?? at, at), at, hostId ?? null, line(hostname, 160), gpus && JSON.stringify(gpus), Number.isInteger(body.pid) && body.pid > 0 ? body.pid : null,
        pids && JSON.stringify(pids), d.command ?? null, d.script ?? null, d.workdir ?? null, d.logPath ?? null, d.gitRef ?? null, r.id);
    return this.view(this.row(id, ownerId));
  }

  heartbeat(ownerId, id, body) {
    const r = this.row(id, ownerId);
    if (r.status !== 'running') throw conflict('任务未在运行');
    const ram = amount(body.ramMiB, 1e8), vram = amount(body.vramMiB, 1e8), at = this.now();
    const progress = body.progress == null ? null : amount(body.progress, 1);
    const pids = body.pids !== undefined ? pidList(body.pids) : null, gpus = body.gpus !== undefined ? gpuList(body.gpus) : null;
    const extra = body.extra !== undefined ? extraMap({ ...(r.extra ? JSON.parse(r.extra) : {}), ...(body.extra || {}) }) : null;
    this.db.prepare(`UPDATE jobs SET heartbeat_at=?,ram_mib=COALESCE(?,ram_mib),peak_ram_mib=MAX(COALESCE(peak_ram_mib,0),COALESCE(?,0),COALESCE(?,0)),
      vram_mib=COALESCE(?,vram_mib),peak_vram_mib=MAX(COALESCE(peak_vram_mib,0),COALESCE(?,0)),progress=COALESCE(?,progress),message=COALESCE(?,message),
      pids=COALESCE(?,pids),gpus=COALESCE(?,gpus),extra=COALESCE(?,extra) WHERE id=?`)
      .run(at, ram, ram, amount(body.peakRamMiB, 1e8), vram, vram, progress, line(body.message, 300), pids && JSON.stringify(pids), gpus && JSON.stringify(gpus), extra && JSON.stringify(extra), r.id);
    return this.view(this.row(id, ownerId));
  }

  finish(ownerId, id, body) {
    const r = this.row(id, ownerId), status = body.status;
    if (!FINAL.has(status)) throw bad('结束状态需要是 succeeded、failed 或 cancelled');
    if (FINAL.has(r.status)) { if (r.status === status) return this.view(r); throw conflict('任务已经结束'); }
    if (r.status === 'queued' && status !== 'cancelled') throw conflict('排队中的任务只能取消');
    // Results may arrive late (spooled while the hub was offline); trust a plausible reported end time.
    const now = this.now(), reported = time(body.endedAt);
    const at = reported && reported <= now && reported >= (r.started_at ?? r.created_at) ? reported : now, exitCode = Number.isInteger(body.exitCode) ? body.exitCode : null;
    const ram = amount(body.peakRamMiB, 1e8), vram = amount(body.peakVramMiB, 1e8);
    this.db.prepare(`UPDATE jobs SET status=?,ended_at=?,exit_code=COALESCE(?,exit_code),message=COALESCE(?,message),progress=CASE WHEN ?='succeeded' THEN 1 ELSE progress END,
      peak_ram_mib=MAX(COALESCE(peak_ram_mib,0),COALESCE(?,0)),peak_vram_mib=MAX(COALESCE(peak_vram_mib,0),COALESCE(?,0)) WHERE id=?`)
      .run(status, at, exitCode, line(body.message, 300), status, ram, vram, r.id);
    return this.view(this.row(id, ownerId));
  }

  update(ownerId, id, body) {
    const r = this.row(id, ownerId), d = describe(body, true);
    if (d.name === null) throw bad('任务名称不能为空');
    const columns = { name: 'name', project: 'project', script: 'script', command: 'command', workdir: 'workdir', notes: 'notes', agent: 'agent', logPath: 'log_path', gitRef: 'git_ref', plannedAt: 'planned_at' };
    const sets = [], values = [];
    for (const [key, column] of Object.entries(columns)) if (key in d) { sets.push(column + '=?'); values.push(d[key]); }
    if ('tags' in d) { sets.push('tags=?'); values.push(d.tags && JSON.stringify(d.tags)); }
    if ('extra' in d) { sets.push('extra=?'); values.push(d.extra && JSON.stringify(d.extra)); }
    if (body.gpus !== undefined && r.status === 'queued') { sets.push('gpus=?'); const g = gpuList(body.gpus); values.push(g && JSON.stringify(g)); }
    if (sets.length) this.db.prepare(`UPDATE jobs SET ${sets.join(',')} WHERE id=?`).run(...values, r.id);
    return this.view(this.row(id, ownerId));
  }

  remove(ownerId, id) { const r = this.row(id, ownerId); this.db.prepare('DELETE FROM jobs WHERE id=?').run(r.id); }

  // Telemetry adds utilization (and VRAM when the wrapper could not read it) for running jobs.
  observe(hostId, gpus, at = this.now()) {
    const rows = this.db.prepare("SELECT id,gpus,pids,util_at FROM jobs WHERE host_id=? AND status='running'").all(hostId);
    if (!rows.length) return;
    const byIndex = new Map(gpus.map(g => [g.index, g]));
    const update = this.db.prepare(`UPDATE jobs SET util_ms=util_ms+?,util_observed_ms=util_observed_ms+?,util_at=?,
      peak_vram_mib=CASE WHEN ? IS NULL THEN peak_vram_mib ELSE MAX(COALESCE(peak_vram_mib,0),?) END WHERE id=?`);
    for (const r of rows) {
      const indices = r.gpus ? JSON.parse(r.gpus) : [], pids = new Set(r.pids ? JSON.parse(r.pids) : []);
      const own = indices.map(i => byIndex.get(i)).filter(Boolean);
      const utils = own.map(g => g.utilization).filter(u => typeof u === 'number' && u >= 0 && u <= 100);
      const dt = r.util_at && at > r.util_at && at - r.util_at <= MAX_TELEMETRY_GAP_MS && utils.length === indices.length && utils.length ? at - r.util_at : 0;
      const util = utils.length ? utils.reduce((s, u) => s + u, 0) / utils.length : 0;
      let vram = null;
      if (pids.size) { const m = own.flatMap(g => g.processes || []).filter(p => pids.has(p.pid) && typeof p.gpuMemory === 'number'); if (m.length) vram = m.reduce((s, p) => s + p.gpuMemory, 0); }
      update.run(util * dt, dt, at, vram, vram, r.id);
    }
  }

  running(ownerId, hostId) {
    return this.db.prepare("SELECT * FROM jobs WHERE owner_id=? AND host_id=? AND status='running' ORDER BY started_at").all(ownerId, hostId).map(r => this.view(r));
  }

  list(ownerId, { state = 'all', q = '', project = '', limit = 50, before = null } = {}) {
    limit = Math.max(1, Math.min(200, Number(limit) || 50));
    const where = ['owner_id=?'], args = [ownerId];
    let order = 'COALESCE(ended_at,started_at,created_at) DESC';
    if (state === 'running') { where.push("status='running'"); order = 'started_at DESC'; }
    else if (state === 'queued') { where.push("status='queued'"); order = 'COALESCE(planned_at,created_at) ASC, created_at ASC'; }
    else if (state === 'finished') {
      where.push("status IN ('succeeded','failed','cancelled')"); order = 'ended_at DESC, id DESC';
      const cursor = Number(before); if (Number.isSafeInteger(cursor) && cursor > 0) { where.push('ended_at<?'); args.push(cursor); }
    } else if (state !== 'all') throw bad('state 参数无效');
    if (project) { where.push('project=?'); args.push(String(project).slice(0, 120)); }
    if (q) { where.push("(name LIKE ? ESCAPE '\\' OR project LIKE ? ESCAPE '\\' OR script LIKE ? ESCAPE '\\' OR hostname LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')"); const p = '%' + String(q).slice(0, 100).replace(/[\\%_]/g, m => '\\' + m) + '%'; args.push(p, p, p, p, p); }
    const rows = this.db.prepare(`SELECT * FROM jobs WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`).all(...args, limit + 1);
    const more = rows.length > limit, jobs = rows.slice(0, limit).map(r => this.view(r));
    return { jobs, next: more && state === 'finished' ? jobs.at(-1).endedAt : null };
  }

  summary(ownerId, since) {
    const r = this.db.prepare(`SELECT
      SUM(status='running') running, SUM(status='queued') queued,
      SUM(CASE WHEN status IN ('succeeded','failed','cancelled') AND ended_at>=? THEN 1 ELSE 0 END) finished
      FROM jobs WHERE owner_id=?`).get(since, ownerId);
    const rows = this.db.prepare(`SELECT gpus,started_at,ended_at,status FROM jobs WHERE owner_id=? AND started_at IS NOT NULL AND (ended_at IS NULL OR ended_at>=?)`).all(ownerId, since);
    const at = this.now();
    let gpuHours = 0;
    for (const x of rows) { const n = x.gpus ? JSON.parse(x.gpus).length : 0; const end = x.ended_at ?? (x.status === 'running' ? at : x.started_at); gpuHours += n * Math.max(0, end - Math.max(x.started_at, since)) / 3600000; }
    const projects = this.db.prepare('SELECT project, COUNT(*) n FROM jobs WHERE owner_id=? AND project IS NOT NULL GROUP BY project ORDER BY MAX(created_at) DESC LIMIT 100').all(ownerId).map(p => p.project);
    return { running: r.running || 0, queued: r.queued || 0, finished: r.finished || 0, gpuHours, projects };
  }

  view(r) {
    const at = this.now(), gpus = r.gpus ? JSON.parse(r.gpus) : null;
    const end = r.ended_at ?? (r.status === 'running' ? at : null);
    const durationMs = r.started_at && end ? Math.max(0, end - r.started_at) : null;
    const lost = r.status === 'running' && (!r.heartbeat_at || at - r.heartbeat_at > LOST_AFTER_MS);
    return {
      id: r.id, name: r.name, project: r.project, script: r.script, command: r.command, workdir: r.workdir, notes: r.notes, agent: r.agent,
      logPath: r.log_path, gitRef: r.git_ref, tags: r.tags ? JSON.parse(r.tags) : [], extra: r.extra ? JSON.parse(r.extra) : {},
      hostId: r.host_id, hostname: r.hostname, gpus: gpus || [], pid: r.pid,
      status: r.status, lost, createdAt: r.created_at, plannedAt: r.planned_at, startedAt: r.started_at, endedAt: r.ended_at,
      heartbeatAt: r.heartbeat_at, exitCode: r.exit_code, message: r.message, progress: r.progress,
      ramMiB: r.status === 'running' ? r.ram_mib : null, peakRamMiB: r.peak_ram_mib || null,
      vramMiB: r.status === 'running' ? r.vram_mib : null, peakVramMiB: r.peak_vram_mib || null,
      durationMs, gpuHours: gpus && durationMs !== null ? gpus.length * durationMs / 3600000 : null,
      avgUtilization: r.util_observed_ms > 0 ? r.util_ms / r.util_observed_ms : null
    };
  }
}
