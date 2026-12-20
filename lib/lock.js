/**
 * 跨进程短时文件锁（带所有权校验）。
 *
 * 背景：同一个 vault 有两个写入方（家里渊 / 工作渊），两边各持一份索引快照，
 * 同一时刻改同一个文件会互相覆盖。mkdir() 在 Windows 与 POSIX 上都是原子的，
 * 用它当锁：拿到目录就进临界区，退出时删掉。
 *
 * 纪律（第二轮审查 F2-01 / F2-02 之后）：
 *   - 只包「写盘 + 改索引」这段，别把模型调用、读记忆包进来；
 *   - 超时给短一点（默认 2 秒），拿不到就报 LOCK_TIMEOUT，别无限等；
 *   - **锁不可用时拒绝写入**（LOCK_UNAVAILABLE），不再静默降级——日志拦不住并发覆盖；
 *   - 每把锁写 owner.json（token + pid + createdAt），释放前必须校验 token，
 *     避免「A 被判僵死、B 接手，A 醒来把 B 的锁删了」这种互斥被破坏的情况；
 *   - 回收僵死锁：先读 owner，只有 pid 已死或确实是过期无主锁才原子 rename 到 reclaim，
 *     rename 后再复核一次 owner/年龄；活着的锁绝不先挪走（否则会和 owner 的 release 竞态）；
 *   - 不支持跨机器共享同一个 vault（pid 检查跨机器无意义，见 DESIGN_DECISIONS.md）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { writeFileAtomic } from '../infrastructure/vault-store.js';

export const LOCK_TIMEOUT = 'LOCK_TIMEOUT';
export const LOCK_UNAVAILABLE = 'LOCK_UNAVAILABLE';
export const TX_INVALID = 'TX_INVALID';
export const TX_NESTED = 'TX_NESTED';

/** 本进程已持锁的 lock 路径：嵌套调用直接执行，避免同进程自己把自己锁死。 */
const heldInProcess = new Set();

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function newToken() {
  return `${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`;
}

function ownerPathOf(lockPath) {
  return path.join(lockPath, 'owner.json');
}

function readOwner(lockPath) {
  return readOwnerState(lockPath).owner;
}

/**
 * 读 owner，并区分「文件不存在」和「文件存在但读不懂」（第六轮审查 P3-02）。
 *
 * 两者不能等价：不存在说明是一把没有所有权凭据的锁（旧版插件建的、或崩在写 owner 之前），
 * 只能按 mtime 判断；解析不了则可能是别人正在写 owner 的中间态、或磁盘出错——
 * 当成「还有主」保守对待，不自动回收。
 */
function readOwnerState(lockPath) {
  let text;
  try {
    text = fs.readFileSync(ownerPathOf(lockPath), 'utf8');
  } catch (error) {
    return { state: error?.code === 'ENOENT' ? 'none' : 'bad', owner: null };
  }
  try {
    const owner = JSON.parse(text);
    return owner && typeof owner === 'object' ? { state: 'ok', owner } : { state: 'bad', owner: null };
  } catch {
    return { state: 'bad', owner: null };
  }
}

