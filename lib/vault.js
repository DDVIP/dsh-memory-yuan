/**
 * 读 vault：一个 Markdown 一条记忆。
 *
 * v0.4.0 第 2 步：frontmatter 解析与 type/status/trust 归一化改用 domain 层；
 * 新格式（memory_schema: dsh-memory-yuan）与旧 0.3.x 格式并行读取。
 * 目录依赖：domain/frontmatter.js、domain/memory.js。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { isStreamFile } from './stream.js';
import { parseFrontmatter } from '../domain/frontmatter.js';
import {
  detectFormat,
  firstHeading,
  firstParagraph,
  flatten,
  MEMORY_LIFECYCLES,
  MEMORY_SCHEMA,
  MEMORY_SCHEMA_VERSION,
  MEMORY_TRUSTS,
  normalizeLegacyRecord,
  sectionOf,
  toLegacyStatus,
  toTagArray,
  validateMemoryRecord,
} from '../domain/memory.js';

export const DEFAULT_VAULT = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'memory');

/** 不进上下文的目录（索引、附件、归档、编辑器配置）。 */
const IGNORED_DIRS = new Set(['Index', 'Attachments', 'Archive', '.obsidian', '.git', '.dsh-memory']);

/** 不是记忆的 Markdown。 */
const IGNORED_FILES = new Set(['README.md', 'Memory Home.md']);

/** 核心内容段的候选标题，按顺序认。 */
const CORE_HEADINGS = ['核心内容', '内容', '一句话', '摘要', '要点'];

export { parseFrontmatter, sectionOf, flatten };

/** 记忆状态四态（兼容 0.3.8 工具/面板的合成 status）。 */
export const MEMORY_STATUSES = ['candidate', 'verified', 'disputed', 'superseded'];

/**
 * 0.3.8 的旧 status 口径（只留给外部兼容/旧调用方）；
 * v0.4.0 读取路径不再用它决定 trust，而按设计 §2.3 的 normalizeLegacyRecord。
 */
export function normalizeStatus(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (raw === 'active') return 'verified';
  if (MEMORY_STATUSES.includes(raw)) return raw;
  return 'candidate';
}

/** 无 id 文件按相对路径派生稳定 id（sha1 前 8 位）。 */
function derivedId(fullPath, vaultPath, fallbackName) {
  try {
    const rel = path.relative(vaultPath, fullPath).replace(/\\/g, '/');
    return `mem_derived_${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 8)}`;
  } catch {
    return `mem_derived_${String(fallbackName).slice(0, 16)}`;
  }
}

/** 读一个记忆文件，形状固定（旧字段全保留，另加 v0.4.0 归一化字段）。 */
export function readMemoryFile(fullPath, vaultPath = DEFAULT_VAULT) {
  try {
    const raw = fs.readFileSync(fullPath, 'utf8');
    const { data, body, errors: parseIssues } = parseFrontmatter(raw);
    const fallbackName = path.basename(fullPath, path.extname(fullPath));
    const formatInfo = detectFormat(data);
    const format = formatInfo.kind;

    let lifecycle = 'active';
    let trust = 'unknown';
    let derivedFrom = '';
    if (format === 'legacy') {
      const normalized = normalizeLegacyRecord(data);
      lifecycle = normalized.lifecycle;
      trust = normalized.trust;
      derivedFrom = normalized.derived_from;
    } else if (format === 'new') {
      lifecycle = MEMORY_LIFECYCLES.includes(data.status) ? data.status : 'active';
      trust = MEMORY_TRUSTS.includes(data.trust) ? data.trust : 'unknown';
    }

    const dirRel = path.relative(vaultPath, path.dirname(fullPath)).replace(/\\/g, '/');
    const validation = validateMemoryRecord({
      data,
      body,
      dir: dirRel,
      parseIssues,
      legacy: format === 'legacy',
    });
    const status = toLegacyStatus(lifecycle, trust);

    return {
      // 没写 id 的文件（手写、别的工具生成的）也要能点开：按相对路径派生稳定 id。
      id: typeof data.id === 'string' && data.id ? data.id : derivedId(fullPath, vaultPath, fallbackName),
      title: flatten(data.title || firstHeading(body) || fallbackName),
      type: typeof data.type === 'string' && data.type ? data.type : 'knowledge',
      // 面板/旧工具继续用合成四态 status；v0.4.0 注入判断另看 trust + lifecycle。
      status,
      lifecycle,
      trust,
      format,
      unsupported: format === 'unsupported',
      schemaVersion: Number.isInteger(Number(data.schema_version)) ? Number(data.schema_version) : null,
      memorySchema: typeof data.memory_schema === 'string' ? data.memory_schema : '',
      derivedFrom,
      rawStatus: typeof data.status === 'string' ? data.status : '',
      tags: toTagArray(data.tags),
      importance: Number.isFinite(Number(data.importance)) ? Number(data.importance) : 0,
      pinned: data.pinned === true,
      confidence: Number.isFinite(Number(data.confidence)) ? Number(data.confidence) : 0,
      evidence: typeof data.evidence === 'string' ? data.evidence.trim() : '',
      expires: typeof data.expires === 'string' ? data.expires.trim() : '',
      reads: Number.isFinite(Number(data.reads)) ? Math.max(0, Math.floor(Number(data.reads))) : 0,
      updated: typeof data.updated_at === 'string' ? data.updated_at : typeof data.updated === 'string' ? data.updated : '',
      // 出处回溯要用「写下来的时间」划边界：这之后说的话不可能是它的来源。
      createdAt: typeof data.created_at === 'string' ? data.created_at : typeof data.createdAt === 'string' ? data.createdAt : '',
      occurred_at: typeof data.occurred_at === 'string' ? data.occurred_at : '',
      occurred_at_source: typeof data.occurred_at_source === 'string' ? data.occurred_at_source : '',
      validation,
      parseIssues,
      path: fullPath,
      dir: path.dirname(fullPath),
      vault: vaultPath,
      core: flatten(sectionOf(body, CORE_HEADINGS) || firstParagraph(body)),
      body,
      raw,
    };
  } catch (error) {
    console.warn('[memory-yuan] 读取失败：', fullPath, error?.message ?? error);
    return null;
  }
}

