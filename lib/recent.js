/**
 * 近期记忆块：默认关闭的可选 L0/L1 之间的第三段。
 *
 * 条件（设计 §6）：decision/preference/project-state、verified、active、
 * occurred_at??created_at 在 7 天窗口内；每个 session 只在首轮注入一次，
 * 之后的轮次只有用户显式点名某条时才再给。
 */
import { clip } from './l0.js';
import { collectCurrentUserTexts, isExplicitlyMentioned } from './l1.js';
import { localDateStamp } from './stream.js';
import { estimateTokens, isWithinRecentWindow, recentScoreOf } from '../domain/recall.js';

export const RECENT_DEFAULTS = Object.freeze({
  enabled: false,
  maxItems: 5,
  maxTokens: 600,
  windowDays: 7,
  maxCoreChars: 70,
});

const RECENT_TYPES = new Set(['decision', 'preference', 'project-state']);
const HEADING = '## 记忆 · 近期（最近 7 天内已确认的决策、偏好与项目状态）';

function numberOption(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function sessionOf(context) {
  return String(context?.agent?.session?.header?.id ?? context?.agent?.session?.id ?? '').trim();
}

/** 从插件 config 读近期块配置；默认 enabled=false，budgetTokens 默认 4000。 */
export function recentConfigOf(config = {}) {
  const raw = config?.inject?.recentBlock ?? config?.recentBlock ?? {};
  return {
    enabled: raw?.enabled === true,
    maxItems: numberOption(raw?.maxItems, RECENT_DEFAULTS.maxItems),
    maxTokens: numberOption(raw?.maxTokens, RECENT_DEFAULTS.maxTokens),
    windowDays: numberOption(raw?.windowDays, RECENT_DEFAULTS.windowDays),
    maxCoreChars: numberOption(raw?.maxCoreChars, RECENT_DEFAULTS.maxCoreChars),
    budgetTokens: numberOption(config?.inject?.budgetTokens ?? config?.budgetTokens ?? config?.uiBudget, 4000),
  };
}

/** 是否属于近期块候选（不看 L0 / 已注入名单）。 */
export function isRecentEligible(memory, { now = new Date(), windowDays = 7 } = {}) {
  if (!memory) return false;
  if (!RECENT_TYPES.has(String(memory.type ?? '').toLowerCase())) return false;
  if (memory.lifecycle !== 'active' || memory.trust !== 'verified') return false;
  if (memory.expires && String(memory.expires) < localDateStamp(now)) return false;
  return isWithinRecentWindow(memory, now, windowDays);
}

/**
 * 选出近期块候选。
 * options: { now, windowDays, maxItems, l0Ids, seenIds, onlyExplicit, mentionTexts }
 */
export function selectRecent(memories, context = {}, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const windowDays = numberOption(options.windowDays, RECENT_DEFAULTS.windowDays);
  const maxItems = Math.max(0, Math.floor(numberOption(options.maxItems, RECENT_DEFAULTS.maxItems)));
  const l0Ids = options.l0Ids instanceof Set ? options.l0Ids : new Set(options.l0Ids ?? []);
  const seenIds = options.seenIds instanceof Set ? options.seenIds : new Set(options.seenIds ?? []);
  const onlyExplicit = options.onlyExplicit === true;
  const mentionTexts = Array.isArray(options.mentionTexts) ? options.mentionTexts : collectCurrentUserTexts(context);

  return (memories ?? [])
    .filter((memory) => isRecentEligible(memory, { now, windowDays }))
    .filter((memory) => !l0Ids.has(memory.id))
    .filter((memory) => {
      const explicit = isExplicitlyMentioned(memory, mentionTexts);
      if (onlyExplicit) return explicit;
      if (seenIds.has(memory.id)) return explicit;
      return true;
    })
    .map((memory) => ({ memory, score: recentScoreOf(memory, now, windowDays) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.memory.importance ?? 0) - Number(a.memory.importance ?? 0) ||
        String(a.memory.id).localeCompare(String(b.memory.id)),
    )
    .slice(0, maxItems);
}

function layoutRecent(rows, { maxItems, maxTokens, maxCoreChars, vaultPath, session } = {}) {
  const max = Math.max(0, Math.floor(numberOption(maxItems, RECENT_DEFAULTS.maxItems)));
  const limit = Math.max(0, numberOption(maxTokens, RECENT_DEFAULTS.maxTokens));
  const coreChars = numberOption(maxCoreChars, RECENT_DEFAULTS.maxCoreChars);
  const footer = `（近期块：只在每个会话首轮注入一次，除非你点名某条；由 dsh-memory-yuan 生成${session ? ` · session ${session}` : ''}）${vaultPath ? `库：${vaultPath}` : ''}`;
  const picked = (rows ?? []).slice(0, max);
  if (!picked.length || limit <= 0) return { text: '', rows: [] };

  const lines = [];
  const kept = [];
  for (const row of picked) {
    const memory = row.memory;
    const line = `- [${memory.type}·${memory.id}] ${memory.title}：${clip(memory.core, coreChars)}`;
    const text = [HEADING, ...lines, line, footer].join('\n');
    if (estimateTokens(text) > limit) break;
    lines.push(line);
    kept.push(row);
  }
  if (!kept.length) return { text: '', rows: [] };
  return { text: [HEADING, ...lines, footer].join('\n'), rows: kept };
}

/** 渲染近期段（按顺序装整条，放不下就停）。 */
export function renderRecent(rows, options = {}) {
  return layoutRecent(rows, options).text;
}

/**
 * 生成一轮的近期块计划。
 * 返回 { enabled, session, sessionMissing, attempted, rows, text, tokens, recentSeen }。
 */
export function buildRecentPlan({
  memories = [],
  context = {},
  previous = null,
  l0Ids = [],
  l0Text = '',
  budgetTokens = 4000,
  options = {},
  now = new Date(),
} = {}) {
  const cfg = { ...RECENT_DEFAULTS, ...options };
  const session = sessionOf(context);
  if (!cfg.enabled) {
    return { enabled: false, session, sessionMissing: false, attempted: false, rows: [], text: '', tokens: 0, recentSeen: undefined };
  }
  if (!session) {
    return { enabled: true, session: '', sessionMissing: true, attempted: false, rows: [], text: '', tokens: 0, recentSeen: undefined };
  }

  const sameSession = previous && previous.session === session;
  const previousSeen =
    sameSession && Array.isArray(previous.recentSeen)
      ? [...new Set(previous.recentSeen.map((id) => String(id ?? '')).filter(Boolean))]
      : [];
  const attempted = sameSession && Array.isArray(previous.recentSeen);
  const rows = selectRecent(memories, context, {
    ...cfg,
    l0Ids,
    seenIds: new Set(previousSeen),
    onlyExplicit: attempted,
    mentionTexts: options.mentionTexts,
    now,
  });

  const l0Tokens = estimateTokens(l0Text);
  const remaining = Math.max(0, numberOption(budgetTokens, 4000) - l0Tokens);
  const maxTokens = Math.min(numberOption(cfg.maxTokens, RECENT_DEFAULTS.maxTokens), remaining);
  const layout = layoutRecent(rows, { ...cfg, maxTokens, session });
  const recentSeen = [...new Set([...previousSeen, ...layout.rows.map((row) => row.memory.id)])];
  return {
    enabled: true,
    session,
    sessionMissing: false,
    attempted,
    rows: layout.rows,
    text: layout.text,
    tokens: estimateTokens(layout.text),
    recentSeen,
  };
}
