/**
 * 记忆包：导出 / 导入。
 *
 * 借 dsh-memory-doctor 的「记忆包 v2」：导出目录里带 MANIFEST.json（每个文件的 sha256 + 字节），
 * 导入先逐文件校验，不一致就零写入；默认 dry-run；同名不同内容绝不覆盖，另存 `.导入-<时间>`。
 *
 * 不导出 `.dsh-memory/`（索引、锁、备份、hits 都是本机运行态，跟着走反而会打架）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { tryLock } from './lock.js';

export const BUNDLE_FORMAT = 'dsh-memory-yuan/bundle';
export const BUNDLE_VERSION = 1;
const SKIP_DIRS = new Set(['.dsh-memory', '.obsidian', '.git', 'Archive']);

export function sha256Of(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** 递归列出要进记忆包的文件（相对 vault 的路径，正斜杠）。 */
export function listBundleFiles(vaultPath) {
  const out = [];
  const walk = (abs, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const nextAbs = path.join(abs, entry.name);
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(nextAbs, nextRel);
      else if (entry.isFile() && entry.name.endsWith('.md')) out.push(nextRel);
    }
  };
  walk(vaultPath, '');
  return out.sort();
}

export function countOfFiles(files) {
  let daily = 0;
  let projects = 0;
  let memories = 0;
  for (const file of files) {
    if (file.startsWith('Daily/')) daily += 1;
    else if (file.startsWith('Projects/') && !file.startsWith('Projects/State/')) projects += 1;
    else memories += 1;
  }
  return { memories, daily, projects };
}

/**
 * 导入包的资源上限（第六轮审查 P2-03）。
 * 真实记忆库目前 114 个 md、几百 KB 量级，这里留了几十倍余量；
 * 超限整体拒绝，不做部分导入。
 */
const IMPORT_MAX_FILES = 2000;
const IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const IMPORT_MAX_TOTAL_BYTES = 20 * 1024 * 1024;

/**
 * 相对路径校验：按路径段判断，不用「包含 .. 就拒」——
 * 那样会误伤 `foo..bar.md` 这种合法文件名，也拦不住 `a/../../b` 之外的变体。
 */
function isSafeRelativePath(rel) {
  if (typeof rel !== 'string' || !rel.trim()) return false;
  const normalized = rel.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return false;
  if (/^[a-zA-Z]:/.test(normalized)) return false;
  const parts = normalized.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return false;
  return /\.md$/i.test(normalized);
}

/**
 * 目标是「字符串上在 vault 内」，但如果祖先目录是 symlink，真实落点可能在外面。
 * 从 vaultPath 到 targetDir 逐级 lstat，遇到 symlink 直接抛错（第六轮审查 P2-03）。
 */
function assertInsideVault(vaultPath, targetDir) {
  const root = path.resolve(vaultPath);
  const target = path.resolve(targetDir);
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (target !== root && !target.startsWith(rootPrefix)) {
    throw new Error('目标路径跑出了 vault');
  }
  const rel = path.relative(root, target);
  if (!rel) return;
  let current = root;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return; // 这一级还不存在，后面 mkdir 会建普通目录
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`目标目录里有符号链接，拒绝写入：${current}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`目标路径上不是目录：${current}`);
    }
  }
}

function stampText(now) {
  const iso = new Date(now).toISOString();
  return iso.slice(0, 10);
}

function compactStamp(now) {
  const iso = new Date(now).toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`;
}

/**
 * 冲突另存也不能覆盖：第二次导入同一份包会算出同一个名字，先往后找空位（-2、-3…）。
 * 这只是一次「候选名字」，最终是否可用仍要在锁内用 wx 排他创建确认（第六轮审查 P1-02）。
 */
function findFreeImportName(target, now) {
  const parsed = path.parse(target);
  let renamed = path.join(parsed.dir, `${parsed.name}.导入-${compactStamp(now)}${parsed.ext}`);
  let seq = 2;
  while (fs.existsSync(renamed)) {
    renamed = path.join(parsed.dir, `${parsed.name}.导入-${compactStamp(now)}-${seq}${parsed.ext}`);
    seq += 1;
  }
  return renamed;
}

export function defaultExportRoot() {
  return path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'memory-exports');
}

/**
 * 导出记忆包到 `<outRoot>/记忆包-YYYY-MM-DD-<4hex>/`。
 * 返回 { ok, dir, files, counts, at } 或 { ok:false, message }。
 */
