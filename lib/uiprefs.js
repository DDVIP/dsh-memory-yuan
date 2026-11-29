/**
 * 界面的运行期小设置：存在 vault 的 `.dsh-memory/ui.json`。
 *
 * 现在只有一项：星图聚团阈值（节点数超过它就把节点按类型聚成簇）。
 * 面板上改完立刻生效，不用重启；写文件走 tmp + rename。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 设置名 → [最小, 最大, 默认]。 */
export const UI_RANGES = {
  clusterLimit: [20, 2000, 200],
};

const FILE_NAME = 'ui.json';
let cache = { key: '', value: null };

function settingsPathOf(vaultPath) {
  return path.join(vaultPath, '.dsh-memory', FILE_NAME);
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
  let value = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [name, [min, max]] of Object.entries(UI_RANGES)) {
      const number = Number(raw?.[name]);
      if (Number.isFinite(number) && number >= min && number <= max) value[name] = Math.round(number);
    }
  } catch {
    value = {};
  }
  cache = { key, value };
  return value;
}

/** 写设置（只写传了的那几项；返回合并后的完整设置）。 */
export function writeUiSettings(vaultPath, patch = {}) {
  const next = { ...readUiSettings(vaultPath) };
  const changed = [];
  for (const [name, [min, max]] of Object.entries(UI_RANGES)) {
    if (!(name in patch)) continue;
    const number = Number(patch[name]);
    if (!Number.isFinite(number)) return { ok: false, message: `${name} 要一个数字` };
    if (number < min || number > max) return { ok: false, message: `${name} 要在 ${min}–${max} 之间，收到 ${number}` };
    next[name] = Math.round(number);
    changed.push(name);
  }
  if (!changed.length) return { ok: false, message: `没给要改的项；可选 ${Object.keys(UI_RANGES).join(' / ')}` };

  const file = settingsPathOf(vaultPath);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch (error) {
    return { ok: false, message: `写 ui.json 失败：${error?.message ?? String(error)}` };
  }
  return { ok: true, settings: next, changed };
}

/** 清掉某项设置（传空串或 null 就是恢复默认）。 */
export function clearUiSetting(vaultPath, name) {
  if (!(name in UI_RANGES)) return { ok: false, message: `不认的设置：${name}` };
  const current = readUiSettings(vaultPath);
  if (!(name in current)) return { ok: true, settings: current, cleared: name };
  const next = { ...current };
  delete next[name];
  const file = settingsPathOf(vaultPath);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch (error) {
    return { ok: false, message: `写 ui.json 失败：${error?.message ?? String(error)}` };
  }
  return { ok: true, settings: next, cleared: name };
}

/** 合并后的当前值（默认 + 覆盖）。 */
export function effectiveUiOptions(vaultPath) {
  const defaults = {};
  for (const [name, [, , fallback]] of Object.entries(UI_RANGES)) defaults[name] = fallback;
  return { ...defaults, ...readUiSettings(vaultPath) };
}
