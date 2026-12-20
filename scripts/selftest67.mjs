/**
 * 自测 67：L1 会话级去重与首次 hits 口径（v0.4.0 §6）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { selectL1, isExplicitlyMentioned, previousL1Seen, collectCurrentUserTexts } from '../lib/l1.js';
import { writeInjection, readInjection, readHits } from '../lib/snapshot.js';

const results = [];
async function check(name, fn) {
  try { await fn(); results.push({ ok: true }); console.log('  ✓ ' + name); }
  catch (error) { results.push({ ok: false }); console.log('  ✗ ' + name + '\n    ' + (error?.message ?? error)); }
}

const memory = {
  id: 'mem_dedup_a', type: 'knowledge', status: 'verified', lifecycle: 'active', trust: 'verified',
  title: 'Dedup Sample Long Title', tags: ['deduptag'], importance: 80, pinned: false,
  updated: '2026-12-19 12:00:00', reads: 0, expires: '', core: 'Alpha core about caching.', body: 'Alpha body',
};
const ctx = (...texts) => ({ agent: { session: { eventsSnapshot: texts.map((text) => ({ type: 'user/message', data: { content: [{ type: 'text', text }] } })) } } });

console.log('L1 会话去重与 hits');

await check('previousL1Seen：同会话继承，换会话/无会话清空，旧快照回退 l1 ids', () => {
  assert.deepEqual(previousL1Seen({ session: 's1', l1Seen: ['a', 'a', 'b'] }, 's1'), ['a', 'b']);
  assert.deepEqual(previousL1Seen({ session: 's1', l1Seen: ['a', 'b'] }, 's2'), []);
  assert.deepEqual(previousL1Seen({ session: 's1', l1Seen: ['a'] }, ''), []);
  assert.deepEqual(previousL1Seen({ session: 's1', l1: [{ id: 'x' }, { id: 'y' }] }, 's1'), ['x', 'y']);
});

await check('isExplicitlyMentioned：title/tag/id 都能点名', () => {
  assert.equal(isExplicitlyMentioned(memory, ['please dedup sample long title']), true);
  assert.equal(isExplicitlyMentioned(memory, ['deduptag']), true);
  assert.equal(isExplicitlyMentioned(memory, ['mem_dedup_a']), true);
  assert.equal(isExplicitlyMentioned(memory, ['dedup sample']), false);
});

await check('selectL1：已注入条目默认剔出，用户本轮点名才允许再入', () => {
  const seen = new Set([memory.id]);
  assert.equal(selectL1([memory], ctx('dedup sample'), { seenIds: seen }).rows.length, 0);
  assert.equal(selectL1([memory], ctx('dedup sample mem_dedup_a'), { seenIds: seen }).rows.length, 1);
  assert.equal(selectL1([memory], ctx('dedup sample deduptag'), { seenIds: seen }).rows.length, 1);
});

await check('selectL1：只有本轮用户消息算显式点名（旧轮提到不算）', () => {
  const seen = new Set([memory.id]);
  const context = ctx('deduptag', 'dedup sample');
  assert.deepEqual(collectCurrentUserTexts(context), ['dedup sample']);
  assert.equal(selectL1([memory], context, { seenIds: seen }).rows.length, 0);
});

await check('writeInjection：存 session/l1Seen，hits 只统计传入的首次命中', () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'my-selftest67-'));
  try {
    writeInjection({ vaultPath: vault, session: 's1', l1Seen: ['mem_dedup_a'], l1: [{ id: 'mem_dedup_a' }], hitL1: [{ id: 'mem_dedup_a' }] });
    let snap = readInjection(vault);
    assert.equal(snap.session, 's1');
    assert.deepEqual(snap.l1Seen, ['mem_dedup_a']);
    assert.equal(readHits(vault).mem_dedup_a.hits, 1);

    writeInjection({ vaultPath: vault, session: 's1', l1Seen: ['mem_dedup_a'], l1: [{ id: 'mem_dedup_a' }], hitL1: [] });
    assert.equal(readHits(vault).mem_dedup_a.hits, 1);

    writeInjection({ vaultPath: vault, session: 's2', l1Seen: ['mem_dedup_a'], l1: [{ id: 'mem_dedup_a' }], hitL1: [{ id: 'mem_dedup_a' }] });
    assert.equal(readHits(vault).mem_dedup_a.hits, 2);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.ok).length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' 项通过');
if (failed) process.exit(1);
