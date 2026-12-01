/**
 * 第五轮审查的回归测试：
 *   P1-01 锁回收只看 pid 存活——活进程的锁再久也不回收
 *   P2-01 setMemoryExpiry / setMemoryEvidence 只改 frontmatter，不碰正文
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMemory, setMemoryEvidence, setMemoryExpiry } from '../lib/store.js';
import { readMemoryFile } from '../lib/vault.js';
import { tryLock } from '../lib/lock.js';

const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-yuan-selftest61-'));
let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name} → ${error?.message ?? error}`);
  }
}

function sample(title, content) {
  const created = createMemory({ vaultPath: vault, type: 'knowledge', title, content, tags: ['测试'] });
  assert.equal(created.ok, true, created.message);
  return created.path;
}

console.log('== P2-01：改 frontmatter 不碰正文 ==');

check('正文里的 expires: 行不会被 setMemoryExpiry 删掉', () => {
  const file = sample('正文含 expires 前缀', '配置片段：\nexpires: 这行是正文，别删\n后面还有内容');
  const out = setMemoryExpiry(file, '2026-12-31', { vaultPath: vault });
  assert.equal(out.ok, true, out.message);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(raw.includes('expires: 这行是正文，别删'), '正文里的 expires 行被删了');
  assert.ok(/^expires: 2026-12-31$/m.test(raw), 'frontmatter 没写上新日期');
});

check('正文里的 evidence: 行不会被 setMemoryEvidence 删掉', () => {
  const file = sample('正文含 evidence 前缀', '示例：\nevidence: 这行是正文\n结尾');
  const out = setMemoryEvidence(file, '会话 c9713597', { vaultPath: vault });
  assert.equal(out.ok, true, out.message);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(raw.includes('evidence: 这行是正文'), '正文里的 evidence 行被删了');
  const memory = readMemoryFile(file, vault);
  assert.equal(memory.evidence, '会话 c9713597');
});

check('清空 expires 只清 frontmatter', () => {
  const file = sample('清空过期日', '正文：\nexpires: 正文里的\n结束');
  setMemoryExpiry(file, '2026-12-31', { vaultPath: vault });
  const out = setMemoryExpiry(file, '', { vaultPath: vault });
  assert.equal(out.ok, true, out.message);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(raw.includes('expires: 正文里的'), '正文行被连带删了');
  assert.equal(/^expires:/m.test(raw.slice(0, raw.indexOf('\n---', 3))), false, 'frontmatter 还有 expires');
});

console.log('== P1-01：活进程的锁永不被自动回收 ==');

check('别的活进程的锁，mtime 很旧也照样拒绝', () => {
  // 直接造一把「另一个活 pid 占着、mtime 很旧」的锁，不嵌套本进程的锁
  // （同进程会走可重入分支，测不到回收逻辑）。ppid 是 shell，肯定活着。
  const lockDir = path.join(vault, '.dsh-memory', 'lock');
  fs.mkdirSync(lockDir, { recursive: true });
  const owner = path.join(lockDir, 'owner.json');
  fs.writeFileSync(owner, JSON.stringify({ token: 'other', pid: process.ppid, createdAt: Date.now() }));
  const old = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(owner, old, old);
  fs.utimesSync(lockDir, old, old);

  let blocked = false;
  try {
    const inner = tryLock(vault, () => 'should-not-run');
    blocked = inner?.locked === true || inner?.unavailable === true || inner?.ok === false;
  } catch (error) {
    blocked = true;
  }
  assert.equal(blocked, true, '活进程的锁被回收了');
});

check('死 pid 的锁会被回收（不留死锁）', () => {
  const lockDir = path.join(vault, '.dsh-memory', 'lock');
  fs.mkdirSync(lockDir, { recursive: true });
  // 999999 基本不可能存在
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ token: 'dead', pid: 999999, createdAt: Date.now() }));
  const out = tryLock(vault, () => 'ran');
  assert.equal(out, 'ran');
});

fs.rmSync(vault, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
