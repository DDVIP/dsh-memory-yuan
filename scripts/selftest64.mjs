/**
 * selftest64 — v0.4.0 第 2 步：新格式写入 + 双格式读取归一化 + 只读迁移预检。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMemory } from '../lib/store.js';
import { loadMemories, readMemoryFile } from '../lib/vault.js';
import { selectL0 } from '../lib/l0.js';
import { summarizePreflight, buildMigrationPreflight, renderPreflightText } from '../lib/preflight.js';
import { lintVault } from '../lib/structure.js';

function tmpVault() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'my-selftest64-'));
}

function writeMemory(vault, dir, file, fields) {
  const lines = [
    '---',
    `id: ${fields.id}`,
    `type: ${fields.type}`,
    `status: ${fields.status}`,
    `title: ${fields.title}`,
    'tags: [测试]',
    `importance: ${fields.importance ?? 60}`,
    `pinned: ${fields.pinned === true ? 'true' : 'false'}`,
    ...(fields.evidence ? [`evidence: ${fields.evidence}`] : []),
    'created_at: 2026-11-25 12:00:00',
    'updated_at: 2026-11-25 12:00:00',
    ...(fields.extra ?? []),
    '---',
    '',
    '## 核心内容',
    '',
    fields.core ?? '这是一条用来测试归一化的旧格式记忆，正文足够长。',
    '',
  ];
  const full = path.join(vault, dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, lines.join('\n'), 'utf8');
  return full;
}

test('新写入带 memory_schema / schema_version / lifecycle+trust / ISO 时间', () => {
  const vault = tmpVault();
  const made = createMemory({
    vaultPath: vault,
    title: '新格式记忆',
    type: 'knowledge',
    content: '新格式的记忆正文，必须带标识与 ISO 时间。',
    status: 'verified',
    now: new Date('2026-12-19T04:00:00Z'),
  });
  assert.equal(made.ok, true);
  const raw = fs.readFileSync(made.path, 'utf8');
  assert.match(raw, /^memory_schema: dsh-memory-yuan$/m);
  assert.match(raw, /^schema_version: 1$/m);
  assert.match(raw, /^status: active$/m);
  assert.match(raw, /^trust: verified$/m);
  assert.match(raw, /^created_at: 2026-12-19T04:00:00\.000Z$/m);
  const memory = loadMemories(vault).find((item) => item.id === made.id);
  assert.equal(memory.format, 'new');
  assert.equal(memory.lifecycle, 'active');
  assert.equal(memory.trust, 'verified');
  assert.equal(memory.status, 'verified');
  assert.equal(memory.validation.ok, true);
});

test('新写：candidate 默认；显式 unknown 被拒绝；旧 status 参数仍兼容', () => {
  const vault = tmpVault();
  const candidate = createMemory({
    vaultPath: vault,
    title: '候选记忆',
    type: 'knowledge',
    content: '候选状态的正文，应该写 active+candidate。',
    status: 'candidate',
  });
  assert.equal(candidate.ok, true);
  const raw = fs.readFileSync(candidate.path, 'utf8');
  assert.match(raw, /^status: active$/m);
  assert.match(raw, /^trust: candidate$/m);

  const verified = createMemory({
    vaultPath: vault,
    title: '老参数 verified',
    type: 'preference',
    content: '旧调用传 status: verified 仍应写 active+verified。',
    status: 'verified',
  });
  assert.equal(verified.ok, true);
  assert.match(fs.readFileSync(verified.path, 'utf8'), /^trust: verified$/m);

  const bad = createMemory({
    vaultPath: vault,
    title: '不能新写 unknown',
    type: 'knowledge',
    content: '正文。',
    trust: 'unknown',
  });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /trust/);
});

test('旧格式归一化：active 按 pinned + evidence 分级，verified/archived/superseded 按表走', () => {
  const vault = tmpVault();
  const keep = writeMemory(vault, 'Decisions', '旧硬规矩.md', {
    id: 'mem_20261125t120001_aaaaaaa1',
    type: 'decision',
    status: 'active',
    title: '旧硬规矩',
    pinned: true,
    evidence: '2026-12-18 主人确认',
  });
  const soft = writeMemory(vault, 'Decisions', '旧候选.md', {
    id: 'mem_20261125t120002_aaaaaaa2',
    type: 'decision',
    status: 'active',
    title: '旧候选',
    pinned: false,
    evidence: '2026-12-18 对话',
  });
  const noEvidence = writeMemory(vault, 'Decisions', '旧无出处.md', {
    id: 'mem_20261125t120003_aaaaaaa3',
    type: 'decision',
    status: 'active',
    title: '旧无出处',
    pinned: true,
  });
  const verified = writeMemory(vault, 'Knowledge', '旧已验证.md', {
    id: 'mem_20261125t120004_aaaaaaa4',
    type: 'knowledge',
    status: 'verified',
    title: '旧已验证',
  });
  const archived = writeMemory(vault, 'Knowledge', '旧归档.md', {
    id: 'mem_20261125t120005_aaaaaaa5',
    type: 'knowledge',
    status: 'archived',
    title: '旧归档',
  });
  const superseded = writeMemory(vault, 'Knowledge', '旧替代.md', {
    id: 'mem_20261125t120006_aaaaaaa6',
    type: 'knowledge',
    status: 'superseded',
    title: '旧替代',
  });

  const load = (file) => readMemoryFile(file, vault);
  assert.deepEqual([load(keep).lifecycle, load(keep).trust], ['active', 'verified']);
  assert.equal(load(keep).derivedFrom, 'legacy');
  assert.deepEqual([load(soft).lifecycle, load(soft).trust], ['active', 'candidate']);
  assert.deepEqual([load(noEvidence).lifecycle, load(noEvidence).trust], ['active', 'unknown']);
  assert.deepEqual([load(verified).lifecycle, load(verified).trust], ['active', 'verified']);
  assert.deepEqual([load(archived).lifecycle, load(archived).trust], ['archived', 'unknown']);
  assert.deepEqual([load(superseded).lifecycle, load(superseded).trust], ['superseded', 'unknown']);

  const l0Ids = selectL0(loadMemories(vault)).map((item) => item.id);
  assert.deepEqual(l0Ids, ['mem_20261125t120001_aaaaaaa1']);
});

test('预检：只读统计 candidate/unknown、退出 L0/近期块/L1 与 pinned 风险', () => {
  const vault = tmpVault();
  writeMemory(vault, 'Decisions', '旧硬规矩.md', {
    id: 'mem_20261125t120001_aaaaaaa1', type: 'decision', status: 'active', title: '旧硬规矩', pinned: true, evidence: '确认',
  });
  writeMemory(vault, 'Decisions', '旧候选.md', {
    id: 'mem_20261125t120002_aaaaaaa2', type: 'decision', status: 'active', title: '旧候选', pinned: false, evidence: '对话',
  });
  writeMemory(vault, 'Decisions', '旧无出处.md', {
    id: 'mem_20261125t120003_aaaaaaa3', type: 'decision', status: 'active', title: '旧无出处', pinned: true,
  });
  writeMemory(vault, 'Knowledge', '旧已验证.md', {
    id: 'mem_20261125t120004_aaaaaaa4', type: 'knowledge', status: 'verified', title: '旧已验证',
  });
  writeMemory(vault, 'Knowledge', '旧替代.md', {
    id: 'mem_20261125t120006_aaaaaaa6', type: 'knowledge', status: 'superseded', title: '旧替代',
  });

  const before = fs.readdirSync(path.join(vault, 'Decisions')).map((file) => fs.readFileSync(path.join(vault, 'Decisions', file), 'utf8'));
  const report = summarizePreflight(loadMemories(vault), { vaultPath: vault, now: new Date('2026-11-26T00:00:00Z') });
  assert.equal(report.readOnly, true);
  assert.equal(report.totalLegacy, 5);
  assert.equal(report.legacyActive, 3);
  assert.equal(report.wouldBeCandidate, 1);
  assert.equal(report.wouldBeUnknown, 2);
  assert.equal(report.activeWithoutEvidence, 1);
  assert.deepEqual(report.exits.l0.map((item) => item.id), ['mem_20261125t120003_aaaaaaa3']);
  assert.deepEqual(report.pinnedWouldExitL0.map((item) => item.id), ['mem_20261125t120003_aaaaaaa3']);
  assert.deepEqual(report.exits.recent.map((item) => item.id), [
    'mem_20261125t120002_aaaaaaa2',
    'mem_20261125t120003_aaaaaaa3',
  ]);
  assert.deepEqual(report.exits.l1.map((item) => item.id), ['mem_20261125t120003_aaaaaaa3']);
  assert.equal(report.needsAttention, true);
  const text = renderPreflightText(report);
  assert.match(text, /迁移预检（只读，不写文件）/);
  assert.match(text, /pinned 且会退出 L0：旧无出处/);
  const after = fs.readdirSync(path.join(vault, 'Decisions')).map((file) => fs.readFileSync(path.join(vault, 'Decisions', file), 'utf8'));
  assert.deepEqual(after, before);

  const toolReport = lintVault(vault, { now: new Date('2026-11-26T00:00:00Z') });
  assert.equal(toolReport.preflight.totalLegacy, 5);
});

test('buildMigrationPreflight 返回解析后的 vault 路径且不写盘', () => {
  const vault = tmpVault();
  writeMemory(vault, 'Knowledge', '旧已验证.md', {
    id: 'mem_20261125t120004_aaaaaaa4', type: 'knowledge', status: 'verified', title: '旧已验证',
  });
  const report = buildMigrationPreflight(vault);
  assert.equal(report.vaultPath, path.resolve(vault));
  assert.equal(report.totalLegacy, 1);
  assert.equal(fs.existsSync(path.join(vault, '.dsh-memory')), false);
});
