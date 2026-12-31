# AIRI & OpenCode 多 Agent 协同更新日志（CHANGELOG）

> **记账规则**：凡是对 `E:\airi`、`C:\tmp\oc-brain`、`C:\tmp\exec-run`、`C:\tmp\stardew-combat-rl2` 进行代码、配置、依赖或权重修改的 Agent，均须在完成后按倒序（最新在最上）追加一条记录。
> **标准字段**：`时间` | `执行者` | `涉及文件` | `改动内容` | `验证结果`

---

## [2026-12-25 19:27] — `antigravity`（方案 A 迭代闭环 Round 7：出站链路全收口与最终整合候选冻结）
- **状态**：严格在物理隔离目录 `E:\airi-worktrees\phase-f-r5\` 内完成 `F-R7-01` ~ `F-R7-10` 全部开发与单次全量回归，生成独立 Staging 整合候选并**进入研发冻结（等待独立源码审查与 G2 24h 观察总结）**。**未合并至 `E:\airi` 生产目录、未重启任何 G2 现场服务、未发真实 QQ、未修改真实记忆库。**
- **生产冻结校验**：**130 / 130 个冻结文件 `MISMATCHES=0`**；G2 进程 `76224` / `45128` / `112572` 原 PID **3/3** 在线、0 重启。
- **交付成果**（均在隔离 worktree / `round-07/`）：
  - `qq-outbound-gateway.ts`：新增 `rawSegments?`、`rawSegDigest` 指纹、`unknownHoldTimeoutMs` 有限等待解阻塞、`closedReplyIds` 跨重启持久化、`lateAfterClose`、`maxRecords`/`idempotencyRetentionMs`/`pruneHistory()`、损坏状态文件安全保护与旧 v1 状态兼容。
  - `qq-onebot-transport.ts` / `qq-outbound-adapter.ts` / `qq-onebot.ts`：关闭网关重复限流（保留 `rateOk()` 为单一权威），将全部 6 个剩余发送入口（`sendText`/`sendVoice`/`sendImage`/`sendSticker`/`habitTick`/`reminderTick`）收口至 `sendSegmentsViaGateway`；静态扫描 `DIRECT_OB_SEND_LINES=1`（仅 `createOneBotOutboundTransport`，**0 旁路**）。
  - `E:\airi\.tools\qa-loop\round-07\tool-risk-recheck.json`（复核 Round 6 新增 8 工具风险与权限边界；未扩新工具，维持 14/56，继续阻断 17 高危与 `web_fetch`）。
  - `E:\airi\.tools\qa-loop\round-07\staging-out\qq-onebot.bundle.mjs`（`652,800 B`，SHA-256 `AC16D21924817D46676ABCDC91B427F11CBE3CB45D8D9E1351C547F63ABB9AE0`，`release-manifest-r7.json` 6/6 markers 全 `true`）。
  - `qq-round7-integration.test.ts`（新增 **30/30** 场景，含真实 `createQqOnebotService` → 本地 HTTP Mock OneBot 5 条全链路 E2E；修复了 mock URL `?access_token=` 剥离、`R7-02` 切片边界与 `R7-09` 真实重复双发）。
- **验证结果**：QQ **20/20 (292/292, `QQ_R7_EC=0`)**、Headless **25/25 (104/104, `HEADLESS_R7_EC=0`)**、`tsc` **`TSC_R7_EC=0`**、continuity **25/25 (`CONT_R7_EC=0`)**、Benchmark **21/21 (`regressed=false`, `BENCH_R7_EC=0`)**、`STAGING_R7_EC=0`、`FROZEN_R7_CHECKED=130 MISMATCHES=0`。

---

## [2026-12-25 19:17] — `antigravity`（方案 A 迭代闭环 Round 6：Outbound Adapter 接入 + 8 工具扩面 + 来源治理）
- **状态**：严格在物理隔离目录 `E:\airi-worktrees\phase-f-r5\` 内完成 `F-R6-01` ~ `F-R6-10` 开发与单次全量回归。**未合并至 `E:\airi` 生产目录、未重启任何 G2 现场服务、未发真实 QQ、未删除/合并真实记忆。**
- **生产冻结校验**：扩充至 **130 个文件**（含 `tools\airi-lifecycle.ps1`），**`MISMATCHES=0`**；G2 进程 `76224`/`45128`/`112572` 原 PID 0 重启。
- **交付成果**（均在隔离 worktree）：
  - `qq-onebot-transport.ts`、`qq-outbound-adapter.ts`（OneBot11 HTTP/action 协议映射、segments、业务适配器），收口 `OB-08`（`askOwnerTool`）与 `OB-09`（`handleOwnerHabitCheckIn`）直调旁路（静态扫描确认其余 2 处为 `habitTick`/`reminderTick`）。
  - `qq-outbound-gateway.ts`：新增 `requestFingerprint` 冲突绑死（`IDEMPOTENCY_KEY_PAYLOAD_CONFLICT`）、多段消息双层标识（`replyId`/`partId`/`partIndex`/`attemptId`）与 `dispatchMultiPartReply`（部分成功挂起后续段）。
  - `qq-governance-adapter.ts`：治理试点从 **6 → 14**（`25.0%` of 56：新增 3 L0 + 5 L1），17 高危工具继续硬阻断。
  - `memory-schema.{mjs,d.mts}` / `memory-store.mjs`：新增 `buildMemoryProvenance` 与 `PROVENANCE_STATUSES`；修正 `179` 条语义为 `owner_scope_declared`。
  - `qq-outbound-r6.test.ts`（新增 **42/42** 场景：真实 `node:http` OneBot mock、真实子进程 `exit(137)` 崩溃恢复、多段部分成功、8 工具扩面、来源与跨 scope 防合并）。
  - `E:\airi\.tools\qa-loop\round-06\dup-memories-analysis.json`（快照已删零写入：`15,327` 条 / `868` 组重复：`same_event=0`、`diff_time=852`、`diff_scope=16` 严禁自动合并）。
- **验证结果**：QQ **19/19 (262/262, `EC=0`)**、Headless **单次 25/25 (104/104, `EC=0`)**、`tsc` **`EXIT=0`**、`memory-schema.d.mts` **`EXIT=0`**、continuity **25/25 (`EC=0`)**、Benchmark **21/21 (`regressed=false`, `EC=0`)**、`DUP_EC=0`。

---

## [2026-12-25 18:59] — `antigravity`（方案 A 迭代闭环 Round 5：`5B` Outbound Gateway 物理隔离原型 + `5C` Phase G 进阶离线核查）
- **状态**：严格在物理隔离目录 `E:\airi-worktrees\phase-f-r5\` 内完成 `F-R5-01` ~ `F-R5-10` 开发与全量验证。**未合并至 `E:\airi` 生产目录、未重启任何 G2 现场服务、未发真实 QQ、未修改真实记忆库。**
- **生产冻结校验**：开发前后核对 `E:\airi` 生产静态文件与 `C:\tmp\airi-qq-onebot\config.json` 共 **129 项，`MISMATCHES=0`**；G2 进程 `76224`/`45128`/`112572` 原 PID 连续运行 0 重启。
- **交付成果**：
  - `E:\airi\.tools\qa-loop\round-05\outbound-inventory.json`（盘点全部 10 条实际 QQ 出站路径 `OB-01`~`OB-10`，识别 2 处直调 `obApi('send_private_msg')` 旁路：`7638`/`7713`）。
  - `E:\airi-worktrees\phase-f-r5\apps\companion\src\main\qq\qq-outbound-gateway.ts`（确定性零 LLM：10 态状态机、可信权限隔离、幂等去重、超时/失包/无效回执进 `unknown` 禁盲目重发、迟到回执对账、重启 `sending→unknown` 崩溃恢复、优先级队列与同会话严格 FIFO、双层限流）。
  - `E:\airi-worktrees\phase-f-r5\apps\companion\src\main\qq\qq-outbound-gateway.test.ts`（6 大类 **32/32** 场景通过）。
  - `E:\airi\.tools\qa-loop\round-05\phase-g-advanced-audit.json`（只读快照已删、零写入：总 `15,307` 条、`missingScope=15,128`、已有 `scope=179` 全部 `owner`/`headless`/`semantic` 且 `hasSourceConvo=0/179`、`unexpectedOverwriteCount=0`、`duplicateIdKeys=0`、`duplicateContentGroups=866`、ID/内容/扩展字段保留率全 **100%**）。
- **验证结果**：QQ **18/18 (220/220, `EC=0`)**、`tsc` **`EXIT=0`**、Headless **25/25 (104/104)**、continuity **25/25 (`EC=0`)**、Benchmark **21/21 (`regressed=false`, `EC=0`)**、`PG_ADV_EC=0`。

---

## [2026-12-25 17:01] — `antigravity`（方案 A 迭代闭环 Round 4 **`G2` 现场灰度部署上线 + `T+0` 冒烟通过**）
- **状态**：经主人明确批准，已上线冻结候选 `phase-f-r4-g2`（**进入 24 小时版本冻结观察窗口至 `2026-12-26 17:00`，暂停功能开发与记忆迁移**）。
- **现场变更**：
  - `C:\tmp\airi-qq-brain` ACL 已通过 `acl-hardening.ps1` 收紧（`ACL_APPLY_EC=0`）：仅 `HOSINONYA\PC` / `BUILTIN\Administrators` / `NT AUTHORITY\SYSTEM` 全控；新生成的 `.audit-hmac.key` 自动继承紧权限。
  - `apps/companion/out/main/index.js` 经 `deploy-canary.ps1 -GovernanceMode owner_canary` 原子替换为 `F100128DEE03B0C1C2F338BCE1C9BF33AAF19BACFC7624F68F5E6DFDF4F13371`（`892,192 B`）；备份完整保留于 `E:\airi\.tools\qa-loop\round-04\live-backup\out\`（`AED10297...963B`）。
  - 传入环境变量：`AIRI_QQ_GOVERNANCE_MODE=owner_canary`、`AIRI_QQ_CANARY_SAFETY_GATE=1`、`AIRI_QQ_ALLOW_DANGEROUS_LEGACY=0`、`AIRI_QQ_DENY_UNCLASSIFIED=1`、`AIRI_QQ_WEB_FETCH_ENABLED=0`。
- **`T+0` 冒烟验证**：`KEEPER_COUNT=1`（`76224`）、`COMPANION_PROCS=1`（`45128`）、`HEADLESS_PROCS=1`（`112572`）；6 个 HTTP 端口（`18810`/`18800`/`8931`/`8932`/`8933`/`9223`）全 `200`、3 个 TCP 端口（`7863`/`7864`/`9880`）全 `True`；双 Electron 窗口挂载、`svc-tts.err.log=0B`、真实记忆库未迁移（`missingScope=15,128` 未变）、`16:59:13` 自然 QQ 群消息 `reply-done` 正常；`qq-agent-audit.jsonl` 尚未触发试点工具（`not_exercised`）。
- **回滚命令**：`powershell -File E:\airi\.tools\qa-loop\round-04\rollback-canary.ps1`（属 Companion 局部回滚）。

---

## [2026-12-25 16:46] — `antigravity`（方案 A 迭代闭环 Round 4 `G2-Preflight`：`F-R4-G2-01` ~ `09`）
- **状态**：已完成主人批准的 `G2-Preflight` 隔离准备包。**未覆盖线上 `apps/companion/out/main/index.js`、未修改生产 ACL、未重启现场服务、未发真实 QQ、未动真实记忆库。**
- **涉及文件与交付**：
  - `qq-governance-adapter.ts` / `qq-tool-dispatch.ts`：新增独立 **Canary Safety Gate**（先于新旧分支执行，硬阻断 `17` 个高危旧工具与未知工具，放行 `40` 个低风险/已治理工具含 `qq_tool_index`）；新增 `HARD_DENY_NO_SHADOW_DOWNGRADE` 杜绝 `shadow`/`owner_canary` 权限降级。
  - `qq-onebot.ts`：新增 `resolveAndValidatePublicHost`（逐跳校检全部 DNS A/AAAA 记录）、`AIRI_QQ_WEB_FETCH_ENABLED=0` 开关与 `untrustedNotice` 警示。
  - `qq-entry-e2e.test.ts`：扩充至 8/8（新增 57 项 Canary Gate 全覆盖 + DNS/多记录/非 HTTP 重定向/kill-switch SSRF 单测）。
  - `E:\airi\.tools\qa-loop\round-04\`：`release-manifest.json`（完整 64 位 SHA-256，最终 Staging `main/index.js`: `F100128D...13371`，`892,192 B`；完整备份 `live-backup/out/` 共 8 文件）、`acl-hardening.ps1`、`deploy-canary.ps1`、`rollback-canary.ps1`、`verify-canary.ps1`、`observation-plan.json`（修复了 `-WhatIf` 实测抓出的 PS 5.1 `Get-FileHash` 与 `${TargetDir}:` 细节，并修正 CDP `/json/version` 探针）。
- **混合版本兼容性事实**：`airi-lifecycle.ps1` 由 Companion 拉起 `headless-server`（从源码直接加载），故 G2 重启 Companion 时 Headless 会自动加载已修复的 `audit-logger.mjs` 与 `memory-schema.mjs`（零 RPC 破坏、审计文件隔离）。
- **验证结果**：`STAGING_BUILD_G2P_EC=0`、`TSC_QQ_G2P_EC=0`、Headless **25/104 (`EC=0`)**、QQ **17/188 (`EC=0`)**、continuity **25/25 (`EC=0`)**、Benchmark **21/21 (`regressed=false`, `EC=0`)**、`RB_WHATIF_EC=0` / `DEP_WHATIF_EC=0` / `ACL_WHATIF_EC=0` / `VERIFY_EC=0`（线上基线 `KEEPER_COUNT=1`、6 端口全 `HTTP 200`）。

---

## [2026-12-25 16:35] — `antigravity`（方案 A 迭代闭环 Round 4 G1：4A～4C + Phase G 离线记忆迁移演练）
- **状态**：已完成主人批准的 **G1（隔离开发、Staging 构建、备份与回滚演练）+ Phase G（离线副本 Dry-run）**。**未覆盖线上 `apps/companion/out/main/index.js`、未重启现场服务、未发真实 QQ、未修改真实 15,224 条记忆库（SHA-256 前后一致）。**
- **涉及文件与关键修复**：
  - `E:\airi\apps\headless-server\src\prompt-orchestration.d.mts`（新建）、`qq-onebot.ts`（`Buffer`→`Uint8Array`）、`qq-tool-dispatch.ts`（`farmControl.call` 签名 + `async qq_tool_index`）、`C:\tmp\airi-qq-onebot\tsconfig.qq-check.json`（补 `vitest` 类型映射）→ **`tsc qq-check EXIT=0`**。
  - `qq-onebot.ts`：加固 `isPrivateHost`（IPv6 ULA/link-local/`::`/`::ffff:`/`100.64/10`/尾部点号）+ `webFetchTool` 改为 `redirect: 'manual'` 逐跳校检（最多 3 跳）+ `resultTrustLevel: 'untrusted_external'` + `stop()` 关闭 `qqGovernanceAdapterInstance`。
  - `qq-governance-adapter.ts`：补齐漏记的 8 个 `okm_*`/`cwagent_*` 工具（清单升至 **56 工具：6 `governed` / 50 `legacy_restricted`**）；新增四态灰度开关 `disabled/shadow/owner_canary/enforced`（支持 `AIRI_QQ_GOVERNANCE_MODE`，默认 `owner_canary`）。
  - `audit-logger.mjs`：`loadOrCreatePersistentHmacKey` 改用 `flag: 'wx'` 互斥创建 + `EEXIST` 重读校验，绝不静默覆盖损坏密钥。
  - `memory-schema.mjs`：**Phase G 实测抓出并修复真实丢字段 Bug**（`migrateLegacyMemoryRecord` 改为 `{ ...legacy, ...base }`，`1,105` 条含扩展字段记录保留率 **`8.69%` → `100%`**）。
  - `qq-entry-e2e.test.ts`（新建 6 条：真实 `createQqOnebotService()` WS 消息入口端到端、SSRF 302 阻断、群友 `perm-denied`、四态灰度零双执行、损坏 HMAC 密钥防覆盖）。
  - 证据与产物：`E:\airi\.tools\qa-loop\round-04\`（`staging-out/`、`staging-manifest.json`、`live-backup/`、`rollback-rehearsal/`、`memory-dryrun/dryrun-report.json`，临时快照副本已清理）。
- **验证结果**：
  - `tsc qq-check`：**`EXIT=0`**；`node --check` + 全部 `.d.mts` `tsc --strict`：**`EC=0`**。
  - Headless 隔离全量 vitest：**25 files / 104 tests passed (9.58s, `EXIT=0`)**。
  - Companion QQ 隔离全量 vitest：**17 files / 186 tests passed (1.62s, `EXIT=0`)**。
  - `context-continuity.test.mjs`：**25/25 passed (`EXIT=0`)**；Benchmark CLI：**21/21 passed (`regressed=false`, `EXIT=0`)**。
  - Staging 构建：`886,774 B`（SHA256 `BD7CC909...607A`，线上 `AED10297...963B` 未动），回滚演练精确一致。
  - Phase G Dry-run：15,224/15,224，ID/内容/扩展字段保留率全 **100%**，`idempotentExact=true`，非主人零泄漏，原库 SHA-256 前后一致。
- **G2 部署前已知待办**：① 收紧 `C:\tmp\airi-qq-brain` 下 `.audit-hmac.key` 的 Windows ACL 继承（当前继承 `Users:(RX)` / `Authenticated Users:(M)`）；② 如实声明 `smarthome_control`/`okm_*`/`cwagent_*` 仍受旧 `isOwnerPrivate` 保护、未迁入新适配层。

---

## [2026-12-25 16:23] — `antigravity`（方案 A 迭代闭环 Round 3：QQ OneBot 最小治理接入与前置安全补强）
- **状态**：已完成 `F-R3-01` ~ `F-R3-14` 隔离开发与全量回归验证（未构建上线 `out/main`、未重启现场服务、未发真实 QQ、未动真实记忆库、未接入 QQ `PersistentTaskStore`、未启用 QQ L4 执行；报告自动发往 ChatGPT「改进建议回顾」，Round 4 开工前保持硬刹车等主人确认）。
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\audit-logger.{mjs,d.mts}`（新增 `runtime`/`entrypoint`/`instanceId`/`policyVersion`/`hashKeyVersion`/`turnId`/`attemptId`、`hashScopedIdentifier`、`loadOrCreatePersistentHmacKey` 及 `readonly hmacKey` 类型声明）。
  - `E:\airi\apps\headless-server\src\agent-core\task-store.{mjs,d.mts}`（新增 `recordLateSideEffectEvidence`，保留终态 `task.state` 同时记录迟到外部副作用对账回执）。
  - `E:\airi\apps\headless-server\src\agent-core\governance.mjs`（补登记 `qq_list_events` → L1、`qq_note_event` → L2）。
  - `E:\airi\apps\companion\src\main\qq\qq-governance-adapter.ts`（新建薄适配层：48 工具 `QQ_TOOL_MIGRATION_MANIFEST`、`6` 试点工具 `web_search/web_fetch/tasks_list/reminder_list/qq_note_event/qq_list_events`、可信身份转换且群管理不提权、资源级 `targetOwnerId`/`targetConvoKey` 校验、L4 硬禁、独立 `qq-agent-audit.jsonl`、`enabled:false` 返回 `GOVERNANCE_UNAVAILABLE`）。
  - `E:\airi\apps\companion\src\main\qq\qq-tool-dispatch.ts`、`qq-onebot.ts`（最小接线：可选 `governanceAdapter`、可信 actor 解析、`runQqToolLoop` 传入 `traceId`/`turnId` 与懒加载适配层单例）。
  - `E:\airi\apps\companion\src\main\qq\qq-governance-adapter.test.ts`（新建 7 条测试：48 工具清单、完整身份矩阵、6 试点工具 L0/L1/L2 与资源级拒止、L4/非试点/回滚开关拒止、跨重启 HMAC 稳定性与隔离审计文件、`recordLateSideEffectEvidence`、双回合 Scripted LLM 端到端模拟）。
  - `E:\airi\.tools\qa-loop\round-03\report-to-chatgpt.md`、`LOOP_PROTOCOL.md`。
