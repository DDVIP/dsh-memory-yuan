import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 记忆库的本地 git 快照（不联网、不推远程）。
 *
 * 作用：给 vault 一条时间线——每次收盘把当天的改动收成一个 commit，
 * 坏掉了能 diff、能回滚到任意一天，补上「备份只有文件副本、没有变更史」的缺口。
 */

const GITIGNORE = '.dsh-memory/\n*.tmp\n*.bak\n';

const GIT_CANDIDATES = [
  process.env.MEMORY_YUAN_GIT,
  'git',
  'C:/Program Files/Git/cmd/git.exe',
  'C:/Program Files (x86)/Git/cmd/git.exe',
].filter(Boolean);

function runGit(cwd, args) {
  let lastError = null;
  for (const candidate of GIT_CANDIDATES) {
    try {
      return execFileSync(candidate, args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      });
    } catch (error) {
      lastError = error;
      // 命令找不到就换下一个候选；命令跑过了（git 自己报错）就别换。
      if (error?.code !== 'ENOENT') break;
    }
  }
  throw lastError ?? new Error('git 不可用');
}

export function isGitRepo(vaultPath) {
  try {
    return fs.existsSync(path.join(vaultPath, '.git'));
  } catch {
    return false;
  }
}

export function ensureRepo(vaultPath) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return { ok: false, message: '库目录不存在' };
  if (isGitRepo(vaultPath)) return { ok: true, created: false };
  const ignorePath = path.join(vaultPath, '.gitignore');
  if (!fs.existsSync(ignorePath)) fs.writeFileSync(ignorePath, GITIGNORE, 'utf8');
  runGit(vaultPath, ['init', '-b', 'main']);
  runGit(vaultPath, ['config', 'user.name', 'memory-yuan']);
  runGit(vaultPath, ['config', 'user.email', 'memory-yuan@localhost']);
  return { ok: true, created: true };
}

/**
 * 把当前 vault 的改动收成一个 commit。
 * - 仓库不存在 → 自动建一个（幂等）。
 * - 没有改动 → 跳过，不制造空 commit。
 * - git 不可用 / 出错 → 返回 ok:false，调用方决定要不要提示；不抛。
 */
export function snapshotVault(vaultPath, message, { log = console } = {}) {
  try {
    if (!vaultPath || !fs.existsSync(vaultPath)) return { ok: false, message: '库目录不存在' };
    const repo = ensureRepo(vaultPath);
    if (!repo.ok) return repo;

    runGit(vaultPath, ['add', '-A']);
    const status = runGit(vaultPath, ['status', '--porcelain']);
    if (!status.trim()) return { ok: true, skipped: 'clean' };

    runGit(vaultPath, ['commit', '-m', String(message || '记忆快照'), '--no-gpg-sign']);
    const head = runGit(vaultPath, ['rev-parse', '--short', 'HEAD']).trim();
    const count = runGit(vaultPath, ['rev-list', '--count', 'HEAD']).trim();
    return { ok: true, committed: true, head, count: Number(count) || 0 };
  } catch (error) {
    const detail = (error?.stderr || error?.message || String(error)).toString().trim();
    log?.warn?.(`[memory-yuan] 记忆库快照失败：${detail.slice(0, 300)}`);
    return { ok: false, message: detail.slice(0, 300) };
  }
}
