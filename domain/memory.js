/**
 * domain/memory.js — 记忆实体校验、状态转换与派生字段。
 *
 * 纯函数、零 IO。口径按 v0.4.0 设计 §2（三个维度、旧格式归一化、目录规则）。
 */
import { ERROR_CODES } from './errors.js';

export const MEMORY_SCHEMA = 'dsh-memory-yuan';
export const MEMORY_SCHEMA_VERSION = 1;
export const SUPPORTED_SCHEMA_VERSIONS = Object.freeze([1]);
export const MEMORY_TYPES = Object.freeze(['profile', 'decision', 'preference', 'knowledge', 'experience', 'project-state']);
export const MEMORY_LIFECYCLES = Object.freeze(['active', 'archived', 'superseded']);
export const MEMORY_TRUSTS = Object.freeze(['candidate', 'verified', 'disputed', 'unknown']);
export const LEGACY_STATUSES = Object.freeze(['active', 'verified', 'candidate', 'disputed', 'superseded', 'archived']);

/** type 对应的标准目录（与 0.3.8 的写法一致：项目状态在 Projects/State）。 */
export const TYPE_DIRS = Object.freeze({
  decision: 'Decisions',
  preference: 'Preferences',
  experience: 'Experiences',
  knowledge: 'Knowledge',
  'project-state': 'Projects/State',
  profile: 'Profile',
});

const DIR_TYPES = Object.freeze({
  Decisions: 'decision',
  Preferences: 'preference',
  Knowledge: 'knowledge',
  Experiences: 'experience',
  Projects: 'project-state',
  Profile: 'profile',
});

const CORE_HEADINGS = ['核心内容', '内容', '一句话', '摘要', '要点'];

function oneLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function flatten(text) {
  return String(text ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sectionOf(body, headings = CORE_HEADINGS) {
  const lines = String(body ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const heading = lines[i].match(/^#{1,4}\s+(.+?)\s*$/);
    if (!heading || !headings.includes(heading[1])) continue;
    const collected = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      if (/^#{1,4}\s+/.test(lines[j])) break;
      collected.push(lines[j]);
    }
    const section = collected.join('\n').trim();
    if (section) return section;
  }
  return '';
}

function firstParagraph(body) {
  const text = String(body ?? '').trim();
  if (!text) return '';
  for (const chunk of text.split(/\n\s*\n/)) {
    const cleaned = chunk
      .split(/\r?\n/)
      .filter((line) => !/^#{1,4}\s+/.test(line))
      .join('\n')
      .trim();
    if (cleaned) return cleaned;
  }
  return '';
}

function firstHeading(body) {
  const match = String(body ?? '').match(/^#\s+(.+?)\s*$/m);
  return match ? match[1] : '';
}

function deriveTitle({ data = {}, body = '', fallbackName = '' } = {}) {
  return flatten(data.title || firstHeading(body) || fallbackName);
}

function deriveCore(body) {
  return flatten(sectionOf(body, CORE_HEADINGS) || firstParagraph(body));
}

function toTagArray(value) {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  if (typeof value === 'string' && value.trim()) {
    return value.split(',').map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function normalizeTags(value, type = '') {
  const typeKey = String(type ?? '').toLowerCase();
  const seen = new Set();
  const out = [];
  for (const raw of toTagArray(value)) {
    const tag = raw.trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (typeKey && key === typeKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

function clampImportance(value, fallback = 50) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function clampConfidence(value, fallback = 0.8) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

/** v0.3.x 的两种 id 形态（含小写 t 的生成形态）。 */
function isMemoryId(value) {
  if (typeof value !== 'string') return false;
  const id = value.trim();
  if (!id || id.length > 120) return false;
  return /^mem_[0-9a-f]{8}$/i.test(id) || /^mem_\d{8}[tT]\d{6}_[0-9a-f]{8}$/i.test(id);
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isValidDateOnly(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
}

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[7] !== 'Z') {
    const [offHour, offMinute] = match[7].slice(1).split(':').map(Number);
    if (offHour > 23 || offMinute > 59) return false;
  }
  return Number.isFinite(Date.parse(value));
}

function isValidOccurredAt(value) {
  return isValidDateOnly(value) || isValidIsoTimestamp(value);
}

/** 旧格式（0.3.x）的可解析时间：允许 `YYYY-MM-DD HH:MM:SS` / ISO。 */
function isParseableLegacyTime(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  return Number.isFinite(Date.parse(value.trim().replace(' ', 'T')));
}

/** 旧 status 归一化（2026-12-18 第二十二轮口径）。 */
function normalizeLegacyRecord(data = {}) {
  const raw = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';
  const pinned = data.pinned === true;
  const evidence = typeof data.evidence === 'string' ? data.evidence.trim() : '';
  if (raw === 'verified') return { lifecycle: 'active', trust: 'verified', derived_from: 'legacy' };
  if (raw === 'candidate') return { lifecycle: 'active', trust: 'candidate', derived_from: 'legacy' };
  if (raw === 'disputed') return { lifecycle: 'active', trust: 'disputed', derived_from: 'legacy' };
  if (raw === 'active') {
    if (evidence && pinned) return { lifecycle: 'active', trust: 'verified', derived_from: 'legacy' };
    if (evidence) return { lifecycle: 'active', trust: 'candidate', derived_from: 'legacy' };
    return { lifecycle: 'active', trust: 'unknown', derived_from: 'legacy' };
  }
  if (raw === 'archived') return { lifecycle: 'archived', trust: 'unknown', derived_from: 'legacy' };
  if (raw === 'superseded') return { lifecycle: 'superseded', trust: 'unknown', derived_from: 'legacy' };
  return { lifecycle: 'active', trust: 'unknown', derived_from: 'legacy' };
}

/** 旧客户端看到的合成 status。 */
function toLegacyStatus(lifecycle, trust) {
  if (lifecycle === 'superseded') return 'superseded';
  if (lifecycle === 'archived') return 'superseded';
  if (trust === 'verified') return 'verified';
  if (trust === 'disputed') return 'disputed';
  if (trust === 'candidate') return 'candidate';
  return 'candidate';
}

function validateTrustForWrite(trust, { mode = 'create', previousTrust = null } = {}) {
  if (!MEMORY_TRUSTS.includes(trust)) return { ok: false, code: ERROR_CODES.INVALID_TRUST };
  if (mode === 'create' && trust === 'unknown') return { ok: false, code: ERROR_CODES.INVALID_TRUST };
  if (mode === 'update' && trust === 'unknown' && previousTrust !== 'unknown') {
    return { ok: false, code: ERROR_CODES.INVALID_TRUST };
  }
  return { ok: true };
}

function detectFormat(data = {}) {
  const schema = data?.memory_schema;
  if (schema === MEMORY_SCHEMA) {
    const version = Number(data.schema_version);
    if (!Number.isInteger(version)) return { kind: 'unsupported', reason: 'schema-version' };
    if (SUPPORTED_SCHEMA_VERSIONS.includes(version)) return { kind: 'new', schemaVersion: version };
    return { kind: 'unsupported', schemaVersion: version, tooNew: version > MEMORY_SCHEMA_VERSION };
  }
  if (schema !== undefined && schema !== null && schema !== '') return { kind: 'unknown', reason: 'schema-name' };
  if (typeof data.id === 'string' && typeof data.type === 'string' && typeof data.status === 'string') {
    return { kind: 'legacy' };
  }
  return { kind: 'unknown' };
}

function normalizeDir(dir) {
  return String(dir ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
}

/** 目录与 type / lifecycle / trust 的统一规则（设计 2.4.1）。 */
function validateDirectory({ dir, type, lifecycle, trust } = {}) {
  const issues = [];
  const rel = normalizeDir(dir);
  if (!rel) return { ok: true, issues };
  const top = rel.split('/')[0];
  if (top === 'Inbox') {
    if (trust !== 'candidate' && trust !== 'unknown') {
      issues.push({ code: ERROR_CODES.INBOX_TRUST, field: 'trust', detail: 'Inbox only allows candidate/unknown' });
    }
    return { ok: issues.length === 0, issues };
  }
  if (top === 'Archive') {
    if (lifecycle !== 'archived' && lifecycle !== 'superseded') {
      issues.push({ code: ERROR_CODES.ARCHIVE_LIFECYCLE, field: 'lifecycle', detail: 'Archive requires archived/superseded' });
    }
    return { ok: issues.length === 0, issues };
  }
  const expected = DIR_TYPES[top];
  if (!expected) {
    issues.push({ code: ERROR_CODES.DIR_MISMATCH, field: 'dir', detail: `unknown directory: ${top}` });
  } else if (expected !== type) {
    issues.push({ code: ERROR_CODES.DIR_MISMATCH, field: 'type', detail: `${top} requires ${expected}` });
  }
  return { ok: issues.length === 0, issues };
}

/**
 * 校验一条记忆的 frontmatter + 正文。
 * 返回 `{ ok, issues, format, lifecycle, trust }`；`issues` 是 `{ code, field?, detail? }` 数组。
 */
function validateMemoryRecord({
  data = {},
  body = '',
  dir = '',
  parseIssues = [],
  legacy = false,
  mode = 'read',
  previousTrust = null,
} = {}) {
  const issues = [];
  for (const item of parseIssues ?? []) issues.push({ ...item });
  const detected = legacy ? { kind: 'legacy' } : detectFormat(data);
  if (detected.kind === 'unsupported') {
    issues.push({
      code: detected.tooNew ? ERROR_CODES.SCHEMA_TOO_NEW : ERROR_CODES.UNSUPPORTED_SCHEMA,
      field: 'schema_version',
      detail: detected.reason ?? 'unsupported schema',
    });
  } else if (detected.kind === 'unknown') {
    issues.push({ code: ERROR_CODES.SUSPICIOUS_MEMORY_FILE, field: 'memory_schema' });
  }
  const isLegacy = detected.kind === 'legacy';

  if (typeof data.id !== 'string' || !data.id.trim()) {
    issues.push({ code: ERROR_CODES.MISSING_FIELD, field: 'id' });
  } else if (!isMemoryId(data.id)) {
    issues.push({ code: ERROR_CODES.INVALID_ID, field: 'id' });
  }
  if (data.type === undefined || data.type === null || data.type === '') {
    issues.push({ code: ERROR_CODES.MISSING_FIELD, field: 'type' });
  } else if (!MEMORY_TYPES.includes(data.type)) {
    issues.push({ code: ERROR_CODES.INVALID_TYPE, field: 'type' });
  }
  if (typeof data.title !== 'string' || !data.title.trim()) {
    issues.push({ code: ERROR_CODES.INVALID_FIELD, field: 'title' });
  }
  for (const key of ['created_at', 'updated_at']) {
    if (data[key] === undefined || data[key] === null || data[key] === '') {
      issues.push({ code: ERROR_CODES.MISSING_FIELD, field: key });
    } else {
      const okTime = isLegacy ? isParseableLegacyTime(data[key]) : isValidIsoTimestamp(data[key]);
      if (!okTime) issues.push({ code: ERROR_CODES.BAD_TIME, field: key });
    }
  }
  if (!oneLine(body)) issues.push({ code: ERROR_CODES.EMPTY_BODY, field: 'body' });

  let lifecycle = null;
  let trust = null;
  if (isLegacy) {
    const rawStatus = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';
    if (!LEGACY_STATUSES.includes(rawStatus)) {
      issues.push({ code: ERROR_CODES.INVALID_STATUS, field: 'status' });
    } else {
      const normalized = normalizeLegacyRecord(data);
      lifecycle = normalized.lifecycle;
      trust = normalized.trust;
    }
  } else {
    if (data.status === undefined || data.status === null || data.status === '') {
      issues.push({ code: ERROR_CODES.MISSING_FIELD, field: 'status' });
    } else if (!MEMORY_LIFECYCLES.includes(data.status)) {
      issues.push({ code: ERROR_CODES.INVALID_STATUS, field: 'status' });
    } else {
      lifecycle = data.status;
    }
    if (data.trust === undefined || data.trust === null || data.trust === '') {
      issues.push({ code: ERROR_CODES.MISSING_FIELD, field: 'trust' });
    } else if (!MEMORY_TRUSTS.includes(data.trust)) {
      issues.push({ code: ERROR_CODES.INVALID_TRUST, field: 'trust' });
    } else {
      trust = data.trust;
      const trustCheck = validateTrustForWrite(data.trust, { mode, previousTrust });
      if (!trustCheck.ok) issues.push({ code: ERROR_CODES.INVALID_TRUST, field: 'trust', detail: `trust ${data.trust} not allowed in ${mode}` });
    }
  }

  if (data.expires !== undefined && data.expires !== '' && !isValidDateOnly(data.expires)) {
    issues.push({ code: ERROR_CODES.BAD_TIME, field: 'expires' });
  }
  if (data.occurred_at !== undefined && data.occurred_at !== '' && !isValidOccurredAt(data.occurred_at)) {
    issues.push({ code: ERROR_CODES.BAD_TIME, field: 'occurred_at' });
  }
  if (data.occurred_at_source !== undefined && !['user', 'system', 'inferred', 'unknown'].includes(data.occurred_at_source)) {
    issues.push({ code: ERROR_CODES.INVALID_FIELD, field: 'occurred_at_source' });
  }
  if (data.tags !== undefined && !Array.isArray(data.tags) && typeof data.tags !== 'string') {
    issues.push({ code: ERROR_CODES.INVALID_FIELD, field: 'tags' });
  }

  if (dir && lifecycle && trust && MEMORY_TYPES.includes(data.type)) {
    const dirResult = validateDirectory({ dir, type: data.type, lifecycle, trust });
    issues.push(...dirResult.issues);
  }

  return { ok: issues.length === 0, issues, format: detected.kind, lifecycle, trust };
}

export {
  oneLine,
  flatten,
  sectionOf,
  firstParagraph,
  firstHeading,
  deriveTitle,
  deriveCore,
  toTagArray,
  normalizeTags,
  clampImportance,
  clampConfidence,
  isMemoryId,
  isValidDateOnly,
  isValidIsoTimestamp,
  isValidOccurredAt,
  isParseableLegacyTime,
  normalizeLegacyRecord,
  toLegacyStatus,
  validateTrustForWrite,
  detectFormat,
  normalizeDir,
  validateDirectory,
  validateMemoryRecord,
};
