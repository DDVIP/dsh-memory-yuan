/**
 * 批量事务分批器（v0.4.0 第 4 步）。
 *
 * 规则（设计 §4.2）：每批 ≤100 条 / ≤4 MB / 单批持锁目标约 200 ms；
 * 计时只在条目边界检查，单条本身超限也照常做完；批间停 10ms 才继续下一批。
 * 唯一取锁入口仍是 withVaultTransaction。
 */
import { withVaultTransaction } from './lock.js';

export const BATCH_LIMITS = Object.freeze({
  maxItems: 100,
  maxBytes: 4 * 1024 * 1024,
  targetMs: 200,
  pauseMs: 10,
});

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 估算一个条目占用的字节数；Buffer 按实际长度，对象按可统计的 size/buffer 或 JSON 文本。 */
export function itemBytes(value) {
  if (typeof value === 'string') return Buffer.byteLength(value);
  if (Buffer.isBuffer(value)) return value.length;
  if (value && typeof value === 'object') {
    if (Buffer.isBuffer(value.buffer)) return value.buffer.length;
    if (Number.isFinite(value.bytes)) return Math.max(0, value.bytes);
    if (Number.isFinite(value.size)) return Math.max(0, value.size);
    try {
      return Buffer.byteLength(JSON.stringify(value));
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * 逐批在事务里处理 items。work(item, tx) 可直接改外部累加器；返回值不汇总。
 * 返回每批 { items, bytes, ms } 供调用方记录实际耗时。
 */
export function withVaultBatches(vaultPath, items, work, options = {}) {
  const limits = { ...BATCH_LIMITS, ...options };
  const list = Array.isArray(items) ? items : [];
  const batches = [];
  let cursor = 0;
  while (cursor < list.length) {
    let count = 0;
    let bytes = 0;
    let elapsed = 0;
    withVaultTransaction(vaultPath, (tx) => {
      const start = Date.now();
      while (cursor < list.length) {
        const item = list[cursor];
        const size = itemBytes(item);
        if (count > 0 && (count >= limits.maxItems || bytes + size > limits.maxBytes)) break;
        work(item, tx);
        cursor += 1;
        count += 1;
        bytes += size;
        elapsed = Date.now() - start;
        if (count >= limits.maxItems || bytes >= limits.maxBytes || elapsed >= limits.targetMs) break;
      }
    });
    batches.push({ items: count, bytes, ms: elapsed });
    if (cursor < list.length) sleepSync(limits.pauseMs);
  }
  return batches;
}
