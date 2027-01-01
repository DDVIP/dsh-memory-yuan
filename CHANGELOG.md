# 更新记录

## 0.4.5 — 2026-12-26

- 适配 DSH 0.4.0-alpha.1：认证关联服务优先使用 `connection:authentication`，保留 `connection.authentication` 回退以兼容 0.3 及更早版本。
- `engines.dsh` 与可选 peerDependencies 范围放宽为 `>=0.2.1-rc.2 <0.5.0-0`。
- 新增 `watchAuthentication` 兼容性测试（新键、旧键、兼容层双键只绑定一次）。
- 验证兼容 DSH 0.4.0-rc.2；README 兼容范围更新至 0.4.x。

## 0.4.4 — 2026-12-20

- 修复 v0.4.3 拆分星图 chunk 时漏掉 `STATUS_COLORS` 定义，导致打开记忆面板报 `ReferenceError: STATUS_COLORS is not defined` 的问题。
- ESLint 增加 `no-undef: error`，防止拆分/移动代码后再次漏定义。

## 0.4.3 — 2026-12-20

- 星图代码从 `lib/client.js` 拆到 `lib/client.graph.js`，通过 DSH 的 `__ModuleLoader__` chunk 机制加载；入口声明 `deps: ['./client.graph.js']`。
- 星图新增只读「体检」页签：复用 `memory_review` 五组单子，点击条目回图里高亮节点。
- CI 扩为 Ubuntu / Windows / macOS × Node 20 / 22，`npm test` 包含 `scripts/platform-check.mjs`（CRLF 读写、路径分隔符、符号链接拒绝、原子 rename）。

## 0.4.2 — 2026-12-20

- 新增可选、默认关闭的近期记忆块：每会话首轮最多注入一次，最多 5 条、600 估算 token，与 L0/L1 去重。
- `memory_search` 与流水搜索新增 `type:` / `tag:` / `before:` / `after:` 前缀语法；未知前缀按普通词处理。

## 0.4.1 — 2026-12-20

- 新增 `memory_migrate schema: true`：旧格式记忆补 `memory_schema` / `schema_version` / `trust`，正式迁移前先备份并写 sha256 清单，按批事务写入、逐文件校验。
- 新增 `memory_migrate_undo`：按 jobId 用备份与清单还原，外部改动或冲突条目跳过并列出，可重复调用。

## 0.4.0 — 2026-12-20

- 分层为 `domain/`、`lib/`、`infrastructure/`；frontmatter 解析、记忆校验与 `estimateTokens` 新公式抽为纯函数。
- 双格式读取与 `memory_schema` 新写入：旧记录读取时归一化，不修改原文件；新增只读迁移预检修复。
- 新增事务层 `withVaultTransaction` / `withVaultBatches`，批量写入不嵌套取锁，失败回滚到事务开始时。
- L1 增加会话级去重与「每会话首次注入才计 hits」，记录写入 `last-inject.json` 的 `session` / `l1Seen`。
