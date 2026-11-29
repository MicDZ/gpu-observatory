import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, existsSync, openSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';

// AI subscription quota telemetry & SQLite history store (CodexBar-style windows + pace).
const CTRL = /[\u0000-\u001f\u007f]/g;
const str = (v, limit = 160) => typeof v === 'string' ? v.replace(CTRL, '').trim().slice(0, limit) || null : null;
const KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const STATUSES = ['ok', 'warning', 'error'];
const PROVIDERS = ['antigravity', 'codex', 'claude', 'cursor', 'copilot', 'gemini', 'openai', 'anthropic', 'custom'];
const RETENTION_DAYS = 90;

function fail(message) { throw Object.assign(new Error(message), { status: 400 }); }
const finite = v => typeof v === 'number' && Number.isFinite(v);

function clampPercent(v) {
  if (!finite(v) || v < 0 || v > 100) fail('usedPercent must be 0–100');
  return Math.round(v * 100) / 100;
}

function normalizeWindow(w) {
  if (!w || typeof w !== 'object' || !KEY.test(w.key || '') || typeof w.label !== 'string' || !w.label.trim()) {
    fail('Invalid quota window');
  }
  const usedPercent = clampPercent(w.usedPercent);
  let windowSeconds = null;
  if (w.windowSeconds != null) {
    if (!Number.isSafeInteger(w.windowSeconds) || w.windowSeconds < 60 || w.windowSeconds > 366 * 86400) {
      fail('Invalid windowSeconds');
    }
    windowSeconds = w.windowSeconds;
  }
  let resetsAt = null;
  if (w.resetsAt != null) {
    if (!Number.isSafeInteger(w.resetsAt) || w.resetsAt <= 0) fail('Invalid resetsAt');
    resetsAt = w.resetsAt;
  }
  return {
    key: w.key,
    label: str(w.label, 64),
    usedPercent,
    windowSeconds,
    resetsAt,
    detail: str(w.detail, 120),
  };
}

function normalizeCredits(c) {
  if (c == null) return null;
  if (typeof c !== 'object' || Array.isArray(c)) fail('Invalid credits');
  const used = c.used == null ? null : finite(c.used) && c.used >= 0 ? Math.round(c.used * 100) / 100 : fail('Invalid credits.used');
  const limit = c.limit == null ? null : finite(c.limit) && c.limit > 0 ? Math.round(c.limit * 100) / 100 : fail('Invalid credits.limit');
  const remaining = c.remaining == null ? null : finite(c.remaining) && c.remaining >= 0 ? Math.round(c.remaining * 100) / 100 : fail('Invalid credits.remaining');
  return { used, limit, remaining, unit: str(c.unit, 16) || 'USD' };
}

function normalizeCost(c) {
  if (c == null) return null;
  if (typeof c !== 'object' || Array.isArray(c)) fail('Invalid cost');
  const num = (v, name) => v == null ? null : finite(v) && v >= 0 && v <= 1e12 ? Math.round(v * 10000) / 10000 : fail(`Invalid cost.${name}`);
  return {
    todayUsd: num(c.todayUsd, 'todayUsd'),
    monthUsd: num(c.monthUsd, 'monthUsd'),
    tokensToday: c.tokensToday == null ? null : (Number.isSafeInteger(c.tokensToday) && c.tokensToday >= 0 ? c.tokensToday : fail('Invalid cost.tokensToday')),
  };
}

export function expectedPercentAt(window, timeMs) {
  if (!window || !window.windowSeconds || !window.resetsAt) return null;
  const remainingSec = Math.max(0, (window.resetsAt - timeMs) / 1000);
  const elapsedSec = Math.max(0, Math.min(window.windowSeconds, window.windowSeconds - remainingSec));
  return Math.round((elapsedSec / window.windowSeconds) * 10000) / 100;
}

export function normalizeQuota(body) {
  if (!body || typeof body !== 'object' || body.version !== 1 || !Number.isSafeInteger(body.collectedAt) || body.collectedAt <= 0) {
    fail('Invalid quota snapshot');
  }
  if (body.reportId != null && !/^[A-Za-z0-9_-]{8,64}$/.test(body.reportId)) fail('Invalid reportId');
  if (body.status != null && !STATUSES.includes(body.status)) fail('Invalid status');
  if (body.intervalSeconds != null && (!Number.isSafeInteger(body.intervalSeconds) || body.intervalSeconds < 5 || body.intervalSeconds > 86400)) {
    fail('Invalid intervalSeconds');
  }
  const rawProvider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : 'custom';
  const provider = PROVIDERS.includes(rawProvider) ? rawProvider : 'custom';
  if (!Array.isArray(body.windows) || body.windows.length > 12) fail('Invalid windows');
  const windows = body.windows.map(normalizeWindow);
  if (new Set(windows.map(w => w.key)).size !== windows.length) fail('Duplicate window key');

  let link = null;
  if (body.link != null) {
    try { const u = new URL(body.link); if (u.protocol === 'https:' && body.link.length <= 512) link = u.href; } catch {}
    if (!link) fail('link must be an https URL');
  }

  return {
    reportId: body.reportId ?? null,
    collectedAt: body.collectedAt,
    intervalSeconds: body.intervalSeconds || 120,
    provider,
    plan: str(body.plan, 48),
    account: str(body.account, 120),
    status: body.status || 'ok',
    message: str(body.message, 240),
    link,
    windows,
    credits: normalizeCredits(body.credits),
    cost: normalizeCost(body.cost),
  };
}

