/**
 * 记忆库 git 快照（lib/git-snapshot.js）的回归测试。
 * 跳过没有 git 的环境（CI 里一般有；本地 Windows 也有）。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ensureRepo, isGitRepo, snapshotVault } from '../lib/git-snapshot.js';

let passed = 0;
let failed = 0;
const failures = [];

function check(label, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${label}`);
  } catch (error) {
    failed += 1;
    failures.push(label);
    console.log(`  ✗ ${label}`);
    console.log(`    ${error?.message ?? error}`);
  }
}

function gitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

if (!gitAvailable()) {
  console.log('（这个环境没有 git，跳过记忆库快照用例）');
  process.exit(0);
}

const volume = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-yuan-git-'));
const vault = path.join(volume, 'vault');
fs.mkdirSync(path.join(vault, 'Knowledge'), { recursive: true });
fs.mkdirSync(path.join(vault, '.dsh-memory'), { recursive: true });
fs.writeFileSync(path.join(vault, 'Knowledge', 'a.md'), '# A\n\n正文 A。\n', 'utf8');
fs.writeFileSync(path.join(vault, '.dsh-memory', 'index.json'), '{}', 'utf8');

const quietLog = { log() {}, warn() {} };

console.log('记忆库 git 快照');

check('一开始不是仓库', () => {
  assert.equal(isGitRepo(vault), false);
});

check('ensureRepo 建仓并写 .gitignore', () => {
  const result = ensureRepo(vault);
  assert.equal(result.ok, true);
  assert.equal(result.created, true);
  assert.equal(isGitRepo(vault), true);
  const ignore = fs.readFileSync(path.join(vault, '.gitignore'), 'utf8');
  assert.match(ignore, /\.dsh-memory\//);
});

check('第一次快照收进 md、排除 .dsh-memory', () => {
  const result = snapshotVault(vault, '初始快照', { log: quietLog });
  assert.equal(result.ok, true);
  assert.equal(result.committed, true);
  const files = execFileSync('git', ['ls-files'], { cwd: vault, encoding: 'utf8' }).trim().split('\n');
  assert.ok(files.includes('Knowledge/a.md'));
  assert.ok(!files.some((file) => file.includes('.dsh-memory')));
});

check('没有改动时跳过，不造空 commit', () => {
  const before = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: vault, encoding: 'utf8' }).trim();
  const result = snapshotVault(vault, '再拍一次', { log: quietLog });
  assert.equal(result.skipped, 'clean');
  const after = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: vault, encoding: 'utf8' }).trim();
  assert.equal(before, after);
});

check('改文件后产生第二个 commit', () => {
  fs.writeFileSync(path.join(vault, 'Knowledge', 'a.md'), '# A\n\n正文 A（改过）。\n', 'utf8');
  const result = snapshotVault(vault, '改了一条', { log: quietLog });
  assert.equal(result.committed, true);
  assert.equal(result.count, 2);
});

check('git 报错不抛出、返回 ok:false', () => {
  const broken = path.join(volume, 'not-a-vault');
  fs.writeFileSync(broken, 'x', 'utf8'); // 是个文件，不是目录
  const result = snapshotVault(broken, '坏路径', { log: quietLog });
  assert.equal(result.ok, false);
  assert.ok(result.message);
});

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) {
  console.log('失败项：' + failures.join('、'));
  process.exit(1);
}
