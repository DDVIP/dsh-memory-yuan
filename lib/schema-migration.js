/**
 * 旧记忆补 schema（v0.4.1 第 5 步）。
 *
 * 只改 frontmatter：把 0.3.x 的旧格式转成新格式（memory_schema + schema_version=1 +
 * status=lifecycle + trust），正文原样保留。无法唯一确定的条目跳过并列进清单。
 *
 * 基线（专题-迁移与撤销.md 2026-12-18 简化版）：
 *   全量备份（文件数 + 每文件 sha256）+ dry-run 预览 + 分批事务（100 条 / 4MB / 200ms）
 *   + 逐批落盘记录 + 完成后逐文件校验；撤销按备份 + 清单 + 哈希校验还原，改过的跳过。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { parseFrontmatter, serializeFrontmatter } from '../domain/frontmatter.js';
import {
  MEMORY_SCHEMA,
  MEMORY_SCHEMA_VERSION,
  MEMORY_TYPES,
  isMemoryId,
  isParseableLegacyTime,
  isValidIsoTimestamp,
  normalizeLegacyRecord,
  validateMemoryRecord,
  TYPE_DIRS,
} from '../domain/memory.js';
import { readMemoryFile, scanMemoryFiles } from '../infrastructure/vault-store.js';
import { BATCH_LIMITS, itemBytes } from './batch.js';
import { withVaultTransaction } from './lock.js';

const JOB_ID_RE = /^[A-Za-z0-9._-]+$/;

function toRel(vaultPath, fullPath) {
  return path.relative(vaultPath, fullPath).replace(/\\/g, '/');
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function writeDurable(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, content, typeof content === 'string' ? 'utf8' : undefined);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw error;
  }
}

function appendDurable(filePath, line) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, 'a');
  try {
    fs.writeFileSync(fd, line, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function resolveInside(vaultPath, rel) {
  const root = path.resolve(vaultPath);
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`路径越出 vault：${rel}`);
  }
  return full;
}

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function toIso(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const text = value.trim();
  if (isValidIsoTimestamp(text)) return text;
  if (!isParseableLegacyTime(text)) return '';
  const parsed = new Date(text.replace(' ', 'T'));
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function basenameNoExt(filePath) {
  return path.basename(filePath, path.extname(filePath));
}

function targetDirectoryFor(memory, data, trust) {
  const currentDir = path.dirname(memory.path);
  const currentRelDir = path.relative(memory.vault, currentDir).replace(/\\/g, '/');
  const top = currentRelDir.split('/')[0];
  if (top === 'Inbox' && trust !== 'candidate' && trust !== 'unknown' && MEMORY_TYPES.includes(data.type)) {
    const standard = TYPE_DIRS[data.type];
    if (standard) return standard;
  }
  return currentRelDir;
}

function convertLegacy(memory) {
  if (memory.format === 'new') return { kind: 'already-new' };
  if (memory.format === 'unsupported') return { kind: 'skip', reasons: ['unsupported-schema'] };
  if (memory.format !== 'legacy') {
    const reasons = (memory.parseIssues ?? []).map((item) => `parse:${item.code}`);
    return { kind: 'skip', reasons: reasons.length ? reasons : ['unknown-format'] };
  }
  if ((memory.parseIssues ?? []).length) {
    return { kind: 'skip', reasons: memory.parseIssues.map((item) => `parse:${item.code}`) };
  }
  const parsed = parseFrontmatter(memory.raw);
  const data = parsed.data;
  const body = parsed.body;
  if (parsed.errors.length) {
    return { kind: 'skip', reasons: parsed.errors.map((item) => `parse:${item.code}`) };
  }
  if (typeof data.id !== 'string' || !data.id.trim()) return { kind: 'skip', reasons: ['missing-id'] };
  if (!isMemoryId(data.id)) return { kind: 'skip', reasons: ['invalid-id'] };
  if (!MEMORY_TYPES.includes(data.type)) return { kind: 'skip', reasons: ['invalid-type'] };

  const normalized = normalizeLegacyRecord(data);
  const createdRaw = data.created_at ?? data.createdAt ?? data.updated_at ?? data.updated ?? data.occurred_at;
  const updatedRaw = data.updated_at ?? data.updated ?? data.created_at ?? data.createdAt;
  const createdIso = toIso(createdRaw);
  const updatedIso = toIso(updatedRaw);
  if (!createdIso || !updatedIso) return { kind: 'skip', reasons: ['bad-time'] };

  const nextData = {
    ...data,
    memory_schema: MEMORY_SCHEMA,
    schema_version: MEMORY_SCHEMA_VERSION,
    status: normalized.lifecycle,
    trust: normalized.trust,
    title: typeof data.title === 'string' && data.title.trim() ? data.title : memory.title,
    created_at: createdIso,
    updated_at: updatedIso,
  };
  const targetDir = targetDirectoryFor(memory, nextData, normalized.trust);
  const targetAbs = path.join(memory.vault, targetDir, path.basename(memory.path));
  const sourceRel = toRel(memory.vault, memory.path);
  const targetRel = toRel(memory.vault, targetAbs);
  if (targetRel !== sourceRel && fs.existsSync(targetAbs)) {
    return { kind: 'skip', reasons: ['target-conflict'] };
  }
  const validation = validateMemoryRecord({
    data: nextData,
    body,
    dir: targetDir,
    parseIssues: [],
    legacy: false,
    mode: 'read',
  });
  if (!validation.ok) {
    return { kind: 'skip', reasons: validation.issues.map((item) => `validation:${item.code}`) };
  }
  const afterText = `${serializeFrontmatter(nextData)}${body}`;
  const reparsed = parseFrontmatter(afterText);
  if (reparsed.errors.length || reparsed.body !== body) {
    return { kind: 'skip', reasons: ['body-changed'] };
  }
  return {
    kind: 'change',
    sourceRel,
    targetRel,
    moved: targetRel !== sourceRel,
    targetAbs,
    body,
    afterText,
    beforeSha256: sha256(memory.raw),
    afterSha256: sha256(afterText),
    id: data.id,
    title: nextData.title,
    type: data.type,
    lifecycle: normalized.lifecycle,
    trust: normalized.trust,
  };
}

function countReasons(list) {
  const counts = new Map();
  for (const item of list) {
    for (const reason of item.reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
}

function buildSchemaPlan(vaultPath) {
  const files = scanMemoryFiles(vaultPath);
  const changes = [];
  const skipped = [];
  const stats = {
    scanned: files.length,
    legacy: 0,
    alreadyNew: 0,
    unsupported: 0,
    unknown: 0,
    convertible: 0,
    skipped: 0,
  };
  for (const fullPath of files) {
    const memory = readMemoryFile(fullPath, vaultPath);
    if (!memory) {
      skipped.push({ rel: toRel(vaultPath, fullPath), id: '', title: path.basename(fullPath), reasons: ['unreadable'] });
      continue;
    }
    if (memory.format === 'new') {
      stats.alreadyNew += 1;
      continue;
    }
    if (memory.format === 'unsupported') {
      stats.unsupported += 1;
    } else if (memory.format === 'unknown') {
      stats.unknown += 1;
    } else {
      stats.legacy += 1;
    }
    const converted = convertLegacy(memory);
    if (converted.kind === 'already-new') {
      stats.alreadyNew += 1;
      continue;
    }
    if (converted.kind === 'skip') {
      skipped.push({
        rel: toRel(vaultPath, memory.path),
        id: memory.id,
        title: memory.title,
        reasons: converted.reasons,
      });
      continue;
    }
    if (converted.kind !== 'change') continue;
    changes.push(converted);
  }
  stats.convertible = changes.length;
  stats.skipped = skipped.length;
  return { files, changes, skipped, stats };
}

function publicPlan(built) {
  return {
    ok: true,
    dryRun: true,
    stats: built.stats,
    skipReasons: countReasons(built.skipped),
    items: built.changes.map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      sourceRel: item.sourceRel,
      targetRel: item.targetRel,
      moved: item.moved,
      lifecycle: item.lifecycle,
      trust: item.trust,
      beforeSha256: item.beforeSha256,
      afterSha256: item.afterSha256,
    })),
    skipped: built.skipped,
  };
}

/** 只读预览：不改任何文件。 */
export function planSchemaMigration(vaultPath) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { ok: false, dryRun: true, message: `vault 不存在：${vaultPath ?? ''}` };
  }
  return publicPlan(buildSchemaPlan(vaultPath));
}

