import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMemory, setMemoryEvidence, setMemoryExpiry, setMemoryPinned, setMemoryStatus, supersedeMemory } from '../lib/store.js';
import { loadMemories } from '../lib/vault.js';

const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-yuan-57-'));
let pass = 0;
function check(name, fn) {
  fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

// 1) 嵌套目录（Projects/State）里写入，锁与备份要落在 vault 根，不是 <vault>/Projects
check('Projects/State 下写入：.dsh-memory 落在 vault 根', () => {
  const made = createMemory({
    vaultPath: vault,
    type: 'project-state',
    title: '嵌套目录的锁位置',
    content: '这条是为了验证两次 dirname 猜错 vault 的问题。',
    status: 'verified',
    confirm: true,
  });
  assert.equal(made.ok, true, made.message);
  assert.match(made.path.replace(/\\/g, '/'), /\/Projects\/State\//);

  const pinned = setMemoryPinned(made.path, true, { vaultPath: vault, now: new Date('2026-05-01T10:00:00') });
  assert.equal(pinned.ok, true, pinned.message);

  assert.equal(fs.existsSync(path.join(vault, '.dsh-memory', 'backups')), true, '备份目录应该在 vault 根下');
  assert.equal(fs.existsSync(path.join(vault, 'Projects', '.dsh-memory')), false, '不该在 Projects/ 下多出一层');
});

// 2) evidence 要按 YAML 标量写：'true' 不能被读成布尔
check("evidence='true' 写进去读回来还是 'true'", () => {
  const list = loadMemories(vault);
  const target = list.find((memory) => memory.type === 'project-state');
  for (const value of ['true', 'false', 'null', '123', '[来源]', '带: 冒号 #井号']) {
    const result = setMemoryEvidence(target.path, value, { vaultPath: vault });
    assert.equal(result.ok, true, result.message);
    const again = loadMemories(vault).find((memory) => memory.id === target.id);
    assert.equal(again.evidence, value, `evidence 读回不一致：${value}`);
  }
});

// 3) expires 的格式对但日期不存在要被拒
check('expires=2026-02-30 被拒', () => {
  const target = loadMemories(vault).find((memory) => memory.type === 'project-state');
  const result = setMemoryExpiry(target.path, '2026-02-30', { vaultPath: vault });
  assert.equal(result.ok, false);
  assert.match(result.message, /日期不存在/);
});

// 4) 正常日期能写
check('expires=2026-05-01 能写', () => {
  const target = loadMemories(vault).find((memory) => memory.type === 'project-state');
  const result = setMemoryExpiry(target.path, '2026-05-01', { vaultPath: vault });
  assert.equal(result.ok, true, result.message);
});

// 5) 同名文件已存在时不覆盖
check('同 id 再写一次：拒绝覆盖，原文件不动', () => {
  const first = createMemory({
    vaultPath: vault,
    type: 'knowledge',
    title: '同名文件不覆盖',
    content: '第一次写入的正文。',
    id: 'mem_fixed_57',
  });
  assert.equal(first.ok, true, first.message);
  const before = fs.readFileSync(first.path, 'utf8');
  const second = createMemory({
    vaultPath: vault,
    type: 'knowledge',
    title: '同名文件不覆盖',
    content: '第二次写入的正文（不该覆盖）。',
    id: 'mem_fixed_57',
  });
  assert.equal(second.ok, false);
  assert.match(second.message, /已经存在/);
  assert.equal(fs.readFileSync(first.path, 'utf8'), before, '原文件不能被改');
});

// 6) supersede 也走 vaultOf（嵌套目录下不报错、备份落在根）
check('嵌套目录里 supersede 正常', () => {
  const list = loadMemories(vault);
  const target = list.find((memory) => memory.title === '嵌套目录的锁位置');
  const result = supersedeMemory(target.path, 'mem_fixed_57');
  assert.equal(result.ok, true, result.message);
  const again = loadMemories(vault).find((memory) => memory.id === target.id);
  assert.equal(again.status, 'superseded');
});

// 7) 状态设置也走 vaultOf
check('setMemoryStatus 在嵌套目录里正常', () => {
  const target = loadMemories(vault).find((memory) => memory.id === 'mem_fixed_57');
  const result = setMemoryStatus(target.path, 'verified', { vaultPath: vault });
  assert.equal(result.ok, true, result.message);
});

fs.rmSync(vault, { recursive: true, force: true });
console.log(`\n${pass} 通过，0 失败`);
