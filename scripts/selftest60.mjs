/**
 * selftest60：body 上限能真正返回 413（第三轮审查 P2）
 *
 * 之前 readBody 在超限时 reject 后立刻 req.destroy()，连接先被切断，
 * 客户端只看到 ECONNRESET，看不到 413。现在改成「超限后不再累积、让请求自然结束」。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { createStateHandler } from '../lib/api.js';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function tempVault() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'memory-body-'));
}

async function withServer(vaultPath, fn) {
  const server = createServer(createStateHandler({ vaultPath }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    return await fn(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  console.log('selftest60 body 上限返回 413');

  await check('超过 256KB 的 POST → 413 且带 error 文案（不是连接重置）', async () => {
    const vaultPath = tempVault();
    await withServer(vaultPath, async (port) => {
      const big = 'x'.repeat(300 * 1024);
      let response;
      let error = null;
      try {
        response = await fetch(`http://127.0.0.1:${port}/memory-yuan/l1`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ topic: big }),
        });
      } catch (thrown) {
        error = thrown;
      }
      assert.equal(error, null, `连接被切断了：${error?.message ?? ''}`);
      assert.equal(response.status, 413);
      const payload = await response.json();
      assert.match(String(payload.error ?? ''), /请求体太大|256/);
    });
  });

  await check('正常大小的 POST 仍然 200', async () => {
    const vaultPath = tempVault();
    await withServer(vaultPath, async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/memory-yuan/l1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ maxItems: 5 }),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.ok, true);
    });
  });

  console.log(`selftest60 通过 ${passed} 项`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