/** 同一台机器上判断 pid 是否还活着（EPERM 说明进程存在但没权限，也算活着）。 */
function isPidAlive(pid) {
  const number = Number(pid);
  if (!Number.isInteger(number) || number <= 0) return false;
  try {
    process.kill(number, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * 锁机制不可用时的诊断记录（只留痕，不再据此降级放行）。
 * 写到 <vault>/.dsh-memory/lock-degraded.log（超过 64KB 截断重建），同时打到 stderr。
 */
function noteDegraded(vaultPath, reason) {
  const line = `${new Date().toISOString()} ${vaultPath} ${String(reason).slice(0, 200)}`;
  try {
    console.warn(`[memory-yuan] 锁不可用：${line}`);
  } catch {
    // stderr 写不出去也不能拦主流程
  }
  try {
    const file = path.join(vaultPath, '.dsh-memory', 'lock-degraded.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const stat = fs.existsSync(file) ? fs.statSync(file) : null;
    if (stat && stat.size > 64 * 1024) {
      fs.writeFileSync(file, `${line}\n`, 'utf8');
      return;
    }
    fs.appendFileSync(file, `${line}\n`, 'utf8');
  } catch {
    // 留痕失败也不能拦写盘
  }
}

function lockPathOf(vaultPath) {
  return path.join(vaultPath, '.dsh-memory', 'lock');
}

function unavailable(message) {
  const error = new Error(message);
  error.code = LOCK_UNAVAILABLE;
  return error;
}

/**
 * 尝试回收僵死锁。
 * @returns {{reclaimed: boolean, owner?: object|null}}
 */
function tryReclaim(lockPath, staleMs) {
  // 先只读检查，别急着把别人的锁 rename 走。
  // 曾经这里直接 rename 再看 owner：持锁方正好 release 时 rename 会 ENOENT 并直接返回，
  // 随后我们把旧锁放回去，留下一把 owner 是活 pid 的锁，直到 2s 超时都没人解。
  let preStat;
  try {
    preStat = fs.statSync(lockPath);
  } catch {
    return { reclaimed: false };
  }
  const preState = readOwnerState(lockPath);
  const preOwner = preState.owner;
  const preAge = Date.now() - preStat.mtimeMs;
  if (preOwner) {
    if (isPidAlive(preOwner.pid)) return { reclaimed: false, owner: preOwner };
  } else if (preState.state === 'bad') {
    return { reclaimed: false, owner: null };
  } else if (preAge < staleMs) {
    return { reclaimed: false, owner: null };
  }

  const reclaim = `${lockPath}.reclaim.${newToken()}`;
  let moved = false;
  try {
    fs.renameSync(lockPath, reclaim);
    moved = true;
    const afterState = readOwnerState(reclaim);
    const ownerState = afterState.state;
    const owner = afterState.owner;
    let stat = null;
    try {
      stat = fs.statSync(reclaim);
    } catch {
      stat = null;
    }
    const age = stat ? Date.now() - stat.mtimeMs : Number.POSITIVE_INFINITY;
    // 判定规则（第四轮审查 P1-01 之后）：
    //   - 有 owner 且 pid 还活着 → **绝不回收**（哪怕 mtime 早就过期）。
    //     之前「活着但超过 stale 就回收」会让 A 的锁被 B 抢走，A 释放时可能把 B 的新锁挪走；
    //     普通文件系统没有「仅当 owner 仍是 A 才 rename」的原子语义，这个窗口关不掉，只能不制造它。
    //     真卡死的活进程会走 LOCK_TIMEOUT 报错，人工删 .dsh-memory/lock 即可恢复。
    //   - 有 owner 但 pid 已经不在了 → 崩死留下的，立刻回收；
    //   - 没有 owner（旧版插件或崩在写 owner 之前）→ 只能看 mtime，沿用旧行为。
    let keep = false;
    if (owner) {
      keep = isPidAlive(owner.pid);
    } else if (ownerState === 'bad') {
      // owner 存在但读不懂：保守当「还有主」，不回收（卡死交给超时 + 人工删锁）。
      keep = true;
    } else {
      keep = age < staleMs;
    }
    if (keep) {
      // Linux 的 rename 在目标为空目录时会**直接替换**：如果我们这段时间里别人已经 mkdir 重建了锁，
      // 把 reclaim 放回去会把别人的锁换成这份带旧 owner 的目录（CI 上真的撞出过 owner EEXIST）。
      // 所以先确认 lockPath 不存在，再放回；存在就丢掉 reclaim。
      if (fs.existsSync(lockPath)) {
        try {
          fs.rmSync(reclaim, { recursive: true, force: true });
        } catch {
          // 删不掉也不影响：锁还在别人手里
        }
        return { reclaimed: false, owner };
      }
      try {
        fs.renameSync(reclaim, lockPath);
      } catch {
        // 放不回去说明又有人抢先建了，锁仍然存在，继续等
      }
      return { reclaimed: false, owner };
    }
    fs.rmSync(reclaim, { recursive: true, force: true });
    return { reclaimed: true, owner };
  } catch {
    if (moved) {
      try {
        fs.renameSync(reclaim, lockPath);
      } catch {
        // 同上
      }
    }
    return { reclaimed: false };
  }
}

/** 取锁（含 owner 与僵死锁回收）；调用方负责最终 releaseLock。 */
function acquireLock(vaultPath, { timeoutMs = 2000, pollMs = 20, staleMs = 30000 } = {}) {
  if (!vaultPath) throw new Error('withLock 缺少 vaultPath');
  const lockPath = lockPathOf(vaultPath);
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  } catch (error) {
    noteDegraded(vaultPath, `建不出锁目录：${error?.message ?? error}`);
    throw unavailable(`无法初始化记忆锁，已拒绝写入：${error?.message ?? error}`);
  }

  const token = newToken();
  const start = Date.now();
  const timeUp = () => {
    const lockError = new Error(`另一个写入方正在写（锁 ${lockPath}），等了 ${timeoutMs}ms 还没释放`);
    lockError.code = LOCK_TIMEOUT;
    return lockError;
  };
  const writeOwner = () => {
    // wx：目录是刚 mkdir 出来的，不该有 owner；真有说明状态不对，别覆盖。
    const fd = fs.openSync(ownerPathOf(lockPath), 'wx');
    try {
      fs.writeSync(fd, JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
    } finally {
      fs.closeSync(fd);
    }
  };
  for (;;) {
    try {
      fs.mkdirSync(lockPath);
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        // 锁机制本身不可用（权限 / 只读盘）：拒绝写入，不再静默降级。
        noteDegraded(vaultPath, `建锁失败：${error?.message ?? error}`);
        throw unavailable(`无法创建记忆锁，已拒绝写入：${error?.message ?? error}`);
      }
      const result = tryReclaim(lockPath, staleMs);
      if (result.reclaimed) {
        // 僵死锁已清掉，立刻重试一次（下一轮 mkdir）
        try {
          fs.mkdirSync(lockPath);
          writeOwner();
          break;
        } catch (inner) {
          if (inner?.code === 'EEXIST') {
            // 目录里已经有别人的 owner：让出后继续等
            sleepSync(pollMs);
            if (Date.now() - start >= timeoutMs) throw timeUp();
            continue;
          }
          throw inner;
        }
      }
      if (Date.now() - start >= timeoutMs) throw timeUp();
      sleepSync(pollMs);
      continue;
    }
    // mkdir 成功：立刻写 owner 才是「真正拿到锁」。
    try {
      writeOwner();
      break;
    } catch (error) {
      if (error?.code === 'EEXIST') {
        // 目录里已经有别人的 owner：说明这把锁不是我们的（回收/重建竞态），让出重试。
        sleepSync(pollMs);
        if (Date.now() - start >= timeoutMs) throw timeUp();
        continue;
      }
      noteDegraded(vaultPath, `写 owner 失败：${error?.message ?? error}`);
      try {
        fs.rmSync(lockPath, { recursive: true, force: true });
      } catch {
        // 回滚失败也不影响下面抛错
      }
      throw unavailable(`锁目录建出来了但写不进 owner，已拒绝写入：${error?.message ?? error}`);
    }
  }

  return { lockPath, token };
}

/**
 * 在锁里跑 fn。返回 fn 的返回值。
 * 拿不到锁时抛 Error（code = 'LOCK_TIMEOUT'）；锁机制不可用时抛 LOCK_UNAVAILABLE（拒绝写入）。
 */
export function withLock(vaultPath, fn, options = {}) {
  if (!vaultPath) throw new Error('withLock 缺少 vaultPath');
  const lockPath = lockPathOf(vaultPath);
  // 同一进程里已经拿着这把锁（例如 tools 包了整段写、store 内部又包一层）：
  // mkdir 会 EEXIST 然后自己等自己到超时，所以这里直接放行。
  if (heldInProcess.has(lockPath)) return fn();
  const { token } = acquireLock(vaultPath, options);
  heldInProcess.add(lockPath);
  try {
    return fn();
  } finally {
    heldInProcess.delete(lockPath);
    releaseLock(lockPath, token);
  }
}

/**
 * 释放自己的锁。
 *
 * 为什么不是「读 owner → 删目录」两步：
 * 读和删之间有个窗口——如果这期间锁被判僵死、别人接手并重建，我们的 rmSync 就会删掉别人的锁。
 * 所以改成双检 + 原子改名：
 *   1) 先读一次 owner，token 不对就什么都不做；
 *   2) 把锁目录原子 rename 到 <lock>.release.<token>（只有拿到这个名字的才是赢家）；
 *   3) 再读改名后的 owner，token 仍然对得上才真的删；对不上就放回去。
 * 极端情况下仍可能短暂挪走别人的锁，但会立刻放回，且绝不 rm。
 */
function releaseLock(lockPath, token) {
  const firstState = readOwnerState(lockPath);
  if (firstState.state === 'bad') return;
  const first = firstState.owner;
  if (first && first.token !== token) return;
  const release = `${lockPath}.release.${token}`;
  try {
    fs.renameSync(lockPath, release);
  } catch {
    // 锁已经不在了（被别人回收）或名字被占：按「不是我们的」处理，不删。
    return;
  }
  const owner = readOwner(release);
  if (!owner || owner.token === token) {
    // 没有 owner 说明我们拿到锁后 owner.json 没写成（或旧版锁），既然改名成功就是我们的，删掉。
    try {
      fs.rmSync(release, { recursive: true, force: true });
    } catch {
      // 释放失败不该盖住 fn 的结果
    }
    return;
  }
  try {
    fs.renameSync(release, lockPath);
  } catch {
    // 放不回去说明已经有新锁，放弃
  }
}

/** 把 withLock 的异常转成 { ok:false, message }，省得每个调用点都写 try/catch。 */
export function tryLock(vaultPath, fn, options) {
  try {
    return withLock(vaultPath, fn, options);
  } catch (error) {
    if (error?.code === LOCK_TIMEOUT) return { ok: false, locked: true, message: error.message };
    if (error?.code === LOCK_UNAVAILABLE) return { ok: false, locked: true, unavailable: true, message: error.message };
    return { ok: false, message: `写入失败：${error?.message ?? String(error)}` };
  }
}

const ACTIVE_TRANSACTIONS = new Map();
const AUTHORIZED_TRANSACTIONS = new WeakSet();
const ACTIVE_TRANSACTION_PATHS = new Set();

function invalidTransaction(message) {
  const error = new Error(`事务无效：${message}`);
  error.code = TX_INVALID;
  return error;
}

/**
 * 校验调用方持有的 tx：真实登记对象、open 状态、同进程磁盘锁 owner token/pid 一致，
 * 以及（传入目标时）目标 vault 与事务 root 是同一 realpath。任一不符抛 TX_INVALID。
 */
export function verifyTransaction(tx, vaultPath) {
  if (!tx || typeof tx !== 'object' || !AUTHORIZED_TRANSACTIONS.has(tx)) {
    throw invalidTransaction('不是锁管理器创建的 tx');
  }
  const token = tx.lockToken;
  const entry = token ? ACTIVE_TRANSACTIONS.get(token) : null;
  if (!entry || entry.state !== 'open') throw invalidTransaction('事务不在 open 状态');
  if (tx.state !== 'open') throw invalidTransaction('事务对象已关闭');
  let actualReal;
  try {
    actualReal = fs.realpathSync(path.resolve(tx.vaultPath));
  } catch {
    throw invalidTransaction('tx.vaultPath 不可解析');
  }
  if (actualReal !== entry.vaultPath) throw invalidTransaction('tx.vaultPath 与登记不一致');
  if (vaultPath) {
    let targetReal;
    try {
      targetReal = fs.realpathSync(path.resolve(vaultPath));
    } catch {
      throw invalidTransaction('目标 vault 不可解析');
    }
    if (targetReal !== entry.vaultPath) throw invalidTransaction('目标 vault 与事务不是同一 realpath');
  }
  const ownerState = readOwnerState(entry.lockPath);
  if (
    ownerState.state !== 'ok' ||
    !ownerState.owner ||
    ownerState.owner.token !== token ||
    Number(ownerState.owner.pid) !== process.pid
  ) {
    throw invalidTransaction('磁盘锁 owner 与当前事务不一致');
  }
  return entry;
}

/**
 * 唯一事务入口。同步回调用同步返回；async 回调会一直持锁到 Promise 结算。
 * 事务内写函数传 { tx }，由 store 调 verifyTransaction；不再嵌套取锁。
 */
export function withVaultTransaction(vaultPath, fn, options = {}) {
  if (!vaultPath) throw new Error('withVaultTransaction 缺少 vaultPath');
  if (typeof fn !== 'function') throw new Error('withVaultTransaction 需要回调函数');
  const lockPath = lockPathOf(vaultPath);
  if (heldInProcess.has(lockPath) || ACTIVE_TRANSACTION_PATHS.has(lockPath)) {
    const error = new Error('事务里不要再嵌套取锁');
    error.code = TX_NESTED;
    throw error;
  }
  const { token } = acquireLock(vaultPath, options);
  ACTIVE_TRANSACTION_PATHS.add(lockPath);
  let realVault;
  try {
    realVault = fs.realpathSync(path.resolve(vaultPath));
  } catch (error) {
    ACTIVE_TRANSACTION_PATHS.delete(lockPath);
    releaseLock(lockPath, token);
    throw error;
  }
  const entry = { token, vaultPath: realVault, lockPath, state: 'open' };
  const tx = {
    lockToken: token,
    vaultPath: realVault,
    state: 'open',
    read(filePath) {
      verifyTransaction(tx, realVault);
      return fs.readFileSync(filePath, 'utf8');
    },
    write(filePath, content) {
      verifyTransaction(tx, realVault);
      return writeFileAtomic(filePath, content);
    },
  };
  ACTIVE_TRANSACTIONS.set(token, entry);
  AUTHORIZED_TRANSACTIONS.add(tx);

  const finish = (state) => {
    tx.state = state;
    entry.state = 'closed';
    ACTIVE_TRANSACTIONS.delete(token);
    ACTIVE_TRANSACTION_PATHS.delete(lockPath);
    releaseLock(lockPath, token);
  };

  let result;
  try {
    result = fn(tx);
  } catch (error) {
    finish('aborted');
    throw error;
  }
  if (result && typeof result.then === 'function') {
    return Promise.resolve(result).then(
      (value) => {
        finish('committed');
        return value;
      },
      (error) => {
        finish('aborted');
        throw error;
      },
    );
  }
  finish('committed');
  return result;
}

export { lockPathOf };