export function exportBundle(vaultPath, { outRoot = defaultExportRoot(), now = new Date() } = {}) {
  try {
    if (!vaultPath || !fs.existsSync(vaultPath)) return { ok: false, message: `vault 不存在：${vaultPath}` };
    const suffix = crypto.randomBytes(2).toString('hex');
    const dir = path.join(outRoot, `记忆包-${stampText(now)}-${suffix}`);
    const files = listBundleFiles(vaultPath);
    if (!files.length) return { ok: false, message: '库里没有 .md 文件，没什么可导出的' };

    const manifest = {
      format: BUNDLE_FORMAT,
      version: BUNDLE_VERSION,
      at: new Date(now).toISOString(),
      vault: vaultPath,
      counts: countOfFiles(files),
      files: [],
    };

    fs.mkdirSync(dir, { recursive: true });
    for (const rel of files) {
      const source = path.join(vaultPath, ...rel.split('/'));
      const buffer = fs.readFileSync(source);
      const target = path.join(dir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, buffer);
      manifest.files.push({ path: rel, sha256: sha256Of(buffer), bytes: buffer.length });
    }

    fs.writeFileSync(
      path.join(dir, 'README.md'),
      [
        '# 记忆包',
        '',
        `导出时间：${manifest.at}`,
        `来源库：${vaultPath}`,
        '',
        '这是 dsh-memory-yuan 的记忆包（一条记忆一个 Markdown 文件，另有 MANIFEST.json 记录每个文件的 sha256）。',
        '',
        '## 怎么导入',
        '',
        '1. 在 DSH 里让助手调 `memory_import`，传 `bundle` 为这个文件夹的路径，先 `dryRun: true` 看清单；',
        '2. 确认后 `dryRun: false` 落盘。同名但内容不同的文件不会覆盖，会另存为 `.导入-<时间>.md`。',
        '',
        '`.dsh-memory/`（索引、锁、备份、命中统计）不在包里，导入后会按需重建。',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(path.join(dir, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    return { ok: true, dir, files: files.length, counts: manifest.counts, at: manifest.at };
  } catch (error) {
    return { ok: false, message: error?.message ?? String(error) };
  }
}

function readManifest(bundleDir) {
  const file = path.join(bundleDir, 'MANIFEST.json');
  if (!fs.existsSync(file)) return { ok: false, message: `没有 MANIFEST.json：${file}` };
  try {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (manifest?.format !== BUNDLE_FORMAT) return { ok: false, message: `不是这个插件的记忆包（format=${manifest?.format}）` };
    if (!Array.isArray(manifest.files) || !manifest.files.length) return { ok: false, message: 'MANIFEST 里没有文件清单' };
    return { ok: true, manifest };
  } catch (error) {
    return { ok: false, message: `MANIFEST 读不出来：${error?.message ?? error}` };
  }
}

/**
 * 导入记忆包。默认 dryRun：只报告会写什么。
 * 逐文件先验 sha256；任何一个不符就零写入（不做「部分导入」）。
 */
export function importBundle(bundleDir, { vaultPath, dryRun = true, now = new Date() } = {}) {
  try {
    if (!vaultPath) return { ok: false, message: '缺少 vaultPath' };
    if (!bundleDir || !fs.existsSync(bundleDir)) return { ok: false, message: `记忆包不存在：${bundleDir}` };
    const read = readManifest(bundleDir);
    if (!read.ok) return read;
    const { manifest } = read;

    const verified = [];
    const errors = [];
    let totalBytes = 0;
    for (const item of manifest.files) {
      const rel = String(item.path ?? '').replace(/\\/g, '/');
      if (!isSafeRelativePath(rel)) {
        errors.push({ path: rel, reason: '路径不合法（必须是 vault 内的 .md 相对路径）' });
        continue;
      }
      if (manifest.files.length > IMPORT_MAX_FILES) {
        return { ok: false, message: `包里文件太多（${manifest.files.length} 个，上限 ${IMPORT_MAX_FILES}），一条都没写` };
      }
      const source = path.join(bundleDir, ...rel.split('/'));
      let sourceStat = null;
      try {
        sourceStat = fs.lstatSync(source);
      } catch {
        errors.push({ path: rel, reason: '文件在包里不存在' });
        continue;
      }
      if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
        errors.push({ path: rel, reason: '只允许普通文件，不允许符号链接或目录' });
        continue;
      }
      if (sourceStat.size > IMPORT_MAX_FILE_BYTES) {
        errors.push({ path: rel, reason: `单文件太大（${sourceStat.size} 字节，上限 ${IMPORT_MAX_FILE_BYTES}）` });
        continue;
      }
      totalBytes += sourceStat.size;
      if (totalBytes > IMPORT_MAX_TOTAL_BYTES) {
        return { ok: false, message: `包太大（累计超过 ${IMPORT_MAX_TOTAL_BYTES} 字节），一条都没写` };
      }
      const buffer = fs.readFileSync(source);
      const digest = sha256Of(buffer);
      if (digest !== item.sha256) {
        errors.push({ path: rel, reason: `sha256 不一致（清单 ${String(item.sha256).slice(0, 8)}…，实际 ${digest.slice(0, 8)}…）` });
        continue;
      }
      verified.push({ rel, buffer, sha256: digest });
    }
    if (errors.length) return { ok: false, message: '校验没过，一条都没写', errors, verified: verified.length };

    // 锁外的这一步只用来出预览（dryRun）与给用户看「会写哪些」；
    // 真正落盘时会在锁内用同一套判据重新算一遍（第六轮审查 P1-02）。
    const plan = { written: [], skipped: [], conflicts: [] };
    for (const item of verified) {
      const target = path.join(vaultPath, ...item.rel.split('/'));
      if (fs.existsSync(target)) {
        const existing = sha256Of(fs.readFileSync(target));
        if (existing === item.sha256) {
          plan.skipped.push(item.rel);
          continue;
        }
        const renamed = findFreeImportName(target, now);
        plan.conflicts.push({ path: item.rel, target: renamed, reason: '同名但内容不同，另存不覆盖' });
        plan.written.push({ path: item.rel, target: renamed, conflict: true });
        continue;
      }
      plan.written.push({ path: item.rel, target, conflict: false });
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        bundle: bundleDir,
        at: manifest.at,
        counts: manifest.counts,
        verified: verified.length,
        ...plan,
      };
    }

    const outcome = tryLock(vaultPath, () => {
      const created = [];
      const skippedInside = [];
      const conflictsInside = [];
      for (const item of verified) {
        const target = path.join(vaultPath, ...item.rel.split('/'));
        assertInsideVault(vaultPath, path.dirname(target));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // 锁内重新判：另一进程可能在我们算完计划之后写入了同名文件。
        let finalTarget = target;
        if (fs.existsSync(target)) {
          const existing = sha256Of(fs.readFileSync(target));
          if (existing === item.sha256) {
            skippedInside.push(item.rel);
            continue;
          }
          finalTarget = findFreeImportName(target, now);
          conflictsInside.push({ path: item.rel, target: finalTarget, reason: '同名但内容不同，另存不覆盖' });
        }
        // wx 排他创建：不依赖「先 existsSync 再 rename」这种 check-then-act。
        let wrote = false;
        for (let attempt = 0; attempt < 3 && !wrote; attempt += 1) {
          let fd = null;
          try {
            fd = fs.openSync(finalTarget, 'wx');
            try {
              fs.writeSync(fd, item.buffer);
            } finally {
              fs.closeSync(fd);
              fd = null;
            }
            wrote = true;
          } catch (error) {
            if (fd !== null) {
              try {
                fs.closeSync(fd);
              } catch {
                // 关不上也不影响下面重试
              }
            }
            if (error?.code !== 'EEXIST') throw error;
            finalTarget = findFreeImportName(target, now);
          }
        }
        if (!wrote) throw new Error(`写不进去（名字一直被占）：${finalTarget}`);
        created.push({ path: item.rel, target: finalTarget, conflict: finalTarget !== target });
      }
      return { created, skipped: skippedInside, conflicts: conflictsInside };
    });
    if (outcome?.locked) return { ok: false, message: outcome.message };

    return {
      ok: true,
      dryRun: false,
      bundle: bundleDir,
      at: manifest.at,
      counts: manifest.counts,
      verified: verified.length,
      written: outcome.created,
      // 锁内已经把每个文件重新判过一遍，这里只用锁内结果，避免和锁外预览重复计数。
      skipped: outcome.skipped,
      conflicts: outcome.conflicts,
    };
  } catch (error) {
    return { ok: false, message: error?.message ?? String(error) };
  }
}
