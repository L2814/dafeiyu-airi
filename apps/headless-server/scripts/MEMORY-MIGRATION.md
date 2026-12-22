# AIRI 记忆：唯一真源与旧库导入

## 结论先行

**新库是唯一真源（single source of truth）**：

```
C:\Users\PC\AppData\Roaming\@proj-airi\stage-tamagotchi\headless-data\memory\memories.json
```

所有读写（对话内 `memory_recall` / `memory_save`、HTTP `GET/POST /memories`、迁移脚本）都只认这个文件。
旧库（`C:/tmp/airi-qq-context/memory.json`、`C:/tmp/airi-existing-memory.json`）从 2026-11-30 起**只作为历史导出，不再被任何运行中的服务当作真源读取**；它们的唯一用途是被本脚本单向导入。

## 条目 schema（不要随手加字段破坏兼容）

`memory-store.mjs` 的读取路径只依赖下列字段，其余字段允许存在但不会被展示：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 唯一。新写入 `mem-<ts>-<rand5>`；迁移条目 `mem-legacy-<hash12>` |
| `description` | string | 标题/一句话（`memory_recall` 命中权重与展示主体） |
| `body` | string | 正文 |
| `importance` | 1..10 | 迁移条目缺省 4（旧实现默认值） |
| `source` | string | `headless`（对话写入）/ `legacy`（迁移） |
| `createdAt` | ISO string | **迁移条目按旧时间回填**，因此可以按时间排序显示 |
| `deleted` | boolean? | 显式 `true` 的条目被读取路径过滤 |
| `legacyId` / `legacyKey` / `migratedFrom` | string? | 迁移溯源，用于幂等 |

## 迁移脚本

`apps/headless-server/scripts/migrate-memory.mjs`（纯 Node，无依赖）

```powershell
# 1) 预演，不写库（默认行为）
node E:\airi\apps\headless-server\scripts\migrate-memory.mjs --evidence-dir <输出目录>

# 2) 真写库（会先备份 memories.json -> memories.json.bak-YYYYMMDD-HHmm）
node E:\airi\apps\headless-server\scripts\migrate-memory.mjs --apply --evidence-dir <输出目录>

# 3) 再跑一遍即为幂等校验：新增必须为 0，日志出现 "nothing new to write"
```

可选参数：

- `--target <path>` 覆盖目标库
- `--snapshot-dir <dir>` 旧源只读快照目录（默认 `C:/tmp/airi-memory-migrate/src`）
- `--near-hours <n>` 文本不同但时间相近的判同窗口（默认 168 小时；源与库都没有时间戳时按同一条处理）
- `--no-snapshot` 不写快照
- `--evidence-dir <dir>` `stats.json` / `migrate.log` 输出目录

输出统计字段：`read / normalized / dedupeMerged / added / totalBefore / totalAfter / corruptSkipped / deletedSkipped / alreadyPresent / duplicateText / importanceFloored / noTimestamp`。
损坏源**不会静默**：全 NUL 文件报 `corrupt-all-zero`，解析失败报 `corrupt-parse`，结构不符报 `corrupt-shape`，各计一次并写进日志与 `stats.json.warnings`。

## 幂等与并发

- 幂等靠三重键：`legacyId`（旧 id）/ `legacyKey`（规范化正文 hash）/ 正文文本 hash + 时间近邻。重复执行只补「库里缺的」。
- 目标库同时被运行中的 headless 服务写（对话时追加记忆）。脚本采用 read-modify-write + 原子 rename，并在写完后重读核对；若发现本轮条目被并发覆盖，最多重试 3 轮（`raceRepairs` 计数）。
- 进度水位写在 `...\memory\migrate-state.json`（各源 path/bytes/sha256/status/added），供人工核对「上次导入的是哪个版本」。

## 后续可选：旧 dump 若仍被旧进程追加时怎么处理

**本仓库不启动任何定时任务**，以下只是建议命令，需要谁决定谁执行。

前提判断（先确认旧库是否还在长）：

```powershell
Get-Item C:\tmp\airi-qq-context\memory.json, C:\tmp\airi-existing-memory.json |
  Select-Object FullName, Length, LastWriteTime
```

如果 `LastWriteTime` 仍在推进（旧僵尸进程还在写），三选一：

1. **推荐**：先处理僵尸进程，让旧库彻底静止，然后只跑一次迁移（当前状态即此）。
2. 需要一个临时兜底时，用「只增量、不删库」的重复导入（脚本本身幂等，重复跑只会有 `added` 增量）：
   - Windows 计划任务（每 30 分钟）：
     ```powershell
     schtasks /Create /TN "airi-memory-legacy-import" /SC MINUTE /MO 30 /TR ^
       "node E:\airi\apps\headless-server\scripts\migrate-memory.mjs --apply --evidence-dir C:\tmp\airi-memory-migrate\cron" /F
     ```
     删除：`schtasks /Delete /TN "airi-memory-legacy-import" /F`
3. 干脆断开旧库：确认旧进程已死后，把 `C:/tmp/airi-qq-context/memory.json` 改名归档，避免下次误导入。

不建议方向（已排除）：把旧库当第二真源做双向同步 —— 会重新制造两套 id、两套时间，正是这次分裂的成因。

## 已知数据质量

- 主源实际是 `C:/tmp/airi-qq-context/memory.json`（1009 条），不是任务书里写的 `airi-opencode-memories.json`（该文件 696,091 B 全是 0x00，崩溃残留，0 条可用）。
- 1009 条里 446 条旧 `importance` 缺失，按旧默认 4 导入。
- 1 条正文 11,474 字（GTA VI 群聊长文），`memory_recall` 会原样返回整段 body，单次命中可能让响应体到 ~30 KB。
- 旧库 `persona` 字段并存两种值（`qJa4h06hUjoj9-sNoXsAV` 989 / `default` 20），迁移时保留在条目上，未做归并。
