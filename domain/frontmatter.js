/**
 * domain/frontmatter.js — YAML 子集 ↔ 对象。
 *
 * 纯函数、零 IO。规则以 v0.4.0 设计 §9 为边界：
 *   - 只支持 `key: value` 与 `key:\n  - item`（flow 序列 `[a, "b, c"]`）；
 *   - 重复键后值覆盖前者，并记录 `duplicate-key`（不静默）；
 *   - 多行块（`|` / `>`）不支持，记录 `unsupported-multiline-block`；
 *   - 写端按需加引号，读端按 JSON 双引号 / YAML 单引号还原。
 */
import { ERROR_CODES } from './errors.js';

/** 把一个 frontmatter 标量转成 JS 值。 */
export function coerceScalar(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  if (/^null$/i.test(text)) return null;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^-?\d*\.\d+$/.test(text)) return Number(text);
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'").replace(/\\'/g, "'");
  }
  return text;
}

/** 解析 `[a, "b, c"]` 这种 flow 序列：逗号只在引号外切。 */
function parseFlowList(inner) {
  const parts = [];
  let buffer = '';
  let quote = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      buffer += ch;
      if (quote === '"' && ch === '\\' && i + 1 < inner.length) {
        buffer += inner[i + 1];
        i += 1;
      } else if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
        buffer += inner[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
      continue;
    }
    if (ch === ',') {
      parts.push(buffer);
      buffer = '';
      continue;
    }
    buffer += ch;
  }
  parts.push(buffer);
  return parts
    .map((part) => coerceScalar(part))
    .filter((item) => item !== '' || typeof item === 'number');
}

/** 把一个 frontmatter 值转成 JS 值。 */
function coerce(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text.startsWith('[') && text.endsWith(']')) return parseFlowList(text.slice(1, -1));
  return coerceScalar(text);
}

function lineAt(source, start, newline) {
  const raw = newline === -1 ? source.slice(start) : source.slice(start, newline);
  return raw.replace(/\r$/, '');
}

/**
 * 拆 frontmatter 与正文。不是以独立 `---` 开头、或没有独立结束行的文件，整体当正文。
 * 返回 `{ data, body, errors }`；body 保留原有换行，不改写文件。
 */
export function parseFrontmatter(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const firstNl = source.indexOf('\n');
  if (firstNl === -1) return { data: {}, body: source, errors: [] };

  const firstLine = lineAt(source, 0, firstNl);
  if (firstLine.trim() !== '---') return { data: {}, body: source, errors: [] };

  let pos = firstNl + 1;
  let headEnd = -1;
  let bodyStart = -1;
  while (pos <= source.length) {
    const nl = source.indexOf('\n', pos);
    const line = lineAt(source, pos, nl);
    if (line.trim() === '---') {
      headEnd = pos;
      bodyStart = nl === -1 ? source.length : nl + 1;
      break;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (headEnd === -1) return { data: {}, body: source, errors: [] };

  const head = source.slice(firstNl + 1, headEnd);
  const body = source.slice(bodyStart);
  const data = {};
  const errors = [];
  const seen = new Set();
  let pendingKey = null;

  for (const [index, line] of head.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && pendingKey) {
      if (!Array.isArray(data[pendingKey])) data[pendingKey] = [];
      data[pendingKey].push(coerce(listMatch[1]));
      continue;
    }

    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const value = kv[2].trim();
    const lineNo = index + 2;
    if (seen.has(key)) errors.push({ code: ERROR_CODES.DUPLICATE_KEY, key, line: lineNo });
    seen.add(key);

    if (value === '' || value === '[]') {
      data[key] = [];
      pendingKey = key;
      continue;
    }
    if (/^[|>]\d?[+-]?$/.test(value)) {
      errors.push({ code: ERROR_CODES.UNSUPPORTED_MULTILINE, key, line: lineNo });
      pendingKey = null;
      continue;
    }
    data[key] = coerce(value);
    pendingKey = null;
  }

  return { data, body, errors };
}

function yamlScalar(value) {
  const text = String(value ?? '');
  if (text === '') return '""';
  if (/^(true|false|null)$/i.test(text) || /^-?\d+(\.\d+)?$/.test(text)) return JSON.stringify(text);
  if (/[:#\n"'\\]/.test(text) || /^\s|\s$/.test(text)) return JSON.stringify(text);
  if (/^[\[{]/.test(text)) return JSON.stringify(text);
  return text;
}

function yamlItem(value) {
  const text = String(value);
  if (/^(true|false|null)$/i.test(text) || /^-?\d+(\.\d+)?$/.test(text)) return JSON.stringify(text);
  return /^[^\s,:#"'\\\[\]{}]+$/.test(text) ? text : JSON.stringify(text);
}

function yamlList(values) {
  const items = (values ?? []).map((value) => String(value)).filter(Boolean);
  return `[${items.map((item) => yamlItem(item)).join(', ')}]`;
}

/** 拼出一段 frontmatter（含首尾 `---` 与结尾换行）。 */
export function serializeFrontmatter(data = {}) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      lines.push(`${key}: ${yamlList(value)}`);
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      lines.push(`${key}: ${value}`);
    } else if (value === null) {
      lines.push(`${key}: null`);
    } else if (typeof value === 'string') {
      lines.push(`${key}: ${yamlScalar(value)}`);
    } else {
      lines.push(`${key}: ${yamlScalar(JSON.stringify(value))}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

export { yamlScalar, yamlItem, yamlList };
