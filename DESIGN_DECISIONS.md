# 设计决策记录（DESIGN_DECISIONS）

这份文件记录**为什么这样做**，以及**哪些问题我们知道但决定不改**。

代码审查里常见的分歧是「A 说这里有 bug，B 说这是设计」——如果不把理由写下来，下一轮审查会重复问同一件事。所以这里按「决策 → 理由 → 代价 → 什么时候该重新考虑」来写。

---

## 1. 核心架构：文件即数据库

vault 就是一堆 Markdown 文件：一条记忆一个 `.md`，frontmatter 放元数据，正文放内容。目录按类型分（`Decisions/` `Preferences/` `Experiences/` `Knowledge/` `Projects/` `Profile/`），待确认的放 `Inbox/`，归档的放 `Archive/`，每日流水在 `Daily/`。

`.dsh-memory/` 里放的全是**运行态**：索引 `index.json`、注入快照 `last-inject.json`、命中计数 `hits.json`、锁 `lock/`、备份 `backups/`、设置 `l1-settings.json`、`ui.json`。**删掉整个 `.dsh-memory/` 不会丢任何记忆**，下次启动会重建。

为什么不做数据库（SQLite）：

- 人可以直接读、直接改、用 git 看 diff；换台机器拷文件夹就能用；
- 出了问题能用文本编辑器救回来，不需要工具；
- 插件本身没有原生依赖，装起来只是拷贝文件。

代价是我们得自己解决并发写入——见第 3 节。

---

## 2. 三层注入

| 层 | 内容 | 什么时候进 |
| --- | --- | --- |
| L0 | `pinned: true`、`status: verified` 且 `type` 是 `decision` / `preference` | 每一轮都全量注入（默认 ≤12 条 / 800 字） |
| L1 | 按这轮用户消息里的线索做词面检索 | 每轮重算，≤4 条，放提示词尾部 |
| L2 | 只在工具里给路径 | 模型要全文时自己 `memory_get` |

L0 放**硬规矩**（人定下的、不能忘的），L1 放**这轮可能用到的**。L1 只取 `user/message` 做线索：assistant 的长回复会把无关记忆拉进来，实测噪音明显更大。

L1 是词面匹配，不是语义检索。这是刻意的：嵌入模型要额外的服务与延迟，而记忆库规模（几十到几百条）用词面 + IDF 已经够用，且结果可解释（`memory_explain` 能说出「被哪个阈值挡下」）。

---

## 3. 锁：为什么是 mkdir 目录锁

用一个目录当锁：`mkdir` 在 Windows 和 POSIX 上都是原子的，`EEXIST` 就是「有人在用」，零依赖、零后台进程。

纪律：

- 只包「读-改-写」的毫秒级临界区，**不包模型调用、不包网络**；
- 拿不到锁默认等 2 秒，超时抛 `LOCK_TIMEOUT`，不做无限等待；
- 同一进程内嵌套加锁直接放行（`heldInProcess`），避免自己锁死自己。

**0.3.5 起**每把锁里写 `owner.json`：`{token, pid, createdAt}`。释放前读回来，**token 对不上就不删**——防的是这个场景：A 持锁超过 30 秒被判僵死，B 把锁回收并建了新的，A 醒来在 `finally` 里把 B 的锁删了，于是两个进程同时认为自己持有锁。

僵死锁的判定（0.3.5 起）：

1. 先把锁目录**原子 rename** 到 `lock.reclaim.<token>`（谁先挪走谁是赢家）；
2. 读里面的 `owner.json`：
   - 有 owner、pid 还活着 → **绝不回收**（哪怕 mtime 早就超过 30 秒）；
   - 有 owner、pid 已经不在 → 崩死留下的，**立刻回收**（不用白等 30 秒）；
   - 没有 owner 文件（旧版插件或崩在写 owner 之前）→ 只能看 mtime，同旧行为；
   - owner 文件存在但读不懂（半截写入、磁盘出错）→ 保守当「还有主」，不回收。

为什么活进程超过 30 秒也不回收：普通文件系统没有「仅当 owner 仍是 A 才 rename」的原子语义，一旦按 mtime 抢活着的人手里的锁，就可能出现「A 释放时把 B 的新锁挪走」。所以宁可让真卡死的活进程走 `LOCK_TIMEOUT` 报错、由人删掉 `.dsh-memory/lock` 恢复，也不自动抢。

**owner 写不进去就拒绝写入**：owner 不只是日志，回收与释放都要靠它证明所有权。锁目录建出来但 `owner.json` 写失败时，会回滚锁目录并抛 `LOCK_UNAVAILABLE`——没有所有权凭据的锁等于没有锁。

**局限（明确不支持）**：跨机器共享同一个 vault。`pid` 检查和本地文件系统语义在网络盘上都不成立。真要共享，用同步工具（Syncthing 等）而不是直接挂同一个目录。

