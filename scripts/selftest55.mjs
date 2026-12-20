import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

import {
  UI_RANGES,
  clearUiSetting,
  effectiveUiOptions,
  readUiSettings,
  writeUiSettings,
} from '../lib/uiprefs.js';
import { createStateHandler } from '../lib/api.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-yuan-ui-'));

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`    ${error?.message ?? error}`);
  }
}

function freshVault() {
  return fs.mkdtempSync(path.join(root, 'vault-'));
}

console.log('selftest55：界面设置（星图聚团阈值）');

await check('空库：读出来是空对象', () => {
  const vaultPath = freshVault();
  assert.deepEqual(readUiSettings(vaultPath), {});
});

await check('写一项：落盘、读回来一致', () => {
  const vaultPath = freshVault();
  const result = writeUiSettings(vaultPath, { clusterLimit: 500 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.settings, { clusterLimit: 500 });
  assert.deepEqual(readUiSettings(vaultPath), { clusterLimit: 500 });
  const file = path.join(vaultPath, '.dsh-memory', 'ui.json');
  assert.equal(fs.existsSync(file), true);
});

await check('越界拒绝：20 以下不写', () => {
  const vaultPath = freshVault();
  const result = writeUiSettings(vaultPath, { clusterLimit: 5 });
  assert.equal(result.ok, false);
  assert.match(result.message, /20–2000/);
  assert.deepEqual(readUiSettings(vaultPath), {});
});

await check('非数字拒绝', () => {
  const vaultPath = freshVault();
  const result = writeUiSettings(vaultPath, { clusterLimit: 'abc' });
  assert.equal(result.ok, false);
});

await check('不认识的设置名不写', () => {
  const vaultPath = freshVault();
  const result = writeUiSettings(vaultPath, { nope: 1 });
  assert.equal(result.ok, false);
});

await check('清掉一项：恢复默认 200', () => {
  const vaultPath = freshVault();
  writeUiSettings(vaultPath, { clusterLimit: 800 });
  const cleared = clearUiSetting(vaultPath, 'clusterLimit');
  assert.equal(cleared.ok, true);
  assert.deepEqual(effectiveUiOptions(vaultPath), { clusterLimit: 200 });
});

await check('effectiveUiOptions：有覆盖用覆盖', () => {
  const vaultPath = freshVault();
  writeUiSettings(vaultPath, { clusterLimit: 120 });
  assert.equal(effectiveUiOptions(vaultPath).clusterLimit, 120);
});

await check('坏文件当作没设', () => {
  const vaultPath = freshVault();
  const dir = path.join(vaultPath, '.dsh-memory');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ui.json'), '{ 坏 json');
  assert.deepEqual(readUiSettings(vaultPath), {});
});

await check('GET /ui：返回范围与当前值', async () => {
  const vaultPath = freshVault();
  writeUiSettings(vaultPath, { clusterLimit: 300 });
  const handler = createStateHandler({ vaultPath });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/memory-yuan/ui`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.ranges.clusterLimit.slice(0, 2), [20, 2000]);
    assert.equal(body.settings.clusterLimit, 300);
  } finally {
    server.close();
  }
});

await check('POST /ui：改一项、清一项', async () => {
  const vaultPath = freshVault();
  const handler = createStateHandler({ vaultPath });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    let res = await fetch(`http://127.0.0.1:${port}/memory-yuan/ui`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clusterLimit: 260 }),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).settings.clusterLimit, 260);

    res = await fetch(`http://127.0.0.1:${port}/memory-yuan/ui`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clusterLimit: '' }),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).settings.clusterLimit, undefined);
  } finally {
    server.close();
  }
});

await check('POST /ui：越界 400', async () => {
  const vaultPath = freshVault();
  const handler = createStateHandler({ vaultPath });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/memory-yuan/ui`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clusterLimit: 99999 }),
    });
    assert.equal(res.status, 400);
  } finally {
    server.close();
  }
});

await check('client 里有星图设置块与阈值读取', () => {
  const text =
    fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8') +
    '\n' +
    fs.readFileSync(new URL('../lib/client.graph.js', import.meta.url), 'utf8');
  assert.ok(text.includes("const graphSettingsBlock = h("), '缺设置块');
  assert.ok(text.includes('loadUiPrefs'), '缺 loadUiPrefs');
  assert.ok(text.includes('data.nodes.length > clusterLimit'), '缺阈值读取');
  assert.ok(text.includes('clusterLimit: uiDraft'), '缺保存字段');
});

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${failed === 0 ? '✓' : '✗'} selftest55：${passed} 通过 / ${failed} 失败`);
if (failed) process.exit(1);