- **验证结果**（证据：`E:\airi\.tools\qa-loop\round-03\`）：
  - `node --check`（15 `agent-core/*.mjs` + `engine.mjs`）：**16/16 EXIT=0**；`tsc --strict`（14 `agent-core/*.d.mts`）：**14/14 EXIT=0**。
  - `tsc qq-check`：**0 新增错误**（`qq-governance-adapter.ts` 0 错误，仅保留 4 个既有历史错误 + 1 个 `.ignored` 声明）。
  - Headless 隔离全量 vitest：**25 files / 104 tests passed (12.40s, EXIT=0)**。
  - Companion QQ 隔离全量 vitest：**16 files / 180 tests passed (1.14s, EXIT=0)**。
  - `context-continuity.test.mjs`：**25/25 passed (193ms, EXIT=0)**；Benchmark CLI（`phase-f-r3` vs `baseline`）：**21/21 passed (100.0%, 235ms, `regressed=false`, EXIT=0)**。
- **回退方式**：还原 `audit-logger.{mjs,d.mts}`、`task-store.{mjs,d.mts}`、`governance.mjs`、`qq-tool-dispatch.ts`、`qq-onebot.ts`，删除 `qq-governance-adapter.{ts,test.ts}` 与本条 CHANGELOG。

---

## [2026-12-25 16:07] — `antigravity`（方案 A 迭代闭环 Round 2：Phase F 方案 C+ 可靠性与安全强化）
- **状态**：已完成 `F-R2-01` ~ `F-R2-10` 隔离开发与全量验证（未构建上线、未重启现场服务、未发真实 QQ、未动真实记忆库、未提前接 QQ/OpenCode 主路径；报告待用户确认后发往 ChatGPT「改进建议回顾」）。
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\governance.{mjs,d.mts}`（新增 `buildAccessContext` fail-closed 无 `ownerId||1` 回退、`issueOwnerConfirmationToken` / `consumeOwnerConfirmationToken` 绑定一次性凭证、`auditGovernanceCoverage`、`executionSemantics`/`retryPolicy` 元数据）。
  - `E:\airi\apps\headless-server\src\agent-core\task-store.{mjs,d.mts}`（新增 7 态副作用状态机含 `unknown`、`requestCancel`/`finalizeCancel` 细分取消结果、`in_flight` 崩溃恢复转 `unknown` 禁盲目重试）。
  - `E:\airi\apps\headless-server\src\agent-core\audit-logger.{mjs,d.mts}`（新增零依赖异步有界队列 4096、20MB×10 轮转、L3/L4 `logCriticalSync`+`fsyncSync`、严格白名单 Schema、标准化 `reasonCode`、独立密钥 `HMAC-SHA256` `conversationHash`）。
  - `E:\airi\apps\headless-server\src\engine.mjs`（移除 `ownerId||1`、L4 强制绑定一次性凭证、高风险写审计失败直接拒止、`AbortController` 改由 `activeTurnBySession` 绑定 `taskId` 防误取消新回合、明确 `agent-tasks.json` 单写入者约束）。
  - `E:\airi\apps\headless-server\src\engine-agent-core.test.ts`（升级为绑定确认凭证与重放拦截验证）、`E:\airi\apps\headless-server\src\engine-fault-injection.test.ts`（新增 5 组故障注入：41/41 覆盖率、fail-closed 与凭证篡改/过期/重放、真实子进程 `exit(137)` 崩溃恢复转 `unknown`、取消隔离与终态防迟到覆写、审计轮转/队列满/高风险失败拒止/零泄漏）。
  - `E:\airi\.tools\qa-loop\round-02\report-to-chatgpt.md`、`LOOP_PROTOCOL.md`。
- **验证结果**（证据：`E:\airi\.tools\qa-loop\round-02\`）：
  - `agent-core/*.mjs` + `engine.mjs` `node --check`：**16/16 EXIT=0**；`agent-core/*.d.mts` `tsc --strict`：**14/14 EXIT=0**。
  - Headless 隔离全量 vitest：**25 files / 104 tests passed**（`9.96s`，无 `bad port`）。
  - `context-continuity.test.mjs`：**25/25 passed (180ms, EXIT=0)**。
  - Benchmark CLI（`phase-f-r2` vs `baseline`）：**21/21 passed (100.0%, 233ms, `regressed=false`, EXIT=0)**。
- **回退方式**：还原 `governance.{mjs,d.mts}`、`task-store.{mjs,d.mts}`、`engine.mjs`、`engine-agent-core.test.ts`，删除 `audit-logger.{mjs,d.mts}`、`engine-fault-injection.test.ts` 与本条 CHANGELOG。

---

## [2026-12-25 15:52] — `antigravity`（方案 A 迭代闭环 Round 1：Phase F `engine.mjs` 真正接入 `agent-core`）
- **状态**：本轮已完成隔离开发与全量验证（未构建上线、未重启现场服务、未发真实 QQ、未动真实记忆库；进入刹车状态，报告待发送至 ChatGPT「改进建议回顾」并等待用户确认 Round 2）。
- **涉及文件**：
  - `E:\airi\.tools\qa-loop\LOOP_PROTOCOL.md`、`E:\airi\.tools\qa-loop\round-01\report-to-chatgpt.md`（新建方案 A 人工确认刹车协议与脱敏报告）。
  - `E:\airi\apps\headless-server\src\agent-core\governance.mjs`（补齐 `BUILTIN_TOOLS` 全部 41 个真实工具 L0–L4 分级，未知工具继续 fail-safe `L3 + requiresOwnerConfirm:true`）。
  - `E:\airi\apps\headless-server\src\engine.mjs`（新增并导出 `executeGovernedLiteToolCall`；`HeadlessEngine` 接入 `model-registry`、`PersistentTaskStore` 启动恢复、`AbortController` 取消、`recordAuditEvent` 脱敏 JSONL 审计与全链路 `traceId`/`taskId`）。
  - `E:\airi\apps\headless-server\src\engine-agent-core.test.ts`（新增 3 条集成测试：L4 未确认拦截/确认放行/审计脱敏、启动崩溃恢复+取消+超时、畸形 JSON 拦截）。
- **验证结果**（证据：`E:\airi\.tools\qa-loop\round-01\`）：
  - `node --check`：`governance.mjs`、`engine.mjs` 均 EXIT=0。
  - Headless 隔离全量 vitest：既有 **23 files / 96 tests passed** + 新增 `engine-agent-core.test.ts` **3/3 passed (80ms)**，合计 **24 files / 99 tests passed**（首跑新测试类名误写 `AiriEngine`→`HeadlessEngine` 修正后全绿）。
  - `context-continuity.test.mjs`：**25/25 passed (250ms, EXIT=0)**。
  - Benchmark CLI（`phase-f-r1` vs `baseline`）：**21/21 passed (100.0%, 259ms, `regressed=false`, EXIT=0)**。
- **回退方式**：还原 `governance.mjs`、`engine.mjs` 改动，删除 `engine-agent-core.test.ts` 与本条 CHANGELOG。

---

## [2026-12-25 13:17] — `antigravity`（修复 QQ 表情包误发/冷却偷换图并重新部署上线）
- **根因证据**（`C:\tmp\airi-qq-brain\qq-exchanges.jsonl` 最近统计：`{ auto: 3, sent: 3, byId: 0, byAutoFallback: 3 }`）：
  - **100% 误发来自 `sticker-auto`**：大模型一张表情包都没选，`qq-onebot.ts:3523-3532` 却按 `65%` 私聊 / `50%` 群聊概率调用 `inferCompanionStickerHint` 盲猜关键词硬塞图（自称“大肥鱼”→ 强制甩出“大肥鱼思考中装傻”/“蓝大肥鱼被追问压力大”；说“确实”→ 强制甩出“猫揣手手围观看戏”）。
  - **冷却偷换图**：`qq-onebot.ts:4255-4262` 在选中的 `stickerId` 冷却中时，拿其外貌描述去模糊搜另一张图，容易情绪错配。
  - **提示词过度催发**：`QQ_RULES` / `stickerPromptBlock()` 曾要求“约 1/3–1/2 回复都带一张、不用追求 100% 对口”。
  - 核查确认 `sticker-curated.json` 38/38 ID 精确命中且无尾 8 位冲突，描述本身准确。
- **修复内容**（`E:\airi\apps\companion\src\main\qq\qq-onebot.ts`）：
  - 移除 `sticker-auto` 随机关键词硬塞分支。
  - `sendSticker` 遇指定 `stickerId` 冷却或不存在时记录 `sticker-skipped-cooldown-or-missing` 并直接跳过，不再按外貌词偷换。
  - 收紧 `QQ_RULES`、人设提醒与 `stickerPromptBlock()` 文案：仅在语境与适用时机真的吻合时带精确 `[[sticker:8位ID]]`，拿不准一律不发。
- **验证与部署**（备份与构建目录：`E:\airi\.tools\qa-sticker-fix\`）：
  - Companion QQ 全量 vitest：**15 files / 173 tests passed**（`1.09s`）；`tsc qq-check` 零新增错误。
  - 隔离构建：`BUILD_EC=0`、`node --check EXIT=0`、`836.33 kB`、`HAS_SKIP=True`、`HAS_STICKER_AUTO_IN_BUNDLE=False`，原子替换至 `apps/companion/out/main/index.js`（SHA256 `AED102...963B`）。
  - 经 `tools\airi-lifecycle.ps1 -Action start` 拉起全栈（`keeper=88432`，`13:16:05 status=ready`，6 个 HTTP 端口全 `200`）；同步验证了冷启动下 `bootWarmup()` 自动完成全部 GSV 场景预热（`649–1089ms`）与 `94` 条常驻缓存。
- **回退方式**：用 `E:\airi\.tools\qa-sticker-fix\backup\index.js.bak` 覆盖 `apps/companion/out/main/index.js` 并重启。

---

## [2026-12-25 12:32] — `antigravity`（修复桌面首句误切 Edge TTS 与 QQ 垫话/拆碎语音问题）
- **问题定位**：
  1. **桌面首句切 Edge TTS**（`12:27:05` 日志）：`sapi-tts-server.mjs` 的 `bootWarmup()` 在 `1.5s` 时仅试一次预热，彼时 GSV 仍在加载 CUDA，11 个场景全 `skipped: fetch failed` 且永不重试；用户首句承担冷启动 CUDA graph 编译超过 `GSV_FIRST_BYTE_MS=8000`（`8400ms`），触发 `falling back to edge-tts`（后续第 2/3/4 句排队 `8s/15s/18s` 才出 `tribbie`）。
  2. **QQ 先发两句无意义垫话再接话**：`C:\tmp\airi-qq-onebot\config.json` 中 `voicePolicy.openerInjection: true` + `splitFirst: true` 在缓存未命中时强制注入开场白（`嗯嗯/好呀/让我想想/我看一下/辛苦啦` 等）并将正文拆成多截发送。
- **修复内容**（备份于 `E:\airi\.tools\qa-voice-ux-fix\`）：
  - **QQ 热配置**：`C:\tmp\airi-qq-onebot\config.json` 将 `voicePolicy.splitFirst`、`voicePolicy.openerInjection` 均改为 `false`（`qq-onebot.ts` 按 `mtime` 热加载，即时生效，未改其他字段）。
  - **桌面端 TTS**：`C:\Users\PC\Documents\deepseek-harness\default-workspace\sapi-tts-server.mjs` 新增 `waitForGsvReady(90_000, 2000)`，确认 `:9880` 就绪后再逐场景 `warmGsvVoice`（且遇 `userActive > 0` 自动避让）；默认 `GSV_FIRST_BYTE_MS` 从 `8000` 调整至 `15_000`。
- **验证结果**：
  - `node --check` `EXIT=0`；仅平滑重启 `tts`（`:8931`，新 PID `93448`，`HTTP 200`）。
  - `svc-tts.out.log` 实测确认所有场景真实预热成功：`default 1578ms`、`cheer 1368ms`、`comfort 1614ms`、`playful 1533ms`、`explain 1574ms`、`solemn 1550ms`、`surprise 1805ms`、`sad 1631ms`（`svc-tts.err.log` **零报错**）。
- **回退方式**：用 `E:\airi\.tools\qa-voice-ux-fix\{qq-config.json.bak,sapi-tts-server.mjs.bak}` 分别覆盖还原并重载 `tts`。

---

## [2026-12-25 12:11] — `antigravity`（修复 GPT-SoVITS 24s 低电平尾噪漏裁与 `drag guard` 兜底顺序 Bug）
- **问题**：用户反馈重启后大肥鱼发出十几秒噪声。排查定位为两条独立叠加缺陷（非阶段 B–E 代码引起）：
  1. `trimGsvPcmSilence` 原先按单采样点峰值 `-45 dBFS`（≈`0.0056`）倒序裁剪，被 GPT-SoVITS 尾噪中的单点毛刺（`peak 0.01–0.02`）拦住，导致 22–23s 低电平底噪（`RMS 0.001–0.002`）整段漏裁并入库缓存（扫描全量 412 个 WAV 共查出 2 条 `24.46s` 中毒文件）。
  2. `streamGsv` 中 `gsv drag guard` 的 `if / else if` 顺序写反（先判断 `bestNow.speechMs < speechMs`，跳过了 `bestNow.speechMs > dragLimit * 2.0` 的降级兜底），实测静默重测时 3 抽 `12.33s / 16.43s / 23.55s` 仍被错误放行并缓存 `12.33s`。
- **修复文件**：`C:\Users\PC\Documents\deepseek-harness\default-workspace\sapi-tts-server.mjs`（备份于 `E:\airi\.tools\qa-tts-tail-fix\sapi-tts-server.mjs.bak`）
  - `trimGsvPcmSilence` 改为 20ms 滑窗 RMS（`-40 dBFS`，`leadMs=40`, `tailMs=120`）。
  - `streamGsv` 将 `if (bestNow && bestNow.speechMs > dragLimit * 2.0) return false` 移至 `bestNow.speechMs < speechMs` 之前，确保 3 抽全严重拖长时必定降级。
  - 备份并移除两条 `24.46s` 中毒缓存 WAV（`f04a0d7f...`、`4967055a...`）。
- **验证结果**：
  - `node --check` `EXIT=0`；离线验证 `trimGsvPcmSilence`：`f04a0d7f` `24.46s→1.24s`、`4967055a` `24.46s→1.90s`、正常语音 `14a0c38a` `3.25s→3.25s` 无截断。
  - 经 `keeper=9100` 健康监测仅平滑重启 `tts`（PID `106400`，`HTTP 200`）。
  - 静默实测重合成 `在呢在呢主人一叫我。`：`HTTP 200`，`gsv`，`279084 B`，**`4.36s`**（`2039ms` 返回），未外放声音。

---

## [2026-12-25 12:01] — `antigravity`（阶段 B–E 新版构建部署、全栈重启与上线后全面验收）
- **状态**：已按用户指令完成构建部署、全栈重启与上线后全面验收（所有服务 `ready`、`degraded=` 为空，未发真实 QQ、未跑 `pnpm`、未改依赖）。
- **部署变更与备份**：
  - 备份旧版 `apps/companion/out/main/index.js`（SHA256 `2CBFD3417413470CB4366FE7597AB5ED56C7154A37418742D0432508B11B3745`）至 `E:\airi\.tools\qa-deploy-20261225\backup\index.js.bak`。
  - 通过 `C:\tmp\airi-deps\node_modules\electron-vite\bin\electron-vite.js` 隔离构建（56 modules transformed，`BUILD_EC=0`，`node --check EXIT=0`，确认含 `saveQqMemoryAtomic` / `policy` / `prompt-compiler`），原子替换至 `apps/companion/out/main/index.js`（`839727 B`，SHA256 `6593A5EEE54733CA59A7AD46BE5FC3FF68FADBBEC110DF49D58C9C915BEA80EC`，`MATCH_BUILD_LIVE=True`）。
  - 通过 `tools\airi-lifecycle.ps1 -Action restart` 平滑重启（`cdp-quit` 正常退出旧 `companion` PID `100220`；新 `keeper=9100` 于 `11:59:03` 核心就绪、`11:59:16` 全部异步服务就绪，`companion` PID `63172` 与 `headless` PID `32648` 均在 `11:59:02` 启动，晚于新 bundle 时间 `11:57:46`）。
- **上线后全面验收结果**（证据：`E:\airi\.tools\qa-deploy-20261225\`）：
  - 全栈 9 端口：`wb2api:7863`（保留领养）、`oc2api:7864`、`gsv:9880` TCP 正常；`brain:18800`、`tts:8931`、`stt:8932`、`edge:8933`、`cdp:9223`、`headless:18810` 全部 `HTTP 200`；两次心跳均 `status=ready degraded=`。
  - `:18810` 只读端点（10 个）：`/health`、`/state`、`/sessions`、`/qq/status`、`/memories`、`/fleet/status`、`/conductor/workers`、`/schedule`、`/daily-grind`、`/persona/pack` 全部 `HTTP 200` 有效 JSON；`POST /mcp tools/list` 返回 `41` 个工具。
  - 边界与防呆：`POST /chat` 伪造 `sessionID` → `HTTP 400 unknown session`；空文本 → `HTTP 400 empty text`。
  - 渲染层 CDP（`:9223`）：主窗与桌宠窗均 `readyState=complete`，**`0` 条运行时异常 / `0` 条 console error**。
  - 实库记忆巡检：`/memories` 返回 `total=15128`（有效 JSON），最新 40 条均为无 `scope` 历史记录（验证了阶段 D 默认 `owner` fail-closed 不贸然启用严格 `accessCtx` 的正确性）；AppData 与 `headless-server` 下 `.tmp` 残余文件数为 `0`。
  - 上线后 Benchmark CLI（`--label post-deploy --baseline baseline-report.json`）：**21/21 passed (100.0%, 241ms, `regressed=false`)**。
- **回滚方式**：用 `E:\airi\.tools\qa-deploy-20261225\backup\index.js.bak` 覆盖 `apps/companion/out/main/index.js` 并执行 `tools\airi-lifecycle.ps1 -Action restart`。
- **尚未覆盖（安全边界）**：未发送真实 QQ 消息、未外放 TTS 语音、未触发游戏/设备/高风险 L4 工具调用。

---

## [2026-12-25 11:52] — `antigravity`（阶段 E：P3 Benchmark 九大类套件、三大核心指标与脱敏追踪收官）
- **状态**：阶段 E 全部落地并通过隔离全量回归（至此任务书 **阶段 A / B / C / D / E 全部完成开发与隔离验证**，待独立评审、未构建上线、未重启现场服务、未发真实 QQ）。
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\benchmark.{mjs,d.mts,test.ts}`（新增：九大类 `persona/memory/permission/tool/task/recovery/concurrency/cost/latency` 共 21 条固定测试集、白名单脱敏 `buildTraceEvent`、三大核心指标 `computeCoreMetrics`、基线回归对比 `compareBenchmarkReports`、Markdown 报告生成器）。
  - `E:\airi\apps\headless-server\src\agent-core\benchmark-runner.mjs`（新增零 `pnpm` 可重复执行 CLI：`node apps/headless-server/src/agent-core/benchmark-runner.mjs --label baseline --out-dir <dir> [--baseline <file.json>]`；发生失败或回归时返回退出码 1）。
  - 报告交付：`E:\airi\.tools\qa-stage-e\baseline-report.{json,md}`、`verify-report.{json,md}`、`verify-diff.json`。
- **关键修复**：首跑 `K-02` 实测抓出断言字段误写（`res.segments` → `res.response.segments`），并移除 `buildTraceEvent` 冗余死循环与未使用常量后重跑全绿。
- **验证结果**（证据：`E:\airi\.tools\qa-stage-e\final-regression\`）：
  - CLI Benchmark 基线：**21/21 passed (100.0%, 238ms, EXIT=0)**；版本对比校验：**21/21 passed (100.0%, 224ms, regressed=false, EXIT=0)**。
  - `agent-core/*.mjs` `node --check`：**14/14 EXIT=0**；`agent-core/*.d.mts` `tsc --strict`：**13/13 EXIT=0**。
  - Headless 隔离全量 vitest：**23 files / 96 tests passed**（8.91s，无 `bad port`，EXIT=0）。
  - Companion QQ 隔离全量 vitest：**15 files / 173 tests passed**（1.00s，EXIT=0）。
  - `context-continuity.test.mjs`：**25/25 passed**（167ms，EXIT=0）。
- **回退方式**：删除 `benchmark.{mjs,d.mts,test.ts}`、`benchmark-runner.mjs` 与本条 CHANGELOG；不影响既有运行时路径。
- **保留未做/后续项**：未跑 `pnpm`、未改依赖、未构建/重启/发真实 QQ；待 DSH 独立评审阶段 B–E、决策构建上线及接入线上真实模型/人工介入遥测回填 `recordModelBenchmark`。

---

## [2026-12-25 11:46] — `antigravity`（阶段 D：P2 四层记忆、写入可靠性、分层模型注册与路由评测）
- **状态**：阶段 D 全部实施并通过隔离全量回归（待独立评审、未构建上线、未重启现场服务、未发真实 QQ）。
- **涉及文件**：
  - **D-1**：`E:\airi\apps\headless-server\src\agent-core\memory-schema.{mjs,d.mts,test.ts}`（新增四层记忆 `working/episodic/semantic/procedural`、`owner/friend/group/public` 权限隔离、旧记录无损迁移默认 `owner`/`unverified`、同层同范围冲突检测、`recordSkillOutcome` + `canPromoteProceduralMemory` 严格阻止失败或未充分验证技能自动升级为 `verified`）。
  - **D-1b**：窄改 `E:\airi\apps\headless-server\src\memory-store.mjs`（`writeJsonAtomic` 清理残留 `.tmp` 并在写入失败时抛出；`loadMemories` 支持可选第 4 参 `accessCtx`；新增 `addMemoryItemSafe`；`addMemoryItem` 写入规范元数据默认 fail-closed `owner`/`semantic`/`unverified` 并检测冲突，坏 JSON 拒绝覆写原文件）+ 新增 `E:\airi\apps\headless-server\src\memory-store.test.ts`。
  - **D-2**：`E:\airi\apps\headless-server\src\agent-core\model-registry.{mjs,d.mts,test.ts}`（新增 `local/flash/reasoning` 三层模型能力注册表、默认占位档案显式标记 `measured:false`、`recordModelBenchmark`、确定性路由与回退链、评测表 Markdown 生成；显式标明 `authorizationNote: 'enforced_by_policy_not_model'`）。
  - **D-3 交付文档**：`E:\airi\.tools\qa-stage-d\MEMORY_SCHEMA_AND_MIGRATION.md`、`E:\airi\.tools\qa-stage-d\MODEL_ROUTING_EVAL.md`。
- **验证结果**（证据：`E:\airi\.tools\qa-stage-d\{d1-memory-schema,d1b-memory-store,d2-model-registry,final-regression}\`）：
  - `agent-core/*.mjs` `node --check`：**12/12 EXIT=0**；`agent-core/*.d.mts` `tsc --strict`：**12/12 EXIT=0**。
  - Headless 隔离全量 vitest：**22 files / 94 tests passed**（8.55s，无 `bad port`，EXIT=0）。
  - Companion QQ 隔离全量 vitest：**15 files / 173 tests passed**（982ms，EXIT=0）。
  - `context-continuity.test.mjs`：**25/25 passed**（161ms，EXIT=0）。
- **回退方式**：还原 `memory-store.mjs` 改动；删除 `memory-schema.{mjs,d.mts,test.ts}`、`model-registry.{mjs,d.mts,test.ts}`、`memory-store.test.ts` 与本条 CHANGELOG。
- **保留未做/后续项**：未跑 `pnpm`、未改依赖、未构建/重启/发真实 QQ；待阶段 E（独立 Benchmark 固定测试集、自动回归与实测指标回填 `recordModelBenchmark`）以及上线前独立评审与存量记忆离线迁移。

---

## [2026-12-25 11:24] — `antigravity`（阶段 C：C-1 ~ C-4 执行可靠性全部落地与全量回归）
- **状态**：阶段 C（P1-2 ~ P1-5）全部实施并通过隔离全量回归（待独立评审、未构建上线、未重启现场服务、未发真实 QQ）。
- **涉及文件**：
  - **C-1 (P1-2)**：`E:\airi\apps\headless-server\src\agent-core\queue.{mjs,d.mts,test.ts}`（新增 `SessionSerialQueue`：同会话严格 FIFO 串行、跨会话并行、`maxDepth`/`ttlMs`/`cancel`）、窄改 `E:\airi\apps\headless-server\src\qq-onebot-client.mjs`（接入 `replyQueue.enqueue(convo, ...)`，`maxDepth=24` / `ttlMs=120s`）。
  - **C-2 (P1-3)**：`E:\airi\apps\companion\src\main\qq\qq-memory-store.{ts,test.ts}`（新增 `loadQqMemoryEntries` / `saveQqMemoryAtomic`：坏 JSON / 非数组 / 写入或 rename 失败均显式返回 `ok:false` 并保留原文件，临时文件原子 `renameSync`，仅成功后触发 `onCommitted`）、窄改 `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`（委托读写，`maxEntries=400`，`onCommitted` 清 `memoryCache`）。
  - **C-3 (P1-4)**：`E:\airi\apps\headless-server\src\agent-core\governance.{mjs,d.mts,test.ts}`（新增 L0–L4 风险分级注册表、未知工具 fail-safe `L3` + `requiresOwnerConfirm:true`、L4 强制主人私聊+显式确认、路径/设备/命令作用域白名单、超时/`AbortSignal` 取消、脱敏 `conversationHash` 审计事件）。
  - **C-4 (P1-5)**：`E:\airi\apps\headless-server\src\agent-core\task-store.{mjs,d.mts,test.ts}`（新增 `PersistentTaskStore`：8 状态机 `pending/planning/running/waiting/blocked/failed/completed/cancelled`、严格转移表、`pause/resume/cancel/progress/checkpoint`、原子落盘、坏 JSON 失败关闭、`recoverRunningTasks` 崩溃恢复 `running→waiting` + `recoveredFromCrash:true`、`canRetryStep` 拦截非幂等已执行副作用盲目重试）。
- **验证结果**（证据：`E:\airi\.tools\qa-stage-c\{c1-queue,c2-memory,c3-governance,c4-task-store,final-regression}\`）：
  - `agent-core/*.mjs` `node --check`：**10/10 EXIT=0**；`agent-core/*.d.mts` `tsc --strict`：**10/10 EXIT=0**。
  - Headless 隔离全量 vitest：**19 files / 85 tests passed**（8.24s，无 `bad port`，EXIT=0）。
  - Companion QQ 隔离全量 vitest：**15 files / 173 tests passed**（1.06s，EXIT=0）。
  - `context-continuity.test.mjs`：**25/25 passed**（160ms，EXIT=0）。
  - `tsc qq-check`：零新增错误（仅 4 条既有 + 1 条 `.ignored` vitest 类型查找）。
- **回退方式**：还原 `qq-onebot-client.mjs`、`qq-onebot.ts` 窄改动；删除 `queue.{mjs,d.mts,test.ts}`、`governance.{mjs,d.mts,test.ts}`、`task-store.{mjs,d.mts,test.ts}`、`qq-memory-store.{ts,test.ts}` 及本条 CHANGELOG。
- **保留未做/后续项**：未跑 `pnpm`、未改依赖、未构建/重启/发真实 QQ。待办：独立评审与上线前构建验证；阶段 D（四层记忆权限元数据、模型能力注册与路由评测）；阶段 E（Benchmark 固定测试集与自动回归）。

---

## [2026-12-25 11:16] — `antigravity`（阶段 B 步骤 8：最终核查、声明修复与阶段 B 收尾交接）
- **状态**：阶段 B（步骤 0–8）全部实施并完成隔离全量验证（待独立评审、未构建上线、未重启现场服务、未发真实 QQ）。
- **本片修复/核查**：
  - `E:\airi\apps\headless-server\src\agent-core\prompt-compiler.d.mts`（修复 `sanitizeSpeechText` 选项类型：`rules/userName` → 与运行时一致的 `regexRules/preserveToneMarker/maxChars`，消除 `qq-intelligence.ts:668 TS2353`）。
  - 保留受控兼容 re-export 壳（`qq-protocol.ts`、`qq-tool-dispatch.ts`、`qq-privacy.ts`、`prompt-orchestration.mjs`），未破坏任何外部导入；`history/exchanges` 写入点均未增删/改名字段（见 `history-exchange-sites.txt`）。
  - `baseline-diff.txt` 确认 14 个基线核心文件仅改计划内 4 个：`qq-onebot-client.mjs`、`prompt-orchestration.mjs`、`engine.mjs`、`qq-intelligence.ts`，其余 10 个哈希不变（含 `qq-onebot.ts`、`qq-protocol.ts`、`qq-tool-dispatch.ts`、`qq-privacy.ts`、`agent-core/{dispatch,privacy,protocol}`）。
- **最终汇总证据**（`E:\airi\.tools\qa-arch-b\step8-final-audit\`）：
  - `apps/headless-server/src/agent-core/` 共 **7 个 `.mjs` / 7 个 `.d.mts`**（`protocol` / `dispatch` / `privacy` / `contracts` / `workflow` / `prompt-compiler` / `policy`）：`node --check` **7/7 EXIT=0**，`tsc --strict` **7/7 EXIT=0（零诊断）**。
  - `tsc -p C:\tmp\airi-qq-onebot\tsconfig.qq-check.json --noEmit`：仅剩 **4 条既有错误 + 1 条 `qq-proactive.test.ts` vitest 声明路径问题（`.ignored` 环境所致）**，阶段 B **零新增 TS 错误**。
  - 关联全量测试成绩（步骤 7 实跑）：Headless **16 files / 75 tests 绿**（无 `bad port`）、Companion QQ **14 files / 169 tests passed**、`context-continuity.test.mjs` **25/25 passed**。
- **保留未做/后续项**：未跑 `pnpm`、未安装/移动依赖、未构建/重启/发真实 QQ。后续可交独立评审，或进入阶段 C（Headless 会话级串行队列、`saveQqMemory()` 失败禁止虚报、工具风险分级 L0–L4 与持久化任务状态机）；`qq-onebot-client.mjs:105` 记忆过滤待 Headless 记忆具备 `scope/sourceConvo` 后再接；Tamagotchi 私有 `splitBubbles` 另案处理；默认根 `vitest.config.ts` 解析待环境协调。

---

## [2026-12-25 11:15] — `antigravity`（阶段 B 步骤 7：Headless lite 共享 Planning/Authorization + §7 六项对照测试）
- **状态**：本片已实现并通过全量关联验证（待独立评审；未构建/重启/发真实 QQ）。
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\policy.mjs`、`policy.d.mts`（新增：`OWNER_PRIVATE_HIDDEN_TOOLS`、`isOwnerPrivateToolName`、`authorizeAgentToolCall`、`planLiteToolDecision`、`authorizeLitePlannedTool`；纯确定性代码鉴权，不扩大工具授权）
  - `E:\airi\apps\headless-server\src\agent-core\parity.test.ts`（新增 §7 全部 6 项固定对照测试：群聊 owner/member、主人/非主人私聊、昵称前缀「你」冒充回归、Headless lite 工具列表不扩权）
  - `E:\airi\apps\headless-server\src\engine.mjs`（`runLiteTurn` 复用 `planLiteToolDecision` 生成已校验的 `AgentDecision` 工具视图，并在 `callTool` 前用 `authorizeLitePlannedTool` 拦截未注册/伪造工具名；保留既有已注册 MCP 工具直调行为以兼容 `headless.test.ts`）
  - `E:\airi\.tools\qa-arch-b\step7-policy-parity\`（新增验证日志与退出码）
  - `E:\airi\docs\agent-governance\CHANGELOG.md`（本条）
- **验证结果**：`node_check=(0,0)`、`tsc --strict policy.d.mts EXIT=0`、Headless 全量 **16 files / 75 tests 绿**（首轮 `headless.test.ts:236` 因误挡未走 `tool_index` 的既有已注册工具 `airi_install_live2d_core` 失败，改为拦截未注册工具后 `headless.test.ts` 11/11 EXIT=0，无 `bad port`）、Companion QQ 全量 **14 files / 169 tests passed**、`context-continuity.test.mjs` **25/25 passed**。
- **回退方式**：还原 `engine.mjs` 3 处窄改动，删除 `policy.{mjs,d.mts}`、`parity.test.ts` 与本条 CHANGELOG。
- **下一步**：步骤 8（最终边界审计、兼容壳核查、`history/exchanges` 字段级对照与总交接）。

---

## [2026-12-25 11:13] — `antigravity`（阶段 B 步骤 6：抽离纯 prompt 编译器解 Companion 反向依赖）
- **状态**：本片已实现并通过全量关联验证（待独立评审；未构建/重启/发真实 QQ）。
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\prompt-compiler.mjs`、`prompt-compiler.d.mts`（新增：零 FS 纯编译器 `CHANNEL_POLICIES`、`estimateTokens`、`parseRegexPatternString`、`applyRegexPipeline`、`sanitizeSpeechText`、`selectWorldEntries`、`compilePromptPack`、`buildPromptMessages`）
  - `E:\airi\apps\headless-server\src\prompt-orchestration.mjs`（改为从 `./agent-core/prompt-compiler.mjs` import + re-export 7 个符号；`encodePngTextChunk` 保留在 FS/PNG 宿主文件）
  - `E:\airi\apps\companion\src\main\qq\qq-intelligence.ts`（4 个纯函数改从 `../../../../headless-server/src/agent-core/prompt-compiler.mjs` 导入；仅保留 FS 相关的 `ensurePersonaPack` 与类型引用自 `prompt-orchestration.mjs`）
  - `E:\airi\.tools\qa-arch-b\step6-prompt-compiler\`（新增验证日志与退出码）
  - `E:\airi\docs\agent-governance\CHANGELOG.md`（本条）
- **验证结果**：`node_check=(0,0)`、`PARITY_OK 7/7 (EXIT=0)`、`tsc --strict prompt-compiler.d.mts EXIT=0`、`prompt-orchestration.test.ts` + `live2d-and-catalog.test.ts` **2 files / 9 tests passed**、`qq-intelligence.test.ts` **11/11 passed**、`context-continuity.test.mjs` **25/25 passed**。
- **回退方式**：还原 `prompt-orchestration.mjs`、`qq-intelligence.ts`，删除 `prompt-compiler.{mjs,d.mts}` 与本条 CHANGELOG。
- **下一步**：步骤 7（Headless lite Planning/Authorization 共享判定与桌面/Headless 对照测试）。

---

## [2026-12-25 11:10] — `antigravity`（阶段 B 步骤 5：Headless QQ 接入共享 `toolMode:'none'` 工作流）
- **状态**：本片已实现并通过隔离测试（待独立评审；未构建/重启/发真实 QQ）。
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\workflow.mjs`、`workflow.d.mts`、`workflow.test.ts`（新增：端口注入的 `runNoToolAgentTurn` 与 `defaultIsSilentReply`，统一走 `NormalizedMessage → AgentDecision(toolMode:'none', tools:[], maxSteps:0) → resolveBatchTurnRole → 单次 complete → transformOutput → ResponseSegment`）
  - `E:\airi\apps\headless-server\src\qq-onebot-client.mjs`（`maybeAutoReply:122` 委托 `runNoToolAgentTurn`，保留单次 `completeQqReply`、单条 `sendQqMessage`、`SILENT`/`沉默` 零发送、原始 `nick` 持久化、无工具、不改记忆权限）
  - `E:\airi\.tools\qa-arch-b\step5-headless-workflow\`（新增验证日志与退出码）
  - `E:\airi\docs\agent-governance\CHANGELOG.md`（本条）
- **验证结果**：
  - `node --check workflow.mjs` / `qq-onebot-client.mjs` → **EXIT (0,0)**
  - `tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck workflow.d.mts` → **EXIT 0（零诊断）**
  - 隔离 vitest（`contracts.test.ts` + `workflow.test.ts` + `engine-dispatch.test.ts` + `qq-onebot-client.test.ts`）→ **EXIT 0（4 files / 11 tests passed, 405ms）**
  - `node --test apps/headless-server/src/context-continuity.test.mjs` → **EXIT 0（25/25 passed, 183ms）**
- **回退方式**：还原 `qq-onebot-client.mjs` 中 `workflow.mjs` import 与 `maybeAutoReply` 委托块，删除 `workflow.{mjs,d.mts,test.ts}` 与本条 CHANGELOG。
- **未做/下一步**：未跑 `pnpm`、未改依赖、未构建上线、未重启服务、未发真实 QQ。下一步：步骤 6（移出 `prompt-orchestration.mjs` 纯编译器解 Companion 反向依赖）→ 步骤 7（Headless lite Planning/Authorization 迁移）→ 步骤 8（收尾与对照）。

---

## [2026-12-25 10:42] — `antigravity`（阶段 B 步骤 4 第二片：Headless lite 复用共享 dispatch 参数校验）
- **状态**：本片已实现并通过隔离测试（待独立评审；未构建/重启/发消息）。
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\engine.mjs`（新增并导出 `parseAndValidateLiteToolCall(tc, toolDefs)`，复用 `./agent-core/dispatch.mjs` 的 `parseQqToolArguments` + `validateQqToolArgsAgainstSchema` 对 `BUILTIN_TOOLS` `inputSchema` 校验；`runLiteTurn:1710` 不再吞掉 `JSON.parse` 异常，不合法参数返回 `{ ok:false, error:'INVALID_TOOL_ARGUMENTS', detail }` 且不调用 `mcpHandler.callTool`）
  - `E:\airi\apps\headless-server\src\engine-dispatch.test.ts`（新增 3 tests：非法 JSON/`null`/数组/基本类型拦截、`BUILTIN_TOOLS` schema 缺必填/错类型/非法枚举拦截、合法参数及无参工具放行）
  - `E:\airi\.tools\qa-arch-b\step4-headless-dispatch\`（新增验证日志与退出码）
  - `E:\airi\docs\agent-governance\CHANGELOG.md`（本条）
- **边界说明**：`qq-onebot-client.mjs:105` `loadMemories` 暂不强行接 `filterMemoryEntriesForConvo`，因 `memory-store.mjs addMemoryItem` 尚未持久化 `scope/persona/sourceConvo`，遵循 `#4179` 不改变既有无工具自动回复记忆权限。
- **验证结果**：
  - `node --check apps/headless-server/src/engine.mjs` → **EXIT 0**
  - 隔离全量 Headless vitest（`vitest.headless-full-independent.config.mjs`）：首轮既有 13 文件 / 66 tests 全绿（无 `bad port`），仅新增测试误写工具名 `xiaoai_control` → 改为 `xiaoai_speak_custom` 后定向重跑 `src/engine-dispatch.test.ts` → **EXIT 0（1 file / 3 tests passed, 321ms）**（合计 14 文件 / 69 tests 绿）
  - `node --test apps/headless-server/src/context-continuity.test.mjs` → **EXIT 0（25/25 passed）**
- **回退方式**：还原 `engine.mjs` 中 `dispatch.mjs` import、`parseAndValidateLiteToolCall` 及 `runLiteTurn` 的 18 行改动，删除 `engine-dispatch.test.ts` 与本条 CHANGELOG。
- **未做/下一步**：未跑 `pnpm`、未改依赖、未构建上线、未重启服务、未发真实 QQ。下一步：步骤 5（`qq-onebot-client.mjs` 接共享 `toolMode:'none'` 工作流）→ 步骤 6（`prompt-orchestration.mjs` 解反向依赖）→ 步骤 7（Headless lite Planning/Authorization）→ 步骤 8（收尾与对照）。

---

## [2026-12-25 10:40] — `antigravity`（阶段 B 步骤 0 基线冻结 + 步骤 1 影子契约模块）
- **状态**：本片已实现并自检通过（待独立评审；零运行时接入、零构建/重启/发消息）。
- **涉及文件**：
  - `E:\airi\.tools\qa-arch-b\step0-1-anti\`（新增：`baseline-git-status.txt` 120 条脏改动、`baseline-head.txt` `120a7db`、`baseline-sha256.json` 14 个核心文件基线哈希、`node-check.exit.txt`、`vitest-contracts.log/.exit.txt`、`tsc-contracts-dts.log/.exit.txt`）
  - `E:\airi\apps\headless-server\src\agent-core\contracts.mjs`、`contracts.d.mts`、`contracts.test.ts`（新增：纯契约常量与 `normalizeMessage` / `validateAgentDecision` / `createNoToolWorkflowDecision` / `buildAuthorizationDenial` / `validateAuthorizationResult` / `buildResponseSegment`，复用 `./protocol.mjs` 的 `resolveSpeakerRole` 与 `sanitizeNickname`；零副作用、零现有运行时接线）
  - `E:\airi\docs\agent-governance\CHANGELOG.md`（本条）
- **验证结果**：
  - `node --check apps/headless-server/src/agent-core/contracts.mjs` → **EXIT 0**
  - `node E:\airi\node_modules\.ignored\vitest\vitest.mjs run src/agent-core/contracts.test.ts --config E:\airi\.tools\qa-headless-test-consolidate\vitest.headless-full-independent.config.mjs` → **EXIT 0，1 file / 5 tests passed (176ms)**
  - `C:\tmp\airi-deps\node_modules\.bin\tsc.cmd --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck contracts.d.mts` → **EXIT 0（零诊断）**
- **回退方式**：删除 `apps/headless-server/src/agent-core/contracts.{mjs,d.mts,test.ts}` 与本条 CHANGELOG；原有 14 个源码文件未改动。
- **未做/边界**：未跑 `pnpm`、未改依赖、未构建上线、未重启服务、未发真实 QQ。下一步：步骤 4（复核 Headless 是否存在 `dispatch`/`privacy` 等价消费点）+ 步骤 5（`qq-onebot-client.mjs` 接共享 `toolMode:'none'` 工作流）。

---

## [2026-12-25 08:23] — `headless-changelog-update` (Stage B: Headless uses shared `sanitizeNickname`)
- **Status:** The focused test passed independent acceptance. This Stage B slice is **partially complete**. The isolated full suite passed. The final independent code review and recovery of the default Headless test run are pending.
- **Files:** `apps/headless-server/src/qq-onebot-client.mjs` contains the existing source change. `apps/headless-server/src/qq-onebot-client.test.ts` is the only entry-point test. The duplicate `qq-onebot-client.test.mjs` was deleted.
- **Source behavior:** The client now uses `sanitizeNickname` from `./agent-core/protocol.mjs`. The incoming `userName`, capability text, recent non-self nicknames, and output regex `userName` use the cleaned value. If the cleaned nickname is empty, the client uses a valid positive integer `userId` or `用户`.
- **Unchanged behavior:** `appendQqHistory` still saves the raw `nick`. Recent self text stays unchanged in the source. The focused test does not assert recent self text.
- **Focused test:** The independent run used `node node_modules/.ignored/vitest/vitest.mjs run src/qq-onebot-client.test.ts --config .tools/qa-headless-test-consolidate/vitest.qq-onebot.config.mjs`. Result: **exit 0, 1 file and 1 test passed**.
  - The test checks that each of five group events is handled. It also checks five calls to the stub reply engine.
  - The test checks that the ordinary nickname keeps its emoji in the system prompt, incoming message, and reply. The first request uses `/send_group_msg`.
  - For one nickname with markup and whitespace, the test checks the cleaned name in the prompt and incoming message. Neither contains the raw nickname.
  - The test checks one cleaned recent non-self nickname and the original `@999` message text in the incoming message checks.
  - For an empty cleaned nickname, the test checks `333` with a valid ID and `用户` with ID `0`. It checks the system prompt, incoming message, and reply in both cases.
  - The four reply payloads match the expected output regex substitutions. The local mock receives one request for each of these four events.
  - For the `SILENT` case, the test checks the sender name in the prompt. The send count stays at four at the assertion points, and no recorded payload is `SILENT`.
  - The test checks one raw nickname in stored history. It counts six non-self OneBot history rows, including one seeded row.
- **Context continuity:** `node --test apps/headless-server/src/context-continuity.test.mjs` passed **25/25 tests (exit 0)**.
- **Full Headless suite with isolated configuration:** The independent run used `node node_modules/.ignored/vitest/vitest.mjs run --config .tools/qa-headless-test-consolidate/vitest.headless-full-independent.config.mjs`. Result: **exit 0, 12 files and 59 tests passed**. The run did not show `bad port`.
- **Default Headless configuration:** The suite still stops before the tests start with `ERR_MODULE_NOT_FOUND`. The repository root cannot resolve `vitest/config`. The isolated run does not show that the default configuration works.
- **pnpm incident:** The incident record notes a pnpm invocation. `vitest` and `vite-plugin-inspect` were present under `node_modules/.ignored/`. The record does not establish who ran pnpm or which operation changed the package locations. No hash baseline exists for the original root links. Dependency recovery remains unverified.
- **Scope:** This update changed only this changelog entry. It did not change source, tests, or dependencies. No build, restart, or deployment took place. The focused test uses a local HTTP mock and a stub reply engine.
- **Evidence:** The focused and isolated full test logs and exit codes are in `.tools/qa-headless-test-consolidate/` (`vitest-qq-onebot.*` and `vitest-headless-full-independent.*`). The configuration error is in `.tools/qa-arch-b/headless-consumer/focused-qq-test.log`.

---

## [2026-12-25 07:35] — `stageb-extraction`（阶段 B 收尾：dispatch 公开类型收紧 + 独立评审 + 隔离构建通过）
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\dispatch.mjs`、`dispatch.d.mts`（公开类型收紧：`any` 改为 `QqToolJsonSchema`、`Record<string, unknown>`、`unknown`；保留 `type`/`enum`/数值与字符串约束/`items`/`properties`/`required`/`additionalProperties` 及未知 schema keyword；运行时接受形状不变）
  - `E:\airi\docs\agent-governance\CHANGELOG.md`（本条）、`E:\MCP总线共享文件夹\任务-2026-12-25-大肥鱼技术审查与改造\阶段B-统一Agent核心-架构与迁移计划.md`（§6 步骤 2/3/4 验收状态、§8 现状更新）
- **改动内容**：
  1. 独立评审 `review-extraction/final-review.md`：本片范围内**通过**（现有测试未发现阻断级行为回归）；reviewer 确认 dispatch 无 `any`、protocol 11 导出与 privacy 1 导出身份一致；`apps/stage-tamagotchi` 的私有 `splitBubbles` 列入后续范围，不是本片 blocker。阶段 B 整体**部分完成**：步骤 2/3 与步骤 4 第一片已验收，步骤 4 的 headless 实际消费及步骤 5–8 未开始。
  2. 隔离构建（不改原 `apps/companion/out`）：main 54 / preload 2 / renderer 1469 modules transformed，构建通过；原 `out` 8 文件 SHA-256 不变，SDK cache/public 253 文件未变（`build-safety-after.json`）。
  3. 验证补充：headless 曾出现 1 次 57/58 失败（`xiaoai-speaker` 相关 `fetch failed` / `bad port`），随后的定点重跑 5/5 通过；**根因未确认**，不记为已查明瞬态端口，既有完整 11 files/58 tests 记录仍以 `original-headless-result-review.txt` 为准。
- **验证结果**：
  - 最终 QQ 全量 `vitest run --config C:\tmp\airi-qq-onebot\vitest.companion.config.mjs` → **14 files / 169 tests passed**（`companion-vitest-final.log`）。
  - 3 个类型声明检查 → `(no diagnostics)`（`declaration-check-final.log`）。
  - `tsc -p C:\tmp\airi-qq-onebot\tsconfig.qq-check.json --noEmit` → 仅 4 条既有错误（`qq-intelligence.ts(12,8) TS7016`、`qq-onebot.ts(4549,7) TS2769`、`qq-onebot.ts(5589,5) TS2322`、`qq-tool-dispatch.ts(282,62) TS2739`），无新增（`tsc-final.log`）。
  - 隔离构建通过（`electron-vite-build.log`）；未部署、未重启服务、未发真实 QQ 消息、未安装依赖。证据：`E:\airi\.tools\qa-arch-b\isolated-build-check\`、`E:\airi\.tools\qa-arch-b\review-extraction\`。

---

## [2026-12-25 06:55] — `stageb-extraction`（阶段 B 步骤 3 协议纯函数 + 步骤 4 第一片抽离）
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\agent-core\protocol.mjs`、`protocol.d.mts`（新增：`PLAIN_INDENT`、`sanitizeNickname`、`formatClockMs`、`resolveSpeakerRole`、`isSelfContextLine`、`indentPlainBody`、`formatSpeakerBlock`、`resolveBatchTurnRole`、`evaluateGroupAutoReplyGate`、`selectAnchoredContextWindow`、`splitBubbles`）
  - `E:\airi\apps\headless-server\src\agent-core\dispatch.mjs`、`dispatch.d.mts`（新增：`parseQqToolArguments`、`validateQqToolArgsAgainstSchema`）
  - `E:\airi\apps\headless-server\src\agent-core\privacy.mjs`、`privacy.d.mts`（新增：`filterMemoryEntriesForConvo`）
  - `E:\airi\apps\companion\src\main\qq\qq-protocol.ts`、`qq-tool-dispatch.ts`、`qq-privacy.ts`（删除本地实现，改为从 `../../../../headless-server/src/agent-core/*.mjs` re-export；原导出名、类型导出与行为保持不变）
- **改动内容**：阶段 B 步骤 3 完成——`qq-protocol.ts` 的 11 个协议纯函数/常量迁入 `protocol.mjs`（纯 JS 零依赖，函数体/注释/行为逐字保留；`protocol.d.mts` 手写类型；`qq-protocol.ts` 保留 `SpeakerRole`/`TurnPrivilegeRole`/`TriggerSummaryInput`/`FormatSpeakerOptions`/`GroupAutoReplyGateInput`/`GroupAutoReplyGateResult` 等类型导出）。步骤 4 第一片完成——parse/validate 与 `filterMemoryEntriesForConvo` 迁入 `dispatch.mjs`/`privacy.mjs` 并在 companion 原处 re-export；headless 侧实际消费尚未接入（步骤 4 只做迁移与 re-export）。工作树既有未提交改动保留原状，未 add/commit/stash/reset。
- **验证结果**：
  - QQ 全量 `vitest run --config C:\tmp\airi-qq-onebot\vitest.companion.config.mjs` → **14 files / 169 tests passed**。
  - headless `vitest run --config E:\airi\.tmp\vitest.headless.config.mjs` → **11 files / 58 tests passed**。
  - `node --test apps/headless-server/src/context-continuity.test.mjs` → **25 tests / 5 suites passed，fail 0**。
  - `tsc -p C:\tmp\airi-qq-onebot\tsconfig.qq-check.json --noEmit` → 仅 4 条既有错误（`qq-intelligence.ts(12,8) TS7016`、`qq-onebot.ts(4549,7) TS2769`、`qq-onebot.ts(5589,5) TS2322`、`qq-tool-dispatch.ts(282,62) TS2739`），无新增。
  - `node --check` 三个新 `.mjs` 均 EXIT=0；identity parity 探针 1 file / 3 tests passed。
  - 未构建、未重启服务、未发真实 QQ 消息、未安装依赖。证据：`E:\airi\.tools\qa-arch-b\accept-extraction\`。等待独立评审与打包构建验证；未做最终评审通过结论。

---

## [2026-12-25 04:38] — `lead`（接手 ANTI 阶段 B：统一 Agent Core 设计落盘 + splitBubbles 共享纯函数抽离）
- **涉及文件**：
  - `E:\MCP总线共享文件夹\任务-2026-12-25-大肥鱼技术审查与改造\阶段B-统一Agent核心-架构与迁移计划.md`（新增设计文档：现状调用图、七职责对照、目标架构、接口草案、迁移 0–8 步与验收、固定对照用例）
  - `E:\airi\apps\companion\src\main\qq\qq-protocol.ts`（末尾新增导出 `splitBubbles(text, max = 280)`，实现与原 `qq-onebot.ts` 私有函数逐字一致）
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`（删除私有 `splitBubbles`；从 `./qq-protocol` import）
  - `E:\airi\apps\companion\src\main\qq\qq-protocol.test.ts`（新增 5 个 splitBubbles 测试：空/短文本、硬切、句号边界、换行边界、surrogate pair）
- **改动内容**：桌面 QQ 与 Headless 统一 Agent Core 的架构与迁移计划成文；执行迁移步骤 2 首片——把 `splitBubbles` 移入 `qq-protocol.ts` 共享纯函数层（行为不变，仅位置变化）。
- **验证结果**：`node node_modules\vitest\vitest.mjs run --config C:\tmp\airi-qq-onebot\vitest.companion.config.mjs` → 14 files / 169 tests passed；`tsc -p C:\tmp\airi-qq-onebot\tsconfig.qq-check.json --noEmit` → 仅 4 条既有错误（`qq-intelligence.ts(12,8) TS7016`、`qq-onebot.ts(4549,7) TS2769`、`qq-onebot.ts(5589,5) TS2322`、`qq-tool-dispatch.ts(273,62) TS2739`），无新增；未构建、未重启（纯重构，运行时行为不变）。

---

## [2026-12-25 01:00] — `anti-stage-a-fix`（接手 ANTI 阶段 A：P0-1 群聊私有工具泄漏修复 + P2 修正）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`（`isOwnerPrivate`/`toolsForConvo`/`checkToolPermission` 导出并收紧：:2059-2073、:7031-7086；`resolveQuotedRef` 去昵称回退 :4410；`hydrateConvoContext` 旧消息识别 :2301-2303；`formatSpeakerBlock` 5 处调用补 `speakerKind`：:2526、:5146、:5484、:5841、:5935）
  - `E:\airi\apps\companion\src\main\qq\qq-tool-dispatch.ts`（`validateQqToolArgValue`/`validateQqToolArgsAgainstSchema` 递归校验 :682-793：未知 type 拒绝、`array.items`、嵌套 `properties`/`required`、`additionalProperties === false`；`oneOf`/`anyOf` 未强制）
  - `E:\airi\apps\companion\src\main\qq\qq-tool-permission.test.ts`（新增，8 tests：owner 私聊 / 群聊 owner 轮次 / 他人私聊 / 群聊 member 轮次 × `toolsForConvo` + `checkToolPermission`）
  - `E:\airi\apps\companion\src\main\qq\qq-tool-args.test.ts`（新增 P2-3 校验器 4 tests）
- **改动内容**：
  1. **P0-1（阻断）**：`toolsForConvo` 对非主人私聊无条件过滤 `GROUP_MEMBER_HIDDEN_TOOLS`，不再因群聊整批消息来自主人（`turnRole==='owner'`）而放行 `engineer_pending`/`tasks_list`/`qq_read_engineer`/`reminder_*`/`ask_owner`/`desktop_notify` 等；`farm_` 仍按 `turnRole !== 'owner'` 过滤（主人在群里仍留在列表里）。`checkToolPermission` 同条件直接拒绝（`reason:'owner-private-tool'`，错误「这类信息只在主人的私聊里可见，这里不能用。」）；其余 member-only 限制（`farm_`、跨会话历史、`qq_peek_group`/`qq_get_group_history`）仍只在 `turnRole !== 'owner'` 分支；`smarthome_`/`okm_`/`cwagent_` 原判断未动。
  2. **P2-1**：`resolveQuotedRef` 的 `fromSelf` 去掉 `|| local.nick === SELF_NICK`，只按 `cfg.selfId` 与 `local.userId` 判断。
  3. **P2-2**：`hydrateConvoContext` 旧记录无 `userId` 时仅当 `nick === SELF_NICK` 才视为 self 并记 `speakerKind:'self'`，其余按 `resolveSpeakerRole`；5 处 `formatSpeakerBlock` 调用补传 `speakerKind`。
  4. **P2-3**：schema 校验器未知 type 不再放行（fail closed）；支持 `array.items`、嵌套 `properties`/`required`、`additionalProperties === false`；`oneOf`/`anyOf` 未强制并已在注释注明（现有 QQ tool schema 未使用）。
- **验证结果**：
  - QQ 全量 `vitest run`：**14 files / 164 tests passed**（基线 13 files / 152 tests；新增 1 文件 8 tests，`qq-tool-args.test.ts` 增加 4 tests）。
  - `tsc -p C:\tmp\airi-qq-onebot\tsconfig.qq-check.json --noEmit`：仅剩 4 条既有错误（`qq-intelligence.ts(12,8)` TS7016、`qq-onebot.ts(4565,7)` TS2769、`qq-onebot.ts(5605,5)` TS2322、`qq-tool-dispatch.ts(273,62)` TS2739），无新增。
  - 日志：`E:\airi\.tools\qa-anti-stage-a\fix-20261225-005924-vitest.log`、`E:\airi\.tools\qa-anti-stage-a\fix-20261225-005924-tsc.log`。
  - 未构建、未重启、未发 QQ/总线消息、未安装依赖、未提交。

---

## [2026-12-25 00:55] — `lead`（接手 ANTI 阶段 A：QQ P0-3 参数校验与 schema 兼容修复）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`（`qq_send_message`/`qq_react_emoji`/`qq_note_event`/`qq_send_image`/`qq_send_sticker`/`qq_sticker_note`/`qq_collect_sticker` 的 id/时间/emoji 参数 schema 由 `'string'` 改为 `['string','number']`）
  - `E:\airi\apps\companion\src\main\qq\qq-tool-args.test.ts`（新增联合类型校验回归测试）
- **改动内容**：ANTI 的 P0-3 严格校验落地后，QQ 全量测试 2 项失败（`qq-delivery.test.ts` 传数值 `replyToMessageId`、`qq-proactive-events.test.ts` 传 epoch 毫秒 `dueAt`）。根因是 schema 声明为 `string`，但处理函数与测试都按 `String()` 接受数值（`dueAt` 描述明确写 epoch 毫秒）。将上述字段 schema 改为 `['string','number']` 联合类型，校验器已支持数组 type，不放松其他类型检查；新增联合类型正/反例测试。
- **验证结果**：`vitest run` 全量 QQ **13 files / 152 tests passed**（ANTI 中断前停在 151 项全量运行；修正后 2 项失败归零）。

---

## [2026-12-24] — `headless-tool-loop-impl2`（大肥鱼 headless：压缩唱歌/闲聊请求的工具探索）
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\memory-store.mjs`（`buildCapabilityLines`，24–34 行）
  - `E:\airi\apps\headless-server\src\tool-catalog.mjs`（`renderToolsCatalogMarkdown` 头部说明，176 行）
  - `E:\airi\apps\headless-server\src\builtin-mcp.mjs`（`memory_recall` schema 480–491 行、handler 751–775 行）
  - `E:\airi\apps\headless-server\src\live2d-and-catalog.test.ts`（提示词断言 + 新增 `memory_recall` 测试）
  - `E:\airi\apps\headless-server\src\headless.test.ts`（601–608 行，修复既有 flaky）
- **改动内容**：
  1. 运行时提示新增：找工具只用 `tool_index`、最多 1–2 次查到就停，不要整读 TOOLS.md（文件很大），确需查 TOOLS.md 时只读相关片段（不要整读），可先用 `tool_index` 定位工具名；纯表达/闲聊（唱歌、写诗、讲故事、普通聊天）直接文字回答，不为找“语音出口” grep/翻源码/读配置/查日志，只有用户明确要发语音才查语音工具；不翻源码/日志确认工具实现；`memory_recall` 用具体关键词、`limit ≤ 8`、命中就停。保留“严禁编造工具”能力边界。
  2. TOOLS.md 头部提示改为“先用 `tool_index` 检索；确需查阅本文件时只读相关片段，勿整读全文”，目录条目格式未动。
  3. `memory_recall`：`limit` 默认 8、clamp 1..8；归一化 legacy 字段（`description ?? title`、`body ?? content`）后统一返回 `{ id, description, body, importance, createdAt, source, truncated }`；`description` 超过 200 字、`body` 超过 300 字时截断并追加 `…`，`truncated` 标 `true`（未截断为 `false`），schema/description 已注明截断规则；不展开原始 `title`/`content`；`total`/`filtered` 保留。
  4. 测试：断言 AGENTS.md/TOOLS.md 含新规则；`memory_recall` 测试覆盖 `limit=50→8`、`0/-5→1`、缺省→8、legacy `{title,content}` 归一与截断可见、`truncated` 标志、未截断条目 `truncated=false`。
  5. 顺手修复既有 flaky：`apps/headless-server/src/headless.test.ts` 601–603 行由固定 150ms sleep 改为每 50ms 轮询 `/state`、最多 3s 直到 `messages.length>=2`。
  - **评审修正**：首轮后按独立评审意见补充——文案去掉硬编码字数与 grep，`limit` 上限 10→8，legacy 字段归一，截断改为可见 `…` + `truncated` 标志，并修复上条 flaky。
- **验证结果**：
  - `live2d-and-catalog.test.ts`：**3 tests passed**。
  - headless-server 全量连跑 3 次：每次均 **11 files / 58 tests passed**，3 次 EXIT=0。
  - `node --check` 三个改动 `.mjs`：全部 EXIT=0。
  - 未 build、未重启 headless/companion、未发 QQ、未调用 LLM、未装依赖。

## [2026-12-24 22:46] — `qq-firstvoice`（QQ 语音：首段缓存秒发 + 余段后台合成）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-voice-split.ts`（新增，约 330 行）
  - `E:\airi\apps\companion\src\main\qq\qq-voice-split.test.ts`（新增，14 tests）
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`（`VoicePolicyConfig` / `DEFAULT_CONFIG.voicePolicy` / `getConfig` / `sendVoice`，约 :300、:460、:575、:3767-3879）
  - `C:\tmp\airi-qq-onebot\config.json`（只给 `voicePolicy` 加 5 个默认字段；备份 `config.json.bak-firstvoice-20261224`）
- **改动内容**：
  1. **纯函数模块** `qq-voice-split.ts`：`VoiceSplitPolicy` 五字段 `splitFirst=true` / `openerInjection=true` / `firstMaxChars=16` / `restChunkChars=25` / `maxRestChunks=2`，`normalizeVoiceSplitPolicy` 兼容旧配置缺字段并夹取数值下限（2/2/1）。`lookupTtsCache` 调 `POST /v1/tts/lookup`（body `{input,voice}`，1.2s 超时，非 200 / 非 ok / hit=false / 异常一律返回 `{hit:false}` 绝不抛错）。`findClauseSplit` 按 `，。！？!?~～…` 取第一个完整小句（2..firstMaxChars，保留标点）。`OPENER_BANK` 四类（goodnight/comfort/greeting/default）全部取自 TTS prewarm 列表，`classifyOpenerIntent` 按关键词分类，`openerCandidates` 把上次用过的排到末尾实现轮换。`splitRestChunks` 按 `restChunkChars` 标点处切块、最多 `maxRestChunks` 块、超限并入最后一块。`planVoiceSplit` 依次：整句 lookup hit → `full-cache` 单条；短文本（≤ firstMaxChars）→ 不拆直接整句；`splitFirst` 且小句 hit → `clause-hit` 首段+余段；`openerInjection` 依次 lookup 候选 → `opener` 开场白+完整原文本；否则 `none` 单条回退。`runVoiceSplit` 统一执行：首条合成→stale 检查→首条 send（`first:true`），首条成功后逐块合成/发送余段（`first:false`，无 reply/at），任一块失败记录 `voice-split-rest-failed` 并保留首条 message_id，不把已发语音判成整体失败。
  2. **配置**（`qq-onebot.ts`）：`VoicePolicyConfig extends VoiceSplitPolicy`；`DEFAULT_CONFIG.voicePolicy` 增加 `splitFirst:true, openerInjection:true, firstMaxChars:16, restChunkChars:25, maxRestChunks:2`；`getConfig()` 用 `normalizeVoiceSplitPolicy(raw.voicePolicy)` 覆盖合并保证旧配置默认值与数值夹取；`config.json` 的 `voicePolicy` 段同步写入这 5 个默认值。
  3. **发送实现**（`sendVoice`，约 :3767-3879）：保留原 identity 校验、rateOk、staleGroupReply、synthesize 的 `/v1/audio/speech` 请求（60s 超时、`too few bytes` 校验）、`dryRun` 路径（`tryAutoVoice` 的 dryRunSink 分支未改）。首条语音沿用既有 reply/at/identity/staleGroupReply 校验，`lastVoiceSentAt` 在首条发送成功后设置一次；`message_id` 有效性校验沿用原逻辑；`send-voice` 日志新增 `bubbleIndex`/`firstSource`；`rememberSelfLine` 每条语音都记。每个 convo 用 `lastVoiceOpenerByConvo` 记录上次 opener，避免连续重复。`qq_send_voice` 工具经 `buildQqToolDeps().sendVoice` 走同一逻辑，无需单独改。
  4. **日志**：发送结束写 `voice-split`（`convo` / `firstSource` / `opener` / `plannedBubbles` / `bubbles` / `chunkCount` / `firstMs` / `restMs` / `preview` ≤80），余段失败写 `voice-split-rest-failed`（`convo` / `chunkIndex` / `error` ≤200 / `preview` ≤80）；不输出密钥。
  5. **测试**（`qq-voice-split.test.ts`，14 tests）：整句 hit 单条、首句 hit 两条且首条带 reply/at 其余不带、opener 注入且余段含全文、opener 全 miss 单条回退、短文本不拆、余段切块 ≤2 块、lookup 500/ok:false/miss/非 JSON/抛错按 miss、多气泡第二块失败保留首条、opener 轮换不连续重复、开关组合、首条合成失败向上抛。
- **验证结果**：
  - `qq-voice-split.test.ts`：**14 tests passed**。
  - companion qq 全量：**10 files / 141 tests passed**。
  - `tsc --noEmit --strict`（`qq-voice-split.ts` + `.test.ts`，独立参数）：**EXIT=0**。
  - `tsc -p C:\tmp\airi-qq-onebot\tsconfig.qq-check.json --noEmit`：新增代码 0 报错；既有 4 条非本次改动（`qq-intelligence.ts:12`、`qq-onebot.ts:4550`、`qq-onebot.ts:5580`、`qq-tool-dispatch.ts:271`）。
  - 本轮未构建、未重启、未发真实 QQ 消息、未改 TTS 服务端。

## [2026-12-24 21:52] — `qq-proactive-impl`（QQ 主动发言：独立评审 P1/P2/P3 修正，第五轮）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`
  - `E:\airi\apps\companion\src\main\qq\qq-proactive-events.ts`
  - `E:\airi\apps\companion\src\main\qq\qq-proactive-events.test.ts`
- **改动内容**：
  1. **P1 事件记录目标校验**：新增导出纯函数 `isProactiveEventTarget(cfg, convoKey)`（`qq-onebot.ts:3010`）——群必须在 `whitelistGroups`；私聊在 `privateEnabled=true` 时必须在 `proactivePrivateTargets(cfg)`，`privateEnabled=false` 时只能是 `ownerId`（且不等于 `selfId`）。`qq_note_event`（`noteProactiveEventTool` :3039，已导出）在写入前先判断，不在可提醒范围就返回 `ok:false` 和「这个会话收不到到点提醒（不在允许主动的会话里），没法记事件」，不落盘、不泄露边界。`proactiveEventTargets` :3027 改为基于它筛选。
  2. **P2-1 总开关**：`proactiveEventsTick` 开头先 `if (!cfg.proactive?.enabled) return`（:3294 附近），关闭主动总开关后到点事件不再触发；`eventsEnabled=false` 仍单独生效（:3297）。
  3. **P2-2 写盘失败报错**：`saveProactiveEvents` 返回 `boolean`（:151）；`qq_note_event`/`qq_cancel_event` 保存失败记 `proactive-event-save-failed` 并返回 `ok:false`「事件保存失败，没记下来，稍后再试」；`settleProactiveEventTurn` 保存失败也记日志（:3266/:3274），不会假报成功。
  4. **P3 清理与一致性**：删除未使用的 `deferProactiveEvent`；`loadProactiveEvents` 支持 `{ maxAttempts }`（:138），把 attempts 已达上限的 pending 标为 expired；新增 `pruneProactiveEvents`（:175，终止状态保留 7 天且最多 50 条，pending 全保留），tick 与 list 工具都会清理；文本统一上限 80 字（`MAX_EVENT_TEXT_LENGTH` :21）并折叠换行/空白（`normalizeEvent` :78），`addProactiveEvent` 超长抛「text 太长（不超过 80 字）」。
  5. **测试**（`qq-proactive-events.test.ts`，共 22 tests）：新增换行折叠与 80 字拒绝、加载时达到重试上限标 expired 与过期终止事件清理、事件记录目标校验（非目标拒绝不落盘；主人私聊与白名单群通过）；service 侧新增总开关关闭不触发、`/stop` 静音不触发、会话活跃后短冷却不触发、限流耗尽不触发、事件触发不占用普通私聊主动日配额。
- **验证结果**：
  - `qq-proactive-events.test.ts`：**22 tests passed**。
  - companion qq 全量：**9 files / 127 tests passed**。
  - 类型检查（`C:\tmp\airi-qq-onebot\tsconfig.qq-check.json`）：新增代码 0 报错；仅剩既有 4 条（`qq-intelligence.ts:12`、`qq-onebot.ts:4519`、`qq-onebot.ts:5549`、`qq-tool-dispatch.ts:271`，均非本次改动范围）。
  - 本轮未构建、未重启、未改 config、未发 QQ 消息。

## [2026-12-24 21:44] — `qq-proactive-impl`（QQ 主动发言：新增「按之前的事件主动找人聊天」，第四轮）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`
  - `E:\airi\apps\companion\src\main\qq\qq-proactive-events.ts`（新增）
  - `E:\airi\apps\companion\src\main\qq\qq-proactive-events.test.ts`（新增）
  - `E:\airi\apps\companion\src\main\qq\qq-tool-dispatch.ts`
  - `E:\airi\apps\companion\src\main\qq\qq-tool-catalog.ts`
  - `C:\tmp\airi-qq-onebot\config.json`（只改 `proactive` 段；备份 `config.json.bak-proactive-events`）
- **改动内容**：
  1. **事件存储**（`qq-proactive-events.ts`，273 行）：持久化到 `C:\tmp\airi-qq-context\qq-proactive-events.json`；字段 id、convoKey、text、dueAt、expiresAt（默认 due+24h）、status（pending/done/cancelled/expired）、attempts、nextAttemptAt、createdAt；纯函数 add/load/save/due/list/cancel/expire/markProactiveEventDone/recordProactiveEventAttempt，坏 JSON 与脏行降级为空列表，写盘用临时文件 + rename。
  2. **配置**：`ProactiveConfig` 新增可选 `eventsEnabled`、`eventCooldownMs`、`eventRetryMs`、`eventMaxAttempts`、`eventTtlMs`（`qq-onebot.ts:397` 附近）；`DEFAULT_CONFIG.proactive` 默认 `eventsEnabled=true, eventCooldownMs=10min, eventRetryMs=30min, eventMaxAttempts=3, eventTtlMs=24h`（:495）；`mergeProactiveConfig` 夹取（:523）；config 的 `proactive` 段显式写入 `eventsEnabled:true, eventCooldownMs:600000, eventRetryMs:1800000, eventMaxAttempts:3, eventTtlMs:86400000`。
  3. **模型工具**：新增 `qq_note_event`（text、dueAt，可选 expiresAt）、`qq_list_events`、`qq_cancel_event`（TOOLS 定义 :1633-1672，dispatch 在 `qq-tool-dispatch.ts`，风险表 `qq-onebot.ts:6859-6861`，群权限校验 :6959）；`QQ_RULES` 增加「对方提到将来的事就直接记一条」的指令（:203）；`qq-tool-catalog.ts` 内核工具与关键词别名同步。
  4. **tick**：新增 `proactiveEventsTick`（`qq-onebot.ts:3271`），在 `proactiveTick` 开头调用（:3364）；到点事件只在白名单群与自己私聊/已配私聊目标触发（`proactiveEventTargets` :3010），受 eventsEnabled、quiet hours、`/stop` 静音、processing/timer、rateOk、`eventCooldownMs` 短冷却约束；走 `processBatch(convo, true, false, false, event)`，不占用普通主动的日配额；发出后 `settleProactiveEventTurn`（:3237）标 done，静默/失败则 attempts+1 并顺延，到上限标 expired。
  5. **事件 prompt**：`proactivePromptFor(convoType, eventText?)`（:2982）在带事件时选用 `proactiveEventPrivateRules` / `proactiveEventGroupRules`（:2988/:2998），把事件 text 与「到点自然提一句」写进提示；不带事件时私聊/群保持原 `PROACTIVE_PRIVATE_RULES` / `PROACTIVE_RULES`。
  6. **测试**：新增 `qq-proactive-events.test.ts`（459 行 / 14 tests），覆盖存储生命周期（默认 24h 过期、坏输入拒绝、坏 JSON 降级、原子写）、prompt 与目标过滤、到点私聊发送并标 done、静默后重试直至上限、quiet hours 不触发、白名单群触发/非白名单不触发、eventsEnabled=false 不触发、过期事件不触发、模型通过工具记事件/列事件/取消事件。
- **验证结果**：
  - `qq-proactive-events.test.ts`：**14 tests passed**。
  - companion qq 全量：**9 files / 119 tests passed**（上轮 105 无回归 + 新增 14）。
  - 类型检查（`C:\tmp\airi-qq-onebot\tsconfig.qq-check.json`）：新增代码 0 报错；仅剩既有 4 条（`qq-onebot.ts:4493`、`qq-onebot.ts:5523`、`qq-intelligence.ts:12`、`qq-tool-dispatch.ts:271`，均非本次改动范围）。
  - 哈希：`qq-onebot.ts` `ED68C70FC4AA0CC253B8612EC39D4FFBC951C10DD7CBB81FEA784BB0966451BF`；`qq-proactive-events.ts` `FAF5C9B967598CF9A0B8255C4E7415508F9E982412115F5588D1025402683CEA`；`qq-proactive-events.test.ts` `27709667466F16D6B2861033A4D07CAE5073E5FA504151E1A17B5A20804E4AD6`。
  - 本轮未构建、未重启进程、未发 QQ 消息。证据：`C:\tmp\airi-qq-onebot\evidence-proactive-events-round4.log`。

## [2026-12-24 21:20] — `qq-proactive-impl`（QQ 主动发言：独立评审修正，第三轮）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`
  - `E:\airi\apps\companion\src\main\qq\qq-proactive.test.ts`
- **改动内容**：
  1. **静音会话不再被主动搭话**（P2）：`proactiveTick` 的群循环与私聊循环都在 processing/timer 判断旁加 `mutedConvos.has(convo.key)` 跳过，`/stop` 之后不会主动发言，`/resume` 后恢复；群主动路径同理。
  2. **selftest `private:<uid>` 目标过滤**（P3）：`proactiveTick` 的 selftest 触发校验 `private:` 目标必须是正整数、不是 bot 自身 `selfId`、不在 `aiBotIds`；`privateEnabled=true` 时必须在 `proactivePrivateTargets(cfg)` 里，`privateEnabled=false` 时只能是 `ownerId`。不通过记 `proactive-selftest-rejected` 并跳过；纯数字 group id 语义不变。同时该触发也跳过 `mutedConvos` 会话。测试 mock 补上 `selftest-proactive.txt` 的 existsSync/readFileSync/writeFileSync。
  3. **测试**：`qq-proactive.test.ts` 新增 4 条（共 22）：`/stop` 后 10 分钟不主动发、`/resume` 后恢复触发；engineer push 在模型静默 / HTTP 500 时 cursor 保持 `0` 且下一轮重推同一条，成功后 cursor 前进到 `7` 且不再重复推送；quiet hours 内私聊不触发；selftest `private:10001`（自身）与 `private:10009`（非目标）被拒、`private:10005`（目标）触发。
- **验证结果**：
  - `qq-proactive.test.ts`：**22 tests passed**。
  - companion qq 全量：**8 files / 105 tests passed**（上一轮 101 无回归 + 新增 4）。
  - 类型检查：新增代码 0 报错；既有 4 条报错（`qq-onebot.ts:4225/5254`、`qq-intelligence.ts:12`、`qq-tool-dispatch.ts:268`，均非本次改动范围）。
  - `qq-onebot.ts` SHA256 `C60DE6864DE061BD437BB92D653BDF8CDCF51C92D26E171847C72F528B616F13`；`qq-proactive.test.ts` SHA256 `E0694F06BB1A675FC97771143CC126506F7CB029C7CD1E88AF5FFF16B9865D68`。
  - 本轮未跑 build、未改 `config.json`、未重启进程、未发 QQ 消息。证据：`C:\tmp\airi-qq-onebot\evidence-proactive-round3.log`。

## [2026-12-24 21:16] — `qq-proactive-impl`（QQ 主动发言：独立评审修正，第二轮）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`
  - `E:\airi\apps\companion\src\main\qq\qq-proactive.test.ts`
- **改动内容**：
  1. **配额与 lastBotTs 只在实际发出后结算**：`proactiveTick` 不再在 `processBatch` 之前 `count++` / `noteBotSpoke`；`processBatch` 返回 `ProcessBatchOutcome`，新增 `settleProactiveTurn(key, delivered)`：发出（`state.sentAny`）才 `count++`，静默/失败/异常只按 minGap 顺延 `nextDueTs` 并记 `proactive-deferred` 日志。避免模型失败或沉默耗光日配额并把 gate 锁在 `bot-spoke-last`。
  2. **engineer block 只给主人私聊**：`pendingEngineerBlock` 只在 `engineer && isOwnerPrivate` 的 `buildQqBatchPrompt` 中读取并清空（`engineerSuffix`）；其它私聊 proactive/回复不再读到 lead 指令；`proactiveTick` 的 engineer 推送等 `processBatch` 返回 `ok && sent` 才 `advanceEngineerCursor`，失败把 block 放回重试并记 `engineer-push-retry`。
  3. **目标过滤与配置夹取**：`proactivePrivateTargets` 排除 bot 自身 `selfId` 与 `aiBotIds`；`mergeProactiveConfig` 对 `probability`/`privateProbability` 夹到 0–1、保证 max gap ≥ min gap、count 取整。
  4. **群入站 noteHuman**：群入站 `noteHuman` 移到 muted（未回）提前 return 之后，避免未回消息不断刷新人类活跃时间。
  5. **测试**：`qq-proactive.test.ts` 新增 5 条（共 18）：bot 自身排除与概率夹取；模型沉默不耗配额且不锁 gate（之后可再触发）；模型调用失败不耗配额（恢复后触发）；engineer block 只进主人 prompt、非主人 prompt 不含密文；whitelist 群 proactive 路径回归。
- **验证结果**：
  - `qq-proactive.test.ts`：**18 tests passed**。
  - companion qq 全量：**8 files / 101 tests passed**（历史 96 无回归 + 新增 5）。
  - 类型检查（临时 tsconfig 含 qq-onebot.ts 与测试）：新增代码 0 报错；既有 4 条报错（qq-onebot.ts:4217/5246、qq-intelligence.ts:12、qq-tool-dispatch.ts:268，均非本次改动范围）。
  - 本轮未跑 build、未改 `config.json`、未发 QQ 消息；构建由 lead 在下一轮整体验收。

## [2026-12-24 21:00] — `qq-proactive-impl`（QQ 主动发言：新增私聊主动 + 群主动开启）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-onebot.ts`
  - `E:\airi\apps\companion\src\main\qq\qq-proactive.test.ts`（新增）
  - `C:\tmp\airi-qq-onebot\config.json`（只改 `proactive` 段；备份 `config.json.bak-proactive`）
- **改动内容**：
  1. **配置扩展**：`ProactiveConfig` 新增可选 `probability`、`privateEnabled`、`privateTargets`、`privateMinIdleMs`、`privateMinGapMs`、`privateMaxGapMs`、`privatePerDayCap`、`privateProbability`；`DEFAULT_CONFIG.proactive` 补默认值（`probability=1`、`privateEnabled=false`、`privateTargets=[]`、私聊 1h/2h/4h/2 次）；新增 `mergeProactiveConfig`，旧 config 缺字段时按默认补齐，`privateTargets` 去重并只保留正整数 QQ 号。
  2. **状态 key 隔离**：`proStates` 改为 `Map<string, ProState>`，key 为 `group:<id>` / `private:<uid>`（`proactiveStateKey`），`proState/noteHuman/noteBotSpoke` 全部按 key 调用；群入站和私聊入站都 `noteHuman(convo.key)`；私聊/群发消息后 `noteBotSpoke(convo.key)`。抽纯函数 `evaluateProactiveGate`（顺序：bot-spoke-last → not-due → per-day-cap → not-idle → rate-limited → probability，概率失败按随机 gap 顺延）和 `proactivePrivateTargets`（`privateEnabled=false` 返回空，否则 owner + privateTargets 去重）。
  3. **`proactiveTick`**：群循环改用 gate + 概率门；新增私聊循环（受 `cfg.enable`、`quietAll`、`inQuietHours`、`isUnsolicitedNightQuiet`、`identityOk` 约束），目标为 `[ownerId, ...privateTargets]` 去重，缺会话用 `getConvo('private', uid)` 创建，跳过 processing/timer、bot-spoke-last、未到期、日上限、未 idle、限流；触发时计数 +1、`noteBotSpoke`、`logExchange({ event: 'proactive-private-start' })`、`wakeDirected=false`、`wakeTriggers={proactive:true}`、`processBatch(convo, true)`，不触碰 `pendingEngineerBlock`。（注：本条“触发时计数 +1、noteBotSpoke”与“不触碰 pendingEngineerBlock”的表述已被 2026-12-24 21:16 修正条取代：配额/lastBotTs 改为 processBatch 实际发出后结算，engineer block 用私有提示槽隔离。）
  4. **私聊主动 prompt**：新增 `PROACTIVE_PRIVATE_RULES`（口语短句 10-40 字、先用 `qq_search_history`/`qq_recent_history`/`qq_recall_memory` 找旧话题或事件、可 `qq_stay_silent`、不汇报工作不空泛问候），`proactivePromptFor(convo.type)` 在 `buildQqBatchPrompt` 选择；群仍用 `PROACTIVE_RULES`。私聊 proactive 不经过 group auto-reply gate 与 Track 1，没有强制回复规则压掉 `qq_stay_silent`。
  5. **SELFTEST**：`selftest-proactive.txt` 保留纯数字群号语义，新增 `private:<uid>` 触发私聊 proactive。
  6. **config.json**：群 `enabled=true, minIdleMs=1800000, minGapMs=2700000, maxGapMs=5400000, perDayCap=3, probability=0.4`；私聊 `privateEnabled=true, privateTargets=[], privateMinIdleMs=3600000, privateMinGapMs=7200000, privateMaxGapMs=14400000, privatePerDayCap=2, privateProbability=1`。其它字段与键顺序未动。
- **验证结果**：
  - 新增 `qq-proactive.test.ts`：**13 tests passed**（配置默认/目标过滤/key 隔离/idle/perDayCap/bot-spoke-last/限流/概率 0 与失败顺延/quiet hours/私聊 prompt 选择/服务级 privateEnabled=false 不发、true 发主人、只发 owner+targets）。
  - companion qq 全量：`node node_modules/vitest/vitest.mjs run --config C:\tmp\airi-qq-onebot\vitest.companion.config.mjs` → **8 files / 96 tests passed**（原 7 files / 83 tests 无回归）。
  - 类型检查：用 `.ignored/typescript` + 临时 tsconfig 检查 `qq-onebot.ts` 与 `qq-proactive.test.ts`，新增代码 0 报错；仅既有报错（`qq-onebot.ts:4177/5204`、`qq-intelligence.ts:12`、`qq-tool-dispatch.ts:268`，均不在本次改动范围）。
  - `esbuild.transformSync` 两文件均 OK；`config.json` JSON 校验通过，与备份对比仅 `proactive` 段不同。
  - `pnpm -F @proj-airi/companion build` 未跑通：pnpm 的 deps-status 预检自动触发 install 并 EPERM（且把 root `node_modules/vitest`、`vite-plugin-inspect` 移到 `.ignored`，已手动移回）；root `node_modules` 缺 `vite`/`typescript`/`tsx`（在 `.ignored` 里），`electron-vite build` 直接跑报 `Cannot find package 'vite'`，故本次未完成 electron-vite 构建。

## [2026-12-21 23:16] — `lead`（camera_look 评审修正）
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\builtin-mcp.mjs`、`engine.mjs`、`memory-store.mjs`
  - `E:\airi\apps\headless-server\src\camera-tool.test.ts`（改写）、`live2d-and-catalog.test.ts`（断言随行为调整）
- **改动内容**（按独立评审的 6 条）：
  1. **私有数据**：`camera-tool.test.ts` 夹具不再用本机真实设备名，换成保留示例名 `Example Webcam 1` / `Example Webcam 2` / `Example Microphone`，PNP 备用名改成 `vid_0000&pid_0000`，断言同步改。
  2. **JPEG 头校验 + 清理残留**：`captureCamera` 成功路径新增 `isJpegFile()`（`openSync/readSync` 读前两字节，要求 `FF D8`，与同文件 `readPngSize` 读 PNG IHDR 的做法一致），不通过返回 `{ ok:false, error:'camera capture produced an unreadable JPEG (missing FF D8 header)' }` 并删掉该文件；抓帧失败/超时、空文件分支也用 `unlinkIfExists()` 清掉半截 `outPath`。
  3. **可测性**：抓帧参数抽成导出的纯函数 `buildCameraArgs(device, outPath)`（含冒号转义、空格保留）；`captureCamera(cfg, args, deps)` 支持注入 `execFile`/`platform`/`ffmpeg`。新增测试覆盖：含空格设备名与含冒号设备名的 argv、成功路径 + `FF D8` 校验、设备子串大小写不敏感、ENOENT → `ffmpeg not found (...)…`、无设备（错误带 ffmpeg 输出尾部，截断到 300 字符）、设备未匹配（错误带可用设备列表）、失败时删除半截文件、非 JPEG 输出被拒绝并删除。
  4. **描述准确性**：`builtin-mcp.mjs:253` 注释改为「ffmpeg 把设备列表打到 stderr，stdout+stderr 合并、0/非 0 退出码都接受」；本文件上一节「退出码非 0 属正常」同步改为「代码同时兼容 0/非 0 退出码，实测 ffmpeg 9.0.2 为 exit=0」；无设备错误附 `; ffmpeg output: <尾部 300 字符>`。
  5. **lite 回退可见性**：`engine.mjs` `LITE_STUDIO_CORE_TOOLS` 加 `camera_look`（`LITE_WORKSPACE_CORE_TOOLS` 自动继承）；`memory-store.mjs:9` 能力提示「截屏」→「截屏、摄像头拍照」。
  6. **测试断言随行为调整**：`live2d-and-catalog.test.ts` 断言首屏 lite 工具批 `≤ 8` 改为 `≤ 9`，并新增 `toContain('camera_look')`（核心工具集从 8 个变 9 个）。
- **验证结果**：
  - `camera-tool.test.ts`：**13 tests passed**（原 4 条 + 新增 9 条）。全包：**10 files / 55 tests passed**（`--testTimeout=60000`，否则既有慢用例 `headless.test.ts:631` 默认 5s 会超时）。
  - `node --check` `builtin-mcp.mjs` / `engine.mjs` / `engine-http.mjs` / `tool-catalog.mjs` / `memory-store.mjs` 全部 exit 0。
  - 重启：杀 PID 78828 → companion 拉起 **PID 74812**（parent 3432）；`/health` `ok=true engineType=opencode`；`/mcp-status` `toolsCount=41`；`tools/list` 含 `camera_look`；`tools/call camera_look {}` → `{ ok:true, path: …\workspace\camera\camera-20261221-231404.jpg, device: …(真实设备名，此处不录), bytes: 21470 }`，文件头 `FF D8 FF FE`、640×480（JPEG 头校验通过）。

## [2026-12-21 23:05] — `lead`（studio 通道摄像头工具）
- **涉及文件**：
  - `E:\airi\apps\headless-server\src\builtin-mcp.mjs`、`engine.mjs`、`engine-http.mjs`、`tool-catalog.mjs`
  - `E:\airi\apps\headless-server\src\camera-tool.test.ts`（新增）
- **改动内容**：
  1. **headless-server 新增内置工具 `camera_look`**：`builtin-mcp.mjs` 加 `captureCamera(cfg, args)` 与工具定义。Windows 下用 `ffmpeg -hide_banner -list_devices true -f dshow -i dummy` 列摄像头（代码同时兼容 0/非 0 退出码，实测 ffmpeg 9.0.2 为 exit=0，合并 stdout+stderr 后用导出的纯函数 `parseDshowVideoDevices` 解析 `"Name" (video)` 行），按 `args.device` 子串（大小写不敏感）匹配，否则取第一台；`ffmpeg -hide_banner -loglevel error -f dshow -i video=<device> -frames:v 1 -y <out>` 抓一张 JPG 到 `<workspaceDir>/camera/camera-<yyyymmdd-hhmmss>.jpg`（重名加 `-1`/`-2`），确认文件存在且 `size > 0` 后返回 `{ ok:true, path, device, bytes }`。非 win32 返回 `camera_look is Windows-only (current platform: ...)`；ffmpeg 从 `process.env.AIRI_FFMPEG || 'ffmpeg'` 解析，ENOENT 返回安装提示；代码内不写死本机路径。工具 description 中英双语，写明返回 JPG 绝对路径、之后用 `read` 打开该路径看图，只在用户要求看摄像头时调用。
  2. **显示名 / 分类 / 关键词**：`engine.mjs` 与 `engine-http.mjs` 的内置工具显示名表加 `camera_look: '摄像头拍照 camera_look'`；`tool-catalog.mjs` 把 `camera_look` 归入 workspace 组，`KEYWORD_ALIASES` 加 `摄像头: ['camera_look']`、`拍照: ['camera_look']`。
  3. **新增测试 `camera-tool.test.ts`**：4 个用例覆盖工具 schema、dshow 设备解析、workspace 分类与关键词检索、非 Windows 分支经 MCP handler 分发返回 Windows-only 错误。不依赖真实摄像头。
- **验证结果**：
  - `camera-tool.test.ts`：4/4 passed（`node E:\airi\node_modules\vitest\vitest.mjs run --config E:\airi\.tmp\vitest.headless.config.mjs src/camera-tool.test.ts`；任务给的 `pnpm -F @proj-airi/headless-server exec vitest run` 会触发 pnpm install 并在冻结 lockfile 上失败，故改用 node 直跑，仓库依赖与 lockfile 未改动）。
  - headless-server 全包：45 passed / 1 failed，失败项是既有的慢用例 `src/headless.test.ts:631`（默认 5s 超时），加 `--testTimeout=60000` 后 7.6s 通过，与本次改动无关。
  - `node --check` 四个 `.mjs` 全部 exit 0。
  - 重启：杀掉 PID 17260 → companion 自动拉起 PID 78828（parent 3432），`/health` `ok=true`、`engineType=opencode`；`/mcp-status` 工具数 40 → 41。
  - 端到端 `POST /mcp`：`tools/list` 含 `camera_look`；`tools/call` `camera_look {}` 返回 `{"ok":true,"path":"...\\workspace\\camera\\camera-20261221-230237.jpg","device":"Example Webcam 1","bytes":20705}`，文件存在，头 `FF D8 FF FE`，640×480 JPEG；`device:'EXAMPLE'` 子串匹配成功（大小写不敏感）；`device:'NoSuchCam'` 返回可用设备列表；`tool_index` 查「摄像头」命中 `camera_look`。
  - `TOOLS.md` 重启后重生成：308 → 309 个工具，workspace 组与工具表均出现 `camera_look`。
  - 未改渲染层 `apps/stage-tamagotchi/.../camera-look.ts`。

## [2026-12-21 19:03] — `Codex`（Live2D 目录重连同步）
- **涉及文件**：`apps/stage-tamagotchi/src/renderer/pages/opencode.vue`。
- **改动内容**：在大脑事件流建立时重新上报已加载的 Live2D 目录。主大脑重启后，同一个直播间页面可以在重连时恢复服务端目录。
- **验证结果**：`electron-vite build` 成功，Live2D 命令回归 3/3 通过。主大脑 `18810` 重启后，实测目录先清空，再收到原直播间页面的 `POST /live2d/catalog`（HTTP 200）。总计约 5.3 秒恢复 `synced=true`、23 个表情、16 个动作。全量类型检查仍报告项目中的其他类型错误。

## [2026-12-16 03:05] — `lead`（TTS 标点卡顿 / 拖音 + 播放预解码）
- **涉及文件**：
  - `E:\airi\packages\pipelines-audio\src\playback.ts`、`playback.test.ts`、`src\browser\playback.ts`
  - `E:\airi\packages\audio\src\browser\audio-output.ts`、`src\browser.browser.test.ts`
  - `C:\Users\PC\Documents\deepseek-harness\default-workspace\sapi-tts-server.mjs`（运行时服务，改后已通过 keeper 重启生效）
- **改动内容**：
  1. **GSV 静音裁剪**：`sapi-tts-server.mjs` 新增 `trimGsvPcmSilence`（首 30ms / 尾 60ms，−45 dBFS）与 `trimGsvWavSilence`，多段路径每段裁剪后再拼接，单段路径在 atempo 之后裁剪。GSV 每段固定 120ms 开头 + ~330ms 结尾静音在标点处叠加成 450ms+ 卡顿；裁后新句首尾无 ≥80ms 静音，窗尾由 330ms 降到 ≤60ms。
  2. **GSV 拖音重抽守卫**：`measureGsvSpeechMs`（减掉 ≥80ms 停顿后的净语音）+ `gsvDragLimitMs`（净语音 > max(2500, 字数×500)ms 视为异常）；单段非流式路径异常时清定时器后重抽（最多 2 次）；缓存命中异常时删缓存重合成。实测同一句「唔，好吧好吧，都听你的。」GSV 随机两次 3.61s vs 11.41s，守卫触发：`gsv drag guard: cached speech 11307ms > limit 4500ms, resynthesizing`，重合成后 4.46s。
  3. **播放失败不卡死**：`packages/pipelines-audio/src/playback.ts` `fail()` 在已有 `fatalError` 时先 `settleWhenQuiet()`，修复重入失败导致 `finish()` 永不 resolve 的低概率挂起（`playback.ts:470`）；新增回归用例。
- **验证结果**：
  - `pipelines-audio` vitest：1 file / 14 tests passed；全包 93/93；`tsc --noEmit` 0。
  - `audio` node：12/12；browser（系统 Chrome 158 临时配置）：12/12；`tsc` 0。
  - 8931 TTS 服务端到端探针：speed 1.05 5.08s（无首尾静音）；0.88 4.46s（重抽后）；缓存命中 53ms。
  - 未做：真实 QQ 群听感复验、Playwright 自带 chromium 路径（未装）。

## [2026-12-15 21:43] — `antigravity`（QQ 群聊防连跟修复）
- **涉及文件**：
  - `E:\airi\apps\companion\src\main\qq\qq-protocol.ts`、`qq-protocol.test.ts`、`qq-onebot.ts`
- **改动内容**：
  1. 从 `qq-onebot.ts` 抽出并修正 `evaluateGroupAutoReplyGate`：保留 `replyToOwnerInGroup: true`（不需 `@` 也能在群里自然搭话），但将 `activeOwnerTurn` 收敛为**仅在上一次确实由显式点名/`@`/私聊发起且未达 `maxAutoReplies` 上限时跳过 `minReplyIntervalMs` 间隔等待**；取消其对 `autoReplyCount` 的清零与 `noteAutoReply(..., true)` 重置回 1 的行为，彻底堵死 120 秒内无限续命绕过 `maxAutoReplies` 的问题。
  2. 在 `qq-onebot.ts` 的 `TRACK1_RULES` 第 3 条明确区分「主人对她发问/接她上一句」与「主人跟群友聊天/发图/自言自语」，未点名也没向她提问时判定 `reply=false`。
  3. Track 1 判定跳过或 Track 2 主动 `qq_stay_silent` 时同步推进 `proState(convo.id, cfg).lastObserverMsgTs` 至批次起点 `t0`，避免几秒后 `observeTick` 绕过 Track 1 重复捞同一批消息强行插嘴；`observe` 回合不再把 `lastReplyTargetOwner` 误记为主人对话。
- **验证结果**：
  - `apps/companion` Vitest：9 文件 **62/62 通过**（含 `qq-protocol.test.ts` 新增 `evaluateGroupAutoReplyGate` 单测）；
  - `electron-vite build --config electron.vite.main-only.config.ts`：`out/main/index.js` 构建通过（`703.53 kB`）。

---

## [2026-12-15 20:21] — `antigravity`（仓库基线收敛）
- **涉及文件**：`.gitignore`、全部 12-05 ~ 12-15 未提交工作区代码与文档（分支 `airi/companion-2026-11-12`，从 `7cb85df` 推进至最新提交）
- **改动内容**：
  1. 在 `.gitignore` 补入 `.tmp/`、`.roundtable/`、`*.bak-*`、`**/*.bak-*/`、`tools/.state/`、`tools/.state-test/`、`apps/companion/resources/vrc-library/bin/*.exe`，将 19 个 `out.bak-20261130-*` 与各类 `.bak-*`、临时目录及 32MB 二进制隔离在工作区外，未删除磁盘文件。
  2. 分 4 个主题提交完成收口（跳过 `simple-git-hooks` 的 `pnpm nano-staged`，避免触发全局 `pnpm install` 破坏 `airi-deps` 软链；对受短暂中断影响的 `node_modules/.ignored` 与 7 个 Vitest 依赖链接已完成还原）：
     - `1b95b1b` `chore: ignore local backups, temp artifacts and lifecycle state`
     - `2358151` `feat(companion,qq): add QQ face/media fixes, tool dispatch and free gateway routing`
     - `a48cdc2` `feat(live2d,stage,headless): add speech normalization, Live2D prewarm/sync and handoff continuity`
     - `6bad940` `feat(daily-grind,games): integrate OK-Manager, cwagent, BetterGI MCP and game workers`
- **验证结果**：
  - 提交后全量复验通过：Vitest `apps/companion` 9 文件 61/61、`apps/stage-tamagotchi` 2 文件 4/4、`apps/headless-server` 2 文件 16/16；`test-speech-text.mjs` 14/14；`cwagent-ctl.test.mjs` + `okm.test.mjs` 5/5。

---

## [2026-12-15 20:14] — `antigravity`（协同桌面端 / 运行时维护）
- **涉及文件**：
  - 语音清洗与流式 TTS（跨运行时工作区 + AIRI）：
    - `C:\Users\PC\Documents\deepseek-harness\default-workspace\speech-text.mjs`、`test-speech-text.mjs`
    - `C:\Users\PC\Documents\deepseek-harness\default-workspace\sapi-tts-server.mjs`
    - `E:\airi\apps\headless-server\src\speech-normalize.mjs`、`prompt-orchestration.mjs`、`engine.mjs`
    - `E:\airi\apps\stage-tamagotchi\src\renderer\utils\speech-clean.ts`、`apps\stage-tamagotchi\src\renderer\pages\opencode.vue`
    - `E:\airi\apps\companion\src\renderer\src\lib\voice.ts`
  - Live2D 表现力与预热缓存：
    - `E:\airi\packages\stage-ui-live2d\src\composables\live2d\idle-sway.ts`、`live2d.ts`、`components\scenes\live2d\Model.vue`、`utils\live2d-zip-loader.ts`
    - `E:\airi\packages\stage-ui\src\components\scenes\Stage.vue`
    - `E:\airi\apps\stage-tamagotchi\src\renderer\pages\index.vue`、`apps\stage-tamagotchi\src\renderer\utils\live2d-performance.ts`
    - `E:\airi\apps\companion\src\renderer\src\App.vue`、`apps\companion\src\renderer\src\lib\live2d-performance.ts`
  - QQ 协议净化、表情与多路模型/记忆容错：
    - `E:\airi\apps\companion\src\main\qq\qq-faces.ts`、`qq-face-metadata.ts`、`qq-protocol.ts`、`qq-tool-dispatch.ts`、`qq-onebot.ts`
    - `E:\airi\apps\companion\src\main\qq\qq-intelligence.ts`、`apps\companion\src\main\ipc\settings-hub.ts`
    - `E:\airi\apps\companion\src\renderer\src\lib\brain.ts`、`E:\airi\apps\headless-server\src\engine.mjs`
  - 代肝集成（OK-Manager / 货币战争 / BetterGI）：
    - `E:\airi\apps\stage-tamagotchi\resources\daily-grind\daily-grind-mcp.mjs`、`okm-control\okm.mjs`、`cwagent-control\{cwagent-ctl.mjs,cwagent-watch.mjs}`、`bettergi-control\...`、`bettergi-mcp\...`
- **改动内容**：
  1. **TTS 语音净化与流式断句**：修复 Markdown 加粗 `**...**` 与链接 `[label](url)` 误删正文；处理英文/数字/版本号/IP:端口/路径/哈希/`...` 省略号与颜文字的口语归一化（`speech-text.mjs`、`speech-normalize.mjs`）；修复 `sapi-tts-server.mjs` 中顿号 `、` 被替换成句号 `。` 导致的碎句切断问题，并在 `streamGsv` 中引入 `splitGsvStreamChunks` + `batch-cut2` 流式分段合成以避免长句缓冲卡顿；补充 `rx-strip-stage-action`、`rx-tts-sanitize` 与前端 `sanitizeSpeechText`。
  2. **Live2D 动作表情、口型与加载性能**：新增 `SPEECH_SWAY` / `computeSpeechSwayOffsets` 语音节奏微动，`voice.ts` 的 `computeVoiceMouthLevel` 结合 RMS 与 250–3400Hz 语音频段能量驱动嘴型；新增 `live2d-performance.ts`（Companion 与 Stage 端按 `<|ACT|>` 与文本线索触发动作/表情）；`index.vue` 通过 `BroadcastChannel('airi-opencode-live2d-bridge')` 同步桌宠与 Studio；`live2d-zip-loader.ts` 增加 `scheduleLive2DArchivePrewarm` / `isWarmLive2DTextureUrl` 解压纹理预热缓存，默认缩放/帧率迁移为 `renderScale=1`、`maxFps=60`。
  3. **QQ 通道、表层工具防泄漏与模型路由**：`qq-protocol.ts` 的 `stripToolCallText` 与 `SILENCE_RATIONALE_PATTERNS` 拦截 `qq_stay_silent` 等工具名、参数标签及「的作用是决定这次不回复…」等提示词泄漏；新增 `qq-face-metadata.ts` 与 `qq-faces.ts` 的 `resolveQqFaceId` / `splitInlineFaceSegments`；抽出 `qq-tool-dispatch.ts` 表格化工具分发；`settings-hub.ts` 与 `qq-intelligence.ts` 接入 `deepseek-v4.1-flash-free` / `7863<->7864` 映射与 `mergeQqTrackAssignments`。
  4. **大脑会话续命与游戏代肝控制**：`engine.mjs` 将 `pendingHandoff` 改为 `peekPendingHandoff` + 成功后 `clearPendingHandoff` 并在 alias 切换时 `carryHandoffAlias`，防止重建会话丢失交接上下文；`mapOcRawToSimpleMessages` 先过滤空工具步再截断并保留最近用户发言；`daily-grind-mcp.mjs` 新增 `okm_status` / `okm_launch` / `okm_run_project` / `okm_stop` 与 `cwagent_status` / `cwagent_start` / `cwagent_stop` / `cwagent_watch`。
- **验证结果**：
  - `node C:\Users\PC\Documents\deepseek-harness\default-workspace\test-speech-text.mjs`：14/14 通过；
  - `node --test cwagent-ctl.test.mjs okm.test.mjs`：5/5 通过；
  - Vitest（`vitest.companion.mjs`）：`apps/headless-server` 2 文件 16/16 通过、`apps/stage-tamagotchi` 2 文件 4/4 通过、`apps/companion` 9 文件 61/61 通过；
  - `http://127.0.0.1:18810/tts` 实时探测：短句 16 字首块 3026ms（200, `audio/wav`, 263084B）、长混合句 58 字首块 1916ms / 总计 4985ms（200, `audio/wav`, 715564B）；
  - 详细交接清单已写入：`E:\MCP总线共享文件夹\任务-2026-12-15-大肥鱼小姐近期改动汇总\说明.md`。

---

## [2026-12-13 01:54] — `lead`（DSH）
- **改动目的**：修正 `collectSticker` 对 OneBot `get_image` 返回图像数据的优先级，并校正对应 shim。
- **涉及文件**：`apps/companion/src/main/qq/qq-onebot.ts`、`.tmp/qq-native-sticker/collect-sticker-shim.cjs`、`docs/agent-governance/CHANGELOG.md`。
- **改动内容**：`collectSticker` 将明确返回的 `get_image.base64` 作为权威数据。有效 Base64 优先于 URL；显式 Base64 畸形或超限时 fail closed，不回退 URL。仍要求识别到大于 200 字节的图像签名。Shim 覆盖有效 Base64 + URL 时精确上传且不 fetch、畸形 Base64 + URL 时不上传且不 fetch、超限 Base64 + URL 时不上传且不 fetch。删除未实际进入 read path 的错误本地竞态断言。
- **验证结果**：`node .tmp/qq-native-sticker/collect-sticker-shim.cjs` 输出 `collectSticker shim: 12 scenarios passed; 4 format/extension assertions passed`；`node --test .tmp/qq-native-sticker/node-hook-test.cjs` 为 **6/6 通过**。对 `apps/companion/src/main/qq/qq-onebot.ts`、`apps/companion/src/main/qq/qq-face-metadata.ts`、`apps/companion/src/main/qq/qq-face-metadata.test.ts`、shim 和 hook 运行 `node --check`，均 exit 0。`git diff --check -- apps/companion/src/main/qq/qq-onebot.ts` clean。独立最终审查通过，无发现。
- **覆盖与边界**：Vitest 和项目构建未运行。早前 Vitest 命令在执行测试前因 pnpm registry dependency 404 失败。本轮未访问真实 QQ、OneBot 或服务。未覆盖竞态；已删除的断言没有触发 read path。

## [2026-12-12 23:47] — `lead`（DSH）
- **改动目的**：汇总 Companion QQ 媒体处理修复的当前验证状态；本条仅更新日志，不改生产逻辑。
- **涉及文件**：`apps/companion/src/main/qq/qq-face-metadata.ts`、`apps/companion/src/main/qq/qq-onebot.ts`、`apps/companion/src/main/qq/qq-face-metadata.test.ts`、`docs/agent-governance/CHANGELOG.md`。
- **改动内容**：helper 严格校验 canonical Base64、限制媒体引用和响应体大小/时限，并在超时或超限时不等待可能永久 pending 的 stream cancel；collector 通过 OneBot `get_image` 解析 opaque `data.file`，不回退使用畸形 Base64，并拒绝不超过 200 字节的收藏载荷。
- **验证结果**：`node --test .tmp/qq-native-sticker/node-hook-test.cjs` **4/4 通过**；`node .tmp/qq-native-sticker/collect-sticker-shim.cjs` **4/4 通过**；三份 TS 文件的 `node --check` 均 exit 0。实现代理报告 helper shim **5/5**，测试代理报告 contract shim **4/4**。MCP `comm_send` 已广播并由 `comm_read` 回读确认，bus id **4056**。
- **覆盖与边界**：独立合并补丁审查仍在进行；本轮没有运行 Vitest 或项目级测试，也没有访问真实 OneBot/QQ、启动或停止服务。Node hook 不加载 Vitest 测试文件；get_image 生产调用和实际收藏没有端到端验证。结论为**部分完成**，等待独立审查及可运行的项目级验收。

## [2026-12-12 23:29] — `sticker-test-fix`（DSH）
- **改动目的**：补充 opaque image file id 与响应流取消/截止时间的测试契约，并记录尚未完成的生产调用链验证。
- **涉及文件**：`apps/companion/src/main/qq/qq-face-metadata.test.ts`、`docs/agent-governance/CHANGELOG.md`。未修改生产源码。
- **改动内容**：测试拒绝 `http:example.com`、`data:text/plain,x`、`file:foo` 作为 opaque file id；测试 underlying cancel promise 永不结束时，byte limit 与 body deadline 仍返回 `null`；测试截止时间内完整读取响应；测试 `collectibleMediaFromSegments` 保留 opaque `data.file` 并将其排除在 `refs` 外。
- **验证结果**：Node `v24.16.0`。现有本地 hook 原样运行，实际输出为 `tests 4`、`pass 4`、`fail 0`、`cancelled 0`、`skipped 0`。独立 Node helper harness 实际输出：`PASS opaque URI schemes: 3 rejected, opaque ID accepted`、`PASS deadline stall and byte-limit exceed return null with never-resolving cancel`、`PASS successful body read completes before shared deadline`、`PASS media extraction preserves opaque data.file and excludes it from refs`、`RESULT 4/4 cases passed`。Vitest 未运行；现有 hook 不加载该 Vitest 测试文件。
- **覆盖与待办**：本轮在共享工作区验证时，`qq-face-metadata.ts` 已包含 helper 代理的未提交改动；Node harness 加载当时共享源码。opaque file id 的 helper 契约已覆盖，但没有隔离 `collectSticker` 的生产 `get_image({ file })` 调用路径，因此没有实际路径集成测试。下一步待独立复核生产 collector 的 `get_image` 路径及实际生成/收藏结果，再运行 Vitest 与项目验收命令。
- **原始验证输出**：现有 hook：`ℹ tests 4`、`ℹ pass 4`、`ℹ fail 0`、`ℹ cancelled 0`、`ℹ skipped 0`。独立 harness：`PASS opaque URI schemes: 3 rejected, opaque ID accepted`、`PASS deadline stall and byte-limit exceed return null with never-resolving cancel`、`PASS successful body read completes before shared deadline`、`PASS media extraction preserves opaque data.file and excludes it from refs`、`RESULT 4/4 cases passed`。

## [2026-12-12 22:56] — `sticker-regression-tests`（DSH）
- **改动目的**：补充 QQ 表情媒体 resolver 的 base64 边界回归用例，并记录本轮尚未覆盖的验证项。
- **涉及文件**：`apps/companion/src/main/qq/qq-face-metadata.test.ts`、`docs/agent-governance/CHANGELOG.md`。生产源码未修改。
- **改动内容**：测试覆盖 `base64://!!!!`、`base64://`、`base64://A===`、`base64://AA=A`、编码长度超限和解码字节超限；保留 `aGVsbG8=` 有效 padding，并断言 `aGVsbG8` 无 padding 时按当前 helper 契约成功。本轮 resolver 范围包括 malformed/empty base64 拒绝、严格 HTTPS QQ host allowlist 与 `redirect: 'error'`、流式 body 大小上限/截止时间/取消、本机图片仅接受 `imageDir` 真路径，以及 opaque file id 通过 `get_image` 读取。
- **验证结果**：修改后运行 `node --test .tmp/qq-native-sticker/node-hook-test.cjs`，**4/4 通过**。Node 自定义 shim 直接加载 helper 后，新增的 **6 个拒绝断言与 2 个有效输入断言通过**。该 hook 未加载 Vitest 测试文件。Vitest 未运行。项目级最终验收命令与完整测试覆盖仍待完成。
- **覆盖与边界**：新增边界用例与 helper 实际接受的 canonical padding / 合法无 padding 行为一致。OneBot 真实 URL 兼容性未验证。本条不覆盖或改写上一条记录。

## [2026-12-12 22:16] — `companion-face-implementation`（DSH）
- **改动目的**：要求收藏表情发送必须提供匹配 hint，并限制从 QQ 消息媒体下载的目标和大小。
- **涉及文件**：`apps/companion/src/main/qq/qq-onebot.ts`、`apps/companion/src/main/qq/qq-face-metadata.ts`、`apps/companion/src/main/qq/qq-face-metadata.test.ts`。
- **改动内容**：空 hint 或无匹配时拒绝发送；collector 仅允许指定 HTTPS QQ 图片域与 base64，禁用重定向，并以流式读取限制下载大小；不调用通用图片解析器处理 collector URL。
- **验证结果**：Node 自带 `node:test` hook shim 执行 **4 项测试通过**（不是 Vitest）；覆盖 hint guard/匹配、QQ URL 策略、重定向策略、流式大小限制和标签清理；日志：`E:\airi\.tmp\qq-native-sticker\node-test-final.log`。

## [2026-12-12 19:40] — `lead`（DSH）
- **改动目的**：记录本轮 TTS 路由断连取消与 synth error fallback 修复的验证结果；本日志记录不涉及生产代码或测试代码修改。
- **涉及文件**：修复代码与测试由工作区副本承载：`C:\Users\PC\Documents\deepseek-harness\default-workspace\sapi-tts-speech-route.mjs`、`sapi-tts-server.mjs`、`sapi-tts-http.test.mjs`；本次文档记录仅更新本 CHANGELOG，并新增共享证据 `E:\MCP总线共享文件夹\任务-2026-12-12-TTS-route-fallback\说明.md`。AIRI 产品源代码未改。
- **改动内容**：buffered request abort 传递到 pool/DeepSeek fetch；stop 可终止排队或正在执行的 synth；正常 response end 不误判为断连。普通 synth error 仅在响应头尚未提交时 passthrough 一次；响应头已提交且响应仍可写时 destroy，不 fallback；`ProsodyAbortError` 不 fallback。
- **验证结果**：`node --test sapi-tts-http.test.mjs tts-prosody.test.mjs` **27/27 通过**；helper、HTTP test 与 Prosody test 的 `node --check` 均通过；独立 reviewer 连续复跑同一测试套件 **5 次均通过**，无 P1/P2。测试环境为 Node **v24.16.0**。
- **覆盖与边界**：loopback HTTP 覆盖 disconnect abort、正常完成保持连接、普通 synth error 单次 fallback 到 WAV、已销毁 response 不 fallback、partial stream 普通错误触发 aborted/close 且无正常 end（fallback=0）。测试调用路由 helper，未导入会自行监听端口并初始化的完整生产 server 模块；未访问真实上游 API，也未启停服务。`ProsodyAbortError` 发生时 response 仍可写的情形未单独覆盖。工作区不是 Git 仓库，未生成 diff 证据。

## [2026-12-12 18:36] — `lead`（DSH）
- **改动目的**：修复 buffered Prosody TTS 在客户端断连后仍继续消耗上游合成请求的问题，并补充真实 Node HTTP socket 回归测试。
- **涉及文件**：工作区运行副本 `C:\Users\PC\Documents\deepseek-harness\default-workspace\tts-prosody.mjs`、`sapi-tts-server.mjs`、`tts-prosody.test.mjs`；新增 `sapi-tts-http.test.mjs`。AIRI 生命周期脚本将工作区根目录作为 TTS 服务 `cwd`，本轮未改 `E:\airi` 产品源码、未触碰 `airi-companion` 中同名既存用户改动，未重启服务。
- **改动内容**：buffered 合成将 request abort 信号传递给 pool、合成函数及 DeepSeek fetch；排队任务在断连后停止，已启动的上游请求收到 abort；正常响应结束不误判为断连；断连不进入普通 fallback，watchdog 与客户端断连保持不同错误语义。新增 EventEmitter 与真实 loopback HTTP socket 测试。
- **验证结果**：`node --test sapi-tts-http.test.mjs tts-prosody.test.mjs` **24/24 通过**；四个相关模块 `node --check` 全通过；独立 reviewer 对最终 socket 测试连续运行 **30 轮均通过**。未启动/停止现有服务或访问真实 DeepSeek API。
- **状态与未覆盖项**：**部分完成**。真实 socket 已验证 helper 的断连取消与正常完成；生产 server 导入时会自行监听端口并启动初始化、没有可注入 handler，故没有覆盖生产路由的 passthrough fallback 分支，也没有做真实 API/服务端到端验证。

## [2026-12-12 14:57] — `lead`（DSH）
- **改动目的**：修复 `E:\airi\tools\airi-lifecycle.ps1` 在 Windows PowerShell 5.1 下的解析失败（`ParseFile` 59 错、`-File ... status` exit 1）。根因：14:28:55 的改写把文件存成无 BOM 的 UTF-8，PS 5.1 对无 BOM 的 `-File` 脚本按 OEM 代码页（本机 936）解码，服务表里的中文证据路径 `TTS_EVIDENCE_DIR = 'E:\MCP总线共享文件夹\任务-2026-12-06-语音提速'` 把收尾引号并进双字节字符，字面量续行导致连锁报错。
- **涉及文件**：`E:\airi\tools\airi-lifecycle.ps1`（仅此一文件，两处）——① 恢复 UTF-8 BOM `EF BB BF`；② 头部第 24–28 行把已失真的「ASCII only on purpose…」改为「本文件必须带 UTF-8 BOM」的说明（服务表含中文证据路径，PS 5.1 会按 OEM 解码无 BOM UTF-8）。服务定义、停止逻辑、`.state` 一律未动。
- **验证结果**：PS 5.1 `[Parser]::ParseFile` 错误 **59 → 0**；真实 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File E:\airi\tools\airi-lifecycle.ps1 status` **exit 0**（12 行：ledger + wb2api/oc2api/gsv/brain/tts/stt/edge/companion 8 条）；`.state` 20 个文件 sha256+size+mtime **零变化**；**无任何服务 start/stop/restart**；只加 BOM 阶段的去 BOM 正文 SHA256 = `F50364F5D9BB63ACE43E718B837C1222D2CA28F04023D85421926675AF74CE4F`（与修复前文件一致，证明只加了 BOM）。

## [2026-11-30 21:38] — `antigravity`
- **改动目的**：落地 PrprLive 风格直播互动（6 款定制透明礼物 PNG + 礼物 2D 碰撞弹性下压物理 + 头顶语音气泡字幕与替顶）、上线「双轨渐进」AIRI 总指挥多子窗口工作模式，并彻底关闭 DSH `#4003`（`P0-1/2`、`P1-3/4/6`、`P2-7`）与测试覆盖。
- **涉及文件**：
  - `apps/stage-tamagotchi/src/renderer/assets/gifts/gift_{fish,rice,boba,star,whale,charm}.png`、`components/opencode/{useGiftCollisionPhysics.ts,types.ts,LiveStudioView.vue,DshWorkspaceView.vue}`、`pages/opencode.vue`、`utils/brainClient.ts`：
    - 生成并抠图为 256×256 透明 PNG 的 6 款免费礼物图标并接入礼盒与快捷栏；
    - 实现 60fps 2D 刚体掉落/头部肩部碰撞/弹飞火花粒子物理与阻尼弹簧模型响应，连续砸礼会让 Live2D 模型按质量与连击累积向下压沉/倾斜/微压扁再弹回（实测最高位移 `124px`）；
    - 移除 AIRI 回复弹幕，改为跟随模型头部位置移动的气泡框 + 字幕（自动计时消失且被下一句回复瞬时原位顶替，不留重影；观众与礼物弹幕移至 `60%–81%` 下半屏防止遮挡面部与头顶气泡）；
    - 在工作舱新增「总指挥下属工作窗口」面板与实时流式子窗口卡片（支持 9 字段任务包、角色与 Track 1 本地/Track 2 DSH 总线切换、追问与中止），直播间在后台子窗口运行期间显示可跳转胶囊提示。
  - `apps/headless-server/src/{conductor.mjs,engine.mjs,builtin-mcp.mjs,memory-store.mjs,server.mjs,conductor.test.ts,headless.test.ts}`：
    - 新增 `conductor.mjs` 管理隔离工作子窗口（OpenCode 独立子会话切换至 8192+ 输出上限的 `airi-worker` 模型配置、`conductor_dispatch`/`list`/`read`/`send`/`abort` 5 个 MCP 工具及 `/conductor/*` REST 接口、Track 1a/1b 独立执行与 Track 2 `18795/mcp` `[TASK:<id>]` 双向轮询桥，子会话事件严格与主聊天及头顶气泡隔离）；
    - 完成 `#4003` 全项：`runOpenCodeTurn` 与 `opencode.vue` 迟到 `text` 累加复位 `turnDone`（`P0-1`）、`ensureSession` Lite 分支即时落盘（`P0-2`）、`runLiteTurn`/`opencode.vue` `error` 闭环清 `busy` 与补 `done`（`P1-3`）、`/session` 复用 `hasSession` 返回 400 且 `loadLiteMessages` 只读不污染（`P1-4`）。
- **验证结果**：
  - Vitest：`apps/headless-server/src/{prompt-orchestration,conductor,headless}.test.ts` **`3 files, 17/17`** 通过；`apps/companion` **`3 files, 10/10`** 通过。
  - `build_unified.ps1`：`stage-tamagotchi` 10 个 Node 套件 **`102/102`** 通过，备份并部署 `out/`，产出验证全绿（`ALL_BUILD_AND_DEPLOY_OK`）。
  - 真机 CDP 复验（`#/opencode` + `http://127.0.0.1:18810`）：`engineType=opencode`、`toolsCount=30`、伪造 id `/chat` 与 `/session` 双 `400`；6 款礼物 PNG 全部解码并碰撞命中 `18` 次、Live2D 最大下压位移 `124px`（`live_gift_collision.png`）；头顶气泡单框显示并在第二句抵达后无重叠原位顶替（`live_head_bubble.png`）；工作舱 UI 派发真实 OpenCode `实施员` 子窗口实操 `shell`/`read` 并完成输出（`workspace_conductor_live.png`）；`CONSOLE_OR_RUNTIME_ERRORS: 0`，测试进程清理后 `:9223` 释放。

## [2026-11-30 21:06] — `antigravity`
- **改动目的**：落地纯 Prompt 编译内核（支持 SillyTavern CCv2/CCv3 JSON/PNG 角色卡、World Info 世界书、Regex 正则扩展直导入）+ 调优「大肥鱼小姐」默认套件，并按渠道（`studio`/`workspace`/`qq`）统一接入三端，消除 AI 味并彻底清洗 TTS 旁白动作误读。
- **涉及文件**：
  - `apps/headless-server/src/prompt-orchestration.mjs`、`config.mjs`、`memory-store.mjs`、`engine.mjs`、`qq-onebot-client.mjs`、`server.mjs`、`prompt-orchestration.test.ts`：
    - 实现纯 Node PNG `tEXt`/`iTXt` 解析器（优先 `ccv3` 后回退 `chara`，连同内置 `character_book` 与 `regex_scripts` 一并提取）、World Info 关键词/逻辑/预算/防环递归扫描、Regex 多阶段（`input`/`world_scan`/`tool_result`/`output`/`display`/`tts`）安全管道（异常 regex fail-safe 保留原串）与 `compilePromptPack`。
    - 自动迁移/生成「大肥鱼小姐」调优默认包（`persona-card.json`、`worldbook.json` 5 条精选情境触发、 `regex-rules.json` 5 条去开头套话/星号旁白/TTS 清洗/密钥脱敏正则）；`syncPersonaAgentsMd()` 只放稳定层保 KV Cache，动态触发与渠道规范在 turn 边界注入并在 `/state` 回读剥离标记块。
    - 新增 `/persona/pack`、`/persona/import`、`/persona/compile`、`/persona/transform-output` 接口；`/tts` 强制先过 `tts` 正则清理；`/chat` 接收 `channel`（`studio`/`workspace`/`qq`）。
  - `apps/companion/src/main/qq/qq-onebot.ts`：接入 `/persona/compile` 与 `/persona/transform-output`（带毫秒级超时回退），让桌面 QQ 与直播间/工作舱共用世界书触发与输出正则。
  - `apps/stage-tamagotchi/src/renderer/utils/brainClient.ts`、`pages/opencode.vue`、`components/opencode/ToolboxView.vue`：前端发消息带 `channel`，直播间 `done` 落地输出正则清洗与 TTS 动作旁白过滤，百宝箱增加「导入 SillyTavern 卡/世界书/正则 (.json/.png)」一键导入入口及实时条目计数。
- **验证结果**：
  - Vitest：`apps/headless-server/src/{prompt-orchestration,headless}.test.ts` **`2 files, 12/12`** 通过（含 PNG `ccv3`/`chara`、嵌套世界书防环与预算、无效正则兜底、`/persona/*` 与 `/tts` 实测清洗）；`apps/companion` **`3 files, 10/10`** 通过。
  - `build_unified.ps1`：`stage-tamagotchi` 10 个 Node 套件 `102/102` 通过，`stage-tamagotchi` 与 `companion`（`out/main/index.js 494.97 kB`）全量编译部署成功。
  - 真机 CDP 复验（`#/opencode` 百宝箱）：默认大肥鱼套件已落盘（`大肥鱼小姐`, 世界书启用 `5` 条, 正则启用 `5` 条）；`studio`（`"好累啊给你买了奶茶"`）命中 `wb-whaley-core/wb-care-tired/wb-milk-tea-gift`、`workspace`（`"帮我查端口报错"`）命中 `wb-whaley-core/wb-work-serious`、`qq` 命中 `wb-whaley-core/wb-care-tired/wb-milk-tea-gift`；UI 按钮及内核计数完整显示（`toolbox_sillytavern_live.png`），`errors: []` 且 `PORT_9223_FREE`。

## [2026-11-30 20:51] — `antigravity`
- **改动目的**：修复 AIRI 在工作舱文本秒出、但到了直播间（`#/opencode` `LiveStudioView`）要额外等待约 7 秒才结束输出/弹幕/开口的阻塞问题。
- **涉及文件**：
  - `apps/headless-server/src/engine.mjs`、`headless.test.ts`：
    - 在 `HeadlessEngine.pumpOpenCodeEvents()` 监听权威完成事件 `session.execution.succeeded` / `failed` / `interrupted` 与 `session.text.ended`，通过 `executionWaiters` 直接唤醒 `runOpenCodeTurn()`（删除每轮盲等 `900ms waitForQuiet()` 与 `6000ms` 超时）；
    - 修复 `lastMessageId()` / `readAssistantTextSince()` 与 `@opencode/sdk` `message.list` 倒序（最新在前 `[idle, assistant, user]`）冲突导致始终回读为空、每轮硬等 6 秒超时的问题；
    - 去掉 `session.text.delta` 上误伤重复字符（如「哈哈」）的 `seen.endsWith(delta)` 去重；
    - 升级降级通道 `runLiteTurn()` 默认使用 SSE `stream: true` 流式推送（保留对非流式 JSON mock 的兼容）。
  - `apps/stage-tamagotchi/src/renderer/components/opencode/LiveStudioView.vue`：侧边栏 `feedEl` 改为同时监听最后一条消息文本长度增长自动滚动，并在文本到达前显示当前运行中的工具名/推理状态替代静态「思考中…」。
- **验证结果**：
  - 真实 API 延迟对比测试（`headless-server` 连接用户 `headless-data` OpenCode 引擎）：修复前末字 `1588ms -> done 8639ms`（额外滞后 `7051ms`）；修复后末字 `1798ms / usage 1828ms -> done 1830ms`（滞后 `2ms`）。
  - Vitest：`apps/headless-server/src/headless.test.ts` `8/8` 通过（含重复 delta 保真与 `session.execution.succeeded` 快速完结测试）；`apps/companion` `3 files, 10/10` 通过。
  - `build_unified.ps1`：`stage-tamagotchi` 10 个 Node 套件 `102/102` 通过，`stage-tamagotchi` 与 `companion`（`out/main/index.js 493.43 kB`）全量编译部署成功。
  - 真机 CDP 复验（`#/opencode`）：`studioText=true`、`wsVisible=true`、`liveFeedCheck.title=true`、`PORT_9223_FREE`（退出时带一条 eventa 关闭期 `No deferred found for call 29`）。

## [2026-11-30 20:41] — `antigravity`
- **改动目的**：打通一体整合版 AIRI 的本地语音识别（STT `:8932`）链路并修复 `#/opencode` 直播伴侣语音播放时 Live2D 嘴巴完全不动（口型同步断线 + 量纲饱和）的问题。
- **涉及文件**：
  - `apps/headless-server/src/server.mjs`、`headless.test.ts`：新增 `resolveVoiceBase()` 同时支持 `envOverride` 与冷启动时序回退探测本地 `127.0.0.1:8931/8932`（避免 `voice-supervisor` 晚于 `headless-server` 拉起时 `detectedCompat` 永久锁死 `false`）；规范 `/tts`（`POST /v1/audio/speech`）与 `/stt`（`POST /v1/audio/transcriptions` multipart + query 透传、空音频 `400`、断连 `503` 错误结构）；补充 Vitest 用例（`headless.test.ts` `7/7`）。
  - `packages/stage-ui/src/components/scenarios/settings/model-settings/preview-stage.vue`：从 `useSpeakingStore()` 读取 `mouthOpenSize`、`nowSpeaking` 并正式透传至 `<Live2DScene :mouth-open-size :now-speaking>`（此前未传参导致 `Live2D.vue` 默认 `nowSpeaking=false`、`useMotionUpdatePluginLipSync` 持续锁死 `ParamMouthOpenY=0`）。
  - `apps/stage-tamagotchi/src/renderer/pages/opencode.vue`、`utils/brainClient.ts`、`components/opencode/ToolboxView.vue`：修复 `speakText()` 将 `mouthOpenSize` 写成 `0..100` 整数导致 Cubism `ParamMouthOpenY`（范围 `[0, 1]`）过饱和锁死 `1.0` 的问题，改为时域 RMS 与线性频域加权平滑映射至 `[0, 1]`；优化 `toggleRecording()` 录音态提示、短录音报错、`peak < 20` 静音/虚拟麦（如 `Virtual Desktop Audio`）诊断提示及读取 `settings/audio/input` 指定麦克风；百宝箱增加「🎤 语音输入麦」设备选择器。
  - `apps/companion/src/main/index.ts`：在 `session.defaultSession` 显式放行本地 `file://` 与 `127.0.0.1`/`localhost` 的媒体采集权限（`setPermissionCheckHandler` / `setPermissionRequestHandler`）。
- **验证结果**：
  - Vitest：`apps/headless-server/src/headless.test.ts` `7/7` 通过；`apps/companion` `3 files, 10/10` 通过。
  - `build_unified.ps1`：`stage-tamagotchi` 10 个 Node 套件 `102/102` 通过，`stage-tamagotchi` 与 `companion` 全量构建部署（`out/main/index.js 493.43 kB`）。
  - 真机 CDP 实测（`#/opencode` + `http://127.0.0.1:18810`）：`/tts`（`200`, `220204 B` WAV）-> `/stt`（`200`, `ok: true`, `"主人：大肥鱼已经上线了。"`, `peak: 31024`）；百宝箱枚举 `9` 个麦克风且 `getUserMedia` 返回 `gumOk: true`；真实音频播放 `338` 帧内 `speakingStore.mouthOpenSize` 与 `coreModel.getParameterValueById('ParamMouthOpenY')` 动态同步起伏（峰值 `0.993`，`332` 帧非零，停播后回归 `0`）；视觉复核 `mouth_closed.png`（`y0=0`）与 `mouth_open.png`（`yOpen=0.85`）口型明显张合，`CONSOLE_ERRORS: []`，测试进程已回收且 `:9223` 无监听占用。

## [2026-11-30 20:21] — `antigravity`
- **改动目的**：修复 `#/opencode` 直播伴侣切换配色为「纯白极简 (`clear`)」时整窗瞬间黑闪/变暗问题。
- **涉及文件**：
  - `apps/stage-tamagotchi/src/renderer/components/opencode/LiveStudioView.vue`：移除导致 `linear-gradient` 清零后从 `rgba(0,0,0,0)` 渐变 `#f9fbfe` 的 `transition-colors` 做法，改为常驻不透明 `bg-[#f9fbfe]` 底板 + `kawaii-sakura-layer` / `kawaii-sky-layer` 与 `.soft-halo` 虚化光晕层的纯 `opacity` 平滑交叉淡入淡出（取消 `v-if` 卸载合成层抖动）。
  - `apps/stage-tamagotchi/src/renderer/pages/chat-page-shell.vue`、`opencode.vue`：为 `ChatPageShell` 增加 `forceLightSurface` 属性并在 `#/opencode` Shell 开启（连同 `.opencode-page` 设为 `bg-[#f9fbfe]`），隔离系统深色模式 `dark:bg-neutral-950` (`rgb(10, 10, 10)`) 穿透。
- **验证结果**：
  - `build_unified.ps1`：`stage-tamagotchi` 10 个 Node 测试套件 `102/102` 通过，`stage-tamagotchi` 与 `companion`（`out/main/index.js 492.88 kB`）全量编译部署成功。
  - 真机 CDP 抓帧复验（`樱粉晴空` -> `纯白极简`）：`shellBg` 为 `rgb(248, 250, 252)`，过渡全程 `0ms~378ms` `bgColor` 始终保持 `rgb(249, 251, 254)`、`sakuraOpacity` 从 `1 -> 0.463507 -> 0.204366 -> 0` 平滑淡出，`flash_mid_repro.png` 黑底穿透彻底消除（已复核 `flash_fixed_mid.png` / `flash_fixed_clear.png`），`CONSOLE_OR_RUNTIME_ERRORS: 0` 且 `:9223` 已释放。

## [2026-11-30 16:48] — `antigravity`
- **改动目的**：修复一体整合版中 QQ 能力断连/离线问题——打通桌面宿主（`qq-onebot.ts` / `companion`）与内置一体 `headless-server`（`:18810`）之间的 QQ 配置、群名、历史记录、免打扰状态、图库与 MCP 工具链路，并补齐纯无头模式（NAS Docker / Linux / Termux）内置 OneBot11 WebSocket 自动收发回复客户端。
- **涉及文件**：
  - `apps/headless-server/src/config.mjs`、`memory-store.mjs`、`engine.mjs`、`qq-onebot-client.mjs`、`builtin-mcp.mjs`、`server.mjs`、`headless.test.ts`：
    - 非测试环境自动兼容衔接本机既有 QQ 文件（`C:\tmp\airi-qq-onebot\{config,group-names}.json`、`C:\tmp\airi-qq-brain\qq-{history,exchanges}.jsonl`），干净环境则完全收敛至 `dataDir/qq/`。
    - 补全 `/qq/sessions` 主人私聊与白名单群种子、真实群名、头像 URL 与 `bug4` 工单过滤，`/qq/send` 支持 `[语音]` TTS 转 OneBot 语音条，新增 `GET /qq/status`、`GET/POST /qq/quiet`、`POST /memory/image` 及 MCP 工具 `qq_status` / `qq_read` / `qq_send`。
    - 新增独立无头 OneBot11 WS 客户端 `createHeadlessQqClient` 与 `HeadlessEngine.completeQqReply()`，支持 NAS/Linux/Termux 独立联网收发回复；支持通过 `AIRI_DISABLE_HEADLESS_ONEBOT_WS=1` 让桌面宿主原生 `qq-onebot.ts` 独占 WS 连接避免双回复。
  - `apps/companion/src/main/{ipc/storage.ts,ipc/qq.ts,ipc/opencode.ts,qq/index.ts,qq/qq-onebot.ts}` 与 `apps/companion/src/renderer/src/lib/{brain,qq,voice}.ts`：统一通过 `resolveQq*()` 与 `getActiveBrainUrl()`/`getCompanionBrainUrl()` 路由（消除 `:18800` 及 `/memory/image` 硬编码分叉），并传入 `AIRI_DISABLE_HEADLESS_ONEBOT_WS=1` 与 `reloadQqBridge()` 热重载。
  - `apps/stage-tamagotchi/src/shared/eventa/index.ts`、`utils/brainClient.ts`、`components/opencode/{QqMessengerView,ToolboxView}.vue`：QQ 栏新增 OneBot 就绪状态徽标及 `/qq/quiet` HTTP 回退，百宝箱新增可展开「QQ / OneBot 接入设置」并兼容纯 Web `/api/config` 读写。
- **验证结果**：
  - `apps/headless-server/src/headless.test.ts`：Vitest `6/6` 通过（含真实 `@opencode/sdk`、`pty-fallback` 与新增 QQ 会话/群名/工单过滤/`/qq/quiet`/MCP `qq_send` + OneBot mock 端到端测试）。
  - `apps/companion`：Vitest `3 files, 10/10` 通过；`build_unified.ps1`：`stage-tamagotchi` 10 个 Node 测试套件 `102/102` 通过，`stage-tamagotchi` 与 `companion` 全量构建并部署至 `out/`（`out/main/index.js 492.88 kB`）。
  - 真机 CDP 实测（`brainUrl=http://127.0.0.1:18810`）：`/qq/sessions` 返回 `6` 个真实群/私聊会话（`selfId: 100000001`, `httpUrl: http://127.0.0.1:3000`），`/qq/status` 返回 `mode: "desktop-companion"`；QQ 栏 (`integrated_qq_live.png`) 与百宝箱 QQ 配置折叠区 (`integrated_toolbox_qq_live.png`) 视觉完整且 `CONSOLE_OR_RUNTIME_ERRORS: 0`，测试后确认 `PORT_9223_FREE`。

## [2026-11-30 16:04] — `antigravity`
- **改动目的**：完成桌面端 `companion` 与 `@proj-airi/headless-server` 的**一体整合版**融合——`companion` 启动时默认直接托管内置 `apps/headless-server/src/server.mjs`（兼容无损自动探测本机既有免费池/MCP/记忆并支持 `NAS` 远程连接切换），无需再依赖外置 `C:\tmp\*` 脚本即可开箱运行完整前端与 Agent 引擎。
- **涉及文件**：
  - `apps/headless-server/src/config.mjs`、`engine.mjs`、`server.mjs`、`headless.test.ts`：新增 `GET/POST /api/config` 热重载与配置持久化、`detectLocalDesktopCompat()` 非侵入式自动探测本机 `oc2api(:7864)` / `workbuddy(:7863)` / `agent-comm(:18795)` / `feyagate(:38081)` / `TTS(:8931)` / `STT(:8932)` 与遗留 `memory.json` 种子导入（测试与显式禁用时跳过），并补齐 `/games/milestones`、`/daily-grind`、`/watchdog`、`/fleet/control`、`/team/send`、`/mcp-status`、`/tts`、`/stt` 等 `#/opencode` 兼容端点。
  - `apps/companion/src/main/ipc/brain.ts`、`ipc/opencode.ts`、`index.ts`、`ipc/brain-runtime.test.ts`：默认启用 `'integrated'` 模式自动拉起内置 `apps/headless-server/src/server.mjs`（避让遗留 `:18800` 默认尝试 `:18810` 或下一空闲端口），窗口注入 `?brainUrl=` 参数、退出时 `taskkill /T /F` 清理子进程树，新增 `electronBrainGetRuntime` / `electronBrainSaveRuntime` / `electronBrainInstallLive2dCore` IPC。
  - `apps/stage-tamagotchi/src/shared/eventa/index.ts`、`renderer/utils/brainClient.ts`、`renderer/components/opencode/ToolboxView.vue`：前端实现 `getBrainBase()` / `setBrainBase()` 动态大脑地址解析（`?brainUrl=` -> `localStorage['airi.brainUrl']` -> HTTP/HTTPS 同源 -> `127.0.0.1:18800`），并在百宝箱顶部新增**「一体整合大脑 & 引擎运行设置」**卡片（模式切换/引擎选择/Base URL/API Key/Live2D Core 状态与一键装回按钮）。
- **验证结果**：
  - `apps/headless-server/src/headless.test.ts`：Vitest `5/5` 通过；`apps/companion`：Vitest `3 files, 10/10` 通过（含 `brain-runtime.test.ts`）。
  - `build_unified.ps1`：`stage-tamagotchi` 10 个 Node 测试套件 `102/102` 通过，`stage-tamagotchi` 与 `companion` 全量构建并部署至 `out/`。
  - 真机 CDP（`#/opencode` 百宝箱页）实测通过：注入 `brainUrl=http://127.0.0.1:18810`，`/health` 返回 `{"ok":true,"headless":true,"engineType":"opencode"}`，`TOOLBOX_STATE`、`VRC_TAB_OK` 为 `true`，`CONSOLE_OR_RUNTIME_ERRORS: 0`，截图 `integrated_toolbox_live.png` 视觉无遮挡；测试后已确认 `:9223` 释放（注：Windows 主机无 Docker CLI，真机 Termux 未实机测）。

## [2026-11-30 15:26] — `antigravity`
- **改动目的**：按折中架构方案实现 AIRI 无头一体化底座 `@proj-airi/headless-server`（裁剪适配 OpenCode Core + 内置跨平台 Pure-JS Tool-Calling 降级 + DSH/oc-brain 业务合体 + Live2D Core 运行时自举装回 + NAS Docker / Android Termux 启动支持），并同步网页端同源大脑路由。
- **涉及文件**：
  - `apps/headless-server/package.json`、`Dockerfile`、`docker-compose.yml`、`.env.example`、`README.md`、`scripts/{headless.mjs,termux-start.sh}`：构建不依赖本机 `C:\tmp\*` 硬编码与预编译 `out/` 的多阶段 Docker（内含直接从干净 Git 源码编译 `@proj-airi/stage-web` 并在镜像阶段按 `STRIP_LIVE2D_CORE=1` 剔除专有 Core）与跨平台启动脚本。
  - `apps/headless-server/src/config.mjs`、`memory-store.mjs`、`scheduler.mjs`：按 `AIRI_DATA_DIR`（Windows/Linux/Android Termux 自动适配）管理长期记忆、人设热同步 `AGENTS.md`、定时任务与 OneBot QQ 消息。
  - `apps/headless-server/src/pty-fallback.cjs`、`pty-loader-hook.mjs`：通过 `OPENCODE_NODE_PTY_PATH` 与 ESM 解析拦截在无预编译 `@lydell/node-pty` / `@opencode/pty-*` 平台（如 Android Termux/ARM 容器）无缝降级 `child_process.spawn`。
  - `apps/headless-server/src/runtime-bootstrap.mjs`：纯 Node ZIP 解压校验与 `/runtime-assets/live2d-core/` 运行时热安装（支持对话指令自动下载/解压 `live2dcubismcore.min.js`，并在仓库剔除专有 Core 时即时生效）。
  - `apps/headless-server/src/builtin-mcp.mjs`、`engine.mjs`、`server.mjs`：提供 `/mcp`（记忆/日程/DSH 总线 `comm_*`/工作区工具/远程节点注册 `/api/nodes/register`/`airi_install_live2d_core`）、OpenCode SDK 与内置 Tool-Calling 双模引擎、SSE/REST 全量 `brainClient` 接口及静态 Web 托管。
  - `apps/stage-tamagotchi/src/renderer/utils/brainClient.ts`：`OC_BRAIN_BASE` 在 HTTP/HTTPS 访问下自动回退 `window.location.origin`（支持 NAS/手机浏览器直接打开 `#/opencode`），桌面端仍保留 `localStorage` 与 `127.0.0.1:18800`。
  - `apps/headless-server/src/headless.test.ts`：覆盖目录隔离、`pty-fallback`、纯 JS ZIP 防穿越解压、聊天触发 `airi_install_live2d_core` 并即时 HTTP 200 下发 `live2dcubismcore.min.js`、远程节点工具暴露以及真实 `@opencode/sdk` 启动验收。
- **验证结果**：
  - `headless-server` Vitest (`src/headless.test.ts`)：`5/5` 通过（含真实 `@opencode/sdk` 2.3.2 + `pty-fallback.cjs` 启动通过）。
  - `companion` Vitest (`pet-drag.test.ts` + `vrc-library.test.ts`)：`9/9` 通过；`stage-tamagotchi` 10 个 Node 套件：`102/102` 通过；`build_unified.ps1` 构建并部署通过（`ALL_BUILD_AND_DEPLOY_OK`）。
  - Live HTTP 烟测与清理核验通过，`PORT_9223_FREE`。

---

## [2026-11-30 14:25] — `antigravity`
- **改动目的**：按已确认的两版内嵌 UI 样图，将 `vrc-library` (`0.163.0`)、`vrc-get` (`1.9.2`)、ALCOM 工程模板（156 份文件）与 Unity 改模插件 `com.hazyshore.vrclib` (`0.27.10`, 122 份文件) 深度内嵌整合入 AIRI `#/opencode`（新增 `VRC素材库` 顶栏视图）。
- **涉及文件**：
  - `apps/companion/resources/vrc-library/`：收纳 `bin/vrc-library-server.exe`、`bin/vrc-get.exe`、`unity-plugin/com.hazyshore.vrclib/`、`alcom-templates/` 及开源许可声明。
  - `apps/stage-tamagotchi/src/shared/eventa/vrc-library.ts` & `index.ts`：新增 21 个 VRC 素材库 / 本地代理 / VCC 工程 / `vrc-get` / `ModInfo` / AI 诊断 / `.unitypackage` 导入 / 视口截图 Eventa IPC 契约。
  - `apps/companion/src/main/vrc-library/{config.ts,server-bridge.ts,unity-bridge.ts}` & `ipc/vrc-library.ts`：实现无头 `vrc-library-server` 托管与本地认证反向代理（`/__airi_desk` 桥接、`#companion` 冗余看板娘屏蔽与 `#startGuide` 遮罩抑制）；对接本机 VCC `settings.json`、Unity 进程检测/启动、`ALCOM` 模板建工程、`PackageImportBridge.cs` 导入队列、`ModInfo.cs` 性能与网格统计、`AiDiagnostics.cs` 报错扫描及 `desktopCapturer` 视口截图；接入 `ipc/index.ts` 与 `main/index.ts` `will-quit` 清理。
  - `apps/stage-tamagotchi/src/renderer/components/opencode/{VrcLibraryView.vue,VrcModWorkbenchView.vue}` & `pages/opencode.vue`：实现粉蓝轻透拟态「素材浏览」（`Ctrl+K` 搜索、树形分类、适配模型/收藏筛选、卡片直导 Unity、右下角统一 `大肥鱼小姐` 浮窗）、内嵌代理「搭配图 / BOOTH商店 / 高级工具」、「Unity工程」管理页与三栏「AI改模 & 捏脸」工作台（双视口对比、VPM 与性能概览、`BlendShapes` 滑条与 `AI 照图捏` 对接 OpenCode Brain `:18800`）。
  - `packages/stage-ui-live2d/src/components/scenes/live2d/Canvas.vue`：`webglcontextlost` 回调增加 `app.ticker?.stop()` 空值保护，消除切页卸载舞台时的 `TypeError`。
  - `apps/companion/src/main/vrc-library/vrc-library.test.ts`：新增配置、反向代理重写及 Unity/ALCOM/插件管线 6 项单元测试。
- **验证结果**：
  - `companion` Vitest（`pet-drag.test.ts` + `vrc-library.test.ts`）：2 个测试文件共 9/9 通过。
  - `stage-tamagotchi` 10 个 Node 测试套件（102/102 通过）；`stage-tamagotchi` 与 `companion` 全量编译并部署到 `out/`（`ALL_BUILD_AND_DEPLOY_OK`）。
  - Live CDP 实机验收：`E:\改模用的素材` 自动检索 511 件素材、`搭配图` 代理视图 `hasCompanionDom=false`（无冗余 Live2D、无 `#startGuide` 遮挡）、57 个 VCC Unity 工程操作项就绪、三栏 `AI改模 & 捏脸` 滑条与单 Live2D 渲染无异常、`CONSOLE_OR_RUNTIME_ERRORS: 0`；测试进程关闭后已核验 `PORT_9223_FREE`。

---

## [2026-11-30 13:57] — `antigravity`
- **改动目的**：优化主窗口与桌面 Live2D 互斥显隐逻辑（窗口出现时桌面 Live2D 消失，窗口消失时桌面 Live2D 出现），并移除鼠标转圈触发黑脸/晕眩表达式的功能。
- **涉及文件**：
  - `apps/companion/src/main/index.ts`：新增 `isMainWindowShowing()`、`hidePetWindow()`、`syncPetWindowWithMainWindow()`；启动时在后台以隐藏状态预创建 `petWindow`（若主窗仍在首次显示阶段或可见则 `pet.hide()` 保持隐藏），并监听主窗 `show` / `hide` / `minimize` / `restore` / `closed` / `did-fail-load` 自动互斥切换；调整托盘点击与「显示 AIRI 主界面」「显示桌面桌宠」遵循同一互斥规则。
  - `apps/companion/src/main/ipc/pet.ts`：移除 `angleSwept` 全局转圈计数（`spin: 0, sweep: 0`），并在 `petWindow` 隐藏时跳过光标轮询与点击穿透切换、在 `hide` 时清理拖拽状态。
  - `apps/stage-tamagotchi/src/renderer/pages/index.vue`：移除轮询里对 `widgetStageRef.value?.spin?.()` 的触发调用。
  - `packages/stage-ui-live2d/src/components/scenes/Live2D.vue`：移除 `createSpinDetector` / `runSpinSequence`（不再在头部转圈触发 `圈圈眼 → 屑屑眼 → 黑脸`），将暴露的 `spin()` 置为空实现。
  - `apps/companion/src/main/ipc/pet-drag.test.ts`：补充 `attachPetWindowTracking` 转圈下保持 `spin=0 / sweep=0` 的单元测试。
- **验证结果**：
  - `companion/src/main/ipc/pet-drag.test.ts`（3/3 通过）、`stage-tamagotchi` 10 个 Node 套件（102/102 通过）、`stage-ui-live2d/src/composables/live2d/pet-reactions.test.ts`（8/8 通过）；`build_unified.ps1` 及后续 `companion` main-only 增量构建均部署至 `out/`。
  - CDP 实机状态机校验全部 `ok: true`：`startup` (`main=visible, pet=hidden`) → `afterMinimize` (`main=hidden, pet=visible`) → `afterRestore` (`main=visible, pet=hidden`) → `afterCloseHide` (`main=hidden, pet=visible`)，`mainErrors=[]`、`petErrors=[]`，`spin=0 / sweep=0`，拖拽 IPC 正常触发，`9223` 端口保持释放。

---

## [2026-11-30 13:49] — `antigravity`
- **改动目的**：修复桌面 Live2D 窗口无法拖动移动的问题。
- **根因**：
  1. `apps/companion` 未实现 `@proj-airi/electron-eventa` 的 `startLoopGetCursorScreenPoint` / `startLoopGetBounds`，导致 `pages/index.vue` 中 `useElectronRelativeMouse()` 坐标恒为 `(0, 0)`，采样 420×560 透明左上角像素后 `isTransparentForMouseEvents` 恒为 `true`，`handleStagePointerDown` 直接早退、根本无法发起拖拽。
  2. `@moeru/eventa/adapters/electron/main` 传入的 `options.raw` 结构为 `{ ipcMainEvent, event }`（非 `{ sender }`），而 `window.ts` 与 `pet.ts` 错误读取 `(options?.raw as any)?.sender`，导致 `electron:start-dragging-window`、`set-always-on-top`、`main-window:page-mounted` 及 `pet:cursor` 推送均解析不到目标 `BrowserWindow`。
  3. `startPetWindowDrag` 原调用 `pet.setPosition(...)` 且未清理 `once('blur'/'closed')` 监听，在高 DPI 下有尺寸漂移风险。
- **涉及文件**：
  - `apps/companion/src/main/ipc/types.ts`：新增共享辅助函数 `senderWebContents()` 与 `emitTargetOptions()`，兼容 `raw.ipcMainEvent.sender` 与 `raw.sender`。
  - `apps/companion/src/main/ipc/window.ts`：改为通过 `senderWebContents()` 解析请求窗口，补齐按 `webContents.id` 隔离的 `startLoopGetCursorScreenPoint` / `startLoopGetBounds`（复用 `registerSenderLoop`）及 `screen:get-all-displays` / `get-primary-display` / `get-cursor-screen-point`。
  - `apps/companion/src/main/ipc/pet.ts`：`startPetWindowDrag` 改用固定宽高的 `pet.setBounds(...)` 并在 `finishActiveDrag()` 清理 `blur`/`closed` 监听；`pet:cursor` 广播改用 `emitTargetOptions(pet.webContents)`；`resolvePet` 使用 `senderWebContents()`。
  - `apps/stage-tamagotchi/src/renderer/pages/index.vue`：`handleStagePointerDown` 在 `desktopWindow` 模式下不再被静态/角落透明像素探测拦截拖拽，并将拖拽释放回调设为幂等。
  - `apps/companion/src/main/ipc/pet-drag.test.ts`：新增拖拽与 eventa 发送者解析单元测试（mock `electron`）。
- **验证结果**：
  - `apps/companion/src/main/ipc/pet-drag.test.ts`：2/2 通过；`stage-tamagotchi` 10 个 Node 单测：102/102 通过。
  - `build_unified.ps1` 构建并部署到 `E:\airi\apps\{stage-tamagotchi,companion}\out`（备份 `out.bak-20261130-134402`），`ARTIFACT_CHECK` 全通过。
  - CDP `Input.dispatchMouseEvent` 实测确认桌宠 `<canvas>` 按下拖动可触发 `eventa-handled eventa:invoke:electron:start-dragging-window`、`eventa:invoke:pet:drag-hold` 及 `start-loop-get-cursor-screen-point` / `start-loop-get-bounds`（注：当前终端会话中系统 `SetCursorPos` 返回 `(0,0)`，真实物理鼠标拖动位移待桌面端实操确认）；已释放 `9223` 端口。

---

## [2026-11-30 13:23] — `antigravity`
- **改动目的**：修复 `#/opencode` 与桌面宠 Live2D 模型胸口渲染异常，并按用户要求禁止桌面 Live2D 指针追踪时的身体平移（仅保留头部转动与眼神跟随）。
- **涉及文件**：
  - `C:\tmp\airi-pip-build-stage-20261128\apps\stage-tamagotchi\node_modules\pixi-live2d-display\dist\*`：应用 `E:\airi\patches\pixi-live2d-display.patch` 的 `dist/*` 补丁（`u_multiplyColor`、`u_screenColor`、`items_pinned_to_model`）。
  - `packages/stage-ui-live2d/src/components/scenes/live2d/Model.vue`：将 Cubism4 `renderer.setClippingMaskBufferSize(2048)`（默认 `256` 被 `49` 组遮罩分割为 `64×64` 双线性瓦片，导致白色胸衣 `ArtMesh415` 边缘超出遮罩 `ArtMesh416` 渗出白边），同步在 `gl` 已就绪时补设 `_clippingManager.setGL(gl)` 并保持遮罩不因静态/暂停帧跳过绘制；新增 `live2dBodyTranslationEnabled` prop（默认 `true`），在桌面端置 `false` 时于 `updateFocus()` 保持 `idParamBodyAngleX` 不变、并在 `applyPostPhysicsGaze` 跳过 `gazeLean` 的 `ParamBodyAngleX`/`LeanInput` 与 `sway.bodyX`/`bodyZ`。
  - `packages/stage-ui-live2d/src/components/scenes/Live2D.vue`、`packages/stage-ui/src/components/scenes/Stage.vue`：透传 `live2dBodyTranslationEnabled`。
  - `apps/stage-tamagotchi/src/renderer/pages/index.vue`：移除 `stageLean` 的 `translateX`/`scale` 偏移并向 `WidgetStage` 传入 `:live2d-body-translation-enabled="false"`。
  - 构建同步：`build_unified.ps1` 增加同步至 `C:\tmp\airi-pip-build-stage-20261128\apps\stage-tamagotchi\node_modules\@proj-airi\{stage-ui,stage-ui-live2d}\src`（因 `stage-tamagotchi` Vite 从该路径解析工作区包）。
- **验证结果**：
  - `stage-tamagotchi` 10 个 Node 单测文件 102/102 通过；`stage-ui-live2d` 17 个非占位非浏览器单测文件 140/140 通过（另有 5 个清理遗留 0 用例空占位文件及 `@vueuse/core` mock 缺失的 `eye-tracking.test.ts` 未包含在该通过汇总内）。
  - 生产包部署至 `E:\airi\apps\{stage-tamagotchi,companion}\out`（备份 `out.bak-20261130-132043`），`ARTIFACT_CHECK` 全通过（`multiplyColor=5 screenColor=5 mask2048=1 bodyLock=8 diag=0`）。
  - CDP 终验与截图目视核对：双窗口胸口外缘与下缘白边/阴影渗漏完全消除；桌面端 `nonNoneTransforms=[]`、`canvasSize=420x560`，帧内钩子确认指针追踪下 `BodyX=0 / BodyZ=0 / BodyRX=0 / LeanInput=0` 仅眼部与头部转动；验证后已退出测试 Electron 释放 `9223` 端口。

---

## [2026-11-30 12:45] — `antigravity`
- **改动目的**：应用户要求，将 Companion 桌宠窗口从旧 `PetPrototype`（`pet-window=1`）切换回 GitHub 原版 `moeru-ai/airi` 的 `WidgetStage` Live2D 桌面阶段（`pages/index.vue`，`?synced-leader=false&desktop-window=1#/`），并修复对应拖拽释放与 `page-mounted` 归属。
- **涉及文件**：
  - `apps/companion/src/main/index.ts`：移除桌宠 `pet-window=1` 参数，加载 `?synced-leader=false&desktop-window=1#/`。
  - `apps/companion/src/main/ipc/window.ts`：`electron:main-window:page-mounted` 仅在发送者为 `mainWindow` 时显示主窗。
  - `apps/companion/src/main/ipc/pet.ts`：`sampleOnce` 对非 `petClickThrough` 状态按光标是否在窗口内自动切换 `setIgnoreMouseEvents`，拖拽期间保持交互不穿透。
  - `apps/stage-tamagotchi/src/renderer/pages/index.vue`：`handleStagePointerMove/Up` 结束拖拽时发送 `petDragHold({ holding: false })` 通知宿主停止轮询拖动。
- **验证结果**：
  - 副本树 10 个 Node 单测 102/102 通过；`stage-tamagotchi` 与 `companion` 构建并部署至 `out/`（备份 `out.bak-20261130-124314`），`ARTIFACT_CHECK` 全项通过。
  - CDP 复验：`9223` 双窗口正常，桌宠加载 `?synced-leader=false&desktop-window=1#/`（`hasPetPrototype=false`、`htmlClass="dark desktop-pet"`、透明背景 `rgba(0,0,0,0)`、`WidgetStage` Live2D `canvas 420x560` WebGL 渲染成功、`window.__gaze` 就绪且 1600ms 未回正）；验证后已退出临时测试 Electron 释放 `9223` 端口，避免阻塞桌面快捷方式启动。

---

## [2026-11-30 12:06] — `antigravity`
- **改动目的**：完成 MCP `#3977` 交接清单中的 P0 统一构建部署与 CDP 验收、P1 标题栏 hover 修复与 `oc-brain` 看门狗、以及 P2 游戏闭环/Factorio MCP 修复与自检定时任务落地。
- **涉及文件**：
  - Companion 主进程与配置：`apps/companion/src/main/index.ts`、`apps/companion/src/main/ipc/{index.ts,pet.ts,window.ts,room.ts,opencode.ts}`、`apps/companion/electron.vite{.main-only,}.config.ts`（新增 `pet:*` IPC、清理残留 `void homedir`、修复 `room.ts` `/^\/+/` 与双斜杠归一化及 `/room/state` 405、`externalizeDeps: false` 解决 `nanoid` 缺失、新增 `:18800` 看门狗）。
  - 渲染端与测试：`apps/stage-tamagotchi/src/renderer/components/pet/PetPrototype.vue`（清理 `airi:room:url` 尾斜杠并暴露 `__petDebug` 与拖拽松手释放）、`apps/stage-tamagotchi/src/renderer/components/Window/TitleBar.vue` 及 `title-bar.browser.test.ts`（移除 hover 黑底样式）、`apps/stage-tamagotchi/src/main/services/airi/opencode/index.ts`（`oc-brain` 看门狗与日志轮转）。
  - 游戏与运维脚本：`apps/stage-tamagotchi/resources/{factorio-play/factorio-play.mjs,stardew-play/stardew-play.mjs}`、`C:\tmp\exec-run\factorio-mcp-http.mjs`、`C:\Users\PC\Documents\deepseek-harness\default-workspace\supervise-airi.mjs` 及 `tools\run-selfcheck-task.cmd`。
- **验证结果**：
  - 副本树 10 个 Node 单测文件 102/102 通过（`built-in.test.ts` 因缺失 `@proj-airi/stage-ui/stores/ai/chat-llm/tools` 别名排除；`title-bar.browser.test.ts` 因缺 Playwright 浏览器二进制未执行）。
  - `stage-tamagotchi` 与 `companion` 构建并部署至 `out/`（已备份 `out.bak-20261130-120237`），产物扫描无旧版 `/chat`、无 `3D 体素小屋`、无 `hover:dark:neutral-800`。
  - CDP 实测：双窗口（`#/opencode` 与 `pet-window=1`）均就绪；桌宠透明背景 + Live2D `canvasSize 420x560` WebGL 渲染成功，`/room/avatar/avatar.model3.json` `HTTP 200`，`/room/state` POST `405`；`__petDebug()` `gaze={x:-1,y:1}` 且 1600ms 未回正（沙盒内 `SetCursorPos` 返回 `False` 被阻断，其余三角物理移动待用户桌面实测）；TitleBar `html.dark` hover 时背景保持透明。
  - `supervise-airi.mjs`、`factorio-play.mjs`、`stardew-play.mjs`、`factorio-mcp-http.mjs` 均通过 `node --check`；定时任务 `\AIRI-SelfCheck`（每 30 分钟）创建并触发成功。

---

## [2026-11-28 19:52] — `lead`（DSH）
- **改动目的**：按用户要求，让 LiveStudio PiP 红框中只显示透明 Live2D。
- **涉及文件**：`apps/stage-tamagotchi/src/renderer/components/opencode/LiveStudioView.vue` 删除姓名/状态条，保留透明 PiP 容器。
- **验证结果**：Impeccable detector 报现有配色警告（行 173）；标准构建被缺少 stage-tamagotchi `electron-vite` 阻断；Vitest 命令被 pnpm 安装预检失败中止。未部署或重启应用。

---

## [2026-11-28 18:45] — `lead`（DSH）
- **改动目的**：将行首 `[语音]` 兼容文本转换为真实 OneBot record；禁止 TTS/OneBot 失败后伪报成功或回退同文文本。
- **涉及文件**：`apps/companion/src/main/qq/qq-onebot.ts`；`apps/stage-tamagotchi/resources/oc-brain/oc-brain.mjs`、`qq-outbound.mjs`、`qq-outbound.test.mjs`；授权的 `LiveStudioView.vue` PiP 底板样式。
- **验证结果**：brain 离线测试 5/5、brain/module `node --check` 通过；companion 隔离 Rolldown bundle `node --check` 通过；未真实投递 QQ、未重启/部署 brain；LiveStudio 源码尚未构建，运行 bundle 仍旧。

---

## [2026-11-28 13:23] — `lead`（DSH）
- **改动目的**：增加功能级代码地图，减少定位桌宠、语音、QQ、窗口、工具和构建入口所需的反查。
- **涉及文件**：`docs/code-map.md` 新增 Electron 功能路由、跨进程链路、关键入口、验证命令和维护规则；`docs/README.md` 增加代码地图与 Agent Protocol 入口。
- **验证结果**：文档仅使用仓库相对路径；未修改 OpenCode 页面、运行代码或构建产物；未运行构建或测试。

## [2026-11-27 01:48] — `lead`（DSH）
- **改动目的**：修复 AIRI 默认聊天不携带天气工具，以及 Open-Meteo 地理编码固定使用英文导致中文城市输入失败的问题。
- **涉及文件**：
  - `E:\airi\apps\stage-tamagotchi\src\renderer\stores\tools\built-in.ts`：`get_weather` 默认激活。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\stores\tools\built-in.test.ts`、`selection.browser.test.ts`：覆盖天气工具默认激活且不受 computer-use 开关影响。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\stores\tools\builtin\weather-api.ts`：按中文/日文/韩文字符选择 Open-Meteo 地理编码语言。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\stores\tools\builtin\weather.ts`、`weather.test.ts`：接受用户语言城市名并测试中文“上海”使用 zh。
- **验证结果**：`git diff --check` 通过；Open-Meteo 中文“上海”地理编码只读请求 HTTP 200。Vitest/build 未运行：当前 E:\airi 没有 node_modules，按协议不执行会重建依赖的 pnpm 命令；`node --check` 不适用于 TS，且第一次传入了误路径 `tools\builtin.ts`。未部署到只读 `%TEMP%\ref\airi`，未重启运行实例。

## [2026-11-26 21:42] — `lead`（DSH）
- **改动目的**：修复 QQ 群里明确 @其他人时仍被松散关键词或群主回复策略误唤醒的问题。
- **涉及文件**：`E:\airi\apps\companion\src\main\qq\qq-onebot.ts`：新增 `addressedElsewhere` 硬闸门；当 atOthers 非空且未 @AIRI、未提 AIRI 名称时，忽略关键词/概率/ownerHit，并记录 `ignored-at-other`；真正 @AIRI 或直接叫名仍优先唤醒。
- **验证结果**：`node --check` 通过；离线 wake matrix 覆盖 @其他人+关键词/owner、真正 @AIRI、名字命中和普通关键词，结果符合预期。未触碰 OpenCode 页面或 DeepSeek provider registry。

## [2026-11-26 21:26] — `lead`（DSH）
- **改动目的**：调查 AIRI 长句 TTS 失败原因，并按 DeepSeek 官方 TTS 协议准备独立 provider；不改 OpenCode 页面、不打印或请求 API key。
- **涉及文件**：
  - `E:\airi\packages\provider-inference\src\providers\cloud\deepseek-audio\index.ts`：新增 `deepseek-audio-speech` provider，调用 `POST /v1/tools/tts`，支持 `stella`/`tide`、wav/pcm、Markdown 过滤和 10,000 billed-character 限制；CJK 按 2 字符计费。
  - `E:\airi\packages\provider-inference\src\providers\cloud\deepseek-audio\index.test.ts`：请求体、认证、音频响应、超长输入 mock 测试。
- **验证结果**：独立 billed-character 与请求规则 smoke 通过；TypeScript 源码未能运行 Vitest，因为 pnpm 试图重建 workspace `node_modules`，已停止以遵守禁止依赖重装的协议。当前 provider registry `src/providers/index.ts` 是重建占位版，尚未把 provider 接入设置目录；不能声称 UI 已可选。未请求真实 DeepSeek API（未提供 key）。
- **备注**：长句当前经过 `tts-chunker` 默认每段最多 12 个词、speech pipeline 默认并发 4；下一步需要恢复/确认真实 provider registry 后再接入并实测 AIRI 音频播放。

## [2026-11-26 20:34] — `lead`（DSH）
- **改动目的**：防止 task_board_set 通过空 goal 或空 successCriteria 伪造路径变化并重置失败预算。
- **涉及文件**：`E:\airi\apps\stage-tamagotchi\resources\game-core\game-core.mjs`：task_board_set 在任何任务板状态写入前要求非空 goal 与 successCriteria；blocked guard 仍先于 active→queued 的状态迁移。
- **验证结果**：`node --check`、`git diff --check` 通过；离线顺序 smoke 通过。RimWorld 总线 #3499/#3503 仍报命名管道 Errno 2，未重启或操作。

## [2026-11-26 20:25] — `lead`（DSH）
- **改动目的**：确保拒绝相同路径恢复 blocked 任务时完全不修改任务板其他状态。
- **涉及文件**：`E:\airi\apps\stage-tamagotchi\resources\game-core\game-core.mjs`：将 blocked/no-path-change 判定移到把其他 active 任务排队之前。
- **验证结果**：`node --check`、`git diff --check` 通过；源码 smoke 确认 blocked guard 先于 queue mutation。未重载 worker，RimWorld 不操作。

## [2026-11-26 20:20] — `lead`（DSH）
- **改动目的**：防止模型重发 blocked 任务时省略可选字段，导致旧路径被误判为新路径并重置失败预算。
- **涉及文件**：`E:\airi\apps\stage-tamagotchi\resources\game-core\game-core.mjs`：task_board_set 对省略的 goal/nextAction/successCriteria/actionTools 沿用已有任务值，再计算 pathChanged；只有明确传入并改变路径字段才允许解阻塞。
- **验证结果**：`node --check`、`git diff --check` 通过；离线源 smoke 确认四个可选字段均保留旧值逻辑。未重载 worker，未操作 RimWorld。

## [2026-11-26 20:12] — `lead`（DSH）
- **改动目的**：部署 blocked 任务同路径恢复保护，并复核 RimWorld 是否已恢复真实命名管道。
- **涉及文件**：`E:\airi\apps\stage-tamagotchi\resources\game-core\game-core.mjs`：blocked 且路径未变时拒绝 task_board_set 恢复。
- **验证结果**：RimWorld 只读 `game_state` 仍返回 `game_unavailable` / `AICoopCompanion-v1` Errno 2；未重启或发送游戏动作。仅重载 Factorio worker PID 48628→52892；AIRI `/health`、`/games/milestones`、`/fleet/status` 和 Factorio 18084 `/health` 均 HTTP 200；Stardew PID55744运行，Factorio tick 2419804持续增长。

## [2026-11-26 20:02] — `lead`（DSH）
- **改动目的**：堵住 blocked 任务使用完全相同路径重复 `task_board_set` 时被重新激活的预算绕过。
- **涉及文件**：
  - `E:\airi\apps\stage-tamagotchi\resources\game-core\game-core.mjs`：blocked 且 goal/nextAction/successCriteria/actionTools 未改变时直接拒绝恢复；只有修改路径后才允许重置失败预算并 active。
- **验证结果**：`node --check` 与 `git diff --check` 通过；RimWorld 总线 #3490–#3497 仍报告命名管道 Errno 2，未重启或操作 RimWorld。

## [2026-11-26 19:55] — `lead`（DSH）
- **改动目的**：修复 blocked 任务重新规划时沿用旧失败预算的问题，避免任务改了路径仍立即继承 `failures=3`。
- **涉及文件**：
  - `E:\airi\apps\stage-tamagotchi\resources\game-core\game-core.mjs`：`task_board_set` 比较 goal/nextAction/successCriteria/actionTools；明确改变路径时重置 failures、lastFailure、blockedReason，再恢复 active；未改变路径则保留失败历史。
- **验证结果**：`node --check` 与 `git diff --check` 通过；离线源检查确认 `pathChanged` 重置逻辑存在。未重载任何 worker；RimWorld 仍因命名管道缺失保持等待。
- **备注**：同轮多工具失败仍按独立动作计数，符合当前失败预算语义；未改为按轮次计数。

## [2026-11-26 19:30] — `lead`（DSH）
- **改动目的**：补齐共享 game-core 任务失败预算的绕过路径，并让里程碑验收拒绝计入连续失败轮次。
- **涉及文件**：

> 归档恢复说明：保留可验证快照中的 2026-11-27 01:48 至 2026-11-26 19:30 历史段落；更早条目原文无法恢复，未补造。
## [2026-11-29 22:21] — `engineer`（DSH pip-build2）
- **改动目的**：修复 `apps/stage-tamagotchi` renderer 构建失败：`src/renderer/pages/index.vue` 导入了 `@unhead/vue` 的 `useHead`，但该包既未在本仓库任何 `package.json` 声明、也不在 `pnpm-lock.yaml` 与 `node_modules` 中，构建报 `Rolldown failed to resolve import "@unhead/vue"`。
- **涉及文件**：`E:\airi\apps\stage-tamagotchi\src\renderer\pages\index.vue`（仅此一处）——删除 `import { useHead } from '@unhead/vue'`；把 `useHead({ htmlAttrs: { class: desktopWindow ? 'desktop-pet' : undefined } })` 换成 `watch(() => desktopWindow, on => document.documentElement.classList.toggle('desktop-pet', on), { immediate: true })`（`watch` 原已从 `vue` 导入，未新增依赖）。
- **语义等价**：`styles/main.css` 的 `html.desktop-pet` 规则照常生效；`immediate` 保证首帧即带类，`desktopWindow` 为 false 时移除该类。
- **可回退**：`git -C E:\airi checkout -- apps/stage-tamagotchi/src/renderer/pages/index.vue`（会一并回退该文件其它未提交 WIP；原始 hunk 快照见 `C:\Users\PC\Documents\deepseek-harness\default-workspace\.tmp\airi-pip-20261129\impl2\source-edit-original.diff`）。
- **验证结果**：`git status --short` 仍 51 条，`git diff --stat` 无新增文件；副本 `C:\tmp\airi-current-build-20261129` 同路径文件 SHA256 与 E 侧一致；构建结果见同目录 `build4.log` / `artifact-check3.txt`。
## [2026-11-29 22:35] — `engineer`（DSH pip-build2）：PiP 桌面产物部署完成

- 目的：让 E:\airi 的运行产物包含 PiP 透明改动（不重装依赖、不改源码）。
- 构建：副本 `C:\tmp\airi-current-build-20261129` 第 6 次构建 EXIT=0（renderer 43.52s）。
  构建前在副本构建树补齐 4 个目录（spine-webgl 4.0.31 / 4.1.56、@pixi/filter-alpha / -blur 6.5.10），
  全部 name+version 与 `pnpm-lock.yaml` 解析一致，台账 `dep-fills.txt`。
- 部署：`E:\airi\apps\stage-tamagotchi\out` → `out.bak-20261129-2215`；
  新 out 由 robocopy /MIR 写入（1761 文件 / 532,783,732 B）。
- 验证：新类 `bottom-22 left-5 z-20 h-60 w-56 overflow-hidden bg-transparent` 命中 1
  （`opencode-DX9O6irh.js:872`），旧状态条类 0；渲染层无 `from "@proj-airi|@esotericsoftware|@unhead` 裸导入。
- 回退一行：`Remove-Item 'E:\airi\apps\stage-tamagotchi\out' -Recurse -Force; Rename-Item 'E:\airi\apps\stage-tamagotchi\out.bak-20261129-2215' 'out'`
- 未做：未启动 Electron / Companion（任务约束），实机渲染与 PiP 视觉效果未验证。

## [2026-12-22 01:13] — `eye-tracking-impl`（DSH 子代理）
- **改动目的**：恢复并优化「眼神跟随」摄像头眼动追踪：补齐 MediaPipe 静态资源与 `/models/` 路由，接通 gaze → Live2D `cursorPosition`，修正追踪数学与状态，新增页面隐藏/切页/启动竞态下的摄像头生命周期保护与单元测试。
- **涉及文件**：
  - `E:\airi\.tools\stage\_sdk\mediapipe\`：新增 `vision_bundle.mjs`（168,229 B）与 `wasm/vision_wasm_internal.{js,wasm}`、`wasm/vision_wasm_module_internal.{js,wasm}`（`npm pack @mediapipe/tasks-vision` 在 `C:\tmp` 解包取得），已有 `face_landmarker.task`。
  - `E:\airi\apps\headless-server\src\server.mjs`（L50 L59 L438 L1012–1029）：MIME 增加 `.wasm`/`.task`；新增 `/models/` 静态路由，root 取 `cfg.modelRoot`（`AIRI_MODEL_ROOT`/`OC_MODEL_ROOT` 覆盖，默认仓库相对 `.tools/stage`），带 `access-control-allow-origin: *` 与路径穿越 403。
  - `E:\airi\apps\headless-server\src\config.mjs`（L263）：`modelRoot` 默认 `.tools/stage`。
  - `E:\airi\apps\stage-tamagotchi\resources\oc-brain\oc-brain.mjs`（L49–52）：`MODEL_ROOT` 默认优先仓库相对 `.tools/stage`，旧的 `%LOCALAPPDATA%\Temp\ref\...` 仅作不存在时的回退。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\composables\useWebcamEyeTracking.ts`：MEDIAPIPE_BASE 改 `getBrainBase()/models/_sdk/mediapipe`；blendshapes + 虹膜/眼睑融合、自适应平滑/死区；GPU→CPU 回退；`active`/页面可见性暂停-恢复；启动竞态 token 保护；释放摄像头与 landmarker；`trackingStatus`。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\composables\eye-tracking-math.ts`（新增）+ `eye-tracking-math.test.ts`（29 tests）。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\composables\useWebcamEyeTracking.test.ts`（新增，6 tests）。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\components\opencode\LiveStudioView.vue`（L26–28 L166–176 L329–336 L579）：`trackingStatus` prop、starting 态按钮、`stageCursorPosition = gazeCursor ?? globalCursorPosition`。
  - `E:\airi\apps\stage-tamagotchi\src\renderer\pages\opencode.vue`（L165–174 L1952–1954）：`useWebcamEyeTracking({ active: () => activeView.value === 'studio' })`，透传 `trackingStatus`。
  - `E:\airi\packages\stage-ui\src\components\scenarios\settings\model-settings\preview-stage.vue`（新增可选 `cursorPosition` prop，Live2D/VRM/MMD 使用，无值回退鼠标）。
  - `E:\airi\apps\stage-tamagotchi\out\`：重新构建。
- **验证结果**：vitest node 项目 2 文件 35 tests 全过（直接 node 调 vitest，未用 pnpm）；vue-tsc 改动文件 0 错误（全仓 5232 个既存错误）；`electron-vite build` ✓ built in 55.30s；18810/18800 `GET /models/_sdk/mediapipe/vision_bundle.mjs` 200、`wasm/vision_wasm_internal.wasm` 200 `application/wasm`、`face_landmarker.task` 200，`..%2f` 403。构建前已加载的 Electron 页面仍在跑 00:45 旧 bundle（未 reload），磁盘 01:11 新构建待重启/刷新后生效；真机摄像头眼动可视化本次未复核。
- **备注**：未运行 pnpm；未改 tsconfig；未碰 currentFilter；`node_modules/.ignored` 中被 pnpm 移走的 7 个包已恢复原位。

## [2026-12-29 16:14] Codex + Antigravity + DSH 群聊社交候选版

- companion/src/main/qq 下 qq-social、qq-group-turn、qq-onebot、qq-tool-dispatch、qq-face-metadata 及对应测试和 qq-entry-e2e，headless-server/src/agent-core/prompt-compiler.mjs。统一群聊口吻，支持两段短回复、情绪选图、按群和发言人提取话题线索，送达后联动桌面。Anti 负责选图初版，DSH 负责离线样本。无线上重启或群内测试。
- 迁移环境隔离副本执行 vitest run apps/companion/src/main/qq prompt-orchestration.test，204 项通过。tsc --noEmit --strictNullChecks 定向检查通过。esbuild 主进程候选与 node --check 通过。pnpm lint 未完成。30 条本地规则回放未调用真实模型。
