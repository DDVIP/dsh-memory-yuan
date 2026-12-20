/**
 * 流水全文搜索：在 Daily/*.md 与 Projects/*.md 里按词找，只回命中行。
 *
 * 边界：
 *   - 只读，不改任何文件；
 *   - 所有词都要出现在同一行里（AND，和 memory_search 一致），大小写不敏感；
 *   - 不扫 .summary.md（那是收盘摘要，不是流水）；
 *   - 按文件修改时间从新到旧扫，命中够数就停。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseSearchQuery } from './search.js';

const MAX_FILES = 500;

function listMarkdown(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.md') && !name.endsWith('.summary.md'))
    .map((name) => {
      const full = path.join(dir, name);
      try {
        return { name, full, mtime: fs.statSync(full).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, MAX_FILES);
}

function parseDailyLine(line) {
  const match = /^\s*-\s+(\d{2}:\d{2})\s+(?:\[([^\]]{1,24})\]\s*)?(.*)$/.exec(line);
  if (!match) return null;
  return { time: match[1], by: (match[2] || '家里').trim(), text: match[3].trim() };
}

/**
 * @param {string} vaultPath
 * @param {{ query?: string, limit?: number, from?: string, to?: string }} options
 * @returns {{ ok: boolean, query?: string, words?: string[], scanned?: number, hits?: object[], message?: string }}
 */
/**
 * 读整个流水文件（只允许 Daily/ 与 Projects/ 下的 .md），给面板点开看全文用。
 */
export function readStreamFile(vaultPath, file) {
  const rel = String(file ?? '').trim().replace(/\\/g, '/');
  if (!/^(Daily|Projects)\/[^/\r\n]+\.md$/.test(rel)) return { ok: false, message: '只能读 Daily/ 或 Projects/ 下的 md' };
  const root = path.resolve(vaultPath);
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(root + path.sep)) return { ok: false, message: '这个路径不在库里' };
  if (!fs.existsSync(abs)) return { ok: false, message: `没有这个文件：${rel}` };
  const text = fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
  return { ok: true, file: rel, text, lines: text.split('\n') };
}

export function searchStreams(vaultPath, { query = '', limit = 20, from = '', to = '' } = {}) {
  const rawQuery = String(query ?? '').trim();
  const parsed = parseSearchQuery(rawQuery);
  const words = parsed.words.map((word) => word.toLowerCase());
  const hasFilter =
    parsed.types.length > 0 ||
    parsed.tags.length > 0 ||
    Boolean(parsed.before) ||
    Boolean(parsed.after) ||
    Boolean(from) ||
    Boolean(to);
  if (!rawQuery) return { ok: false, message: '要给一个搜索词（空格分隔多个）' };
  if (!words.length && !hasFilter) return { ok: false, message: '要给一个搜索词（空格分隔多个）' };
  const cap = Math.max(1, Math.min(200, Number(limit) || 20));
  const hits = [];
  let scanned = 0;

  const scanFile = (entry, kind) => {
    if (hits.length >= cap) return;
    if (parsed.types.length > 0 && !parsed.types.includes(kind)) return;
    let text = '';
    try {
      text = fs.readFileSync(entry.full, 'utf8');
    } catch {
      return;
    }
    scanned += 1;
    const date = kind === 'daily' ? entry.name.slice(0, 10) : '';
    const project = kind === 'project' ? entry.name.replace(/\.md$/, '') : '';
    if (date && from && date < from) return;
    if (date && to && date > to) return;
    if (date && parsed.after && !(date > parsed.after)) return;
    if (date && parsed.before && !(date < parsed.before)) return;
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (hits.length >= cap) break;
      const line = lines[index];
      const lower = line.toLowerCase();
      if (!words.every((word) => lower.includes(word))) continue;
      if (parsed.tags.length > 0) {
        const bracketTags = [...lower.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1].trim());
        const parsedLine = parseDailyLine(line);
        const by = (parsedLine?.by ?? '').toLowerCase();
        const projectLower = project.toLowerCase();
        const matched = parsed.tags.every((tag) => bracketTags.includes(tag) || by === tag || projectLower === tag);
        if (!matched) continue;
      }
      const lineParts = parseDailyLine(line);
      hits.push({
        kind,
        file: path.relative(vaultPath, entry.full).split(path.sep).join('/'),
        date,
        project,
        line: index + 1,
        time: lineParts?.time ?? '',
        by: lineParts?.by ?? '',
        text: lineParts?.text ?? line.trim(),
      });
    }
  };

  // 项目日志先扫：没有日期过滤，主人多半是想在项目流里找
  for (const entry of listMarkdown(path.join(vaultPath, 'Projects'))) scanFile(entry, 'project');
  for (const entry of listMarkdown(path.join(vaultPath, 'Daily'))) scanFile(entry, 'daily');

  return { ok: true, query: rawQuery, words, scanned, hits };
}