/** 递归列出 vault 里的记忆文件（不读内容、不解析）。 */
function listMemoryFiles(vaultPath) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      console.warn('[memory-yuan] 目录读不了：', dir, error?.message ?? error);
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      // 库根目录下的 .md 不当记忆：那是随手放的笔记、从别处粘进来的报告。
      // 记忆只住在标准目录（Inbox / Decisions / … / Archive）里。
      if (dir === vaultPath) continue;
      if (!entry.name.toLowerCase().endsWith('.md')) continue;
      if (IGNORED_FILES.has(entry.name)) continue;
      if (isStreamFile(path.relative(vaultPath, full))) continue;
      files.push(full);
    }
  };
  if (!vaultPath || !fs.existsSync(vaultPath)) return files;
  walk(vaultPath);
  return files;
}

/**
 * 文件指纹：路径 + mtime + 大小。
 * 任何一条被改、增、删都会变；只读它比读内容便宜得多。
 */
function fingerprintOf(files) {
  const parts = new Array(files.length);
  for (let i = 0; i < files.length; i += 1) {
    const full = files[i];
    try {
      const stat = fs.statSync(full);
      parts[i] = `${full}:${stat.mtimeMs}:${stat.size}`;
    } catch {
      parts[i] = `${full}:missing`;
    }
  }
  return parts.join('|');
}

/** 内容指纹（给「索引要不要重建」这类判断用）。 */
export function vaultFingerprint(vaultPath = DEFAULT_VAULT) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return '';
  return fingerprintOf(listMemoryFiles(vaultPath));
}

/** 解析结果的缓存：vault 目录 → {fingerprint, memories}。指纹没变就不重读。 */
const MEMORY_CACHE = new Map();
const MEMORY_CACHE_MAX_FILES = 5000;

/**
 * 递归读整个 vault，按 importance 倒序。
 * vault 不存在时返回空数组，不炸。
 * 文件没变时直接给上次的解析结果（每轮 L0/L1 各调一次，省掉重复扫盘与解析）。
 */
export function loadMemories(vaultPath = DEFAULT_VAULT) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return [];

  const files = listMemoryFiles(vaultPath);
  const fingerprint = fingerprintOf(files);
  const cached = MEMORY_CACHE.get(vaultPath);
  if (cached && cached.fingerprint === fingerprint) return cached.memories;

  const out = [];
  for (const full of files) {
    const memory = readMemoryFile(full, vaultPath);
    if (memory) out.push(memory);
  }
  out.sort((a, b) => {
    if (b.importance !== a.importance) return b.importance - a.importance;
    return String(b.updated).localeCompare(String(a.updated));
  });

  // 库特别大时不缓存，宁可变慢也别占内存。
  if (files.length <= MEMORY_CACHE_MAX_FILES) MEMORY_CACHE.set(vaultPath, { fingerprint, memories: out });
  return out;
}