---

## 4. 锁不可用 = 拒绝写入（0.3.5 起）

以前锁建不出来时会「降级为不加锁继续执行 + 写一行日志」。第二轮审查指出：**日志不能替代锁**——两个进程都降级，就还是并发覆盖。

现在改成 `throw LOCK_UNAVAILABLE`，调用方拿到 `{ok:false, message:'无法初始化记忆锁，已拒绝写入：…'}`。

理由：宁可让用户看到明确的失败并去修目录权限，也不要静默地丢数据。只读功能（`memory_search` / `memory_get` / 面板浏览）不受影响，它们本来就不加锁。

代价：`.dsh-memory` 目录损坏时整个记忆系统不能写。这是有意为之——那种状态下索引也写不进去，继续写只会积累更多不一致。

---

## 5. 哪些是「已知、但决定保留」

| 项 | 审查意见 | 我们的决定与理由 |
| --- | --- | --- |
| 自写 YAML 子集解析 | 只支持子集，复杂值可能解析错 | **保留**。零依赖是硬约束（插件不能带 node_modules）；写入端只产出我们自己序列化的格式，不支持的输入会在读取时报错而不是乱猜。换 `js-yaml` 会带依赖并改变 frontmatter 的宽松语义 |
| 收盘的跨进程「原子领取」 | 两个进程可能同时跑收盘 | **保留**。实际用 `digest-state.json` + 锁做双保险，并发窗口只有一个 tick 的几毫秒；真出问题最坏是多一次模型调用、结果仍只有一份。做租约要新增状态机，收益不抵复杂度 |
| 缓存指纹只用 `mtime + size` | 同尺寸同时间戳的改动会漏检 | **保留**。vault 是本地文件、写入都经过我们自己的落盘函数；全量 hash 每次启动都要读全部文件，几十毫秒换一个几乎不发生的漏检，不划算 |
| `last-inject.json` 所有会话共用 | 多会话会互相覆盖 | **保留（并已标注）**。它是「给人看的快照」，不是注入的数据源——每轮注入是现算的。面板显示的是「最近一次是谁注入的」，不是「所有会话的注入」 |
| L1 词面匹配 | 不理解同义词 | **保留**。见第 2 节；同义扩展可以以后加同义词表，不需要上嵌入模型 |

---

## 6. 会破坏兼容性的改动（改动前要想清楚）

- **vault 目录结构**是公开契约（`Inbox/` `Decisions/` …）。挪目录会让用户的记忆「消失」，只能在读层做兼容，不能在写层改路径。
- **frontmatter 字段名**同样是契约（`id` `type` `status` `created_at` `updated_at` `importance` `tags` `pinned` `expires` `evidence` `schema_version`）。v0.4.0 起新写入额外带 `memory_schema: dsh-memory-yuan` 与 `trust`（`status` 是 lifecycle 四态）：旧客户端继续按合成 `status` 读，旧记录在读取层归一化，不改原文件。
- **锁目录结构**：0.3.5 起锁目录里多一个 `owner.json`。旧版本看到的还是一个 `EEXIST` 的目录 → 正常等待；新版本看到没有 `owner.json` 的旧锁 → 按 mtime 判定。双向兼容。
- **工具的 output schema**：字段只能加，不能删或改类型（模型侧与测试都依赖它）。

---

## 7. 暂不打算改

- **拆组件（2026-12-20 更新）**：v0.4.3 已把星图从 `lib/client.js` 拆到 `lib/client.graph.js`，通过 `__ModuleLoader__` 的 chunk 机制加载（见第 12 节）。`MemoryPanel` 仍保留单文件，hook 顺序由 `eslint-plugin-react-hooks` 的 `rules-of-hooks` 在 CI 里拦，加上 `ErrorBoundary` 兜底；以后按功能继续拆。
- **3D 星图**：只做「能转、能缩放、点得中」，不做物理或更精细的动画。斜向拖动时 yaw 和 pitch 同时变是三维旋转的正常现象，不再「修」它。
- **更花哨的收盘**：收盘只做「3–6 句当天归拢」，不做周报/月报生成——那是另一件事。

---

## 8. 已知限制

- 不支持跨机器同时写同一个 vault（见第 3 节）。
- 收盘（每日归拢）依赖 DSH 正在运行；没开机就不会补跑，第二天会补当天的。
- L1 只对中文做 2–6 字片段切词 + 英文单词切分，其他语言效果一般。
- 敏感内容检测是正则启发式，用来提醒而不是拦截；它认不得只有人能看出来的秘密。
- 搜索是文件级的，不是数据库索引；库大到几万条时要重新评估。
- **备份不是「每次写都留」**：改正文/元数据、改状态、归档、覆盖收盘摘要前会备份，且备份失败就拒绝写入；读取计数（`reads`）、每日流水追加、导入新增文件不备份。这样既守住了「改动可回退」，又不会让备份目录被高频计数撑爆。
- **导入是「不覆盖 + 越界拒绝」**：同内容跳过，不同内容另存为 `.导入-时间戳`；包内文件必须是 `<标准目录>/*.md` 普通文件，不接受符号链接、不接受跑到 vault 之外的路径；包超过 2000 个文件 / 单文件 2MB / 合计 20MB 直接整体拒绝。

