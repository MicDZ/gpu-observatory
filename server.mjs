import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSlurm } from './slurm/schema.mjs';
import { normalizeCustom } from './custom/schema.mjs';
import { normalizeQuota, quotaStatus, QuotaStore } from './quotas.mjs';
import { normalizeNetwork, normalizeSystem } from './system-schema.mjs';
import { createAccounts, checkPassword, safeUser } from './accounts.mjs';
import { managementRoutes, gpuModelNames, customStatus } from './management.mjs';
import { HistoryStore } from './history.mjs';
import { JobStore } from './jobs.mjs';
import { skillFiles } from './skill.mjs';

const root = dirname(fileURLToPath(import.meta.url));
export const digest = value => createHash('sha256').update(value).digest('hex');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const text = (v, max = 160) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : null;
const num = (v, max = 1e10) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null;

export function normalizeSnapshot(body) {
  if (!body || body.version !== 1 || !Array.isArray(body.gpus) || body.gpus.length > 64 ||
      !Number.isSafeInteger(body.collectedAt) || body.collectedAt <= 0 ||
      !/^[a-f0-9-]{36}$/.test(body.reportId || '') ||
      (body.error != null && typeof body.error !== 'string')) throw new Error('Invalid snapshot');
  const seen = new Set();
  const gpus = body.gpus.map(g => {
    if (!g || typeof g.uuid !== 'string' || !g.uuid.length || g.uuid.length > 128 || seen.has(g.uuid) ||
        !Number.isInteger(g.index) || g.index < 0 || !Array.isArray(g.processes) || g.processes.length > 2048) throw new Error('Invalid GPU');
    seen.add(g.uuid);
    return {
      uuid: text(g.uuid), index: g.index, name: text(g.name), utilization: num(g.utilization, 100),
      memoryUsed: num(g.memoryUsed), memoryTotal: num(g.memoryTotal), temperature: num(g.temperature, 250),
      powerDraw: num(g.powerDraw, 10000), powerLimit: num(g.powerLimit, 10000),
      processesAvailable: g.processesAvailable === true,
      processes: g.processes.map(p => {
        if (!p || !Number.isInteger(p.pid) || p.pid <= 0) throw new Error('Invalid process');
        return { pid: p.pid, username: text(p.username, 100), command: text(p.command, 240), gpuMemory: num(p.gpuMemory) };
      })
    };
  });
  return { reportId: body.reportId, collectedAt: body.collectedAt, hostname: text(body.hostname), driverVersion: text(body.driverVersion),
    agentVersion: text(body.agentVersion, 32), error: text(body.error, 240), gpus, system: normalizeSystem(body.system), network: normalizeNetwork(body.network) };
}

