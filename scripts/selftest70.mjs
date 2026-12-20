/**
 * 自测 70：memory_search / 流水搜索的前缀语法（§13.1）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseSearchQuery, searchMemories } from '../lib/search.js';
import { searchStreams } from '../lib/streamsearch.js';

let pass = 0;
let fail = 0;
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`  ✗ ${name}\n    ${error?.message ?? error}`);
  }
}

function mem(id, over = {}) {
  return {
    id,
    type: 'decision',
    status: 'verified',
    lifecycle: 'active',
    trust: 'verified',
    title: `Title ${id}`,
    tags: ['工作', '测试'],
    importance: 50,
    updated: '2026-12-10T10:00:00+08:00',
    core: `Core ${id} foo:bar`,
    body: '',
    ...over,
  };
}

console.log('搜索前缀语法');

await check('parseSearchQuery：type/tag/before/after 与非关键字词', () => {
  const parsed = parseSearchQuery('type:decision tag:工作 tag:测试 before:2026-12-20 after:12-01 关键词', { now: new Date('2026-12-20T12:00:00+08:00') });
  assert.deepEqual(parsed.types, ['decision']);
  assert.deepEqual(parsed.tags, ['工作', '测试']);
  assert.equal(parsed.before, '2026-12-20');
  assert.equal(parsed.after, '2026-12-01');
  assert.deepEqual(parsed.words, ['关键词']);
});

await check('parseSearchQuery：未知前缀、空值与非法日期都按普通词保留', () => {
  const parsed = parseSearchQuery('foo:bar before:bad-date after: type: type:knowledge', { now: new Date('2026-12-20T12:00:00+08:00') });
  assert.deepEqual(parsed.words, ['foo:bar', 'before:bad-date', 'after:', 'type:']);
  assert.deepEqual(parsed.types, ['knowledge']);
  assert.equal(parsed.before, '');
  assert.equal(parsed.after, '');
});

await check('searchMemories：type:/tag: 前缀过滤且与显式 args 合并', () => {
  const memories = [
    mem('a', { type: 'decision', tags: ['工作', '测试'] }),
    mem('b', { type: 'preference', tags: ['家里'], updated: '2026-12-19T00:00:00+08:00' }),
    mem('c', { type: 'project-state', tags: ['工作'], updated: '2026-12-18T00:00:00+08:00' }),
  ];
  assert.deepEqual(searchMemories(memories, { query: 'type:preference' }).map((r) => r.memory.id), ['b']);
  assert.deepEqual(searchMemories(memories, { query: 'tag:工作' }).map((r) => r.memory.id).sort(), ['a', 'c']);
  assert.deepEqual(searchMemories(memories, { query: 'tag:工作 type:project-state' }).map((r) => r.memory.id), ['c']);
  assert.deepEqual(searchMemories(memories, { query: 'tag:工作', tags: ['测试'] }).map((r) => r.memory.id), ['a']);
  assert.deepEqual(searchMemories(memories, { query: 'type:decision', type: 'preference' }), []);
});

await check('searchMemories：before/after 严格按 updated 日期过滤', () => {
  const memories = [
    mem('a', { updated: '2026-12-10T00:00:00+08:00' }),
    mem('b', { updated: '2026-12-19T00:00:00+08:00' }),
    mem('c', { updated: '2026-12-20T00:00:00+08:00' }),
  ];
  const now = new Date('2026-12-20T12:00:00+08:00');
  assert.deepEqual(searchMemories(memories, { query: 'before:2026-12-19', now }).map((r) => r.memory.id), ['a']);
  assert.deepEqual(searchMemories(memories, { query: 'after:2026-12-19', now }).map((r) => r.memory.id).sort(), ['c']);
  assert.deepEqual(searchMemories(memories, { query: 'after:12-10 before:12-20', now }).map((r) => r.memory.id), ['b']);
  assert.deepEqual(searchMemories(memories, { query: 'before:2026-12-10', now }), []);
});

await check('searchMemories：未知前缀当普通词，词语与过滤可并用', () => {
  const memories = [mem('a'), mem('b', { core: 'nothing' })];
  assert.deepEqual(searchMemories(memories, { query: 'foo:bar' }).map((r) => r.memory.id), ['a']);
  assert.deepEqual(searchMemories(memories, { query: 'Core foo:bar type:decision' }).map((r) => r.memory.id), ['a']);
  assert.deepEqual(searchMemories(memories, { query: 'before:bad date' }), []);
});

function vaultWithStreams() {
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'my-selftest70-'));
  fs.mkdirSync(path.join(vaultPath, 'Daily'), { recursive: true });
  fs.mkdirSync(path.join(vaultPath, 'Projects'), { recursive: true });
  fs.writeFileSync(path.join(vaultPath, 'Daily', '2026-12-18.md'), '- 09:00 [工作] 星图旧版\n- 10:00 [家里] 星图在家\n', 'utf8');
  fs.writeFileSync(path.join(vaultPath, 'Daily', '2026-12-19.md'), '- 11:00 [工作] 星图中版\n', 'utf8');
  fs.writeFileSync(path.join(vaultPath, 'Daily', '2026-12-20.md'), '- 12:00 [工作] 星图新版\n', 'utf8');
  fs.writeFileSync(path.join(vaultPath, 'Projects', '记忆插件.md'), '- 2026-12-18 [工作] 星图上线\n- 2026-12-19 [家里] foo:bar 测试\n', 'utf8');
  return vaultPath;
}

await check('searchStreams：type: 过滤 daily/project', () => {
  const vaultPath = vaultWithStreams();
  try {
    const daily = searchStreams(vaultPath, { query: 'type:daily 星图' });
    assert.ok(daily.ok);
    assert.ok(daily.hits.length >= 3);
    assert.ok(daily.hits.every((hit) => hit.kind === 'daily'));
    const project = searchStreams(vaultPath, { query: 'type:project 星图' });
    assert.ok(project.hits.length >= 1);
    assert.ok(project.hits.every((hit) => hit.kind === 'project'));
  } finally {
    fs.rmSync(vaultPath, { recursive: true, force: true });
  }
});

await check('searchStreams：tag: 匹配行内标签或项目名，未知前缀当普通词', () => {
  const vaultPath = vaultWithStreams();
  try {
    const work = searchStreams(vaultPath, { query: 'tag:工作 星图' });
    assert.ok(work.hits.length > 0);
    assert.ok(work.hits.every((hit) => hit.by === '工作' || hit.kind === 'project'));
    assert.ok(work.hits.some((hit) => hit.kind === 'daily' && hit.by === '工作'));
    const project = searchStreams(vaultPath, { query: 'tag:记忆插件 星图' });
    assert.ok(project.hits.length > 0);
    assert.ok(project.hits.every((hit) => hit.kind === 'project'));
    const home = searchStreams(vaultPath, { query: 'tag:家里 星图' });
    assert.equal(home.hits.length, 1);
    assert.equal(home.hits[0].by, '家里');
    const unknown = searchStreams(vaultPath, { query: 'foo:bar' });
    assert.ok(unknown.hits.length >= 1);
  } finally {
    fs.rmSync(vaultPath, { recursive: true, force: true });
  }
});

await check('searchStreams：before/after 过滤 Daily 文件日期（严格小于/大于）', () => {
  const vaultPath = vaultWithStreams();
  try {
    const result = searchStreams(vaultPath, { query: 'type:daily after:2026-12-18 before:2026-12-20 星图' });
    assert.equal(result.hits.length, 1);
    assert.equal(result.hits[0].date, '2026-12-19');
  } finally {
    fs.rmSync(vaultPath, { recursive: true, force: true });
  }
});

await check('searchStreams：只有过滤器也能搜；空 query 仍拒绝', () => {
  const vaultPath = vaultWithStreams();
  try {
    const typed = searchStreams(vaultPath, { query: 'type:daily' });
    assert.equal(typed.ok, true);
    assert.ok(typed.hits.length >= 4);
    assert.equal(searchStreams(vaultPath, { query: '' }).ok, false);
  } finally {
    fs.rmSync(vaultPath, { recursive: true, force: true });
  }
});

console.log(`\n${fail ? '✗' : '✓'} selftest70：${pass} 通过 / ${fail} 失败`);
if (fail) process.exit(1);
