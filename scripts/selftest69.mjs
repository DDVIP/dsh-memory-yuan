/**
 * 自测 69：近期块（可选，默认关闭；§6）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildRecentPlan, isRecentEligible, recentConfigOf, selectRecent } from '../lib/recent.js';
import { estimateTokens } from '../domain/recall.js';
import { readInjection, readHits, writeInjection } from '../lib/snapshot.js';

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

const NOW = new Date('2026-12-20T12:00:00+08:00');
function mem(id, over = {}) {
  return {
    id,
    type: 'decision',
    status: 'verified',
    lifecycle: 'active',
    trust: 'verified',
    title: `Title ${id}`,
    tags: [`tag-${id}`],
    importance: 80,
    pinned: false,
    occurred_at: '2026-12-19T10:00:00+08:00',
    created_at: '2026-12-19T10:00:00+08:00',
    updated: '2026-12-19T10:00:00+08:00',
    expires: '',
    core: `Core of ${id}`,
    body: '',
    ...over,
  };
}
const ctx = (session, ...texts) => ({
  agent: {
    session: {
      header: { id: session },
      eventsSnapshot: texts.map((text) => ({ type: 'user/message', data: { content: [{ type: 'text', text }] } })),
    },
  },
});

console.log('近期块');

await check('recentConfigOf：默认关闭，可读 inject.recentBlock 与 inject.budgetTokens', () => {
  const base = recentConfigOf({});
  assert.equal(base.enabled, false);
  assert.equal(base.budgetTokens, 4000);
  assert.equal(base.maxItems, 5);
  assert.equal(base.maxTokens, 600);
  const custom = recentConfigOf({ inject: { budgetTokens: 1200, recentBlock: { enabled: true, maxItems: 2, maxTokens: 100, windowDays: 3, maxCoreChars: 10 } } });
  assert.equal(custom.enabled, true);
  assert.equal(custom.budgetTokens, 1200);
  assert.equal(custom.maxItems, 2);
  assert.equal(custom.maxTokens, 100);
  assert.equal(custom.windowDays, 3);
  assert.equal(custom.maxCoreChars, 10);
});

await check('isRecentEligible：类型/信任/生命周期/时间窗口/未来时间', () => {
  assert.equal(isRecentEligible(mem('ok'), { now: NOW }), true);
  assert.equal(isRecentEligible(mem('knowledge', { type: 'knowledge' }), { now: NOW }), false);
  assert.equal(isRecentEligible(mem('cand', { trust: 'candidate' }), { now: NOW }), false);
  assert.equal(isRecentEligible(mem('pinned', { type: 'preference', pinned: true }), { now: NOW }), true);
  assert.equal(isRecentEligible(mem('old', { occurred_at: '', created_at: '2026-12-01T00:00:00+08:00' }), { now: NOW }), false);
  assert.equal(isRecentEligible(mem('future', { occurred_at: '2026-12-25T00:00:00+08:00' }), { now: NOW }), true);
  assert.equal(isRecentEligible(mem('archived', { lifecycle: 'archived' }), { now: NOW }), false);
  assert.equal(isRecentEligible(mem('expired', { expires: '2026-12-19' }), { now: NOW }), false);
});

await check('selectRecent：按分数排序、排除 L0、只看当前用户点名', () => {
  const a = mem('mem-a1', { occurred_at: '2026-12-20T12:00:00+08:00', importance: 0 });
  const b = mem('mem-b1', { occurred_at: '2026-12-20T12:00:00+08:00', importance: 100 });
  const c = mem('mem-c1', { occurred_at: '2026-12-19T12:00:00+08:00', importance: 100, type: 'preference' });
  const rows = selectRecent([a, b, c], ctx('s1', '随便说'), { now: NOW, l0Ids: ['mem-b1'] });
  assert.deepEqual(rows.map((row) => row.memory.id), ['mem-c1', 'mem-a1']);
  const oldText = ctx('s1', 'Title mem-c1', '完全没有点名');
  assert.equal(selectRecent([a, c], ctx('s1', '完全没有点名'), { now: NOW, onlyExplicit: true }).length, 0);
  const explicit = selectRecent([a, c], ctx('s1', '请再看 Title mem-c1'), { now: NOW, onlyExplicit: true });
  assert.deepEqual(explicit.map((row) => row.memory.id), ['mem-c1']);
  assert.deepEqual(selectRecent([c], oldText, { now: NOW, onlyExplicit: true }).map((row) => row.memory.id), []);
});

await check('buildRecentPlan：默认关闭，不注入也不写 recentSeen', () => {
  const plan = buildRecentPlan({ memories: [mem('mem-a1')], context: ctx('s1', 'hi'), options: {}, now: NOW });
  assert.equal(plan.enabled, false);
  assert.equal(plan.text, '');
  assert.equal(plan.recentSeen, undefined);
  assert.deepEqual(plan.rows, []);
});

await check('buildRecentPlan：同会话首轮注入一次，次轮不重复；换会话重新注入', () => {
  const options = { enabled: true };
  const memories = [mem('mem-a1'), mem('mem-b1')];
  const first = buildRecentPlan({ memories, context: ctx('s1', 'hello'), options, budgetTokens: 4000, now: NOW });
  assert.equal(first.rows.length, 2);
  assert.equal(first.tokens, estimateTokens(first.text));
  assert.ok(first.tokens <= 600);
  assert.deepEqual(first.recentSeen.sort(), ['mem-a1', 'mem-b1']);

  const second = buildRecentPlan({ memories, context: ctx('s1', 'hello again'), previous: { session: 's1', recentSeen: ['mem-a1', 'mem-b1'] }, options, budgetTokens: 4000, now: NOW });
  assert.equal(second.attempted, true);
  assert.equal(second.text, '');
  assert.equal(second.rows.length, 0);
  assert.deepEqual(second.recentSeen.sort(), ['mem-a1', 'mem-b1']);

  const other = buildRecentPlan({ memories, context: ctx('s2', 'hello'), previous: { session: 's1', recentSeen: ['mem-a1', 'mem-b1'] }, options, budgetTokens: 4000, now: NOW });
  assert.equal(other.rows.length, 2);
  assert.equal(other.attempted, false);
});

await check('buildRecentPlan：已尝试会话显式点名可再注入；新条目未点名不自动出现', () => {
  const options = { enabled: true };
  const memories = [mem('mem-a1', { title: 'Alpha Title' }), mem('mem-b1')];
  const previous = { session: 's1', recentSeen: ['mem-a1'] };
  const explicit = buildRecentPlan({ memories, context: ctx('s1', '请再讲 Alpha Title'), previous, options, budgetTokens: 4000, now: NOW });
  assert.deepEqual(explicit.rows.map((row) => row.memory.id), ['mem-a1']);
  const newItem = buildRecentPlan({ memories, context: ctx('s1', 'hi'), previous, options, budgetTokens: 4000, now: NOW });
  assert.equal(newItem.rows.length, 0);
  assert.deepEqual(newItem.recentSeen, ['mem-a1']);
});

await check('buildRecentPlan：预算按 estimateTokens 算，不足则少装或不装', () => {
  const memories = [mem('mem-a1'), mem('mem-b1'), mem('mem-c1')];
  const tight = buildRecentPlan({ memories, context: ctx('s1', 'hi'), options: { enabled: true }, l0Text: '中'.repeat(5900), budgetTokens: 4000, now: NOW });
  assert.ok(tight.tokens <= 460, `tokens=${tight.tokens}`);
  assert.ok(tight.text.length < 500);
  const noRoom = buildRecentPlan({ memories, context: ctx('s1', 'hi'), options: { enabled: true }, l0Text: '中'.repeat(7000), budgetTokens: 4000, now: NOW });
  assert.equal(noRoom.text, '');
  assert.equal(noRoom.rows.length, 0);
});

await check('buildRecentPlan：无 session 不注入，也不记 recentSeen', () => {
  const plan = buildRecentPlan({ memories: [mem('mem-a1')], context: { agent: { session: { eventsSnapshot: [] } } }, options: { enabled: true }, now: NOW });
  assert.equal(plan.sessionMissing, true);
  assert.equal(plan.text, '');
  assert.equal(plan.recentSeen, undefined);
});

await check('writeInjection：扩展 recent/recentSeen/tokens，hitL1 仍只记首次 L1', () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'my-selftest69-'));
  try {
    writeInjection({
      vaultPath: vault,
      session: 's1',
      l1Seen: ['l1'],
      recentSeen: ['r1'],
      recent: [{ id: 'r1', type: 'decision', title: 'R1', importance: 80, score: 0.9 }],
      tokens: { l0: 10, recent: 20, l1: 30, budget: 4000 },
      l1: [{ id: 'l1' }],
      hitL1: [{ id: 'l1' }],
      chars: { l0: 100, recent: 50, l1: 200, budget: 4000 },
    });
    const snap = readInjection(vault);
    assert.deepEqual(snap.recentSeen, ['r1']);
    assert.equal(snap.recent.length, 1);
    assert.equal(snap.tokens.recent, 20);
    assert.equal(snap.chars.recent, 50);
    assert.equal(readHits(vault).l1.hits, 1);
    assert.equal(readHits(vault).r1, undefined);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

console.log(`\n${fail ? '✗' : '✓'} selftest69：${pass} 通过 / ${fail} 失败`);
if (fail) process.exit(1);
