/**
 * lib/preflight.js — 只读迁移预检（v0.4.0 第 2 步，设计 §2.3）。
 *
 * 在旧格式归一化上线时运行：不写任何文件，只统计「旧口径」与「新口径」下
 * L0 / 近期块 / L1 的差集，列出会退出注入的条目与 pinned L0 风险。
 */
import path from 'node:path';
import { loadMemories, DEFAULT_VAULT } from './vault.js';
import { isWithinRecentWindow } from '../domain/recall.js';

const L0_TYPES = new Set(['decision', 'preference']);
const RECENT_TYPES = new Set(['decision', 'preference', 'project-state']);

function lower(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function localDayStamp(now) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 计算预检报告。纯计算（除读取已传入的 memories）。
 * memories 来自 loadMemories，需带 format/rawStatus/lifecycle/trust/pinned/type/expires 等字段。
 */
export function summarizePreflight(memories = [], options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const today = localDayStamp(now);
  const vaultPath = options.vaultPath ?? '';
  const legacy = memories.filter((memory) => memory?.format === 'legacy');

  let legacyActive = 0;
  let wouldBeCandidate = 0;
  let wouldBeUnknown = 0;
  let activeWithoutEvidence = 0;
  const exitsL0 = [];
  const exitsRecent = [];
  const exitsL1 = [];
  const pinnedWouldExitL0 = [];

  for (const memory of legacy) {
    const raw = lower(memory.rawStatus);
    const active = raw === 'active';
    if (active) legacyActive += 1;
    if (active && memory.trust === 'candidate') wouldBeCandidate += 1;
    if (memory.trust === 'unknown') wouldBeUnknown += 1;
    if (active && memory.trust === 'unknown') activeWithoutEvidence += 1;

    const expired = Boolean(memory.expires) && memory.expires < today;
    const oldVerified = raw === 'verified' || raw === 'active';
    const oldCandidate = raw === 'candidate';
    const newEligible = memory.lifecycle === 'active';

    const oldL0 = memory.pinned === true && L0_TYPES.has(memory.type) && oldVerified;
    const newL0 = newEligible && memory.pinned === true && L0_TYPES.has(memory.type) && memory.trust === 'verified';

    const recentWindow = isWithinRecentWindow(memory, now, 7);
    const oldRecent = RECENT_TYPES.has(memory.type) && oldVerified && recentWindow;
    const newRecent = newEligible && RECENT_TYPES.has(memory.type) && memory.trust === 'verified' && recentWindow;

    const oldL1 = !expired && (oldVerified || oldCandidate);
    const newL1 = !expired && newEligible && (memory.trust === 'verified' || memory.trust === 'candidate');

    const base = {
      id: memory.id ?? '',
      title: memory.title ?? '',
      type: memory.type ?? '',
      pinned: memory.pinned === true,
      rawStatus: raw,
      trust: memory.trust ?? '',
      lifecycle: memory.lifecycle ?? '',
    };
    if (oldL0 && !newL0) {
      exitsL0.push(base);
      if (memory.pinned === true) pinnedWouldExitL0.push(base);
    }
    if (oldRecent && !newRecent) exitsRecent.push(base);
    if (oldL1 && !newL1) exitsL1.push(base);
  }

  return {
    generatedAt: now.toISOString(),
    vaultPath,
    readOnly: true,
    totalLegacy: legacy.length,
    legacyActive,
    wouldBeCandidate,
    wouldBeUnknown,
    activeWithoutEvidence,
    exits: { l0: exitsL0, recent: exitsRecent, l1: exitsL1 },
    pinnedWouldExitL0,
    needsAttention: pinnedWouldExitL0.length > 0 || exitsL0.length > 0,
  };
}

/** 从 vault 读一遍，返回只读预检。 */
export function buildMigrationPreflight(vaultPath = DEFAULT_VAULT, options = {}) {
  const copy = { ...summarizePreflight(loadMemories(vaultPath), { ...options, vaultPath }) };
  copy.vaultPath = path.resolve(vaultPath);
  return copy;
}

/** 给人看的纯文本版（工具渲染 / 面板通用）。 */
export function renderPreflightText(preflight) {
  if (!preflight) return '';
  const lines = [
    '迁移预检（只读，不写文件）',
    `旧格式记忆：${preflight.totalLegacy ?? 0} 条；旧 status active：${preflight.legacyActive ?? 0} 条`,
    `按新规则会变 candidate：${preflight.wouldBeCandidate ?? 0} 条；变 unknown：${preflight.wouldBeUnknown ?? 0} 条（active 无 evidence：${preflight.activeWithoutEvidence ?? 0} 条）`,
    `会退出：L0 ${(preflight.exits?.l0 ?? []).length} 条 / 近期块 ${(preflight.exits?.recent ?? []).length} 条 / L1 ${(preflight.exits?.l1 ?? []).length} 条`,
  ];
  const pinned = preflight.pinnedWouldExitL0 ?? [];
  if (pinned.length) {
    lines.push(`pinned 且会退出 L0：${pinned.map((item) => `${item.title}（${item.id}）`).join('、')}`);
  } else {
    lines.push('pinned 且会退出 L0：无');
  }
  const quoteList = (items) => (items.length ? items.map((item) => item.id).join('、') : '无');
  lines.push(`退出 L0 清单：${quoteList(preflight.exits?.l0 ?? [])}`);
  lines.push(`退出近期块清单：${quoteList(preflight.exits?.recent ?? [])}`);
  lines.push(`退出 L1 清单：${quoteList(preflight.exits?.l1 ?? [])}`);
  return lines.join('\n');
}
