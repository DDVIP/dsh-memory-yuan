/**
 * platform-check — 跨平台关键验收（设计 §9）：
 *   ① CRLF 读取 + 写回 LF
 *   ② 路径分隔符（Windows 反斜杠 / 中文 / 空格目录）
 *   ③ 导入拒绝符号链接
 *   ④ 原子 rename：替换完整、失败清理临时文件
 *
 * 不依赖 POSIX 命令或第三方包；Windows / macOS / Linux 直接用 Node 跑。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseFrontmatter, serializeFrontmatter } from '../domain/frontmatter.js';
import { readMemoryFile, scanMemoryFiles, writeFileAtomic } from '../infrastructure/vault-store.js';
import { exportBundle, importBundle } from '../lib/transfer.js';

let passed = 0;
let failed = 0;
let skipped = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`    ${error?.message ?? error}`);
  }
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const root = tmpDir('dsh-memory-platform-');
const vault = path.join(root, 'vault');
const body = '## 核心内容\n\n跨平台正文。\n';
const newMemory = (title) => [
  '---',
  'id: mem_20261220t120000_abcdef01',
  'type: knowledge',
  'memory_schema: dsh-memory-yuan',
  'schema_version: 1',
  'status: active',
  'trust: candidate',
  `title: ${title}`,
  'created_at: 2026-12-20T12:00:00+08:00',
  'updated_at: 2026-12-20T12:00:00+08:00',
  'tags: [跨平台]',
  '---',
  '',
  body,
].join('\n');

try {
  check('① CRLF 记忆能读取，写回统一为 LF', () => {
    fs.mkdirSync(path.join(vault, 'Knowledge'), { recursive: true });
    const crlf = path.join(vault, 'Knowledge', 'crlf.md');
    fs.writeFileSync(
      crlf,
      newMemory('CRLF 测试').replace(/\n/g, '\r\n'),
      'utf8',
    );
    const read = readMemoryFile(crlf, vault);
    assert.ok(read, 'CRLF 文件读取失败');
    assert.equal(read.title, 'CRLF 测试');
    assert.equal(read.lifecycle, 'active');
    assert.equal(read.trust, 'candidate');
    assert.match(read.body, /\r\n/);

    const parsed = parseFrontmatter(fs.readFileSync(crlf, 'utf8'));
    const rewritten = serializeFrontmatter(parsed.data) + parsed.body.replace(/\r\n/g, '\n');
    writeFileAtomic(crlf, rewritten);
    const onDisk = fs.readFileSync(crlf, 'utf8');
    assert.ok(!onDisk.includes('\r'), '写回后仍有 CR');
    assert.equal(parseFrontmatter(onDisk).data.title, 'CRLF 测试');
  });

  check('② 嵌套中文/空格目录与平台路径分隔符', () => {
    const rel = 'Knowledge/子目录 目录/测试 记忆.md';
    const full = path.join(vault, ...rel.split('/'));
    writeFileAtomic(full, newMemory('路径 测试'));
    assert.ok(fs.existsSync(full), 'path.join 落盘失败');

    const files = scanMemoryFiles(vault);
    assert.ok(files.includes(full), '扫描没找到中文/空格路径');
    const normalized = path.relative(vault, full).split(path.sep).join('/');
    assert.equal(normalized, rel);
    const read = readMemoryFile(full, vault);
    assert.equal(read?.title, '路径 测试');
  });

  check('③ 记忆包里的符号链接被拒绝', (t) => {
    const bundleVault = path.join(root, 'bundle-vault');
    const file = path.join(bundleVault, 'Knowledge', 'link.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, newMemory('链接 测试'), 'utf8');
    const exported = exportBundle(bundleVault, { outRoot: path.join(root, 'bundles') });
    assert.equal(exported.ok, true, exported.message);
    const manifest = JSON.parse(fs.readFileSync(path.join(exported.dir, 'MANIFEST.json'), 'utf8'));
    const rel = manifest.files[0].path;
    const inBundle = path.join(exported.dir, ...rel.split('/'));
    const outside = path.join(root, 'outside.md');
    fs.writeFileSync(outside, fs.readFileSync(inBundle));
    fs.rmSync(inBundle);
    try {
      fs.symlinkSync(outside, inBundle, 'file');
    } catch (error) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOTSUP'].includes(error?.code)) {
        skipped += 1;
        console.log('    （本机没有创建符号链接权限，跳过）');
        return;
      }
      throw error;
    }
    const targetVault = path.join(root, 'import-target');
    const imported = importBundle(exported.dir, { vaultPath: targetVault, dryRun: true });
    assert.equal(imported.ok, false);
    assert.match(JSON.stringify(imported.errors ?? imported.message), /符号链接/);
    assert.equal(scanMemoryFiles(targetVault).length, 0);
  });

  check('④ 原子 rename：完整替换，失败清理临时文件', () => {
    const dir = path.join(vault, 'Decisions');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'atomic.md');
    writeFileAtomic(target, '旧内容\n');
    writeFileAtomic(target, '新内容\n');
    assert.equal(fs.readFileSync(target, 'utf8'), '新内容\n');
    assert.equal(
      fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')).length,
      0,
      '成功写入后留下临时文件',
    );

    const asDir = path.join(dir, 'as-dir');
    fs.mkdirSync(asDir);
    assert.throws(() => writeFileAtomic(asDir, '不能写到目录\n'));
    assert.ok(fs.statSync(asDir).isDirectory());
    assert.equal(
      fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')).length,
      0,
      '失败后临时文件没清理',
    );
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\nplatform-check：${passed} 通过 / ${failed} 失败 / ${skipped} 跳过`);
if (failed) process.exit(1);