## 9. 为什么给记忆库加「本地 git 快照」

**决定（2026-12-04）**：vault 若是 git 仓库，收盘结束后自动 `git add -A` + `git commit -m "收盘 <日期>"`，没改动就跳过；`.dsh-memory/` 进 `.gitignore`；**不推任何远程**。

**为什么**：备份总闸（第 8 节）解决的是「单个文件改坏了能找回最近 5 份」；它解决不了「昨天下午我改了哪三处、为什么改」。记忆是长期资产，需要一条可推导的变更史，而且 `git diff` / `git revert` 是现成的、零依赖的、用户本来就懂的工具。

**为什么不推 GitHub**：vault 是私人记忆，正文本身敏感；本地 git 已经能给「时间线 + 可回滚」，远程只会多一层泄露面。

**为什么放在收盘而不是每次写入**：每次写入提交会让历史变成几千条无意义 commit；一天一个 commit 足够回滚，且天然对齐「今天改了什么」的问题。

**为什么不阻塞**：git 不可用、仓库报错都只记一行日志，不影响收盘与记忆写入——快照是保险，不是依赖。

## 10. 旧记忆 schema 迁移（v0.4.1）

**决定（2026-12-20）**：`memory_migrate` 支持 `schema: true` 给旧格式记忆补 `memory_schema` / `schema_version` / `trust`，默认只读预览；正式执行前先全量备份并写 sha256 清单，再按批事务写入，完成后逐文件校验。`memory_migrate_undo` 按 `jobId` 用备份 + 清单 + 逐文件 hash 还原，外部改过或目标冲突的条目跳过并列为冲突，可重复调用。

**边界**：只改 frontmatter 与 Inbox 到标准目录的移动，不自动改写无法确认的旧 id / 未知格式；目标冲突不覆盖；源文件在预览后被改动则跳过。撤销不删除归属不明的目标。

## 11. 近期记忆块与搜索语法（v0.4.2）

**决定（2026-12-20）**：近期块（`inject.recentBlock.enabled`）默认关闭；启用时每个 session 只在首轮注入一次，后续轮次仅当用户显式点名时才再注入。候选限 `decision`/`preference`/`project-state`、`lifecycle: active`、`trust: verified`、`occurred_at`（无则 `created_at`）在 7 天内；按 `recency×0.6 + importance/100×0.4` 排序，最多 5 条、最多 600 估算 token，且受总预算和 L0 占用的剩余额度约束；与 L0 去重、不占 L1 已注入名额。首轮即使没选出条目也写 `recentSeen: []` 标记该会话已尝试。

**搜索语法**：`memory_search` 与流水搜索共用 `type:`/`tag:`/`before:`/`after:` 前缀（`type:daily|project` 只用于流水）；未知前缀、空值、非法日期按普通词处理；`before`/`after` 对记忆按 `updated` 日期严格过滤，对流水只按 Daily 文件名日期过滤（项目日志不受日期限制）。

## 12. UI 拆分与三平台 CI（v0.4.3）

**探针结论（2026-12-20）**：运行时 `3.0.0-rc.3` 的 `@deepseek-ai/dsh-client-modules` 支持 `window.__ModuleLoader__.load({ id, chunk: 'client.<name>.js', factory(require) { const module = { exports: {} }; ...; return module.exports; } })`；入口用 `deps: ['./client.<name>.js']` 声明，`require('./client.<name>.js')` 同步取导出；宿主静态路由只接受同目录、匹配 `client.<name>.js` 的 chunk 文件（不接受 `client.node.js`）。因此星图物理拆分为 `lib/client.graph.js`，入口 `lib/client.js` 保留，`dsh-memory-yuan` 的 client 入口不变。

**体检页签**：星图顶部新增「体检」只读页签，复用 `/review` 五组单子（stale / unused / merge / noEvidence / expired）；点击条目回星图高亮对应节点，不改变任何状态。

**CI**：`.github/workflows/test.yml` 在 Ubuntu / Windows / macOS × Node 20 / 22 跑 `npm test`（含 `scripts/platform-check.mjs`：CRLF 读写、嵌套中文/空格路径、符号链接拒绝、原子 rename），lint 在 Ubuntu Node 20 上跑。Windows 上脚本只用 Node 实现，不依赖 POSIX 命令。
