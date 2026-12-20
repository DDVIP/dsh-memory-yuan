/**
 * 工具侧检索：memory_search / memory_get 用。
 *
 * 与 L1 不同，这里的关键词来自模型自己填的 query（有空格、有分隔符），
 * 所以按分隔符切词就够，不需要中文滑窗。
 */

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'you', 'are', 'not', 'a', 'an', 'of', 'in', 'on', 'to', 'is', 'it',
  '的', '了', '是', '在', '和', '就', '也', '有', '我', '你', '他', '她', '它', '们',
]);

/** 切词：小写、按空白与常见分隔符切开。 */
export function tokenize(query) {
  return String(query ?? '')
    .toLowerCase()
    .split(/[\s,，、;；/|·]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));
}

const PREFIX_KEYS = new Set(['type', 'tag', 'before', 'after']);

/** 解析 YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD / MM-DD（补当前年）；非法返回空串。 */
function parseSearchDate(value, now = new Date()) {
  const text = String(value ?? '').trim();
  let year;
  let month;
  let day;
  let match = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/.exec(text);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = /^(\d{1,2})[./-](\d{1,2})$/.exec(text);
    if (!match) return '';
    year = now.getFullYear();
    month = Number(match[1]);
    day = Number(match[2]);
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * 解析检索语法：type:、tag:、before:、after:；未知前缀与非法日期按普通词保留。
 * 返回 { words, types, tags, before, after }；before/after 为 YYYY-MM-DD（严格小于/大于）。
 */
export function parseSearchQuery(query, { now = new Date() } = {}) {
  const rawWords = String(query ?? '').trim().split(/\s+/).filter(Boolean);
  const words = [];
  const types = [];
  const tags = [];
  let before = '';
  let after = '';
  for (const raw of rawWords) {
    const match = /^([a-zA-Z]+):(.*)$/.exec(raw);
    if (!match || !PREFIX_KEYS.has(match[1].toLowerCase())) {
      words.push(raw);
      continue;
    }
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (!value) {
      words.push(raw);
      continue;
    }
    if (key === 'type') {
      types.push(value.toLowerCase());
    } else if (key === 'tag') {
      tags.push(value.toLowerCase());
    } else {
      const date = parseSearchDate(value, now);
      if (!date) {
        words.push(raw);
        continue;
      }
      if (key === 'before') before = before ? (date < before ? date : before) : date;
      else after = after ? (date > after ? date : after) : date;
    }
  }
  return { words, types: [...new Set(types)], tags: [...new Set(tags)], before, after };
}

function memoryDate(memory) {
  const raw = String(memory?.updated ?? memory?.updated_at ?? memory?.updatedAt ?? '').trim();
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(raw);
  if (!match) return '';
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

/** 打分：标题 5 / tag 4 / 核心 3 / 正文 1。 */
export function scoreMemory(memory, tokens) {
  if (!tokens || tokens.length === 0) return { score: 0, hits: [] };

  const fields = {
    title: { text: String(memory?.title ?? ''), weight: 5 },
    tags: { text: (memory?.tags ?? []).join(' '), weight: 4 },
    core: { text: String(memory?.core ?? ''), weight: 3 },
    body: { text: String(memory?.body ?? ''), weight: 1 },
  };

  let score = 0;
  const hits = [];
  for (const token of tokens) {
    let best = 0;
    for (const field of Object.values(fields)) {
      if (field.text.includes(token)) best = Math.max(best, field.weight);
    }
    if (best > 0) {
      score += best;
      hits.push(token);
    }
  }
  return { score, hits };
}

/** 给工具/UI 的一行摘要。tags 里去掉与 type 重复的那一项。 */
export function summarize(memory) {
  const type = String(memory.type ?? '').toLowerCase();
  return {
    id: memory.id,
    title: memory.title,
    type: memory.type,
    status: memory.status,
    importance: memory.importance,
    pinned: memory.pinned,
    tags: (memory.tags ?? []).filter((tag) => String(tag).toLowerCase() !== type),
    updated: memory.updated,
    path: memory.path,
    excerpt: String(memory.core ?? '').slice(0, 120),
  };
}

/**
 * 检索：默认只看 active；可选 tag 全部包含、type 不区分大小写。
 * 命中越多分越高，同分按 importance。
 * 注意返回形状：**每行是 { memory, score, hits }，不是记忆对象本身**——
 * 直接调这里时用 row.memory.id，别写成 row.id（2026-11-22 自测踩过）。
 */
export function searchMemories(
  memories,
  { query = '', tags = [], type = '', includeArchived = false, limit = 8, now = new Date() } = {},
) {
  const parsed = parseSearchQuery(query, { now });
  const tokens = tokenize(parsed.words.join(' '));
  const wantedTags = [...new Set([...(tags ?? []), ...parsed.tags].map((tag) => String(tag).toLowerCase()).filter(Boolean))];
  const explicitType = String(type ?? '').toLowerCase();
  const max = Number.isFinite(limit) ? limit : 8;

  const rows = (memories ?? [])
    // verified 与 candidate 都能被搜到（candidate 是「等人确认」，不是「不许用」）；
    // disputed / superseded 默认不出现，includeArchived 时才全出。
    .filter((memory) => includeArchived || memory.status === 'verified' || memory.status === 'candidate')
    .filter((memory) => {
      const ownType = String(memory.type ?? '').toLowerCase();
      if (explicitType && ownType !== explicitType) return false;
      if (parsed.types.length > 0 && !parsed.types.includes(ownType)) return false;
      if (parsed.before || parsed.after) {
        const date = memoryDate(memory);
        if (!date) return false;
        if (parsed.before && !(date < parsed.before)) return false;
        if (parsed.after && !(date > parsed.after)) return false;
      }
      return true;
    })
    .filter((memory) => {
      if (wantedTags.length === 0) return true;
      const own = (memory.tags ?? []).map((tag) => String(tag).toLowerCase());
      return wantedTags.every((tag) => own.includes(tag));
    })
    .map((memory) => ({ memory, ...scoreMemory(memory, tokens) }))
    .filter((row) => (tokens.length === 0 ? true : row.score > 0))
    .sort((a, b) => b.score - a.score || b.memory.importance - a.memory.importance)
    .slice(0, max);

  return rows.map((row) => ({ memory: row.memory, score: row.score, hits: row.hits }));
}

/** 按 id 或路径找一条（路径用 endsWith，允许只给文件名）。 */
export function findMemory(memories, key) {
  const needle = String(key ?? '').trim();
  if (!needle) return null;
  const lower = needle.toLowerCase();

  return (
    (memories ?? []).find((memory) => String(memory.id).toLowerCase() === lower) ??
    (memories ?? []).find((memory) => String(memory.path).toLowerCase().endsWith(lower)) ??
    // 兜底：老 index 里可能是按文件名派生的 id（没有 frontmatter 的文件）。
    // 文件名不带目录，可能撞车，所以只在前两种都落空时才用。
    (memories ?? []).find((memory) =>
      String(memory.path)
        .toLowerCase()
        // Windows 路径是反斜杠：先统一成正斜杠，否则 endsWith('/行为策略') 永远不成立。
        .replace(/\\/g, '/')
        .replace(/\.md$/, '')
        .endsWith(`/${lower}`),
    ) ??
    null
  );
}
