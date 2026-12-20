/**
 * selftest65 — v0.4.0 第 3 步：infrastructure/vault-store.js 扫描、读取与原子替换。
 * 全部在临时 vault 里跑，不碰真库。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  fingerprintFiles,
  readMemoryFile,
  scanMemoryFiles,
  vaultFingerprint,
  writeFileAtomic,
} from '../infrastructure/vault-store.js';
import { createMemory } from '../lib/store.js';
import { loadMemories } from '../lib/vault.js';

function tmpVault() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'my-selftest65-'));
}

function write(vault, rel, text) {
  const full = path.join(vault, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
  return full;
}

const legacy = (id, title, extra = '') => [
  '---',
  'id: ' + id,
  'type: knowledge',
  'status: active',
  'title: ' + title,
  'tags: [测试]',
  'importance: 50',
  extra,
  'updated_at: 2026-11-25 12:00:00',
  '---',
  '',
  '## 核心内容',
  '',
  '扫描测试正文。',
  '',
].filter(Boolean).join('\n');

test('扫描口径与旧实现一致：忽略目录/根目录 md/流水/README/非 md/隐藏文件', () => {
  const vault = tmpVault();
  const keep = [
    'Knowledge/keep.md',
    'Inbox/candidate.md',
    'Decisions/decision.md',
    'Projects/State/proj.md',
  ];
  for (const rel of keep) write(vault, rel, legacy('mem_20261125t1200' + keep.indexOf(rel) + '_aaaaaaaa', rel));
  const ignore = [
    'note.md',
    'README.md',
    'Memory Home.md',
    'Knowledge/README.md',
    'Knowledge/Memory Home.md',
    'Knowledge/.hidden.md',
    'Knowledge/pic.png',
    'Daily/2026-11-25.md',
    'Projects/stream.md',
    'Index/x.md',
    'Attachments/x.md',
    'Archive/x.md',
    '.obsidian/x.md',
    '.git/x.md',
    '.dsh-memory/x.md',
  ];
  for (const rel of ignore) write(vault, rel, rel.endsWith('.png') ? 'png' : legacy('mem_ignored_' + ignore.indexOf(rel), rel));

  const scanned = scanMemoryFiles(vault).map((file) => path.relative(vault, file).replace(/\\/g, '/')).sort();
  assert.deepEqual(scanned, [...keep].sort());
  assert.equal(loadMemories(vault).length, keep.length);
});

test('readMemoryFile：新格式/旧格式都能读，派生字段正确，缺失文件返回 null', () => {
  const vault = tmpVault();
  const made = createMemory({
    vaultPath: vault,
    title: '新格式条目',
    type: 'knowledge',
    content: '新格式读取测试正文。',
    status: 'verified',
    now: new Date('2026-12-19T04:00:00Z'),
  });
  assert.equal(made.ok, true);
  const got = readMemoryFile(made.path, vault);
  assert.equal(got.format, 'new');
  assert.equal(got.lifecycle, 'active');
  assert.equal(got.trust, 'verified');
  assert.equal(got.title, '新格式条目');

  const oldPath = write(vault, 'Decisions/old.md', legacy('mem_20261125t120000_bbbbbbbb', '旧条目', 'pinned: true\nevidence: 主人确认'));
  const old = readMemoryFile(oldPath, vault);
  assert.equal(old.format, 'legacy');
  assert.equal(old.lifecycle, 'active');
  assert.equal(old.trust, 'verified');
  assert.equal(old.pinned, true);

  const bad = readMemoryFile(path.join(vault, 'Knowledge', 'missing.md'), vault);
  assert.equal(bad, null);
});

test('vaultFingerprint 与 loadMemories 缓存：写入后指纹变化、缓存失效', () => {
  const vault = tmpVault();
  const a = createMemory({ vaultPath: vault, title: '缓存一', type: 'knowledge', content: '第一条正文。' });
  assert.equal(a.ok, true);
  assert.equal(loadMemories(vault).length, 1);
  const fp1 = vaultFingerprint(vault);
  assert.equal(typeof fingerprintFiles(scanMemoryFiles(vault)), 'string');
  const second = createMemory({ vaultPath: vault, title: '缓存二', type: 'knowledge', content: '第二条正文。' });
  assert.equal(second.ok, true);
  const fp2 = vaultFingerprint(vault);
  assert.notEqual(fp1, fp2);
  assert.equal(loadMemories(vault).length, 2);
});

test('writeFileAtomic：新建/覆盖/二进制写入，且不留临时文件', () => {
  const vault = tmpVault();
  const target = path.join(vault, 'Knowledge', 'atomic.md');
  writeFileAtomic(target, '第一版\n');
  assert.equal(fs.readFileSync(target, 'utf8'), '第一版\n');
  writeFileAtomic(target, '第二版\n');
  assert.equal(fs.readFileSync(target, 'utf8'), '第二版\n');
  const bin = path.join(vault, 'Attachments', 'a.bin');
  writeFileAtomic(bin, Buffer.from([0, 1, 2, 255]));
  assert.deepEqual([...fs.readFileSync(bin)], [0, 1, 2, 255]);
  const leftovers = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.tmp')) leftovers.push(full);
    }
  };
  walk(vault);
  assert.deepEqual(leftovers, []);
});

test('writeFileAtomic：目标不可替换时抛错并清理自己的临时文件', () => {
  const vault = tmpVault();
  const dirTarget = path.join(vault, 'Knowledge');
  fs.mkdirSync(dirTarget, { recursive: true });
  assert.throws(() => writeFileAtomic(dirTarget, '不能覆盖目录'));
  const leftovers = fs.readdirSync(vault).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});
