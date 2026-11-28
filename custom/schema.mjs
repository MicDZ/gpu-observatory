// Generic "custom source" snapshot: any script can push summary metrics and tables.
// Everything is validated and clamped here; the browser renders text only (no HTML).
const CTRL = /[\u0000-\u001f\u007f]/g;
const str = (v, limit = 160) => typeof v === 'string' ? v.replace(CTRL, '').slice(0, limit) : null;
const KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const TONES = ['good', 'warn', 'bad', 'info'];
const STATUSES = ['ok', 'warning', 'error'];
const COLUMN_TYPES = ['text', 'number', 'duration', 'state', 'time'];
export const LIMITS = { metrics: 24, tables: 4, columns: 12, rows: 500, cell: 240 };

function fail(message) { throw Object.assign(new Error(message), { status: 400 }); }
const finite = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e15;

function metric(m) {
  if (!m || typeof m !== 'object' || !KEY.test(m.key || '') || typeof m.label !== 'string' || !m.label.trim()) fail('Invalid metric');
  const value = m.value === null || m.value === undefined ? null : finite(m.value) ? m.value : typeof m.value === 'string' ? str(m.value, 64) : fail('Invalid metric value');
  if (m.max != null && (!finite(m.max) || m.max <= 0)) fail('Invalid metric max');
  if (m.tone != null && !TONES.includes(m.tone)) fail('Invalid metric tone');
  return { key: m.key, label: str(m.label, 64), value, unit: str(m.unit, 16), max: m.max ?? null, tone: m.tone ?? null, hint: str(m.hint, 160) };
}

function cell(v, type) {
  if (v === null || v === undefined) return null;
  if (type === 'number' || type === 'duration' || type === 'time') return finite(v) ? v : typeof v === 'string' ? str(v, 64) : null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return typeof v === 'string' ? str(v, LIMITS.cell) : null;
}

function table(t) {
  if (!t || typeof t !== 'object' || !KEY.test(t.key || '') || typeof t.title !== 'string' ||
      !Array.isArray(t.columns) || !t.columns.length || t.columns.length > LIMITS.columns ||
      !Array.isArray(t.rows) || t.rows.length > LIMITS.rows) fail('Invalid table');
  const seen = new Set();
  const columns = t.columns.map(c => {
    if (!c || !KEY.test(c.key || '') || seen.has(c.key) || typeof c.label !== 'string' || (c.type != null && !COLUMN_TYPES.includes(c.type))) fail('Invalid column');
    seen.add(c.key);
    return { key: c.key, label: str(c.label, 48), type: c.type || 'text' };
  });
  const rows = t.rows.map(r => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail('Invalid row');
    return Object.fromEntries(columns.map(c => [c.key, cell(r[c.key], c.type)]));
  });
  return { key: t.key, title: str(t.title, 80), columns, rows, total: Number.isSafeInteger(t.total) && t.total >= rows.length ? t.total : rows.length, empty: str(t.empty, 120) };
}

export function normalizeCustom(body) {
  if (!body || typeof body !== 'object' || body.version !== 1 || !Number.isSafeInteger(body.collectedAt) || body.collectedAt <= 0) fail('Invalid custom snapshot');
  if (body.reportId != null && !/^[A-Za-z0-9_-]{8,64}$/.test(body.reportId)) fail('Invalid reportId');
  if (body.metrics != null && (!Array.isArray(body.metrics) || body.metrics.length > LIMITS.metrics)) fail('Invalid metrics');
  if (body.tables != null && (!Array.isArray(body.tables) || body.tables.length > LIMITS.tables)) fail('Invalid tables');
  if (body.status != null && !STATUSES.includes(body.status)) fail('Invalid status');
  if (body.intervalSeconds != null && (!Number.isSafeInteger(body.intervalSeconds) || body.intervalSeconds < 5 || body.intervalSeconds > 86400)) fail('Invalid intervalSeconds');
  let link = null;
  if (body.link != null) {
    try { const u = new URL(body.link); if (u.protocol === 'https:' && body.link.length <= 512) link = u.href; } catch {}
    if (!link) fail('link must be an https URL');
  }
  const metrics = (body.metrics || []).map(metric), tables = (body.tables || []).map(table);
  for (const list of [metrics, tables]) if (new Set(list.map(x => x.key)).size !== list.length) fail('Duplicate key');
  return { reportId: body.reportId ?? null, collectedAt: body.collectedAt, title: str(body.title, 80), link,
    status: body.status || 'ok', message: str(body.message, 240), intervalSeconds: body.intervalSeconds || 60, metrics, tables };
}
