/**
 * selftest63 — domain/ 纯函数单测（v0.4.0 第 1 步）。
 * 零 IO；只用 node:test + assert。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { coerceScalar, parseFrontmatter, serializeFrontmatter } from '../domain/frontmatter.js';
import {
  clampConfidence,
  clampImportance,
  deriveCore,
  deriveTitle,
  detectFormat,
  isMemoryId,
  isValidDateOnly,
  isValidIsoTimestamp,
  normalizeLegacyRecord,
  normalizeTags,
  toLegacyStatus,
  validateDirectory,
  validateMemoryRecord,
  validateTrustForWrite,
} from '../domain/memory.js';
import {
  HALF_LIFE_DAYS,
  estimateTokens,
  isWithinRecentWindow,
  recencyWeight,
  recentScoreOf,
  retentionOf,
} from '../domain/recall.js';

const OLD_ID = 'mem_20261121t150256_31ee75a0';
const OLD_TIME = '2026-11-21 15:02:56';
const ISO_NOW = '2026-12-18T00:00:00Z';

function legacyData(extra = {}) {
  return {
    id: OLD_ID,
    type: 'preference',
    status: 'active',
    title: '示例记忆',
    tags: ['示例'],
    importance: 80,
    pinned: true,
    evidence: '某处',
    created_at: OLD_TIME,
    updated_at: OLD_TIME,
    ...extra,
  };
}

function newData(extra = {}) {
  return {
    memory_schema: 'dsh-memory-yuan',
    schema_version: 1,
    id: OLD_ID,
    type: 'decision',
    status: 'active',
    trust: 'verified',
    title: '示例决策',
    tags: ['示例'],
    importance: 80,
    pinned: true,
    created_at: '2026-11-21T07:02:56.000Z',
    updated_at: '2026-11-21T07:02:56.000Z',
    ...extra,
  };
}

test('frontmatter: 基本解析、正文原样保留、BOM 去掉', () => {
  const text = '\uFEFF---\nid: mem_12345678\ntags: [a, "b, c"]\nflag: true\n---\n\n# Title\n正文\n';
  const { data, body, errors } = parseFrontmatter(text);
  assert.equal(data.id, 'mem_12345678');
  assert.deepEqual(data.tags, ['a', 'b, c']);
  assert.equal(data.flag, true);
  assert.equal(body, '\n# Title\n正文\n');
  assert.deepEqual(errors, []);
});

test('frontmatter: 单引号与块列表', () => {
  const { data } = parseFrontmatter("---\ntitle: 'it''s ok'\ntags:\n  - one\n  - two\n---\nbody");
  assert.equal(data.title, "it's ok");
  assert.deepEqual(data.tags, ['one', 'two']);
});

test('frontmatter: 重复键后值覆盖并记 duplicate-key', () => {
  const { data, errors } = parseFrontmatter('---\ntitle: 一\ntitle: 二\n---\nbody');
  assert.equal(data.title, '二');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'duplicate-key');
  assert.equal(errors[0].key, 'title');
  assert.equal(errors[0].line, 3);
});

test('frontmatter: 多行块报 unsupported-multiline-block', () => {
  const { data, errors } = parseFrontmatter('---\ntitle: |\n  hello\n---\nbody');
  assert.equal(data.title, undefined);
  assert.ok(errors.some((e) => e.code === 'unsupported-multiline-block'));
});

test('frontmatter: 没有结束 --- 时整体当正文', () => {
  const text = '---\nid: x\nstill body';
  const { data, body, errors } = parseFrontmatter(text);
  assert.deepEqual(data, {});
  assert.equal(body, text);
  assert.deepEqual(errors, []);
});

test('frontmatter: 序列化往返（引号、逗号、布尔、数字、中文）', () => {
  const source = {
    title: 'a: b',
    tags: ['a', 'b, c', 'true', '中文'],
    flag: false,
    count: 2,
    quiet: 'false',
  };
  const text = serializeFrontmatter(source);
  const { data } = parseFrontmatter(`${text}正文`);
  assert.equal(data.title, 'a: b');
  assert.deepEqual(data.tags, ['a', 'b, c', 'true', '中文']);
  assert.equal(data.flag, false);
  assert.equal(data.count, 2);
  assert.equal(data.quiet, 'false');
});

test('coerceScalar: 双引号 JSON、单引号、裸值', () => {
  assert.equal(coerceScalar('"a\\"b"'), 'a"b');
  assert.equal(coerceScalar("'a''b'"), "a'b");
  assert.equal(coerceScalar('2026-12-18'), '2026-12-18');
});

test('旧状态归一化：active 的三档', () => {
  const verified = normalizeLegacyRecord({ status: 'active', pinned: true, evidence: '有' });
  assert.equal(verified.lifecycle, 'active');
  assert.equal(verified.trust, 'verified');
  assert.equal(verified.derived_from, 'legacy');

  const candidate = normalizeLegacyRecord({ status: 'active', pinned: false, evidence: '有' });
  assert.equal(candidate.trust, 'candidate');

  const unknown = normalizeLegacyRecord({ status: 'active', pinned: true, evidence: '  ' });
  assert.equal(unknown.trust, 'unknown');
  assert.equal(normalizeLegacyRecord({ status: 'active' }).trust, 'unknown');
});

test('旧状态归一化：verified/candidate/disputed/archived/superseded', () => {
  assert.deepEqual(
    normalizeLegacyRecord({ status: 'verified' }),
    { lifecycle: 'active', trust: 'verified', derived_from: 'legacy' },
  );
  assert.equal(normalizeLegacyRecord({ status: 'candidate' }).trust, 'candidate');
  assert.equal(normalizeLegacyRecord({ status: 'disputed' }).trust, 'disputed');
  assert.deepEqual(
    normalizeLegacyRecord({ status: 'archived' }),
    { lifecycle: 'archived', trust: 'unknown', derived_from: 'legacy' },
  );
  assert.deepEqual(
    normalizeLegacyRecord({ status: 'superseded' }),
    { lifecycle: 'superseded', trust: 'unknown', derived_from: 'legacy' },
  );
});

test('合成旧 API status', () => {
  assert.equal(toLegacyStatus('active', 'verified'), 'verified');
  assert.equal(toLegacyStatus('active', 'candidate'), 'candidate');
  assert.equal(toLegacyStatus('active', 'unknown'), 'candidate');
  assert.equal(toLegacyStatus('active', 'disputed'), 'disputed');
  assert.equal(toLegacyStatus('superseded', 'verified'), 'superseded');
  assert.equal(toLegacyStatus('archived', 'verified'), 'superseded');
});

test('目录规则：type 匹配 / Inbox / Archive', () => {
  assert.equal(validateDirectory({ dir: 'Decisions', type: 'decision', lifecycle: 'active', trust: 'verified' }).ok, true);
  assert.equal(validateDirectory({ dir: 'Projects/State', type: 'project-state', lifecycle: 'active', trust: 'verified' }).ok, true);
  assert.equal(validateDirectory({ dir: 'Preferences', type: 'decision', lifecycle: 'active', trust: 'verified' }).issues[0].code, 'dir-mismatch');
  assert.equal(validateDirectory({ dir: 'Inbox', type: 'knowledge', lifecycle: 'active', trust: 'verified' }).issues[0].code, 'inbox-trust');
  assert.equal(validateDirectory({ dir: 'Inbox', type: 'knowledge', lifecycle: 'active', trust: 'candidate' }).ok, true);
  assert.equal(validateDirectory({ dir: 'Inbox', type: 'knowledge', lifecycle: 'active', trust: 'unknown' }).ok, true);
  assert.equal(validateDirectory({ dir: 'Archive', type: 'knowledge', lifecycle: 'superseded', trust: 'unknown' }).ok, true);
  assert.equal(validateDirectory({ dir: 'Archive', type: 'knowledge', lifecycle: 'active', trust: 'unknown' }).issues[0].code, 'archive-lifecycle');
  assert.equal(validateDirectory({ dir: 'Daily', type: 'knowledge', lifecycle: 'active', trust: 'verified' }).issues[0].code, 'dir-mismatch');
});

test('新格式校验：合法记录通过', () => {
  const result = validateMemoryRecord({
    data: newData(),
    body: '## 核心内容\n\n一条决策。',
    dir: 'Decisions',
  });
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.deepEqual(result.issues, []);
  assert.equal(result.format, 'new');
  assert.equal(result.lifecycle, 'active');
  assert.equal(result.trust, 'verified');
});

test('旧格式校验：active+pinned+evidence 视作 verified；active 无 evidence 视作 unknown', () => {
  const ok = validateMemoryRecord({
    data: legacyData(),
    body: '正文',
    dir: 'Preferences',
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  assert.equal(ok.format, 'legacy');
  assert.equal(ok.trust, 'verified');

  const weak = validateMemoryRecord({
    data: legacyData({ evidence: '', pinned: true }),
    body: '正文',
  });
  assert.equal(weak.ok, true, JSON.stringify(weak.issues));
  assert.equal(weak.trust, 'unknown');

  assert.equal(normalizeLegacyRecord({ status: 'bogus' }).trust, 'unknown');
  const badStatus = validateMemoryRecord({ data: legacyData({ status: 'bogus' }), body: '正文' });
  assert.ok(badStatus.issues.some((issue) => issue.code === 'invalid-status'));
});

test('写限制：新建禁止 unknown；update 不能从非 unknown 改成 unknown', () => {
  assert.equal(validateTrustForWrite('unknown', { mode: 'create' }).ok, false);
  assert.equal(validateTrustForWrite('unknown', { mode: 'update', previousTrust: 'candidate' }).ok, false);
  assert.equal(validateTrustForWrite('unknown', { mode: 'update', previousTrust: 'unknown' }).ok, true);
  const created = validateMemoryRecord({
    data: newData({ trust: 'unknown' }),
    body: '正文',
    mode: 'create',
  });
  assert.ok(created.issues.some((issue) => issue.code === 'invalid-trust'));
  const updated = validateMemoryRecord({
    data: newData({ trust: 'unknown' }),
    body: '正文',
    mode: 'update',
    previousTrust: 'verified',
  });
  assert.ok(updated.issues.some((issue) => issue.code === 'invalid-trust'));
});

test('格式识别：新/旧/未知/高版本', () => {
  assert.equal(detectFormat(newData()).kind, 'new');
  assert.equal(detectFormat(legacyData()).kind, 'legacy');
  assert.equal(detectFormat({ title: 'x' }).kind, 'unknown');
  assert.equal(detectFormat({ memory_schema: 'other', schema_version: 1 }).kind, 'unknown');

  const tooNew = detectFormat(newData({ schema_version: 2 }));
  assert.equal(tooNew.kind, 'unsupported');
  assert.equal(tooNew.tooNew, true);
  const highResult = validateMemoryRecord({ data: newData({ schema_version: 2 }), body: '正文' });
  assert.ok(highResult.issues.some((issue) => issue.code === 'SCHEMA_TOO_NEW'));

  const noVersion = validateMemoryRecord({
    data: { ...newData(), schema_version: undefined },
    body: '正文',
  });
  assert.ok(noVersion.issues.some((issue) => issue.code === 'unsupported-schema'));

  const unknown = validateMemoryRecord({ data: { title: 'x' }, body: '正文' });
  assert.ok(unknown.issues.some((issue) => issue.code === 'suspicious-memory-file'));
});

test('时间与 id 判定', () => {
  assert.equal(isValidDateOnly('2026-02-28'), true);
  assert.equal(isValidDateOnly('2026-02-29'), false);
  assert.equal(isValidDateOnly('2028-02-29'), true);
  assert.equal(isValidDateOnly('2026-13-01'), false);
  assert.equal(isValidDateOnly('2026-12-18T00:00:00Z'), false);

  assert.equal(isValidIsoTimestamp('2026-11-21T07:02:56Z'), true);
  assert.equal(isValidIsoTimestamp('2026-11-21T07:02:56+08:00'), true);
  assert.equal(isValidIsoTimestamp('2026-11-21T07:02:56'), false);
  assert.equal(isValidIsoTimestamp('2026-11-21 07:02:56'), false);

  assert.equal(isMemoryId('mem_12345678'), true);
  assert.equal(isMemoryId('mem_20261121t150256_31ee75a0'), true);
  assert.equal(isMemoryId('mem_20261121T150256_31ee75a0'), true);
  assert.equal(isMemoryId('abc'), false);
});

test('expires / occurred_at / occurred_at_source / tags 校验', () => {
  const ok = validateMemoryRecord({
    data: newData({ expires: '2026-12-31', occurred_at: '2026-12-18', occurred_at_source: 'user' }),
    body: '正文',
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));

  const bad = validateMemoryRecord({
    data: newData({ expires: '2026/12/31', occurred_at: '2026-02-30', occurred_at_source: 'nope', tags: 3 }),
    body: '正文',
  });
  const codes = bad.issues.map((issue) => `${issue.code}:${issue.field}`);
  assert.ok(codes.includes('bad-time:expires'));
  assert.ok(codes.includes('bad-time:occurred_at'));
  assert.ok(codes.includes('invalid-field:occurred_at_source'));
  assert.ok(codes.includes('invalid-field:tags'));
});

test('缺失字段 / 空正文', () => {
  const result = validateMemoryRecord({ data: {}, body: '   ' });
  const fields = result.issues.map((issue) => issue.field);
  assert.ok(fields.includes('memory_schema'));
  assert.ok(fields.includes('id'));
  assert.ok(fields.includes('type'));
  assert.ok(fields.includes('created_at'));
  assert.ok(fields.includes('updated_at'));
  assert.ok(result.issues.some((issue) => issue.code === 'empty-body'));
});

test('派生字段：title / core / tags / clamp', () => {
  const body = '# 标题\n\n## 核心内容\n\n第一段\n第二行\n\n另外一段';
  assert.equal(deriveTitle({ body, fallbackName: '文件名' }), '标题');
  assert.equal(deriveTitle({ data: { title: '  显式  ' }, body, fallbackName: '文件名' }), '显式');
  assert.equal(deriveCore(body), '第一段 第二行 另外一段');
  assert.deepEqual(normalizeTags(['Decision', ' decision ', 'a', 'A', 'b'], 'decision'), ['a', 'b']);
  assert.equal(normalizeTags('a, b, a', 'knowledge').join(','), 'a,b');
  assert.equal(clampImportance(120), 100);
  assert.equal(clampImportance('x'), 50);
  assert.equal(clampConfidence(-1), 0);
  assert.equal(clampConfidence(2), 1);
});

test('estimateTokens: 中文 0.6 / 其他 0.25，向上取整', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('你好'), 2);
  assert.equal(estimateTokens('hello'), 2);
  assert.equal(estimateTokens('你好abc'), 2);
  assert.equal(estimateTokens('你好，世界'), 3); // 4 CJK(含全角逗号) * .6 = 2.4 → 3
  assert.equal(estimateTokens(null), 0);
});

test('recency：7 天窗口线性衰减 / 未来按 now / 分数', () => {
  const now = new Date(ISO_NOW);
  assert.equal(recencyWeight('2026-12-18T00:00:00Z', now), 1);
  assert.equal(recencyWeight('2026-12-14T12:00:00Z', now), 0.5);
  assert.equal(recencyWeight('2026-12-10T00:00:00Z', now), 0);
  assert.equal(recencyWeight('2026-12-20T00:00:00Z', now), 1);
  assert.equal(recencyWeight('not-a-date', now), 0);

  assert.ok(Math.abs(recentScoreOf({ occurred_at: '2026-12-18T00:00:00Z', importance: 50 }, now) - 0.8) < 1e-9);
  assert.ok(Math.abs(recentScoreOf({ occurred_at: '2026-12-01T00:00:00Z', importance: 50 }, now) - 0.2) < 1e-9);
  assert.equal(isWithinRecentWindow({ occurred_at: '2026-12-15T00:00:00Z' }, now), true);
  assert.equal(isWithinRecentWindow({ occurred_at: '2026-12-10T00:00:00Z' }, now), false);
});

test('retention：衰减 + 强化上限 1.25', () => {
  assert.equal(HALF_LIFE_DAYS.decision, 3650);
  const now = new Date(ISO_NOW);
  assert.equal(retentionOf({ type: 'decision', updated: ISO_NOW }, now), 1);
  const oldKnowledge = retentionOf({ type: 'knowledge', updated: '2025-12-18T00:00:00Z' }, now);
  assert.ok(Math.abs(oldKnowledge - 0.75) < 1e-9, String(oldKnowledge));
  assert.equal(retentionOf({ type: 'decision', updated: ISO_NOW }, now, 1000), 1.25);
  assert.equal(retentionOf({ type: 'decision' }, now, 0), 1);
});
