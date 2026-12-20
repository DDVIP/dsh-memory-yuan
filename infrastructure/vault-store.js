/**
 * infrastructure/vault-store.js — vault 的文件扫描、读取与原子替换。
 *
 * 第 3 步把原先散在 lib/vault.js 里的 fs 访问集中到这里；扫描规则与旧实现保持一致，
 * 这样现有索引指纹、缓存与测试的行为不变。上层只通过 lib/vault.js 的兼容出口使用。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseFrontmatter } from '../domain/frontmatter.js';
import {
  detectFormat,
  firstHeading,
  firstParagraph,
  flatten,
  MEMORY_LIFECYCLES,
  MEMORY_TRUSTS,
  normalizeLegacyRecord,
  sectionOf,
  toLegacyStatus,
  toTagArray,
  validateMemoryRecord,
} from '../domain/memory.js';

export const DEFAULT_VAULT = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'memory');

/** 不进上下文的目录（索引、附件、归档、编辑器配置）。与 0.3.8 的扫描口径一致。 */
const IGNORED_DIRS = new Set(['Index', 'Attachments', 'Archive', '.obsidian', '.git', '.dsh-memory']);

/** 不是记忆的 Markdown。 */
const IGNORED_FILES = new Set(['README.md', 'Memory Home.md']);

const CORE_HEADINGS = ['核心内容', '内容', '一句话', '摘要', '要点'];

/** 流水文件不是「一条一个 md」的记忆条目。 */
function isStreamFile(relativePath) {
  const rel = String(relativePath ?? '').replace(/\\/g, '/');
  if (rel.startsWith('Daily/')) return true;
  return /^Projects\/[^/]+\.md$/.test(rel);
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
export function scanMemoryFiles(vaultPath) {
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
export function fingerprintFiles(files) {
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
  return fingerprintFiles(scanMemoryFiles(vaultPath));
}

/**
 * 同目录临时文件 + 原子 rename。临时名带 pid 与随机后缀，异常时清理自己的临时文件。
 * 这里只原子替换单个文件，不负责跨文件事务；事务锁由 lib/lock.js 提供。
 */
export function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    if (typeof content === 'string') fs.writeFileSync(tmp, content, 'utf8');
    else fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // 清理失败也不盖住原错误
    }
    throw error;
  }
}

export { flatten, sectionOf };
