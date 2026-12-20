/**
 * 跑全套脚本：smoke + 所有 selftest。
 *
 * 为什么用脚本而不是 package.json 里一长串 `&&`：
 *   - Windows 上 shell 不同，长串容易踩引号/路径问题；
 *   - 想给每个脚本单独打印耗时与失败摘要，失败继续跑完再统一退出 1。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// 不用 import.meta.dirname：Node 20.11 之前没有，声明 >=20 就得兼容旧小版本。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDir = path.join(root, 'scripts');
const files = fs
  .readdirSync(scriptsDir)
  .filter(
    (name) =>
      name === 'smoke.mjs' ||
      name === 'smoke-l1.mjs' ||
      name === 'platform-check.mjs' ||
      /^selftest.*\.mjs$/.test(name),
  )
  .filter((name) => !name.startsWith('_'))
  .sort();

if (!files.length) {
  console.error('没找到测试脚本');
  process.exit(1);
}

let failed = [];
const started = Date.now();
for (const name of files) {
  const file = path.join(scriptsDir, name);
  const begin = Date.now();
  const result = spawnSync(process.execPath, [file], { cwd: root, encoding: 'utf8' });
  const cost = Date.now() - begin;
  if (result.status !== 0) {
    failed.push(name);
    console.log(`✗ ${name} (${cost}ms)`);
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    if (output) console.log(output.split('\n').slice(-12).join('\n'));
  } else {
    console.log(`✓ ${name} (${cost}ms)`);
  }
}

console.log(`\n${files.length - failed.length}/${files.length} 通过，用时 ${Date.now() - started}ms`);
if (failed.length) {
  console.log(`失败的：${failed.join(', ')}`);
  process.exit(1);
}
