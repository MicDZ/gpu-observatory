import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
const derive = promisify(scrypt);
export const hash = value => createHash('sha256').update(value).digest('hex');
export const fail = (status, message) => Object.assign(new Error(message), { status });
const id = prefix => prefix + randomBytes(12).toString('hex');
export const safeUser = u => ({ id:u.id, username:u.username, role:u.role, disabled:u.disabled === true, createdAt:u.createdAt });
export async function passwordFields(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw fail(400, '密码长度需要为 12–256 个字符');
  const passwordSalt = randomBytes(24).toString('hex');
  return {passwordSalt, passwordHash:(await derive(password, passwordSalt, 64)).toString('hex')};
}
export async function checkPassword(password, user) {
  const value = (await derive(password, user.passwordSalt, 64)).toString('hex');
  return timingSafeEqual(Buffer.from(value), Buffer.from(user.passwordHash));
}
export function createAccounts(config, file, now = Date.now) {
  let state = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {
    version:1, users:[{id:'legacy-admin', username:config.username, passwordSalt:config.passwordSalt,
      passwordHash:config.passwordHash, role:'admin', disabled:false, createdAt:now()}], devices:[], slurmSources:[], tickets:[], sessions:[]
  };
  if (!Array.isArray(state.slurmSources)) state.slurmSources = [];
  if (!Array.isArray(state.sessions)) state.sessions = [];
  if (!Array.isArray(state.jobTokens)) state.jobTokens = [];
  if (!Array.isArray(state.customSources)) state.customSources = [];
  if (!Array.isArray(state.quotaSources)) state.quotaSources = [];
  if (state.version !== 1 || !Array.isArray(state.users) || !Array.isArray(state.devices) || !Array.isArray(state.tickets) ||
      !Array.isArray(state.slurmSources) || !Array.isArray(state.sessions) ||
      state.jobTokens.some(t => !t.id || typeof t.ownerId !== 'string' || (t.scope!==undefined && !['jobs','read'].includes(t.scope)) || !/^[a-f0-9]{64}$/.test(t.tokenHash || '')) ||
      state.slurmSources.some(s => !s.id || !s.ownerId || typeof s.name !== 'string' || typeof s.collectorUser !== 'string') ||
      state.customSources.some(s => !s.id || typeof s.ownerId !== 'string' || typeof s.name !== 'string' || !/^[a-f0-9]{64}$/.test(s.tokenHash || '')) ||
      state.quotaSources.some(s => !s.id || typeof s.ownerId !== 'string' || typeof s.name !== 'string' || !/^[a-f0-9]{64}$/.test(s.tokenHash || '')) ||
      state.sessions.some(s => !/^[a-f0-9]{64}$/.test(s.hash || '') || typeof s.userId !== 'string' ||
        !Number.isSafeInteger(s.createdAt) || !Number.isSafeInteger(s.expiresAt)) ||
      !state.users.some(u => u.role === 'admin' && !u.disabled) || state.users.some(u =>
        !u.id || !u.username || !['admin','user'].includes(u.role) || !/^[a-f0-9]{128}$/.test(u.passwordHash) || !/^[a-f0-9]{32,}$/.test(u.passwordSalt))) throw Error('Invalid accounts state');
  const persist = next => {
    if (file) {
      mkdirSync(dirname(file), {recursive:true, mode:0o700});
      writeFileSync(file+'.tmp', JSON.stringify(next,null,2)+'\n', {mode:0o600});
      chmodSync(file+'.tmp', 0o600); renameSync(file+'.tmp', file);
    }
    state = next;
  };
  // Persist migration immediately, including the old password hash; subsequent config
  // password edits must never silently reset a user's changed password.
  if (file && !existsSync(file)) persist(state);
  const user = uid => state.users.find(u => u.id === uid && !u.disabled);
  const requireUser = (uid, admin=false) => {
    const u = user(uid); if (!u || admin && u.role !== 'admin') throw fail(403,'没有操作权限'); return u;
  };
  const allDevices = () => {
    const devices = new Map(config.hosts.map(h => [h.id, {...h, ownerId:h.ownerId || 'legacy-admin', createdAt:null}]));
    for (const d of state.devices) devices.set(d.id,d);
    return [...devices.values()].filter(d => !d.deleted);
  };
  const device = hostId => allDevices().find(d => d.id === hostId);
  const ownDevice = (uid, hostId) => {
    requireUser(uid); const d = device(hostId);
    if (!d || d.ownerId !== uid) throw fail(404,'设备不存在'); return d;
  };
  const allSlurm = () => {
    const sources = new Map((config.slurmSources || []).map(s => [s.id, {...s, ownerId:s.ownerId || 'legacy-admin', createdAt:s.createdAt ?? null}]));
    for (const s of state.slurmSources) sources.set(s.id, s);
    return [...sources.values()].filter(s => !s.deleted);
  };
  const slurmSource = sourceId => allSlurm().find(s => s.id === sourceId);
  const ownSlurm = (uid, sourceId) => {
    requireUser(uid); const s = slurmSource(sourceId);
    if (!s || s.ownerId !== uid) throw fail(404,'Slurm 节点不存在'); return s;
  };
  const editSlurm = (next, s) => { next.slurmSources = next.slurmSources.filter(x => x.id !== s.id); next.slurmSources.push(s); };
  const ownCustom = (uid, sourceId) => {
    requireUser(uid); const s = state.customSources.find(x => x.id === sourceId);
    if (!s || s.ownerId !== uid) throw fail(404,'自定义接口不存在'); return s;
  };
  const customName = name => {
    if (typeof name!=='string' || !name.trim() || name.length>80 || /[\u0000-\u001f\u007f]/.test(name)) throw fail(400,'接口名称需要为 1–80 个字符');
    return name.trim();
  };
  const customToken = () => { const token='gct_'+randomBytes(32).toString('base64url'); return {token,tokenHash:hash(token),prefix:token.slice(0,10)}; };
  const ownQuota = (uid, sourceId) => {
    requireUser(uid); const s = state.quotaSources.find(x => x.id === sourceId);
    if (!s || s.ownerId !== uid) throw fail(404,'订阅源不存在'); return s;
  };
  const quotaName = name => {
    if (typeof name!=='string' || !name.trim() || name.length>80 || /[\u0000-\u001f\u007f]/.test(name)) throw fail(400,'订阅名称需要为 1–80 个字符');
    return name.trim();
  };
  const quotaToken = () => { const token='gqt_'+randomBytes(32).toString('base64url'); return {token,tokenHash:hash(token),prefix:token.slice(0,10)}; };
  const editDevice = (next, d) => {
    next.devices = next.devices.filter(x => x.id !== d.id); next.devices.push(d);
  };
  return {
    user, requireUser, device, allDevices, slurmSource, allSlurm,
    slurmSources: uid => allSlurm().filter(s => s.ownerId === uid),
    customSource: sourceId => state.customSources.find(s => s.id === sourceId),
    customSources: uid => state.customSources.filter(s => s.ownerId === uid),
    // Returns the custom source for a valid, enabled owner's push token, otherwise null.
    customByToken(token) {
      if (typeof token!=='string' || !token.startsWith('gct_') || token.length>100) return null;
      const h=Buffer.from(hash(token));
      const s=state.customSources.find(s=>timingSafeEqual(Buffer.from(s.tokenHash),h));
      return s&&user(s.ownerId)?s:null;
    },
    addCustom(uid, name) {
      requireUser(uid); const clean=customName(name);
      if (state.customSources.filter(s=>s.ownerId===uid).length>=50) throw fail(400,'自定义接口数量已达上限');
      const {token,tokenHash,prefix}=customToken();
      const entry={id:id('custom-'),name:clean,ownerId:uid,tokenHash,prefix,createdAt:now()};
      const next=structuredClone(state);next.customSources.push(entry);persist(next);
      return {id:entry.id,name:entry.name,prefix,createdAt:entry.createdAt,token};
    },
    renameCustom(uid, sourceId, name) {
      const s=ownCustom(uid,sourceId),clean=customName(name),next=structuredClone(state);
      next.customSources=next.customSources.map(x=>x.id===s.id?{...x,name:clean}:x);persist(next);
    },
    rotateCustom(uid, sourceId) {
      const s=ownCustom(uid,sourceId),{token,tokenHash,prefix}=customToken(),next=structuredClone(state);
      next.customSources=next.customSources.map(x=>x.id===s.id?{...x,tokenHash,prefix}:x);persist(next);
      return {id:s.id,name:s.name,prefix,createdAt:s.createdAt,token};
    },
    deleteCustom(uid, sourceId) {
      const s=ownCustom(uid,sourceId),next=structuredClone(state);
      next.customSources=next.customSources.filter(x=>x.id!==s.id);persist(next);
    },
    quotaSource: sourceId => state.quotaSources.find(s => s.id === sourceId),
    quotaSources: uid => state.quotaSources.filter(s => s.ownerId === uid),
    quotaByToken(token) {
      if (typeof token!=='string' || !token.startsWith('gqt_') || token.length>100) return null;
      const h=Buffer.from(hash(token));
      const s=state.quotaSources.find(s=>timingSafeEqual(Buffer.from(s.tokenHash),h));
      return s&&user(s.ownerId)?s:null;
    },
    addQuota(uid, name) {
      requireUser(uid); const clean=quotaName(name);
      if (state.quotaSources.filter(s=>s.ownerId===uid).length>=50) throw fail(400,'订阅数量已达上限');
      const {token,tokenHash,prefix}=quotaToken();
      const entry={id:id('quota-'),name:clean,ownerId:uid,tokenHash,prefix,createdAt:now()};
      const next=structuredClone(state);next.quotaSources.push(entry);persist(next);
      return {id:entry.id,name:entry.name,prefix,createdAt:entry.createdAt,token};
    },
    renameQuota(uid, sourceId, name) {
      const s=ownQuota(uid,sourceId),clean=quotaName(name),next=structuredClone(state);
      next.quotaSources=next.quotaSources.map(x=>x.id===s.id?{...x,name:clean}:x);persist(next);
    },
    rotateQuota(uid, sourceId) {
      const s=ownQuota(uid,sourceId),{token,tokenHash,prefix}=quotaToken(),next=structuredClone(state);
      next.quotaSources=next.quotaSources.map(x=>x.id===s.id?{...x,tokenHash,prefix}:x);persist(next);
      return {id:s.id,name:s.name,prefix,createdAt:s.createdAt,token};
    },
    deleteQuota(uid, sourceId) {
      const s=ownQuota(uid,sourceId),next=structuredClone(state);
      next.quotaSources=next.quotaSources.filter(x=>x.id!==s.id);persist(next);
    },
    byName: name => state.users.find(u => u.username === name),
    users: () => state.users.map(safeUser),
    devices: uid => allDevices().filter(d => d.ownerId === uid),
    createSession(uid, ttlMs) {
      requireUser(uid);
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 60000) throw fail(400, '会话有效期无效');
      const token = randomBytes(32).toString('base64url'), createdAt = now();
      const next = structuredClone(state);
      next.sessions = next.sessions.filter(s => s.expiresAt > createdAt);
      if (next.sessions.length >= 1000) next.sessions.splice(0, next.sessions.length - 999);
      next.sessions.push({hash:hash(token), userId:uid, createdAt, expiresAt:createdAt + ttlMs});
      persist(next);
      return token;
    },
    sessionUser(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const key = hash(token), at = now(), found = state.sessions.find(s => s.hash === key);
      if (!found) return null;
      if (found.expiresAt <= at || !user(found.userId)) {
        const next = structuredClone(state);
        next.sessions = next.sessions.filter(s => s.hash !== key);
        persist(next);
        return null;
      }
      return user(found.userId);
    },
    deleteSession(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
      const key = hash(token), next = structuredClone(state);
      next.sessions = next.sessions.filter(s => s.hash !== key);
      if (next.sessions.length !== state.sessions.length) persist(next);
    },
    deleteSessions(uid) {
      const next = structuredClone(state);
      next.sessions = next.sessions.filter(s => s.userId !== uid);
      if (next.sessions.length !== state.sessions.length) persist(next);
    },
    pruneSessions() {
      const at = now(), next = structuredClone(state);
      next.sessions = next.sessions.filter(s => s.expiresAt > at);
      if (next.sessions.length !== state.sessions.length) persist(next);
    },
    addUser(actor, username, fields, role='user') {
      requireUser(actor,true);
      if (typeof username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(username)) throw fail(400,'用户名格式不正确');
      if (!['user','admin'].includes(role)) throw fail(400,'角色无效');
      if (state.users.some(u => u.username.toLowerCase() === username.toLowerCase())) throw fail(409,'用户名已存在');
      if (state.users.length >= 500) throw fail(400,'用户数量已达上限');
      const u = {id:id('user-'),username,...fields,role,disabled:false,createdAt:now()};
      const next = structuredClone(state);next.users.push(u);persist(next);return safeUser(u);
    },
    updateUser(actor, uid, patch) {
      requireUser(actor,true);
      const next=structuredClone(state),u=next.users.find(u=>u.id===uid);
      if (!u) throw fail(404,'用户不存在');
      if (patch.disabled !== undefined) {
        if (typeof patch.disabled !== 'boolean') throw fail(400,'参数无效');
        if (actor===uid && patch.disabled) throw fail(400,'不能停用自己的账号');
        u.disabled=patch.disabled;
      }
      if (patch.fields) Object.assign(u,patch.fields);
      if (!next.users.some(u=>u.role==='admin'&&!u.disabled)) throw fail(400,'至少保留一个管理员');
      next.tickets=next.tickets.filter(t=>t.ownerId!==uid);
      next.sessions=next.sessions.filter(s=>s.userId!==uid);
      persist(next);return safeUser(u);
    },
    changePassword(uid, previousHash, fields) {
      const u=requireUser(uid);
      if (u.passwordHash!==previousHash) throw fail(409,'账号已更新，请重新登录');
      const next=structuredClone(state);Object.assign(next.users.find(u=>u.id===uid),fields);
      next.tickets=next.tickets.filter(t=>t.ownerId!==uid);
      next.sessions=next.sessions.filter(s=>s.userId!==uid);
      next.jobTokens=next.jobTokens.filter(t=>!(t.ownerId===uid&&t.scope==='read'));
      persist(next);
    },
    // Account API tokens, shown once and stored only as SHA-256. Scope "jobs" (gjt_…) lets agents
    // write the training-job ledger; scope "read" (gvt_…) is issued to signed-in desktop apps and is read-only.
    jobTokens: uid => state.jobTokens.filter(t => t.ownerId === uid).map(({id,name,createdAt,prefix,scope}) => ({id,name,createdAt,prefix,scope:scope||'jobs'})),
    addJobToken(uid, name, scope='jobs') {
      requireUser(uid);
      if (typeof name!=='string' || !name.trim() || name.length>80 || /[\u0000-\u001f\u007f]/.test(name)) throw fail(400,'密钥名称需要为 1–80 个字符');
      if (!['jobs','read'].includes(scope)) throw fail(400,'Invalid scope');
      const next=structuredClone(state);
      const mine=next.jobTokens.filter(t=>t.ownerId===uid&&(t.scope||'jobs')===scope);
      if (mine.length>=20) {
        // Re-signing in an app replaces its oldest read token; agent tokens are never removed implicitly.
        if (scope!=='read') throw fail(400,'密钥数量已达上限');
        const oldest=mine.reduce((a,b)=>a.createdAt<=b.createdAt?a:b);next.jobTokens=next.jobTokens.filter(t=>t!==oldest);
      }
      const token=(scope==='read'?'gvt_':'gjt_')+randomBytes(32).toString('base64url');
      const t={id:id(scope==='read'?'vt-':'jt-'),name:name.trim(),ownerId:uid,tokenHash:hash(token),prefix:token.slice(0,10),createdAt:now(),scope};
      next.jobTokens.push(t);persist(next);
      return {id:t.id,name:t.name,createdAt:t.createdAt,prefix:t.prefix,scope,token};
    },
    deleteJobToken(uid, tokenId) {
      requireUser(uid);
      if (!state.jobTokens.some(t=>t.id===tokenId&&t.ownerId===uid)) throw fail(404,'密钥不存在');
      const next=structuredClone(state);next.jobTokens=next.jobTokens.filter(t=>t.id!==tokenId);persist(next);
    },
    // Returns {user, token} for a valid token of the requested scope, otherwise null.
    apiToken(token, scope) {
      const prefix=scope==='read'?'gvt_':'gjt_';
      if (typeof token!=='string' || !token.startsWith(prefix) || token.length>100) return null;
      const h=Buffer.from(hash(token));
      const t=state.jobTokens.find(t=>(t.scope||'jobs')===scope&&timingSafeEqual(Buffer.from(t.tokenHash),h));
      const u=t?user(t.ownerId):null;
      return u&&!u.disabled?{user:u,id:t.id}:null;
    },
    jobTokenUser(token) { return this.apiToken(token,'jobs')?.user||null; },
    addDevice(uid, name) {
      requireUser(uid);
      if (typeof name!=='string' || !name.trim() || name.length>80 || /[\u0000-\u001f\u007f]/.test(name)) throw fail(400,'设备名称需要为 1–80 个字符');
      if (allDevices().filter(d=>d.ownerId===uid).length>=100) throw fail(400,'设备数量已达上限');
      const d={id:id('gpu-'),name:name.trim(),ownerId:uid,tokenHash:null,createdAt:now()};
      const next=structuredClone(state);next.devices.push(d);persist(next);return d;
    },
    renameDevice(uid, hostId, name) {
      const d=ownDevice(uid,hostId);
      if (typeof name!=='string'||!name.trim()||name.length>80||/[\u0000-\u001f\u007f]/.test(name)) throw fail(400,'设备名称需要为 1–80 个字符');
      const next=structuredClone(state);editDevice(next,{...d,name:name.trim()});persist(next);
    },
    deleteDevice(uid, hostId) {
      const d=ownDevice(uid,hostId),next=structuredClone(state);
      editDevice(next,{id:d.id,ownerId:uid,deleted:true});
      next.tickets=next.tickets.filter(t=>t.hostId!==hostId);persist(next);
    },
    addSlurm(uid, name, options = {}) {
      requireUser(uid);
      if (typeof name!=='string' || !name.trim() || name.length>80 || /[\u0000-\u001f\u007f]/.test(name)) throw fail(400,'Slurm 名称需要为 1–80 个字符');
      const collectorUser = options.collectorUser;
      if (typeof collectorUser!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._@-]{0,79}$/.test(collectorUser)) throw fail(400,'采集账号格式不正确');
      const scope = options.scope ?? 'mine';
      if (!['mine','visible'].includes(scope)) throw fail(400,'可见范围无效');
      const visibility = options.visibility ?? 'account-visible';
      if (!['account-visible','private-jobs'].includes(visibility)) throw fail(400,'可见性无效');
      const intervalSeconds = Number(options.intervalSeconds ?? 60);
      if (!Number.isInteger(intervalSeconds) || intervalSeconds < 60 || intervalSeconds > 3600) throw fail(400,'采集间隔需要为 60–3600 秒');
      if (allSlurm().filter(s=>s.ownerId===uid).length>=50) throw fail(400,'Slurm 节点数量已达上限');
      const entry={id:id('slurm-'),name:name.trim(),ownerId:uid,tokenHash:null,collectorUser,scope,visibility,intervalSeconds,createdAt:now()};
      const next=structuredClone(state);next.slurmSources.push(entry);persist(next);return entry;
    },
    renameSlurm(uid, sourceId, name) {
      const s=ownSlurm(uid,sourceId);
      if (typeof name!=='string'||!name.trim()||name.length>80||/[\u0000-\u001f\u007f]/.test(name)) throw fail(400,'Slurm 名称需要为 1–80 个字符');
      const next=structuredClone(state);editSlurm(next,{...s,name:name.trim()});persist(next);
    },
    deleteSlurm(uid, sourceId) {
      const s=ownSlurm(uid,sourceId),next=structuredClone(state);
      editSlurm(next,{id:s.id,ownerId:uid,deleted:true});
      next.tickets=next.tickets.filter(t=>t.hostId!==sourceId);persist(next);
    },
    issueSlurmTicket(uid, sourceId, boot=false) {
      ownSlurm(uid,sourceId);if(typeof boot!=='boolean')throw fail(400,'参数无效');
      const token=randomBytes(32).toString('base64url'),expiresAt=now()+15*60000,next=structuredClone(state);
      next.tickets=next.tickets.filter(t=>t.hostId!==sourceId&&t.expiresAt>now());
      next.tickets.push({hash:hash(token),ownerId:uid,hostId:sourceId,kind:'slurm',expiresAt,boot,origin:config.publicOrigin});persist(next);
      return {token,expiresAt};
    },
    claimSlurm(token) {
      const ticket=this.ticket(token);
      if(ticket.kind!=='slurm')throw fail(410,'安装链接已失效，请重新生成');
      const s=ownSlurm(ticket.ownerId,ticket.hostId),reportToken=randomBytes(32).toString('base64url');
      const next=structuredClone(state);next.tickets=next.tickets.filter(t=>t.hash!==ticket.hash);
      editSlurm(next,{...s,tokenHash:hash(reportToken),enrolledAt:now()});persist(next);
      return {sourceId:s.id,url:config.publicOrigin+'/api/slurm/ingest',token:reportToken,
        scope:s.scope,visibility:s.visibility,intervalSeconds:s.intervalSeconds,
        squeuePath:'/usr/bin/squeue',sinfoPath:'/usr/bin/sinfo',ssharePath:'/usr/bin/sshare'};
    },
    issueTicket(uid, hostId, boot=false) {
      ownDevice(uid,hostId);if(typeof boot!=='boolean')throw fail(400,'参数无效');
      const token=randomBytes(32).toString('base64url'),expiresAt=now()+15*60000,next=structuredClone(state);
      next.tickets=next.tickets.filter(t=>t.hostId!==hostId&&t.expiresAt>now());
      next.tickets.push({hash:hash(token),ownerId:uid,hostId,kind:'device',expiresAt,boot,origin:config.publicOrigin});persist(next);
      return {token,expiresAt};
    },
    ticket(token) {
      if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))throw fail(410,'安装链接已失效，请重新生成');
      const ticket=state.tickets.find(t=>t.hash===hash(token)&&t.expiresAt>now()&&t.origin===config.publicOrigin);
      if(!ticket||!user(ticket.ownerId))throw fail(410,'安装链接已失效，请重新生成');
      if(ticket.kind==='slurm')ownSlurm(ticket.ownerId,ticket.hostId);else ownDevice(ticket.ownerId,ticket.hostId);
      return ticket;
    },
    claim(token) {
      const ticket=this.ticket(token);
      if(ticket.kind==='slurm')throw fail(410,'安装链接已失效，请重新生成');
      const d=ownDevice(ticket.ownerId,ticket.hostId),reportToken=randomBytes(32).toString('base64url');
      const next=structuredClone(state);next.tickets=next.tickets.filter(t=>t.hash!==ticket.hash);
      editDevice(next,{...d,tokenHash:hash(reportToken),enrolledAt:now()});persist(next);
      return {hostId:d.id,url:config.publicOrigin+'/api/ingest',token:reportToken,interval:5};
    }
  };
}
