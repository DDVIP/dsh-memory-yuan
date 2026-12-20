/**
 * 读 vault：一个 Markdown 一条记忆。
 *
 * v0.4.0 第 3 步：文件扫描、单条读取与原子替换移到 infrastructure/vault-store.js；
 * 本文件保留旧出口（loadMemories / readMemoryFile / vaultFingerprint / parseFrontmatter）
 * 与解析缓存，供第 2 步及旧调用方继续使用。新格式与旧 0.3.x 格式并行读取。
 */
import fs from 'node:fs';

import { parseFrontmatter } from '../domain/frontmatter.js';
import { MEMORY_LIFECYCLES, MEMORY_TRUSTS } from '../domain/memory.js';
import {
  DEFAULT_VAULT,
  fingerprintFiles,
  flatten,
  readMemoryFile,
  sectionOf,
  scanMemoryFiles,
  vaultFingerprint,
} from '../infrastructure/vault-store.js';

export { DEFAULT_VAULT, parseFrontmatter, sectionOf, flatten, readMemoryFile, vaultFingerprint };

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

  const files = scanMemoryFiles(vaultPath);
  const fingerprint = fingerprintFiles(files);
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
