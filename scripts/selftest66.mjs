/**
 * selftest66 — v0.4.0 第 4 步：事务唯一入口、tx 校验、嵌套防护与异常释放锁。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  TX_INVALID,
  TX_NESTED,
  lockPathOf,
  tryLock,
  verifyTransaction,
  withLock,
  withVaultTransaction,
} from '../lib/lock.js';
import { withVaultBatches } from '../lib/batch.js';
import { createMemory } from '../lib/store.js';
import { loadMemories } from '../lib/vault.js';

function tmpVault() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'my-selftest66-'));
}

test('同步事务：返回值、tx.write、结束即释放锁，之后 tx 失效', () => {
  const vault = tmpVault();
  let captured;
  const result = withVaultTransaction(vault, (tx) => {
    captured = tx;
    assert.equal(verifyTransaction(tx, vault).state, 'open');
    tx.write(path.join(vault, 'Knowledge', 'tx.md'), '事务写入\n');
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(fs.readFileSync(path.join(vault, 'Knowledge', 'tx.md'), 'utf8'), '事务写入\n');
  assert.equal(fs.existsSync(lockPathOf(vault)), false);
  assert.notEqual(captured.state, 'open');
  assert.throws(() => verifyTransaction(captured, vault), (error) => error.code === TX_INVALID);
});

test('异常释放锁，旧 tryLock / 新事务都能继续用', () => {
  const vault = tmpVault();
  assert.throws(
    () => withVaultTransaction(vault, () => {
      throw new Error('事务内失败');
    }),
    /事务内失败/,
  );
  assert.equal(fs.existsSync(lockPathOf(vault)), false);
  const legacy = tryLock(vault, () => 'legacy-ok');
  assert.equal(legacy, 'legacy-ok');
  const again = withVaultTransaction(vault, () => 'tx-ok');
  assert.equal(again, 'tx-ok');
});

test('事务内嵌套 withVaultTransaction 立即 TX_NESTED', () => {
  const vault = tmpVault();
  let nestedCode = null;
  withVaultTransaction(vault, () => {
    try {
      withVaultTransaction(vault, () => 'inner');
    } catch (error) {
      nestedCode = error.code;
    }
  });
  assert.equal(nestedCode, TX_NESTED);
});

test('异步事务一直持锁到 Promise 结算，期间同 vault 事务拒绝嵌套', async () => {
  const vault = tmpVault();
  let innerCode = null;
  let sawLock = false;
  const result = await withVaultTransaction(vault, async (tx) => {
    await Promise.resolve();
    sawLock = fs.existsSync(lockPathOf(vault));
    try {
      withVaultTransaction(vault, () => 'nested');
    } catch (error) {
      innerCode = error.code;
    }
    tx.write(path.join(vault, 'Knowledge', 'async.md'), '异步事务\n');
    return 'async-ok';
  });
  assert.equal(result, 'async-ok');
  assert.equal(sawLock, true);
  assert.equal(innerCode, TX_NESTED);
  assert.equal(fs.existsSync(lockPathOf(vault)), false);
  assert.equal(fs.readFileSync(path.join(vault, 'Knowledge', 'async.md'), 'utf8'), '异步事务\n');
});

test('伪造 tx / 跨 vault tx / 已关闭 tx 一律 TX_INVALID', () => {
  const vault = tmpVault();
  const other = tmpVault();
  const forged = { lockToken: 'fake', vaultPath: vault, state: 'open' };
  assert.throws(() => verifyTransaction(forged, vault), (error) => error.code === TX_INVALID);
  withVaultTransaction(vault, (tx) => {
    assert.throws(() => verifyTransaction(tx, other), (error) => error.code === TX_INVALID);
    tx.write(path.join(vault, 'Knowledge', 'real.md'), '真实事务写\n');
  });
  assert.equal(fs.readFileSync(path.join(vault, 'Knowledge', 'real.md'), 'utf8'), '真实事务写\n');
});

test('store 写入传 tx 时不嵌套取锁，能连续创建并保持事务有效', () => {
  const vault = tmpVault();
  const out = withVaultTransaction(vault, (tx) => {
    const a = createMemory({
      vaultPath: vault, title: '事务创建一', type: 'knowledge', content: '第一条正文。', tx,
    });
    const b = createMemory({
      vaultPath: vault, title: '事务创建二', type: 'knowledge', content: '第二条正文。', tx,
    });
    return { a, b };
  });
  assert.equal(out.a.ok, true, out.a.message);
  assert.equal(out.b.ok, true, out.b.message);
  assert.equal(loadMemories(vault).length, 2);
  assert.equal(fs.existsSync(lockPathOf(vault)), false);
});

test('旧 withLock 路径保持可用，与事务路径共存', () => {
  const vault = tmpVault();
  const value = withLock(vault, () => 'old');
  assert.equal(value, 'old');
  assert.equal(fs.existsSync(lockPathOf(vault)), false);
});

test('批量分批：按条数上限拆成多个事务，每条 tx 都有效，结束后锁已释放', () => {
  const vault = tmpVault();
  const seen = [];
  const batches = withVaultBatches(
    vault,
    [1, 2, 3, 4, 5],
    (item, tx) => {
      assert.equal(verifyTransaction(tx, vault).state, 'open');
      seen.push(item);
    },
    { maxItems: 2, pauseMs: 1 },
  );
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  assert.equal(batches.length, 3);
  assert.deepEqual(batches.map((b) => b.items), [2, 2, 1]);
  assert.equal(fs.existsSync(lockPathOf(vault)), false);
});

test('批量分批：单条超过字节上限也照常在本批做完，不会卡死', () => {
  const vault = tmpVault();
  const seen = [];
  const batches = withVaultBatches(
    vault,
    [{ bytes: 10, n: 1 }, { bytes: 2, n: 2 }, { bytes: 2, n: 3 }],
    (item) => seen.push(item.n),
    { maxBytes: 5, pauseMs: 1 },
  );
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches.map((b) => b.items), [1, 2]);
  assert.equal(fs.existsSync(lockPathOf(vault)), false);
});
