/**
 * selftest71 — v0.4.3 第 7 步：星图 chunk 加载与只读「体检」页签。
 * 既看源码契约，也防止以后把只读页签误改成写操作。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const entry = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const graph = fs.readFileSync(new URL('../lib/client.graph.js', import.meta.url), 'utf8');

test('入口通过 __ModuleLoader__ 声明并同步 require 第二文件', () => {
  assert.match(entry, /deps:\s*\['\.\/client\.graph\.js'\]/);
  assert.match(entry, /require\('\.\/client\.graph\.js'\)\.createGraphModule\(/);
  assert.match(graph, /chunk:\s*'client\.graph\.js'/);
  assert.match(graph, /exports\.createGraphModule\s*=\s*function createGraphModule/);
});

test('星图体检页签复用 memory_review 五组单子，只读不写', () => {
  assert.match(graph, /request\('\/review'\)/);
  assert.match(graph, /const renderReviewView\s*=\s*\(\)\s*=>/);
  const reviewBlock = graph.slice(graph.indexOf('const renderReviewView = () => {'));
  for (const label of ['快忘了的', '可能没用', '可能重复', '已确认没出处', '已过期']) {
    assert.ok(reviewBlock.includes(label), `体检页签缺少「${label}」组`);
  }
  assert.match(reviewBlock, /体检 · 只读/);
  assert.match(graph, /focusFromReview/);
});
