/**
 * domain/recall.js — 纯计算的检索辅助：token 估算、recency、retention。
 *
 * 零 IO；词表/打分将在后续步骤从 lib/l1.js 迁入。
 */
import { isValidDateOnly, isValidIsoTimestamp } from './memory.js';

/** 半衰期（天），与 0.3.8 的 L1 排序一致。 */
export const HALF_LIFE_DAYS = Object.freeze({
  decision: 3650,
  preference: 1825,
  profile: 1825,
  knowledge: 365,
  'project-state': 90,
  experience: 60,
});

/** 保留率：衰减 + 强化（只影响排序）。 */
export function retentionOf(memory, now = new Date(), boosts = 0) {
  const halfLife = HALF_LIFE_DAYS[memory?.type] ?? 180;
  const updated = Date.parse(String(memory?.updated ?? '').replace(' ', 'T'));
  const count = Number.isFinite(Number(boosts)) ? Math.max(0, Number(boosts)) : 0;
  if (!Number.isFinite(updated)) return Math.min(1.25, 1 + 0.3 * (1 - Math.exp(-count / 4)));
  const ageDays = Math.max(0, (now.getTime() - updated) / 86400000);
  const freshness = Math.exp((-Math.LN2 * ageDays) / halfLife);
  const decay = 0.5 + 0.5 * freshness;
  const boost = 0.3 * (1 - Math.exp(-count / 4));
  return Math.min(1.25, decay + boost);
}

function isCjkCodePoint(codePoint) {
  return (
    (codePoint >= 0x2e80 && codePoint <= 0x303f) ||
    (codePoint >= 0x3040 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef)
  );
}

/**
 * 估算 token（不是精确值）：
 *   cjkChars * 0.6 + otherChars * 0.25，向上取整。
 * CJK 含汉字、假名、全角标点等。
 */
export function estimateTokens(text) {
  let cjk = 0;
  let other = 0;
  for (const ch of Array.from(String(text ?? ''))) {
    const cp = ch.codePointAt(0);
    if (isCjkCodePoint(cp)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk * 0.6 + other * 0.25);
}

function instantMs(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (isValidDateOnly(text)) return Date.parse(`${text}T00:00:00Z`);
  if (!isValidIsoTimestamp(text)) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 近期时间衰减：7 天窗口内线性衰减；未来时间按此刻处理。 */
export function recencyWeight(value, now = new Date(), windowDays = 7) {
  const stamp = instantMs(value);
  const nowMs = instantMs(now);
  if (stamp === null || nowMs === null || !(windowDays > 0)) return 0;
  const effective = Math.min(stamp, nowMs);
  const raw = 1 - (nowMs - effective) / (windowDays * 86400000);
  return Math.max(0, Math.min(1, raw));
}

function recentTimestampOf(memory = {}) {
  return memory.occurred_at ?? memory.created_at ?? '';
}

/** 近期块排序分：recency × 0.6 + importance/100 × 0.4。 */
export function recentScoreOf(memory = {}, now = new Date(), windowDays = 7) {
  const recency = recencyWeight(recentTimestampOf(memory), now, windowDays);
  const importance = Number(memory.importance);
  const imp = Number.isFinite(importance) ? Math.max(0, Math.min(100, importance)) : 0;
  return recency * 0.6 + (imp / 100) * 0.4;
}

/** 是否在近期窗口内（未来时间按此刻处理，因此允许）。 */
export function isWithinRecentWindow(memory = {}, now = new Date(), windowDays = 7) {
  const stamp = instantMs(recentTimestampOf(memory));
  const nowMs = instantMs(now);
  if (stamp === null || nowMs === null) return false;
  return nowMs - Math.min(stamp, nowMs) <= windowDays * 86400000;
}
