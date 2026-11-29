/**
 * selftest59：锁的所有权与 fail-closed
 *
 * 第二轮审查 F2-01 / F2-02 的回归测试：
 *   1. 正常获锁 → owner.json 带 token → 释放后目录消失
 *   2. 僵死锁（owner.pid 不存在）→ 能被回收
 *   3. 活进程持锁（owner.pid = 自己）→ 超时，不误删
 *   4. 无 owner.json 的旧锁 + staleMs: 0 → 按僵死回收
 *   5. 锁被别人接手后，原持有者的 finally 不能删掉新锁
 *   6. tryLock 把锁不可用标成 unavailable（不静默执行）
 *   7. 锁目录建不出来（.dsh-memory 被同名文件占住）→ tryLock 返回 unavailable
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCK_TIMEOUT, LOCK_UNAVAILABLE, lockPathOf, tryLock, withLock } from '../lib/lock.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function tempVault() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'memory-lock-'));
}

console.log('selftest59 锁的所有权与 fail-closed');

const vault = tempVault();
const lockPath = lockPathOf(vault);

check('正常获锁：锁目录存在、owner.json 有 token，释放后消失', () => {
  let seen = null;
  withLock(vault, () => {
    assert.equal(fs.existsSync(lockPath), true);
    const owner = JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'));
    seen = owner;
    assert.equal(owner.pid, process.pid);
    assert.ok(String(owner.token).length > 8);
  });
  assert.ok(seen);
  assert.equal(fs.existsSync(lockPath), false);
});

check('僵死锁（pid 不存在）能被回收', () => {
  fs.mkdirSync(lockPath, { recursive: true });
  fs.writeFileSync(
    path.join(lockPath, 'owner.json'),
    JSON.stringify({ token: 'dead', pid: 999999, createdAt: Date.now() }),
    'utf8',
  );
  let ran = false;
  withLock(vault, () => {
    ran = true;
  }, { timeoutMs: 500 });
  assert.equal(ran, true);
  assert.equal(fs.existsSync(lockPath), false);
});

check('活进程持锁：超时且不删别人的锁', () => {
  fs.mkdirSync(lockPath, { recursive: true });
  const ownerText = JSON.stringify({ token: 'alive', pid: process.pid, createdAt: Date.now() });
  fs.writeFileSync(path.join(lockPath, 'owner.json'), ownerText, 'utf8');
  assert.throws(
    () => withLock(vault, () => { throw new Error('不该进来'); }, { timeoutMs: 200, pollMs: 10 }),
    (error) => error?.code === LOCK_TIMEOUT,
  );
  // 锁还在，而且 owner 没变
  assert.equal(fs.existsSync(lockPath), true);
  assert.equal(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'), ownerText);
  fs.rmSync(lockPath, { recursive: true, force: true });
});

check('没有 owner.json 的旧锁 + staleMs: 0 → 按僵死回收', () => {
  fs.mkdirSync(lockPath, { recursive: true });
  let ran = false;
  withLock(vault, () => {
    ran = true;
  }, { timeoutMs: 500, staleMs: 0 });
  assert.equal(ran, true);
  assert.equal(fs.existsSync(lockPath), false);
});

check('锁被别人接手后，原持有者不删新锁', () => {
  const moved = `${lockPath}.moved`;
  withLock(vault, () => {
    // 模拟：自己的锁被判僵死、别人 rename 走并建了新锁
    fs.renameSync(lockPath, moved);
    fs.mkdirSync(lockPath, { recursive: true });
    fs.writeFileSync(
      path.join(lockPath, 'owner.json'),
      JSON.stringify({ token: 'other', pid: process.pid, createdAt: Date.now() }),
      'utf8',
    );
  });
  // 新锁还在（没被原持有者的 finally 删掉）
  assert.equal(fs.existsSync(lockPath), true);
  const owner = JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'));
  assert.equal(owner.token, 'other');
  fs.rmSync(lockPath, { recursive: true, force: true });
  fs.rmSync(moved, { recursive: true, force: true });
});

check('tryLock：锁目录建不出来 → unavailable，不执行 fn', () => {
  const blocked = tempVault();
  // 用同名文件占住 .dsh-memory，mkdir 会 ENOTDIR / EEXIST
  fs.writeFileSync(path.join(blocked, '.dsh-memory'), 'not a dir', 'utf8');
  let ran = false;
  const result = tryLock(blocked, () => {
    ran = true;
    return 'done';
  });
  assert.equal(ran, false);
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, true);
  assert.match(result.message, /无法初始化记忆锁|无法创建记忆锁/);
});

check('LOCK_UNAVAILABLE 常量导出正确', () => {
  assert.equal(LOCK_UNAVAILABLE, 'LOCK_UNAVAILABLE');
  assert.equal(LOCK_TIMEOUT, 'LOCK_TIMEOUT');
});

console.log(`selftest59 通过 ${passed} 项`);