export function createMonitor(config, options = {}) {
  if (!config.username || !/^[a-f0-9]{128}$/.test(config.passwordHash || '') ||
      !/^[a-f0-9]{32,}$/.test(config.passwordSalt || '') || !Array.isArray(config.hosts) ||
      config.hosts.some(h => !h.id || !/^[a-f0-9]{64}$/.test(h.tokenHash || ''))) throw new Error('Invalid authentication configuration');
  const now = options.now || Date.now;
  const history = config.history?.enabled===false ? null : new HistoryStore({file:config.history?.file || (config.stateFile ? join(dirname(config.stateFile),'history.sqlite') : ':memory:'),minuteRetentionDays:config.history?.minuteRetentionDays??30,dailyRetentionDays:config.history?.dailyRetentionDays??365,now});
  const jobs = config.jobs?.enabled===false ? null : new JobStore({file:config.jobs?.file || (config.stateFile ? join(dirname(config.stateFile),'jobs.sqlite') : ':memory:'),now});
  const quotaStore = config.quotas?.enabled===false ? null : new QuotaStore({file:config.quotas?.file || (config.stateFile ? join(dirname(config.stateFile),'quotas.sqlite') : ':memory:'),now});
  const jobLimits = new Map();
  let historyErrorLoggedAt=-Infinity;
  function historyFailure(){if(history)history.lastError=true;if(now()-historyErrorLoggedAt>60000){console.error(JSON.stringify({event:'history_storage_error',message:'History unavailable; check private storage'}));historyErrorLoggedAt=now();}}
  const secure = config.secureCookies !== false;
  const cookieName = secure ? '__Host-gpu_session' : 'gpu_session';
  const SESSION_TTL_MS = 30 * 24 * 3600000, SESSION_MAX_AGE = SESSION_TTL_MS / 1000;
  const loginLimits = new Map(), ingestLimits = new Map();
  const accounts = createAccounts(config, config.accountsFile || (config.stateFile ? join(dirname(config.stateFile), 'accounts.json') : null), now);
  history?.reconcile(accounts.allDevices().map(h=>h.id));
  const hosts = { get:id => accounts.device(id), has:id => !!accounts.device(id), values:() => accounts.allDevices() };
  const actor = req => accounts.sessionUser(sessionToken(req));
  const appUser = req => { const a=req.headers.authorization||''; return a.startsWith('Bearer ')?accounts.apiToken(a.slice(7),'read')?.user||null:null; };
  const invalidate = uid => { history?.forgetBaseline(uid); };
  const installer = readFileSync(join(root,'deploy/install-agent.py'),'utf8');
  const agentPackage = Object.fromEntries(['agent.py','system_sampler.py','requirements.txt','deploy/setup-agent.py','deploy/setup-node.py'].map(name=>{
    const content=readFileSync(join(root,name),'utf8');return [name.split('/').pop(),{content,sha256:digest(content)}];
  }));
  // Legacy CLI-enrolled Slurm sources are validated at startup; runtime lookups go
  // through accounts so that sources added from the web UI are honoured too.
  for (const s of config.slurmSources || []) {
    if (!s.id || !/^[a-f0-9]{64}$/.test(s.tokenHash || '') || !['mine','visible'].includes(s.scope) || !s.collectorUser) throw new Error('Invalid Slurm source configuration');
  }
  const slurmPackage = Object.fromEntries(['slurm/collector.py','slurm/setup-runtime.py'].map(name=>{
    const content=readFileSync(join(root,name),'utf8');return [name.split('/').pop(),{content,sha256:digest(content)}];
  }));
  const slurmInstaller = readFileSync(join(root,'deploy/install-slurm.py'),'utf8');
  const slurmSnapshots = new Map(), slurmReports = new Map();
  const snapshots = new Map(), recentReports = new Map();
  const customSnapshots = new Map();
  const customStateFile = config.customStateFile || (config.stateFile ? join(dirname(config.stateFile), 'custom-sources.json') : null);
  const quotaSnapshots = new Map();
  const quotaStateFile = config.quotaStateFile || (config.stateFile ? join(dirname(config.stateFile), 'quota-sources.json') : null);
  const stateFile = config.stateFile;
  const assets = new Map(['/app.js', '/jobs.js', '/style.css', '/slurm.js', '/custom.js', '/quotas.js', '/overview.js', '/views.js', '/system.js', '/live-time.js',
    '/history.js', '/history.css', '/management.js', '/management.css', '/pwa.js', '/pwa.css', '/i18n.js', '/sw.js', '/offline.html', '/manifest.webmanifest', '/manifest.en.webmanifest',
    '/icons/icon.svg', '/icons/app-192.png', '/icons/app-512.png', '/icons/app-maskable-512.png', '/icons/apple-touch-icon.png'
  ].map(path => [path, readFileSync(join(root, 'public', path))]));
  // Public, secret-free skill install files: an agent is told to read https://HUB/skill.
  const skillAssets = skillFiles(config.publicOrigin);
  if (stateFile && existsSync(stateFile)) {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
    for (const item of saved) if (hosts.has(item.id)) snapshots.set(item.id, item);
  }
  if (customStateFile && existsSync(customStateFile)) {
    for (const item of JSON.parse(readFileSync(customStateFile, 'utf8'))) if (accounts.customSource(item.id)) customSnapshots.set(item.id, item);
  }
  if (quotaStateFile && existsSync(quotaStateFile)) {
    for (const item of JSON.parse(readFileSync(quotaStateFile, 'utf8'))) if (accounts.quotaSource(item.id)) quotaSnapshots.set(item.id, item);
  }
  if (config.slurmStateFile && existsSync(config.slurmStateFile)) {
    for (const item of JSON.parse(readFileSync(config.slurmStateFile, 'utf8'))) if (accounts.slurmSource(item.id)) slurmSnapshots.set(item.id, item);
  }

  // ---- GPU utilization -> keyboard RGB -------------------------------------------------
  // Loopback-only status feed for the desk keyboard. Publishes the average GPU utilization
  // per configured device. Host list defaults to the lab fleet; override with
  // config.led.hosts. When config.led.token is set, non-loopback callers must send it
  // as the x-led-token header (or ?token=) so the public tunnel cannot read it.
  const DEFAULT_LED_HOSTS = [];
  const ledClients = new Set();
  function ledState() {
    const t = now();
    const byName = new Map(accounts.allDevices().map(d => [d.name, d.id]));
    const list = config.led && Array.isArray(config.led.hosts) && config.led.hosts.length ? config.led.hosts : DEFAULT_LED_HOSTS;
    const hosts = list.map(name => {
      const s = byName.has(name) ? snapshots.get(byName.get(name)) : null;
      const age = s ? Math.max(0, t - s.receivedAt) : null;
      const status = !s ? 'waiting' : age > 30000 ? 'offline' : s.error ? 'error' : 'online';
      let util = null;
      let gpus = [];
      if (s && Array.isArray(s.gpus) && s.gpus.length) {
        const vals = s.gpus.map(g => g.utilization).filter(v => typeof v === 'number' && Number.isFinite(v));
        if (vals.length) util = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
        // Per-GPU detail for the keyboard OLED: utilization % and memory %.
        const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        gpus = s.gpus.map(g => {
          const used = num(g.memoryUsed), total = num(g.memoryTotal);
          // GPU memory per user (MiB), largest first; NVML has no per-process utilization.
          const byUser = new Map();
          for (const p of Array.isArray(g.processes) ? g.processes : []) {
            const user = typeof p.username === 'string' && p.username ? p.username : '?';
            byUser.set(user, (byUser.get(user) || 0) + (num(p.gpuMemory) || 0));
          }
          const users = [...byUser].map(([user, mem]) => ({ user, mem })).sort((a, b) => b.mem - a.mem);
          return {
            index: g.index, name: typeof g.name === 'string' ? g.name : null,
            util: num(g.utilization), mem: used !== null && total ? Math.round((used / total) * 1000) / 10 : null,
            memUsed: used, memTotal: total, temp: num(g.temperature), users,
          };
        });
      }
      return { name, util, status, age, gpus };
    });
    return { ts: t, hosts };
  }
  const ledLocal = req => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
  const ledAllowed = req => {
    if (ledLocal(req)) return true;
    const token = config.led && config.led.token;
    return !!token && equal(String(req.headers['x-led-token'] || ''), token);
  };
  const ledTimer = setInterval(() => {
    if (!ledClients.size) return;
    const payload = 'data: ' + JSON.stringify(ledState()) + '\n\n';
    for (const client of ledClients) { try { client.write(payload); } catch { ledClients.delete(client); } }
  }, 1000).unref();
  function persistSlurm() {
    if (!config.slurmStateFile) return;
    mkdirSync(dirname(config.slurmStateFile), { recursive: true, mode: 0o700 });
    writeFileSync(config.slurmStateFile + '.tmp', JSON.stringify([...slurmSnapshots.values()]), { mode: 0o600 });
    renameSync(config.slurmStateFile + '.tmp', config.slurmStateFile);
  }
  function persistCustom() {
    if (!customStateFile) return;
    mkdirSync(dirname(customStateFile), { recursive: true, mode: 0o700 });
    writeFileSync(customStateFile + '.tmp', JSON.stringify([...customSnapshots.values()]), { mode: 0o600 });
    renameSync(customStateFile + '.tmp', customStateFile);
  }
  function persistQuotas() {
    if (!quotaStateFile) return;
    mkdirSync(dirname(quotaStateFile), { recursive: true, mode: 0o700 });
    writeFileSync(quotaStateFile + '.tmp', JSON.stringify([...quotaSnapshots.values()]), { mode: 0o600 });
    renameSync(quotaStateFile + '.tmp', quotaStateFile);
  }
  function persist() {
    if (!stateFile) return;
    mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
    writeFileSync(stateFile + '.tmp', JSON.stringify([...snapshots.values()]), { mode: 0o600 });
    renameSync(stateFile + '.tmp', stateFile);
  }
  function rate(map, key, limit, windowMs) {
    const t = now();
    let entry = map.get(key);
    if (!entry || entry.until <= t) { entry = { n: 0, until: t + windowMs }; map.set(key, entry); }
    entry.n++;
    return entry.n <= limit;
  }
  const cleanup = setInterval(() => {
    accounts.pruneSessions();
    for (const map of [loginLimits, ingestLimits, jobLimits]) for (const [key, value] of map) if (value.until <= now()) map.delete(key);
    try{history?.prune(now());}catch{historyFailure();}
  }, 60000).unref();
  function sessionToken(req) {
    const match = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='));
    if (!match) return null;
    return match.slice(cookieName.length + 1);
  }
  function reply(res, status, body, type = 'application/json; charset=utf-8') {
    res.writeHead(status, { 'Content-Type': type });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  }
  async function json(req, max = 1024 * 1024) {
    if (!String(req.headers['content-type']).startsWith('application/json')) throw Object.assign(new Error('Expected JSON'), { status: 415 });
    if (Number(req.headers['content-length']) > max) throw Object.assign(new Error('Payload too large'), { status: 413 });
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > max) throw Object.assign(new Error('Payload too large'), { status: 413 }); chunks.push(chunk); }
    try { const body=JSON.parse(Buffer.concat(chunks).toString()); if(!body || typeof body!=='object' || Array.isArray(body)) throw Error('Expected object'); return body; } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
  }
  function originOK(req) { return req.headers.origin === config.publicOrigin; }
  const manage = managementRoutes({accounts, actor, json, reply, originOK, invalidate, snapshots, slurmSnapshots, now, origin:config.publicOrigin,
    removeSnapshot:id=>{history?.removeHost(id);snapshots.delete(id);recentReports.delete(id);persist();},
    removeSlurmSnapshot:id=>{slurmSnapshots.delete(id);persistSlurm();},
    customSnapshots, removeCustomSnapshot:id=>{customSnapshots.delete(id);persistCustom();},
    quotaSnapshots, removeQuotaSnapshot:id=>{quotaStore?.removeSource(id);quotaSnapshots.delete(id);persistQuotas();}});
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; worker-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      // A forwarded public request must have reached Cloudflare using HTTPS.
      if (secure && req.headers['x-forwarded-proto'] && req.headers['x-forwarded-proto'] !== 'https') {
        if (req.method === 'GET') { res.writeHead(308, { Location: config.publicOrigin + path }); return res.end(); }
        return reply(res, 426, { error: 'HTTPS required' });
      }
      if (path === '/healthz' && req.method === 'GET') return reply(res, 200, { ok: true });
      if (path === '/api/gpu-led' && req.method === 'GET') {
        if (!ledAllowed(req)) return reply(res, 401, { error: 'Unauthorized' });
        return reply(res, 200, ledState());
      }
      if (path === '/api/gpu-led/stream' && req.method === 'GET') {
        if (!ledAllowed(req)) return reply(res, 401, { error: 'Unauthorized' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(': gpu-led\n\n');
        res.write('data: ' + JSON.stringify(ledState()) + '\n\n');
        ledClients.add(res);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
        req.on('close', () => { clearInterval(ping); ledClients.delete(res); });
        return;
      }
      if (/^\/api\/(me|devices|users)(\/|$)/.test(path) && req.method!=='GET') {
        const user=actor(req);
        if(user && !rate(loginLimits,'manage:'+user.id,30,60000)) return reply(res,429,{error:'操作过于频繁，请稍后重试'});
      }
      if(path==='/api/jobs'||path.startsWith('/api/jobs/')){
        if(!jobs)return reply(res,404,{error:'训练任务记录未启用'});
        const auth=req.headers.authorization||'';
        const bearer=auth.startsWith('Bearer ')?auth.slice(7):null;
        const viaToken=bearer?accounts.jobTokenUser(bearer):null;
        // Read-only app tokens (gvt_…) may list jobs but never change them.
        const viaApp=bearer&&!viaToken&&req.method==='GET'?appUser(req):null;
        if(bearer&&!viaToken&&!viaApp)return reply(res,401,{error:'Unauthorized'});
        const user=viaToken||viaApp||actor(req);if(!user)return reply(res,401,{error:'Unauthorized'});
        if(!rate(jobLimits,'jobs:'+user.id,600,60000))return reply(res,429,{error:'操作过于频繁，请稍后重试'});
        // Writes come from agents with a job token; browser sessions may only read or tidy up.
        if(req.method!=='GET'&&!viaToken&&!originOK(req))return reply(res,403,{error:'Invalid origin'});
        const devices=accounts.devices(user.id);
        const resolveHost=value=>{
          if(value==null||value==='')return {};
          const v=String(value).trim().toLowerCase().slice(0,160);
          const d=devices.find(d=>d.id.toLowerCase()===v)||devices.find(d=>d.name.toLowerCase()===v)||devices.find(d=>(snapshots.get(d.id)?.hostname||'').toLowerCase()===v)
            ||devices.find(d=>(snapshots.get(d.id)?.hostname||'').toLowerCase().split('.')[0]===v.split('.')[0]);
          return {hostId:d?.id??null,hostname:snapshots.get(d?.id)?.hostname||String(value).slice(0,160)};
        };
        const named=job=>({...job,hostName:devices.find(d=>d.id===job.hostId)?.name||null});
        const query=new URL(req.url,'http://localhost').searchParams;
        if(path==='/api/jobs'&&req.method==='GET'){
          const result=jobs.list(user.id,{state:query.get('state')||'all',q:query.get('q')||'',project:query.get('project')||'',limit:query.get('limit'),before:query.get('before')});
          const since=Date.parse(new Date(now()).toISOString().slice(0,7)+'-01T00:00:00Z');
          return reply(res,200,{serverTime:now(),...result,jobs:result.jobs.map(named),summary:jobs.summary(user.id,since)});
        }
        if(path==='/api/jobs'&&req.method==='POST'){
          if(!viaToken)return reply(res,403,{error:'需要训练任务 API 密钥'});
          const body=await json(req,64*1024);
          return reply(res,201,{job:named(jobs.create(user.id,body,resolveHost(body.host)))});
        }
        const m=/^\/api\/jobs\/(job_[a-f0-9]{18})(?:\/(start|heartbeat|finish|cancel))?$/.exec(path);
        if(!m)return reply(res,404,{error:'Not found'});
        const [,jobId,action]=m;
        if(!action&&req.method==='GET')return reply(res,200,{job:named(jobs.view(jobs.row(jobId,user.id)))});
        if(!action&&req.method==='DELETE'){jobs.remove(user.id,jobId);return reply(res,200,{ok:true});}
        if(req.method==='PATCH'&&!action){if(!viaToken)return reply(res,403,{error:'需要训练任务 API 密钥'});return reply(res,200,{job:named(jobs.update(user.id,jobId,await json(req,64*1024)))});}
        if(req.method==='POST'&&action){
          const body=action==='cancel'&&!viaToken?{}:await json(req,64*1024);
          if(action!=='cancel'&&!viaToken)return reply(res,403,{error:'需要训练任务 API 密钥'});
          const job=action==='start'?jobs.start(user.id,jobId,body,resolveHost(body.host)):action==='heartbeat'?jobs.heartbeat(user.id,jobId,body)
            :jobs.finish(user.id,jobId,action==='cancel'?{status:'cancelled',message:body.message}:body);
          return reply(res,200,{job:named(job)});
        }
        return reply(res,405,{error:'Method not allowed'});
      }
      if(path==='/api/history'&&req.method==='GET'){
        const user=actor(req);if(!user)return reply(res,401,{error:'Unauthorized'});
        if(!rate(loginLimits,'history:'+user.id,30,60000))return reply(res,429,{error:'操作过于频繁，请稍后重试'});
        if(!history)return reply(res,200,{enabled:false});
        const query=new URL(req.url,'http://localhost').searchParams;
        const hostIds=[...new Set([...(query.get('hostIds')||'').split(','),query.get('hostId')||''].map(v=>v.trim()).filter(Boolean))];
        if(hostIds.length>200)return reply(res,400,{error:'参数无效'});
        const owned=new Set(accounts.devices(user.id).map(h=>h.id));
        if(hostIds.some(id=>!owned.has(id)))return reply(res,404,{error:'设备不存在'});
        const options={hostIds};for(const key of ['days','from','to'])if(query.has(key))options[key]=query.get(key);
        try{const result=history.query(user.id,options,now());result.hosts=accounts.devices(user.id).map(h=>({id:h.id,name:h.name}));const names=new Map(result.hosts.map(h=>[h.id,h.name]));for(const row of result.devices)row.hostName=names.get(row.hostId)||row.hostName;return reply(res,200,result);}
        catch(error){if(error.status)throw error;historyFailure();return reply(res,503,{error:'历史数据库暂时不可用'});}
      }
      if (await manage(req,res,path)) return;
      if (path === '/api/agent-package' && req.method === 'GET') return reply(res,200,{files:agentPackage});
      if (path === '/api/slurm-package' && req.method === 'GET') return reply(res,200,{files:slurmPackage});
      const slurmInstallMatch = /^\/install-slurm\/([A-Za-z0-9_-]{43})\.py$/.exec(path);
      if (slurmInstallMatch && req.method === 'GET') {
        const ticket=accounts.ticket(slurmInstallMatch[1]);
        if(ticket.kind!=='slurm')return reply(res,404,{error:'Not found'});
        const settings={origin:config.publicOrigin,token:slurmInstallMatch[1],sourceId:ticket.hostId};
        res.setHeader('Content-Disposition','attachment; filename="install-slurm.py"');
        return reply(res,200,slurmInstaller.replace('__SETTINGS_JSON__',JSON.stringify(JSON.stringify(settings))),'text/plain; charset=utf-8');
      }
      if(path==='/api/slurm-enroll'&&req.method==='POST'){
        const ip=req.headers['cf-connecting-ip']||req.socket.remoteAddress;
        if(!rate(loginLimits,'enroll:'+ip,30,60000))return reply(res,429,{error:'Too many attempts'});
        const body=await json(req,4096);
        return reply(res,201,accounts.claimSlurm(body.token));
      }
      const installMatch = /^\/install\/([A-Za-z0-9_-]{43})\.py$/.exec(path);
      if (installMatch && req.method === 'GET') {
        const ticket=accounts.ticket(installMatch[1]);
        if(ticket.kind==='slurm')return reply(res,404,{error:'Not found'});
        const settings={origin:config.publicOrigin,token:installMatch[1],hostId:ticket.hostId,boot:ticket.boot};
        res.setHeader('Content-Disposition','attachment; filename="install-agent.py"');
        return reply(res,200,installer.replace('__SETTINGS_JSON__',JSON.stringify(JSON.stringify(settings))),'text/plain; charset=utf-8');
      }
      if(path==='/api/enroll'&&req.method==='POST'){
        const ip=req.headers['cf-connecting-ip']||req.socket.remoteAddress;
        if(!rate(loginLimits,'enroll:'+ip,30,60000))return reply(res,429,{error:'Too many attempts'});
        const body=await json(req,4096);
        return reply(res,201,accounts.claim(body.token));
      }

      if (path === '/api/slurm/ingest' && req.method === 'POST') {
        const source = accounts.slurmSource(req.headers['x-source-id']), auth = req.headers.authorization || '';
        if (!source || !accounts.user(source.ownerId || 'legacy-admin') || !auth.startsWith('Bearer ') || !equal(digest(auth.slice(7)), source.tokenHash)) return reply(res, 401, { error: 'Unauthorized' });
        if (!rate(ingestLimits, 'slurm:' + source.id, 6, 60000)) return reply(res, 429, { error: 'Too many reports' });
        const body = await json(req, 4 * 1024 * 1024);
        if (!accounts.user(source.ownerId || 'legacy-admin')) return reply(res,401,{error:'Unauthorized'});
        if (body.sourceId !== source.id) return reply(res, 403, { error: 'Source identity mismatch' });
        let snapshot;
        try { snapshot = normalizeSlurm(body, source); } catch { return reply(res, 400, { error: 'Invalid Slurm snapshot' }); }
        const previous = slurmSnapshots.get(source.id);
        let reports = slurmReports.get(source.id);
        if (!reports) { reports = new Set([previous?.reportId].filter(Boolean)); slurmReports.set(source.id, reports); }
        if (reports.has(snapshot.reportId)) return reply(res, 409, { error: 'Duplicate snapshot' });
        reports.add(snapshot.reportId); if (reports.size > 128) reports.delete(reports.values().next().value);
        const receivedAt = now();
        const saved = { ...snapshot, id: source.id, receivedAt, lastSuccessfulAt: snapshot.error ? previous?.lastSuccessfulAt || null : receivedAt,
          jobSampledAt: snapshot.error ? previous?.jobSampledAt ?? previous?.lastSuccessfulAt ?? null : receivedAt - snapshot.queueAgeMs };
        if (snapshot.error && previous) for (const k of ['jobs','partitions','counts','truncated','users']) saved[k] = previous[k];
        // A degraded report (queue ok, FairShare query failed) keeps the last good user rows.
        else if (previous?.users?.length && snapshot.usersWarning && !snapshot.users.length) saved.users = previous.users;
        slurmSnapshots.set(source.id, saved); persistSlurm();
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/custom/ingest' && req.method === 'POST') {
        const auth = req.headers.authorization || '';
        const source = auth.startsWith('Bearer ') ? accounts.customByToken(auth.slice(7).trim()) : null;
        if (!source) return reply(res, 401, { error: 'Unauthorized' });
        if (!rate(ingestLimits, 'custom:' + source.id, 12, 60000)) return reply(res, 429, { error: 'Too many reports' });
        const body = await json(req, 1024 * 1024);
        let snapshot;
        try { snapshot = normalizeCustom(body); } catch (error) { return reply(res, 400, { error: error.message || 'Invalid custom snapshot' }); }
        const previous = customSnapshots.get(source.id);
        if (snapshot.reportId && previous?.reportId === snapshot.reportId) return reply(res, 409, { error: 'Duplicate snapshot' });
        customSnapshots.set(source.id, { ...snapshot, id: source.id, receivedAt: now() }); persistCustom();
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/custom' && req.method === 'GET') {
        const user = actor(req); if (!user) return reply(res, 401, { error: 'Unauthorized' });
        const time = now();
        return reply(res, 200, { serverTime: time, sources: accounts.customSources(user.id).map(source => {
          const s = customSnapshots.get(source.id);
          return { ...(s || {}), id: source.id, name: source.name, status: customStatus(s, time), receivedAt: s?.receivedAt ?? null };
        }) });
      }
      if (path === '/api/quotas/ingest' && req.method === 'POST') {
        const auth = req.headers.authorization || '';
        const source = auth.startsWith('Bearer ') ? accounts.quotaByToken(auth.slice(7).trim()) : null;
        if (!source) return reply(res, 401, { error: 'Unauthorized' });
        if (!rate(ingestLimits, 'quota:' + source.id, 12, 60000)) return reply(res, 429, { error: 'Too many reports' });
        const body = await json(req, 512 * 1024);
        let snapshot;
        try { snapshot = normalizeQuota(body); } catch (error) { return reply(res, 400, { error: error.message || 'Invalid quota snapshot' }); }
        const previous = quotaSnapshots.get(source.id);
        if (snapshot.reportId && previous?.reportId === snapshot.reportId) return reply(res, 409, { error: 'Duplicate snapshot' });
        const receivedAt = now();
        quotaSnapshots.set(source.id, { ...snapshot, id: source.id, receivedAt });
        persistQuotas();
        try { quotaStore?.record(source.id, snapshot, receivedAt); } catch {}
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/quotas' && req.method === 'GET') {
        const user = actor(req); if (!user) return reply(res, 401, { error: 'Unauthorized' });
        const time = now();
        return reply(res, 200, { serverTime: time, sources: accounts.quotaSources(user.id).map(source => {
          const s = quotaSnapshots.get(source.id);
          return { ...(s || {}), id: source.id, name: source.name, status: quotaStatus(s, time), receivedAt: s?.receivedAt ?? null };
        }) });
      }
      if (path === '/api/quotas/history' && req.method === 'GET') {
        const user = actor(req); if (!user) return reply(res, 401, { error: 'Unauthorized' });
        const q = new URL(req.url, 'http://localhost').searchParams;
        const sourceId = q.get('source') || '';
        const source = accounts.quotaSource(sourceId);
        if (!source || source.ownerId !== user.id) return reply(res, 404, { error: '订阅源不存在' });
        const days = Math.max(1, Math.min(90, Number(q.get('days') || 7)));
        return reply(res, 200, quotaStore ? quotaStore.history(source.id, days) : { sourceId: source.id, days, retentionDays: 90, windows: [] });
      }
      if (path === '/api/slurm' && req.method === 'GET') {
        const user=actor(req); if (!user) return reply(res, 401, { error: 'Unauthorized' });
        const time = now();
        return reply(res, 200, { serverTime: time, sources: accounts.slurmSources(user.id).map(source => {
          const s = slurmSnapshots.get(source.id), interval = source.intervalSeconds || 60;
          return { id: source.id, name: source.name, collectorUser: source.collectorUser, scope: source.scope,
            visibility: source.visibility, intervalSeconds: interval, ...s,
            status: !s ? 'waiting' : time - s.receivedAt > Math.max(180000, interval * 3000) ? 'offline' : s.error ? 'error' : 'online' };
        }) });
      }
      if (path === '/api/ingest' && req.method === 'POST') {
        const host = hosts.get(req.headers['x-host-id']);
        const auth = req.headers.authorization || '';
        if (!host || !accounts.user(host.ownerId) || !auth.startsWith('Bearer ') || !equal(digest(auth.slice(7)), host.tokenHash)) return reply(res, 401, { error: 'Unauthorized' });
        if (!rate(ingestLimits, host.id, 30, 60000)) return reply(res, 429, { error: 'Too many reports' });
        const body = await json(req);
        if (!accounts.user(host.ownerId) || accounts.device(host.id)?.tokenHash !== host.tokenHash) return reply(res,401,{error:'Unauthorized'});
        // Identity comes from the host-bound token; claimed IDs may not impersonate another host.
        if (body.hostId !== host.id) return reply(res, 403, { error: 'Host identity mismatch' });
        let snapshot;
        try { snapshot = normalizeSnapshot(body); } catch { return reply(res, 400, { error: 'Invalid snapshot' }); }
        let recent = recentReports.get(host.id);
        if (!recent) { recent = new Set([snapshots.get(host.id)?.reportId].filter(Boolean)); recentReports.set(host.id, recent); }
        if (recent.has(snapshot.reportId)) return reply(res, 409, { error: 'Duplicate snapshot' });
        try{
          if(history && !history.record(host,snapshot,now()))return reply(res,409,{error:'Duplicate snapshot'});
        }catch{history?.pending.delete(host.id);historyFailure();}
        recent.add(snapshot.reportId);
        if (recent.size > 128) recent.delete(recent.values().next().value);
        // Host clocks may drift; freshness is measured only by the hub's receipt time.
        snapshots.set(host.id, { ...snapshot, gpuModels:gpuModelNames(snapshot.error ? snapshots.get(host.id) : snapshot), id: host.id, receivedAt: now(), clockSkewSeconds: Math.round((snapshot.collectedAt - now()) / 1000) });
        try { if (!snapshot.error) jobs?.observe(host.id, snapshot.gpus, now()); } catch {}
        persist();
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/login' && req.method === 'POST') {
        if (!originOK(req)) return reply(res, 403, { error: 'Invalid origin' });
        const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
        if (!rate(loginLimits, 'ip:' + ip, 8, 15 * 60000) || !rate(loginLimits, 'global', 100, 15 * 60000)) return reply(res, 429, { error: '登录尝试过多，请稍后重试' });
        const body = await json(req, 4096);
        if (typeof body.password !== 'string' || body.password.length > 512 || typeof body.username !== 'string') return reply(res, 400, { error: '请输入用户名和密码' });
        const user=accounts.byName(body.username);
        const valid=await checkPassword(body.password,user || config);
        if (!valid || !user || !accounts.user(user.id) || accounts.user(user.id).passwordHash!==user.passwordHash) return reply(res, 401, { error: '用户名或密码错误' });
        loginLimits.delete('ip:' + ip);
        const token = accounts.createSession(user.id, SESSION_TTL_MS);
        const expires = new Date(now() + SESSION_TTL_MS).toUTCString();
        res.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}; Expires=${expires}${secure ? '; Secure' : ''}`);
        return reply(res, 200, { ok: true, onboarding:accounts.devices(user.id).length===0 });
      }
      if (path === '/api/logout' && req.method === 'POST') {
        if (!originOK(req)) return reply(res, 403, { error: 'Invalid origin' });
        const token = sessionToken(req); if (token) accounts.deleteSession(token);
        res.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/app/login' && req.method === 'POST') {
        // Native desktop apps exchange a password for a read-only token. They send no Origin;
        // a browser always does, so any foreign Origin is rejected.
        if (req.headers.origin && !originOK(req)) return reply(res, 403, { error: 'Invalid origin' });
        const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
        if (!rate(loginLimits, 'ip:' + ip, 8, 15 * 60000) || !rate(loginLimits, 'global', 100, 15 * 60000)) return reply(res, 429, { error: '登录尝试过多，请稍后重试' });
        const body = await json(req, 4096);
        if (typeof body.password !== 'string' || body.password.length > 512 || typeof body.username !== 'string') return reply(res, 400, { error: '请输入用户名和密码' });
        const user=accounts.byName(body.username);
        const valid=await checkPassword(body.password,user || config);
        if (!valid || !user || !accounts.user(user.id) || accounts.user(user.id).passwordHash!==user.passwordHash) return reply(res, 401, { error: '用户名或密码错误' });
        loginLimits.delete('ip:' + ip);
        const device=typeof body.device==='string'?body.device.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,60):'';
        const issued=accounts.addJobToken(user.id,'Mac'+(device?' · '+device:''),'read');
        return reply(res, 200, { token: issued.token, user: safeUser(accounts.user(user.id)) });
      }
      if (path === '/api/app/logout' && req.method === 'POST') {
        const auth=req.headers.authorization||'', t=auth.startsWith('Bearer ')?accounts.apiToken(auth.slice(7),'read'):null;
        if (!t) return reply(res, 401, { error: 'Unauthorized' });
        accounts.deleteJobToken(t.user.id, t.id);
        return reply(res, 200, { ok: true });
      }
      if (path === '/api/snapshot' && req.method === 'GET') {
        const user=(req.headers.authorization||'').startsWith('Bearer ')?appUser(req):actor(req); if (!user) return reply(res, 401, { error: 'Unauthorized' });
        const time = now();
        return reply(res, 200, { serverTime: time, refreshSeconds: 5, username: user.username, user:safeUser(user), hosts: accounts.devices(user.id).map(host => {
          const s = snapshots.get(host.id);
          return { id: host.id, name: host.name, ...s, jobs: jobs ? jobs.running(user.id, host.id) : [], status: !s ? 'waiting' : time - s.receivedAt > 30000 ? 'offline' : s.error ? 'error' : 'online',
            systemStatus: !s ? 'waiting' : time - s.receivedAt > 30000 ? 'offline' : !s.system ? 'waiting' : s.system.error ? 'error' : 'online' };
        }) });
      }
      if (skillAssets.has(path) && req.method === 'GET') { const f = skillAssets.get(path); return reply(res, 200, f.body, f.type); }
      if (assets.has(path) && req.method === 'GET') {
        if (path === '/sw.js') res.setHeader('Service-Worker-Allowed', '/');
        const type = path.endsWith('.js') ? 'text/javascript; charset=utf-8' : path.endsWith('.css') ? 'text/css; charset=utf-8' :
          path.endsWith('.png') ? 'image/png' : path.endsWith('.svg') ? 'image/svg+xml' :
          path.endsWith('.webmanifest') ? 'application/manifest+json; charset=utf-8' : 'text/html; charset=utf-8';
        return reply(res, 200, assets.get(path), type);
      }
      if (path === '/devices' && req.method === 'GET') return reply(res,200,readFileSync(join(root,'public',actor(req)?'devices.html':'login.html')),'text/html; charset=utf-8');
      if (path === '/' && req.method === 'GET') return reply(res, 200, readFileSync(join(root, 'public', actor(req) ? 'index.html' : 'login.html')), 'text/html; charset=utf-8');
      return reply(res, 404, { error: 'Not found' });
    } catch (err) {
      console.error(JSON.stringify({ event: 'request_error', status: err.status || 500, message: err.status ? err.message : 'Internal error' }));
      if (!res.headersSent) reply(res, err.status || 500, { error: err.status ? err.message : 'Internal error' }); else res.end();
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.on('close', () => {clearInterval(cleanup);clearInterval(ledTimer);history?.close();jobs?.close();quotaStore?.close();});
  return server;
}

if (process.env.GPU_MONITOR_CONFIG || process.argv[1] === fileURLToPath(import.meta.url)) {
  const configPath=process.env.GPU_MONITOR_CONFIG || join(root, 'config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.accountsFile ||= join(config.stateFile ? dirname(config.stateFile) : dirname(configPath), 'accounts.json');
  config.jobs={...config.jobs,file:config.jobs?.file || join(config.stateFile ? dirname(config.stateFile) : dirname(configPath),'jobs.sqlite')};
  config.quotas={...config.quotas,file:config.quotas?.file || join(config.stateFile ? dirname(config.stateFile) : dirname(configPath),'quotas.sqlite')};
  config.history={...config.history,file:config.history?.file || join(config.stateFile ? dirname(config.stateFile) : dirname(configPath),'history.sqlite')};
  const server = createMonitor(config);
  server.listen(config.port || 8787, '127.0.0.1', () => console.log(`GPU dashboard listening on 127.0.0.1:${config.port || 8787}`));
  const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
