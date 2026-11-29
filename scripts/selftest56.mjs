/**
 * 改进单硬规则：tags 含「改进单」的 create 必须带「验证：」一行，否则拒绝。
 *
 * 对应 2026-11-29 定的「红→绿才算修好」：没有验证的改进单不许落地。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTools } from '../lib/tools.js';
import { loadMemories } from '../lib/vault.js';

const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-yuan-lesson-'));
const list = createTools({ vaultPath: vault, sessionId: 'test' });
const tools = Object.fromEntries(list.map((tool) => [tool.name, tool]));

const exec = { sessionId: 'test' };
const lessonTag = ['改进单'];

let pass = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  ✗ ${name}`);
  }
}

const base = {
  type: 'experience',
  title: '面板打不开：hook 写在 early return 之后',
  content: '诊断：面板整体消失。根因：hook 写在 isOpen 的 early return 之后。修法：hooks 集中到 early return 之前。',
};

await check('没有验证：的改进单被拒绝', async () => {
  const result = await tools.memory_write.execute({ ...base, tags: lessonTag }, exec);
  assert.equal(result.ok, false);
  assert.equal(result.lesson, true);
  assert.match(result.message, /验证/);
});

await check('中文冒号也认', async () => {
  const result = await tools.memory_write.execute({ ...base, tags: lessonTag, content: `${base.content}\n\n验证：npm run lint` }, exec);
  assert.equal(result.ok, true);
});

await check('英文冒号也认', async () => {
  const result = await tools.memory_write.execute({
    ...base,
    title: '第二条改进单',
    content: `${base.content}\n\n验证: node scripts/selftest30.mjs`,
    tags: ['改进单', '待验证'],
  }, exec);
  assert.equal(result.ok, true);
});

await check('非改进单条目不受影响', async () => {
  const result = await tools.memory_write.execute({
    type: 'knowledge',
    title: '普通知识条目',
    content: '这条不是改进单，没必要写验证行。',
    tags: ['知识'],
  }, exec);
  assert.equal(result.ok, true);
});

await check('写进去的改进单 tags 保留', async () => {
  const memories = loadMemories(vault);
  const lessons = memories.filter((memory) => (memory.tags ?? []).includes('改进单'));
  assert.ok(lessons.length >= 2);
  const one = lessons.find((memory) => memory.title === '面板打不开：hook 写在 early return 之后');
  assert.ok(one);
  assert.match(one.core ?? '', /验证/);
});

console.log(`\n${pass} 项通过，${failures.length} 项失败`);
for (const failure of failures) {
  console.log(`\n[${failure.name}]`);
  console.log(failure.error?.stack ?? failure.error);
}
process.exit(failures.length ? 1 : 0);