function createJobId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `schema-${stamp}-${crypto.randomBytes(4).toString('hex')}`;
}

function createBackup(vaultPath, jobId, files) {
  const backupRel = path.join('.dsh-memory', 'backups', 'schema', jobId).replace(/\\/g, '/');
  const backupAbs = path.join(vaultPath, backupRel);
  fs.mkdirSync(path.join(backupAbs, 'files'), { recursive: true });
  const manifestFiles = [];
  let totalBytes = 0;
  for (const fullPath of files) {
    const rel = toRel(vaultPath, fullPath);
    const dest = path.join(backupAbs, 'files', ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(fullPath, dest);
    const data = fs.readFileSync(dest);
    manifestFiles.push({ rel, sha256: sha256(data), size: data.length });
    totalBytes += data.length;
  }
  const manifest = {
    kind: 'dsh-memory-schema-backup',
    version: 1,
    jobId,
    createdAt: new Date().toISOString(),
    fileCount: manifestFiles.length,
    totalBytes,
    files: manifestFiles,
  };
  writeDurable(path.join(backupAbs, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const copied = fs.readdirSync(path.join(backupAbs, 'files'), { recursive: true }).filter((name) => {
    try {
      return fs.statSync(path.join(backupAbs, 'files', name)).isFile();
    } catch {
      return false;
    }
  });
  if (copied.length !== files.length) throw new Error('备份文件数校验失败');
  for (const entry of manifestFiles) {
    const dest = path.join(backupAbs, 'files', ...entry.rel.split('/'));
    if (sha256File(dest) !== entry.sha256) throw new Error(`备份哈希校验失败：${entry.rel}`);
  }
  return { backupRel, backupAbs, manifest, manifestRel: `${backupRel}/manifest.json` };
}

function safeErrorMessage(error) {
  return error?.message ?? String(error);
}

/**
 * 正式迁移。默认 dryRun:true；只有显式 dryRun:false 才写盘。
 * 任何单条冲突只跳过并记录，不覆盖用户改动。
 */
export function applySchemaMigration(vaultPath, { dryRun = true } = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { ok: false, dryRun, message: `vault 不存在：${vaultPath ?? ''}` };
  }
  if (dryRun) return planSchemaMigration(vaultPath);

  const built = buildSchemaPlan(vaultPath);
  const plan = publicPlan(built);
  const jobId = createJobId();
  const jobRel = path.join('.dsh-memory', 'migrations', jobId).replace(/\\/g, '/');
  const jobAbs = path.join(vaultPath, jobRel);
  fs.mkdirSync(jobAbs, { recursive: true });

  let backup;
  try {
    backup = createBackup(vaultPath, jobId, built.files);
  } catch (error) {
    return { ok: false, dryRun: false, jobId, message: `备份失败，未写任何记忆：${safeErrorMessage(error)}` };
  }

  const planRecord = {
    kind: 'dsh-memory-schema-migration',
    version: 1,
    jobId,
    createdAt: new Date().toISOString(),
    schemaVersion: MEMORY_SCHEMA_VERSION,
    vaultPath,
    backupDir: backup.backupRel,
    manifest: backup.manifestRel,
    stats: built.stats,
    skipReasons: plan.skipReasons,
    items: built.changes.map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      sourceRel: item.sourceRel,
      targetRel: item.targetRel,
      moved: item.moved,
      lifecycle: item.lifecycle,
      trust: item.trust,
      beforeSha256: item.beforeSha256,
      afterSha256: item.afterSha256,
      backupFile: `files/${item.sourceRel}`,
    })),
    skipped: built.skipped,
  };
  const planPath = path.join(jobAbs, 'plan.json');
  const journalPath = path.join(jobAbs, 'journal.log');
  const mapPath = path.join(jobAbs, 'map.jsonl');
  const resultPath = path.join(jobAbs, 'result.json');
  writeDurable(planPath, `${JSON.stringify(planRecord, null, 2)}\n`);

  const conflicts = [];
  const itemResults = [];
  let written = 0;
  let moved = 0;
  let failed = 0;
  let skippedLive = 0;
  let verified = 0;
  const items = built.changes.map((item) => ({ ...item, status: 'pending' }));
  let cursor = 0;
  let batchNo = 0;

  const appendMap = (entry) => appendDurable(mapPath, `${JSON.stringify(entry)}\n`);
  const markSkipped = (item, reason) => {
    item.status = 'skipped';
    skippedLive += 1;
    conflicts.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, reason });
    itemResults.push({ id: item.id, title: item.title, sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'skipped', reason });
    appendMap({ jobId, sourceFile: item.sourceRel, targetPath: item.targetRel, sourceHash: item.beforeSha256, status: 'skipped', reason });
  };

  const processItem = (item, tx, batch) => {
    const sourceAbs = resolveInside(vaultPath, item.sourceRel);
    const targetAbs = resolveInside(vaultPath, item.targetRel);
    let current;
    try {
      current = tx.read(sourceAbs);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        markSkipped(item, 'source-missing');
        batch.skipped += 1;
        return;
      }
      throw error;
    }
    if (sha256(current) !== item.beforeSha256) {
      markSkipped(item, 'source-changed');
      batch.skipped += 1;
      return;
    }
    if (item.moved && fs.existsSync(targetAbs)) {
      markSkipped(item, 'target-conflict');
      batch.skipped += 1;
      return;
    }
    try {
      tx.write(targetAbs, item.afterText);
      const writtenText = tx.read(targetAbs);
      if (sha256(writtenText) !== item.afterSha256) throw new Error('写入后哈希不一致');
      if (item.moved) {
        fs.rmSync(sourceAbs, { force: false });
        if (fs.existsSync(sourceAbs)) throw new Error('移动后源文件仍在');
        moved += 1;
      }
      item.status = 'written';
      written += 1;
      batch.written += 1;
      itemResults.push({ id: item.id, title: item.title, sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'written' });
      appendMap({ jobId, sourceFile: item.sourceRel, targetPath: item.targetRel, sourceHash: item.beforeSha256, targetHash: item.afterSha256, status: 'written' });
    } catch (error) {
      if (item.moved) {
        try {
          if (fs.existsSync(targetAbs)) fs.rmSync(targetAbs, { force: true });
        } catch {}
      }
      failed += 1;
      batch.failed += 1;
      item.status = 'failed';
      const reason = `write-failed:${safeErrorMessage(error)}`;
      conflicts.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, reason });
      itemResults.push({ id: item.id, title: item.title, sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'failed', reason });
      appendMap({ jobId, sourceFile: item.sourceRel, targetPath: item.targetRel, sourceHash: item.beforeSha256, status: 'failed', reason });
      if (error?.code === 'TX_INVALID' || error?.code === 'TX_NESTED') throw error;
    }
  };

  try {
    while (cursor < items.length) {
      const batch = { batch: ++batchNo, processed: 0, written: 0, skipped: 0, failed: 0, bytes: 0, ms: 0, startedAt: new Date().toISOString() };
      withVaultTransaction(vaultPath, (tx) => {
        const start = Date.now();
        while (cursor < items.length) {
          const item = items[cursor];
          const size = itemBytes(item);
          if (batch.processed > 0 && (batch.processed >= BATCH_LIMITS.maxItems || batch.bytes + size > BATCH_LIMITS.maxBytes)) break;
          processItem(item, tx, batch);
          cursor += 1;
          batch.processed += 1;
          batch.bytes += size;
          batch.ms = Date.now() - start;
          if (batch.processed >= BATCH_LIMITS.maxItems || batch.bytes >= BATCH_LIMITS.maxBytes || batch.ms >= BATCH_LIMITS.targetMs) break;
        }
      });
      const batchType = batch.skipped || batch.failed ? 'batch-partial' : 'batch-commit';
      appendDurable(journalPath, `${JSON.stringify({ ...batch, type: batchType, at: new Date().toISOString() })}\n`);
      if (cursor < items.length) sleepSync(BATCH_LIMITS.pauseMs);
    }
  } catch (error) {
    const result = {
      ok: false,
      dryRun: false,
      jobId,
      jobDir: jobRel,
      backupDir: backup.backupRel,
      stats: { ...built.stats, written, moved, skipped: skippedLive + built.skipped.length, failed, verified },
      items: itemResults,
      skipped: built.skipped,
      conflicts,
      message: safeErrorMessage(error),
    };
    writeDurable(resultPath, `${JSON.stringify(result, null, 2)}\n`);
    return result;
  }

  for (const item of items) {
    if (item.status !== 'written') continue;
    const targetAbs = resolveInside(vaultPath, item.targetRel);
    let ok = false;
    try {
      ok = sha256File(targetAbs) === item.afterSha256 && (!item.moved || !fs.existsSync(resolveInside(vaultPath, item.sourceRel)));
    } catch {
      ok = false;
    }
    if (ok) {
      verified += 1;
    } else {
      failed += 1;
      conflicts.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, reason: 'verify-failed' });
      const row = itemResults.find((entry) => entry.sourceRel === item.sourceRel && entry.status === 'written');
      if (row) row.status = 'failed';
    }
  }
  const result = {
    ok: true,
    dryRun: false,
    jobId,
    jobDir: jobRel,
    backupDir: backup.backupRel,
    manifest: backup.manifestRel,
    stats: { ...built.stats, written, moved, skipped: skippedLive + built.skipped.length, failed, verified },
    skipReasons: plan.skipReasons,
    items: itemResults,
    skipped: built.skipped,
    conflicts,
    message: '',
  };
  writeDurable(resultPath, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

function readJobPlan(vaultPath, jobId) {
  if (!jobId || !JOB_ID_RE.test(jobId)) return { ok: false, message: 'jobId 不合法' };
  const jobRel = path.join('.dsh-memory', 'migrations', jobId).replace(/\\/g, '/');
  const jobAbs = resolveInside(vaultPath, jobRel);
  const planFile = path.join(jobAbs, 'plan.json');
  if (!fs.existsSync(planFile)) return { ok: false, message: `找不到迁移任务：${jobId}` };
  try {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    if (plan.jobId !== jobId) return { ok: false, message: '任务记录与 jobId 不一致' };
    return { ok: true, jobRel, jobAbs, plan, planFile };
  } catch (error) {
    return { ok: false, message: `读取迁移计划失败：${safeErrorMessage(error)}` };
  }
}

/**
 * 按备份 + 清单 + 逐文件哈希校验撤销。被外部改过/缺失的一律跳过并列冲突。
 * 可重复调用：已还原的条目（当前 hash == 迁移前 hash）记为 alreadyRestored。
 */
export function undoSchemaMigration(vaultPath, { jobId } = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return { ok: false, jobId, message: `vault 不存在：${vaultPath ?? ''}` };
  const loaded = readJobPlan(vaultPath, String(jobId ?? '').trim());
  if (!loaded.ok) return { ok: false, jobId: String(jobId ?? ''), message: loaded.message };
  const { plan, jobAbs, jobRel } = loaded;
  const conflicts = [];
  const restoredRows = [];
  let restored = 0;
  let alreadyRestored = 0;
  let missing = 0;
  let conflictCount = 0;
  let verified = 0;
  const items = Array.isArray(plan.items) ? plan.items.map((item) => ({ ...item, undoStatus: 'pending' })) : [];
  const undoJournalPath = path.join(jobAbs, 'undo-journal.log');
  const undoResultPath = path.join(jobAbs, 'undo-result.json');
  let cursor = 0;
  let batchNo = 0;
  const markConflict = (item, reason) => {
    item.undoStatus = 'conflict';
    conflictCount += 1;
    conflicts.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, reason });
    restoredRows.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'conflict', reason });
  };

  const processUndo = (item, tx) => {
    const sourceAbs = resolveInside(vaultPath, item.sourceRel);
    const targetAbs = resolveInside(vaultPath, item.targetRel);
    const backupAbs = resolveInside(vaultPath, path.join(plan.backupDir, item.backupFile ?? `files/${item.sourceRel}`));
    let backupText;
    try {
      backupText = fs.readFileSync(backupAbs, 'utf8');
    } catch {
      markConflict(item, 'backup-missing');
      return;
    }
    if (sha256(backupText) !== item.beforeSha256) {
      markConflict(item, 'backup-modified');
      return;
    }
    const readHash = (filePath) => {
      try {
        return sha256(fs.readFileSync(filePath));
      } catch (error) {
        if (error?.code === 'ENOENT') return '';
        throw error;
      }
    };
    const sourceHash = readHash(sourceAbs);
    const targetHash = item.sourceRel === item.targetRel ? sourceHash : readHash(targetAbs);
    if (!item.moved) {
      if (!sourceHash) {
        missing += 1;
        item.undoStatus = 'missing';
        restoredRows.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'missing' });
        return;
      }
      if (sourceHash === item.beforeSha256) {
        alreadyRestored += 1;
        item.undoStatus = 'already-restored';
        restoredRows.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'already-restored' });
        return;
      }
      if (sourceHash !== item.afterSha256) {
        markConflict(item, 'target-modified');
        return;
      }
      tx.write(sourceAbs, backupText);
      if (sha256File(sourceAbs) !== item.beforeSha256) throw new Error('还原后哈希不一致');
      restored += 1;
      verified += 1;
      item.undoStatus = 'restored';
      restoredRows.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'restored' });
      return;
    }
    if (!targetHash && sourceHash === item.beforeSha256) {
      alreadyRestored += 1;
      item.undoStatus = 'already-restored';
      restoredRows.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'already-restored' });
      return;
    }
    if (!targetHash && !sourceHash) {
      missing += 1;
      item.undoStatus = 'missing';
      restoredRows.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'missing' });
      return;
    }
    if (targetHash && targetHash !== item.afterSha256) {
      markConflict(item, 'target-modified');
      return;
    }
    if (sourceHash && sourceHash !== item.beforeSha256) {
      markConflict(item, 'source-modified');
      return;
    }
    if (sourceHash && targetHash) {
      markConflict(item, 'source-occupied');
      return;
    }
    tx.write(sourceAbs, backupText);
    if (sha256File(sourceAbs) !== item.beforeSha256) throw new Error('还原后哈希不一致');
    fs.rmSync(targetAbs, { force: false });
    if (fs.existsSync(targetAbs)) throw new Error('撤销后目标仍在');
    restored += 1;
    verified += 1;
    item.undoStatus = 'restored';
    restoredRows.push({ sourceRel: item.sourceRel, targetRel: item.targetRel, status: 'restored' });
  };

  try {
    while (cursor < items.length) {
      const batch = { batch: ++batchNo, type: 'undo-batch', processed: 0, restored: 0, alreadyRestored: 0, missing: 0, conflict: 0 };
      const before = { restored, alreadyRestored, missing, conflictCount };
      withVaultTransaction(vaultPath, (tx) => {
        const start = Date.now();
        while (cursor < items.length) {
          const item = items[cursor];
          const size = itemBytes(item);
          if (batch.processed > 0 && (batch.processed >= BATCH_LIMITS.maxItems || batch.bytes + size > BATCH_LIMITS.maxBytes)) break;
          processUndo(item, tx);
          cursor += 1;
          batch.processed += 1;
          batch.bytes = (batch.bytes ?? 0) + size;
          if (batch.processed >= BATCH_LIMITS.maxItems || batch.bytes >= BATCH_LIMITS.maxBytes || Date.now() - start >= BATCH_LIMITS.targetMs) break;
        }
      });
      batch.restored = restored - before.restored;
      batch.alreadyRestored = alreadyRestored - before.alreadyRestored;
      batch.missing = missing - before.missing;
      batch.conflict = conflictCount - before.conflictCount;
      appendDurable(undoJournalPath, `${JSON.stringify({ ...batch, at: new Date().toISOString() })}\n`);
      if (cursor < items.length) sleepSync(BATCH_LIMITS.pauseMs);
    }
  } catch (error) {
    return {
      ok: false,
      jobId: plan.jobId,
      stats: { total: items.length, restored, alreadyRestored, missing, conflicts: conflictCount, verified },
      conflicts,
      items: restoredRows,
      message: safeErrorMessage(error),
    };
  }
  const result = {
    ok: true,
    jobId: plan.jobId,
    jobDir: jobRel,
    stats: { total: items.length, restored, alreadyRestored, missing, conflicts: conflictCount, verified },
    conflicts,
    items: restoredRows,
    message: '',
  };
  writeDurable(undoResultPath, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