export function quotaStatus(sample, time) {
  if (!sample) return 'waiting';
  if (time - sample.receivedAt > Math.max(300000, (sample.intervalSeconds || 120) * 3000)) return 'offline';
  return sample.status === 'error' ? 'error' : sample.status === 'warning' ? 'warning' : 'online';
}

export class QuotaStore {
  constructor({ file = ':memory:', now = Date.now, retentionDays = RETENTION_DAYS } = {}) {
    this.now = now;
    this.retentionDays = retentionDays;
    this.lastPrune = 0;
    if (file !== ':memory:') {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if (!existsSync(file)) closeSync(openSync(file, 'wx', 0o600));
      chmodSync(file, 0o600);
    }
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS quota_samples(
        source_id TEXT NOT NULL,
        window_key TEXT NOT NULL,
        window_label TEXT NOT NULL,
        ts INTEGER NOT NULL,
        used_percent REAL NOT NULL,
        expected_percent REAL,
        resets_at INTEGER,
        window_seconds INTEGER,
        PRIMARY KEY(source_id, window_key, ts)
      );
      CREATE INDEX IF NOT EXISTS quota_samples_source_ts ON quota_samples(source_id, ts);
      PRAGMA user_version=1;
    `);
    if (file !== ':memory:') {
      for (const suffix of ['', '-wal', '-shm']) if (existsSync(file + suffix)) chmodSync(file + suffix, 0o600);
    }
    this.upsert = this.db.prepare(`
      INSERT INTO quota_samples(source_id, window_key, window_label, ts, used_percent, expected_percent, resets_at, window_seconds)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id, window_key, ts) DO UPDATE SET
        window_label=excluded.window_label,
        used_percent=excluded.used_percent,
        expected_percent=excluded.expected_percent,
        resets_at=excluded.resets_at,
        window_seconds=excluded.window_seconds
    `);
    this.selectRange = this.db.prepare(`
      SELECT window_key, window_label, ts, used_percent, expected_percent, resets_at, window_seconds
      FROM quota_samples
      WHERE source_id = ? AND ts >= ?
      ORDER BY ts ASC
    `);
    this.deleteBySource = this.db.prepare('DELETE FROM quota_samples WHERE source_id = ?');
    this.pruneOld = this.db.prepare('DELETE FROM quota_samples WHERE ts < ?');
  }

  record(sourceId, snapshot, receivedAt = this.now()) {
    const bucket = Math.floor(receivedAt / 60000) * 60000;
    for (const w of snapshot.windows || []) {
      const expected = expectedPercentAt(w, receivedAt);
      this.upsert.run(sourceId, w.key, w.label, bucket, w.usedPercent, expected, w.resetsAt ?? null, w.windowSeconds ?? null);
    }
    if (receivedAt - this.lastPrune > 3600000) {
      this.pruneOld.run(receivedAt - this.retentionDays * 86400000);
      this.lastPrune = receivedAt;
    }
  }

  removeSource(sourceId) {
    this.deleteBySource.run(sourceId);
  }

  history(sourceId, days = 7) {
    const clampedDays = Math.max(1, Math.min(this.retentionDays, Number(days) || 7));
    const since = this.now() - clampedDays * 86400000;
    const rows = this.selectRange.all(sourceId, since);
    const byWindow = new Map();
    for (const r of rows) {
      let entry = byWindow.get(r.window_key);
      if (!entry) {
        entry = { key: r.window_key, label: r.window_label, points: [] };
        byWindow.set(r.window_key, entry);
      }
      entry.label = r.window_label;
      entry.points.push({
        ts: r.ts,
        usedPercent: r.used_percent,
        expectedPercent: r.expected_percent,
        resetsAt: r.resets_at,
      });
    }
    // Downsample to at most 140 points per window to keep SVG rendering crisp & lightweight.
    const windows = [];
    for (const entry of byWindow.values()) {
      const pts = entry.points;
      let sampled = pts;
      if (pts.length > 140) {
        const step = (pts.length - 1) / 139;
        sampled = Array.from({ length: 140 }, (_, i) => pts[Math.round(i * step)]);
      }
      let resets = 0, peak = 0;
      for (let i = 0; i < pts.length; i++) {
        if (pts[i].usedPercent > peak) peak = pts[i].usedPercent;
        if (i > 0 && pts[i - 1].usedPercent - pts[i].usedPercent >= 15) resets++;
      }
      windows.push({ key: entry.key, label: entry.label, peakUsedPercent: peak, resets, points: sampled });
    }
    return { sourceId, days: clampedDays, retentionDays: this.retentionDays, windows };
  }

  close() {
    this.db.close();
  }
}
