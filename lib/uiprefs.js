/**
 * 界面的运行期小设置：存在 vault 的 `.dsh-memory/ui.json`。
 *
 * 现在只有一项：星图聚团阈值（节点数超过它就把节点按类型聚成簇）。
 * 面板上改完立刻生效，不用重启；写文件走锁 + 临时名 + rename。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { tryLock } from './lock.js';

/** 设置名 → [最小, 最大, 默认]。 */
export const UI_RANGES = {
  clusterLimit: [20, 2000, 200],
};

const FILE_NAME = 'ui.json';
let cache = { key: '', value: null };

function settingsPathOf(vaultPath) {
  return path.join(vaultPath, '.dsh-memory', FILE_NAME);
}

/** 直接读磁盘（不走缓存）：改设置时必须在锁内看真值。 */
function readFromDisk(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
  const value = {};
  for (const [name, [min, max]] of Object.entries(UI_RANGES)) {
    const number = Number(raw?.[name]);
    if (Number.isFinite(number) && number >= min && number <= max) value[name] = Math.round(number);
  }
  return value;
}

/** 读设置：文件不在、坏了、超范围都当没设。 */
export function readUiSettings(vaultPath) {
  const file = settingsPathOf(vaultPath);
  let stat = null;
  try {
    stat = fs.statSync(file);
  } catch {
    return {};
  }
  const key = `${file}:${stat.mtimeMs}:${stat.size}`;
  if (cache.key === key) return cache.value;
  const value = readFromDisk(file);
  cache = { key, value };
  return value;
}

/**
 * 一次改完：patch 写、clear 删，全在锁内读-改-写（第五轮审查 P2-05）。
 */
export function updateUiSettings(vaultPath, { patch = {}, clear = [] } = {}) {
  const outcome = tryLock(vaultPath, () => {
    const file = settingsPathOf(vaultPath);
    const next = readFromDisk(file);
    const changed = [];
    const cleared = [];

    for (const [name, [min, max]] of Object.entries(UI_RANGES)) {
      if (!(name in patch)) continue;
      const number = Number(patch[name]);
      if (!Number.isFinite(number)) return { ok: false, message: `${name} 要一个数字` };
      if (number < min || number > max) return { ok: false, message: `${name} 要在 ${min}–${max} 之间，收到 ${number}` };
      next[name] = Math.round(number);
      changed.push(name);
    }
    for (const name of clear) {
      if (!(name in UI_RANGES)) return { ok: false, message: `不认的设置：${name}` };
      if (name in next) {
        delete next[name];
        cleared.push(name);
      }
    }
    if (!changed.length && !cleared.length) {
      return { ok: false, message: `没给要改的项；可选 ${Object.keys(UI_RANGES).join(' / ')}` };
    }

    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } catch (error) {
      return { ok: false, message: `写 ui.json 失败：${error?.message ?? String(error)}` };
    }
    return { ok: true, settings: next, changed, cleared };
  });
  if (outcome?.locked) return { ok: false, message: outcome.message };
  return outcome;
}

/** 写设置（只写传了的那几项；返回合并后的完整设置）。 */
export function writeUiSettings(vaultPath, patch = {}) {
  return updateUiSettings(vaultPath, { patch });
}

/** 清掉某一项（恢复默认）。 */
export function clearUiSetting(vaultPath, name) {
  if (!(name in UI_RANGES)) return { ok: false, message: `不认的设置：${name}` };
  return updateUiSettings(vaultPath, { clear: [name] });
}

/** 默认值 + 面板覆盖（UI_RANGES 的第三项就是默认值）。 */
export function effectiveUiOptions(vaultPath) {
  const base = {};
  for (const [name, [, , fallback]] of Object.entries(UI_RANGES)) base[name] = fallback;
  return { ...base, ...readUiSettings(vaultPath) };
}
