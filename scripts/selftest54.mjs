// 流水命中行点开看全文：readStreamFile + GET /stream/file + client 里的点击绑定。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

import { readStreamFile } from '../lib/streamsearch.js';
import { createStateHandler } from '../lib/api.js';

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

function vaultWithStreams() {
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-streamfile-'));
  fs.mkdirSync(path.join(vaultPath, 'Daily'), { recursive: true });
  fs.mkdirSync(path.join(vaultPath, 'Projects'), { recursive: true });
  fs.writeFileSync(
    path.join(vaultPath, 'Daily', '2026-11-20.md'),
    ['- 09:10 [工作] 修了星图的拖拽', '- 14:20 [家里] 看了会儿视频', ''].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(vaultPath, 'Projects', '记忆插件.md'), ['- 2026-11-20 [工作] 星图上线了', ''].join('\n'), 'utf8');
  fs.writeFileSync(path.join(vaultPath, 'MEMORY.md'), '不该能读\n', 'utf8');
  return vaultPath;
}

async function withServer(vaultPath, fn) {
  const server = createServer(createStateHandler({ vaultPath }));
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    return await fn(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  await check('读 Daily 文件：返回全文与行数组', () => {
    const vaultPath = vaultWithStreams();
    const result = readStreamFile(vaultPath, 'Daily/2026-11-20.md');
    assert.equal(result.ok, true);
    assert.equal(result.file, 'Daily/2026-11-20.md');
    assert.match(result.text, /修了星图的拖拽/);
    assert.ok(Array.isArray(result.lines) && result.lines.length >= 2);
  });

  await check('读 Projects 文件也行', () => {
    const vaultPath = vaultWithStreams();
    const result = readStreamFile(vaultPath, 'Projects/记忆插件.md');
    assert.equal(result.ok, true);
    assert.match(result.text, /星图上线了/);
  });

  await check('反斜杠路径也能读', () => {
    const vaultPath = vaultWithStreams();
    const result = readStreamFile(vaultPath, 'Daily\\2026-11-20.md');
    assert.equal(result.ok, true);
  });

  await check('只允许 Daily/ 与 Projects/ 下的 md', () => {
    const vaultPath = vaultWithStreams();
    assert.equal(readStreamFile(vaultPath, 'MEMORY.md').ok, false);
    assert.equal(readStreamFile(vaultPath, '../secret.md').ok, false);
    assert.equal(readStreamFile(vaultPath, 'Daily/2026-11-20.txt').ok, false);
  });

  await check('不存在的文件：ok=false 且有提示', () => {
    const vaultPath = vaultWithStreams();
    const result = readStreamFile(vaultPath, 'Daily/2026-12-01.md');
    assert.equal(result.ok, false);
    assert.match(result.message, /没有这个文件/);
  });

  await check('搜索命中带 Daily/ 前缀，能直接喂给 readStreamFile', async () => {
    const { searchStreams } = await import('../lib/streamsearch.js');
    const vaultPath = vaultWithStreams();
    const result = searchStreams(vaultPath, { query: '星图' });
    const hit = result.hits[0];
    assert.match(hit.file, /^(Daily|Projects)\//, `hit.file 应该是相对路径，实际 ${hit.file}`);
    const read = readStreamFile(vaultPath, hit.file);
    assert.equal(read.ok, true);
  });

  await check('GET /stream/file：200 + 全文', async () => {
    const vaultPath = vaultWithStreams();
    await withServer(vaultPath, async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/memory-yuan/stream/file?file=${encodeURIComponent('Daily/2026-11-20.md')}`);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.ok, true);
      assert.match(body.text, /修了星图的拖拽/);
    });
  });

  await check('GET /stream/file 越界：400', async () => {
    const vaultPath = vaultWithStreams();
    await withServer(vaultPath, async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/memory-yuan/stream/file?file=${encodeURIComponent('MEMORY.md')}`);
      assert.equal(response.status, 400);
    });
  });

  await check('client 流水行绑了点击（openStreamFile + cursor)', () => {
    const client = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
    assert.match(client, /const openStreamFile = useCallback/);
    assert.match(client, /onClick: \(\) => openStreamFile\(hit\)/);
    assert.match(client, /streamFileCard/);
    assert.match(client, /\/stream\/file\?file=/);
  });

  console.log(`\n${fail ? '✗' : '✓'} selftest54：${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}

main();
