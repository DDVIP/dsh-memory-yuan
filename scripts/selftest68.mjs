/**
 * selftest68 — v0.4.1 第 5 步：旧记忆补 schema 迁移、备份与撤销。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseFrontmatter } from '../domain/frontmatter.js';
import { createMemory } from '../lib/store.js';
import { readMemoryFile } from '../infrastructure/vault-store.js';
import { applySchemaMigration, planSchemaMigration, undoSchemaMigration } from '../lib/schema-migration.js';
import { createTools } from '../lib/tools.js';

function tmpVault() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'my-selftest68-'));
}

function legacyText({ id, type, status = 'verified', title, body, created = '2026-01-01 08:00:00', updated = '2026-01-02 09:30:00' }) {
  return [
    '---',
    `id: ${id}`,
    `type: ${type}`,
    `status: ${status}`,
    `title: ${title}`,
    'tags: [测试]',
    'importance: 60',
    'pinned: false',
    `created_at: ${created}`,
    `updated_at: ${updated}`,
    '---',
    '',
    body,
    '',
  ].join('\n');
}

function writeFile(vault, rel, content) {
  const full = path.join(vault, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function snapshotTree(root) {
  const entries = fs.readdirSync(root, { recursive: true })
    .filter((rel) => {
      try {
        return fs.statSync(path.join(root, rel)).isFile();
      } catch {
        return false;
      }
    })
    .sort()
    .map((rel) => {
      const data = fs.readFileSync(path.join(root, rel));
      return `${rel}:${crypto.createHash('sha256').update(data).digest('hex')}`;
    });
  return entries;
}

function makeFixture() {
  const vault = tmpVault();
  const body = '## 核心内容\n\n第一段原样保留。\n\n- 列表项也原样保留\n\n## 来源与依据\n\n测试补 schema 不改正文。\n';
  writeFile(vault, 'Knowledge/旧知识.md', legacyText({ id: 'mem_00000001', type: 'knowledge', title: '旧知识', body }));
  writeFile(vault, 'Inbox/待确认知识.md', legacyText({ id: 'mem_00000002', type: 'knowledge', title: '待确认知识', body: '## 核心内容\n\nInbox 里的 verified 条目。\n' }));
  writeFile(vault, 'Inbox/已推翻.md', legacyText({ id: 'mem_00000003', type: 'decision', status: 'disputed', title: '已推翻', body: '## 核心内容\n\n被推翻的旧决策。\n' }));
  writeFile(vault, 'Preferences/无证据.md', legacyText({ id: 'mem_00000004', type: 'preference', status: 'active', title: '无证据', body: '## 核心内容\n\n没有证据的旧 active。\n' }));
  writeFile(vault, 'Knowledge/坏ID.md', legacyText({ id: 'mem_derived_bad', type: 'knowledge', title: '坏 ID', body: '## 核心内容\n\nID 不合法，跳过。\n' }));
  writeFile(vault, 'Knowledge/没有frontmatter.md', '这里直接是一段纯文本，不是 frontmatter 记忆。\n');
  createMemory({
    vaultPath: vault,
    title: '新格式目标',
    type: 'knowledge',
    content: '这是已经存在的目标文件，用来制造目标冲突。',
    status: 'candidate',
  });
  createMemory({
    vaultPath: vault,
    title: '新格式不动',
    type: 'knowledge',
    content: '已经是新格式的记忆，迁移不应碰它。',
    status: 'verified',
    id: 'mem_00000005',
  });
  const conflictTarget = path.join(vault, 'Knowledge', '目标冲突.md');
  writeFile(vault, 'Inbox/目标冲突.md', legacyText({ id: 'mem_00000006', type: 'knowledge', title: '目标冲突', body: '## 核心内容\n\n要移到知识目录但目标已存在。\n' }));
  const existing = createMemory({
    vaultPath: vault,
    title: '已有目标文件',
    type: 'knowledge',
    content: '占住 Knowledge/目标冲突.md 这个名字。',
    status: 'candidate',
  });
  assert.equal(existing.ok, true);
  fs.mkdirSync(path.dirname(conflictTarget), { recursive: true });
  fs.renameSync(existing.path, conflictTarget);
  return { vault, body };
}

test('planSchemaMigration 只读、正确分类与跳过原因', () => {
  const { vault } = makeFixture();
  const before = snapshotTree(vault);
  const plan = planSchemaMigration(vault);
  assert.equal(plan.ok, true);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.stats.scanned, 10);
  assert.equal(plan.stats.legacy, 6);
  assert.equal(plan.stats.alreadyNew, 3);
  assert.equal(plan.stats.convertible, 4);
  assert.equal(plan.stats.skipped, 3);
  assert.equal(plan.items.find((item) => item.id === 'mem_00000002').targetRel, 'Knowledge/待确认知识.md');
  assert.equal(plan.items.find((item) => item.id === 'mem_00000003').targetRel, 'Decisions/已推翻.md');
  assert.equal(plan.items.find((item) => item.id === 'mem_00000004').lifecycle, 'active');
  assert.equal(plan.items.find((item) => item.id === 'mem_00000004').trust, 'unknown');
  assert.ok(plan.skipReasons.some((item) => item.reason === 'invalid-id' && item.count === 1));
  assert.ok(plan.skipReasons.some((item) => item.reason === 'target-conflict' && item.count === 1));
  assert.ok(plan.skipReasons.some((item) => item.reason === 'unknown-format' && item.count === 1));
  assert.deepEqual(snapshotTree(vault), before, '预览不能改任何文件');
});

test('applySchemaMigration：全量备份、分批写入、移动 Inbox verified、逐文件校验', () => {
  const { vault, body } = makeFixture();
  const before = new Map();
  for (const rel of ['Knowledge/旧知识.md', 'Inbox/待确认知识.md', 'Inbox/已推翻.md', 'Preferences/无证据.md']) {
    before.set(rel, fs.readFileSync(path.join(vault, rel), 'utf8'));
  }
  const plan = planSchemaMigration(vault);
  assert.equal(plan.stats.convertible, 4);

  const result = applySchemaMigration(vault, { dryRun: false });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, false);
  assert.equal(result.stats.written, 4);
  assert.equal(result.stats.moved, 2);
  assert.equal(result.stats.failed, 0);
  assert.equal(result.stats.verified, 4);
  assert.equal(result.stats.skipped, 3);
  assert.match(result.jobId, /^schema-/);

  const backupDir = path.join(vault, result.backupDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.fileCount, 10);
  assert.equal(manifest.files.length, 10);
  assert.ok(manifest.files.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)));
  const jobDir = path.join(vault, result.jobDir);
  assert.ok(fs.existsSync(path.join(jobDir, 'plan.json')));
  assert.ok(fs.existsSync(path.join(jobDir, 'journal.log')));
  assert.ok(fs.existsSync(path.join(jobDir, 'map.jsonl')));
  assert.ok(fs.existsSync(path.join(jobDir, 'result.json')));

  const oldText = fs.readFileSync(path.join(vault, 'Knowledge/旧知识.md'), 'utf8');
  const oldData = parseFrontmatter(oldText).data;
  assert.equal(oldData.memory_schema, 'dsh-memory-yuan');
  assert.equal(oldData.schema_version, 1);
  assert.equal(oldData.status, 'active');
  assert.equal(oldData.trust, 'verified');
  assert.equal(oldData.created_at, new Date('2026-01-01T08:00:00').toISOString());
  assert.equal(parseFrontmatter(oldText).body, parseFrontmatter(before.get('Knowledge/旧知识.md')).body);
  assert.equal(fs.existsSync(path.join(vault, 'Inbox/待确认知识.md')), false);
  assert.equal(fs.existsSync(path.join(vault, 'Knowledge/待确认知识.md')), true);
  assert.equal(fs.existsSync(path.join(vault, 'Inbox/已推翻.md')), false);
  assert.equal(fs.existsSync(path.join(vault, 'Decisions/已推翻.md')), true);
  assert.equal(fs.existsSync(path.join(vault, 'Preferences/无证据.md')), true);
  const moved = readMemoryFile(path.join(vault, 'Knowledge/待确认知识.md'), vault);
  assert.equal(moved.format, 'new');
  assert.equal(moved.lifecycle, 'active');
  assert.equal(moved.trust, 'verified');
  const noEvidence = readMemoryFile(path.join(vault, 'Preferences/无证据.md'), vault);
  assert.equal(noEvidence.lifecycle, 'active');
  assert.equal(noEvidence.trust, 'unknown');
  assert.equal(fs.existsSync(path.join(vault, 'Knowledge/坏ID.md')), true, '跳过的条目不能动');
  assert.equal(readMemoryFile(path.join(vault, 'Knowledge/坏ID.md'), vault).format, 'legacy');
  const untouchedPath = path.join(vault, 'Knowledge/新格式不动-mem_00000005.md');
  assert.equal(readMemoryFile(untouchedPath, vault).format, 'new');
  assert.equal(parseFrontmatter(fs.readFileSync(untouchedPath, 'utf8')).data.id, 'mem_00000005');
  const afterPlan = planSchemaMigration(vault);
  assert.equal(afterPlan.stats.convertible, 0);
  assert.equal(afterPlan.stats.legacy, 2);
  assert.equal(afterPlan.stats.alreadyNew, 7);
  assert.equal(fs.readFileSync(path.join(vault, 'Knowledge/旧知识.md'), 'utf8').includes(body.split('\n')[0]), true);
});

test('undoSchemaMigration：还原、跳过被改条目、移动条目还原、可重复调用', () => {
  const { vault } = makeFixture();
  const before = {
    old: fs.readFileSync(path.join(vault, 'Knowledge/旧知识.md'), 'utf8'),
    disputed: fs.readFileSync(path.join(vault, 'Inbox/已推翻.md'), 'utf8'),
    noEvidence: fs.readFileSync(path.join(vault, 'Preferences/无证据.md'), 'utf8'),
  };
  const applied = applySchemaMigration(vault, { dryRun: false });
  assert.equal(applied.ok, true);
  assert.equal(applied.stats.written, 4);

  fs.appendFileSync(path.join(vault, 'Knowledge/旧知识.md'), '\n用户后来改了一句。\n', 'utf8');
  fs.appendFileSync(path.join(vault, 'Knowledge/待确认知识.md'), '\n目标也被改了一句。\n', 'utf8');
  const undone = undoSchemaMigration(vault, { jobId: applied.jobId });
  assert.equal(undone.ok, true);
  assert.equal(undone.stats.total, 4);
  assert.equal(undone.stats.restored, 2);
  assert.equal(undone.stats.verified, 2);
  assert.equal(undone.stats.alreadyRestored, 0);
  assert.equal(undone.stats.conflicts, 2);
  assert.deepEqual(undone.conflicts.map((item) => item.reason).sort(), ['target-modified', 'target-modified']);
  assert.equal(fs.readFileSync(path.join(vault, 'Preferences/无证据.md'), 'utf8'), before.noEvidence);
  assert.equal(fs.existsSync(path.join(vault, 'Inbox/已推翻.md')), true);
  assert.equal(fs.existsSync(path.join(vault, 'Decisions/已推翻.md')), false);
  assert.equal(fs.readFileSync(path.join(vault, 'Inbox/已推翻.md'), 'utf8'), before.disputed);
  assert.equal(fs.existsSync(path.join(vault, 'Knowledge/旧知识.md')), true);
  assert.match(fs.readFileSync(path.join(vault, 'Knowledge/旧知识.md'), 'utf8'), /用户后来改了一句/);
  assert.equal(fs.existsSync(path.join(vault, 'Knowledge/待确认知识.md')), true);
  assert.equal(fs.existsSync(path.join(vault, 'Inbox/待确认知识.md')), false);
  assert.ok(fs.existsSync(path.join(vault, applied.jobDir, 'undo-journal.log')));
  assert.ok(fs.existsSync(path.join(vault, applied.jobDir, 'undo-result.json')));

  const again = undoSchemaMigration(vault, { jobId: applied.jobId });
  assert.equal(again.ok, true);
  assert.equal(again.stats.restored, 0);
  assert.equal(again.stats.alreadyRestored, 2);
  assert.equal(again.stats.conflicts, 2);
  const bad = undoSchemaMigration(vault, { jobId: '../evil' });
  assert.equal(bad.ok, false);
  const missing = undoSchemaMigration(vault, { jobId: 'schema-nope' });
  assert.equal(missing.ok, false);
});

test('工具接入：memory_migrate schema 模式与 memory_migrate_undo 已注册', async () => {
  const { vault } = makeFixture();
  const tools = Object.fromEntries(createTools({ vaultPath: vault }).map((tool) => [tool.name, tool]));
  assert.ok(tools.memory_migrate);
  assert.ok(tools.memory_migrate_undo);
  assert.equal(Object.keys(tools).length, 14);
  const preview = await tools.memory_migrate.execute({ schema: true });
  assert.equal(preview.ok, true);
  assert.equal(preview.mode, 'schema');
  assert.equal(preview.dryRun, true);
  assert.equal(preview.schemaInfo.stats.convertible, 4);
  const rendered = tools.memory_migrate.output.render({}, preview)[0].text;
  assert.match(rendered, /旧记忆 schema 预览/);
  assert.match(rendered, /可转 4/);
});
