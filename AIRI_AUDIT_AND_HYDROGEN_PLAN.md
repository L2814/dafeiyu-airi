# AIRI 全面体检报告 & Gemini 4 Hydrogen 可执行修复/优化方案

> 体检时间：2026-12-04  
> 覆盖范围：运行态进程与磁盘健康、`apps/companion`（含 QQ OneBot）、`apps/headless-server`、`apps/stage-tamagotchi/resources`（星露谷/游戏执行器）、`packages/stage-ui-live2d`（Live2D 渲染与 GPU 占用）。  
> **执行前提（Hydrogen 必读）**：
> 1. Electron/Companion 运行期间**严禁在 `E:\airi` 下执行 `pnpm`**（会破坏链接依赖）；语法与测试一律用 `C:\Program Files\nodejs\node.exe --check` 和 `node.exe E:\airi\node_modules\vitest\vitest.mjs run --config ...`。
> 2. 按 **Batch 1 → Batch 6** 顺序执行，每个 Batch 改完必须跑完对应验证门再进入下一批；改动重要文件前先保留 `.bak-20261204` 备份。
> 3. **禁止直接修改或提交密钥到 git**；涉及密钥轮换的项需提示主人手动替换。

---

## 一、运行态快照（现场实测）

- **重复常驻进程**：同时存在两个 `oc-brain.mjs` 实例（`PID 15164` 启动于 11/28，21 MB；`PID 54832` 启动于 11/30，177 MB）。
- **磁盘日志膨胀**：`C:\tmp\stardew-board\fights.jsonl` 已达 **146.2 MB**（由外部 SMAPI mod `BlindWhaleFarmer.dll` 每帧写入、无轮转）；`C:\tmp\engineer-comm\bus.jsonl` 达 **4.65 MB**（`inboxUnread: 633`）；`C:\tmp\stardew-mistakes\combat-log.jsonl` 达 616 KB。
- **工作区脏状态**：`E:\airi` 当前有 **196 个未提交变更**，且残留 3 个 `apps/stage-tamagotchi/out.bak-20261130-*` 备份目录。
- **服务状态**：`18810`（headless-server）、`18795`（agent-comm）、`3001`（OneBot）均在线；`7863` 返回 401（需鉴权头）。

---

## 二、问题分级清单（全部基于源码与实测核实）

### P0 — 严重（安全漏洞、核心逻辑坏死、GPU 旁路）

| 编号 | 模块 | 位置 | 问题与后果 |
|---|---|---|---|
| **P0-1** | Companion/QQ | `apps/companion/src/main/qq/qq-onebot.ts:313, 355, 2902` | OneBot `token` 与智谱 `apiKey` 明文硬编码且已进入 git（`fc06143`），打包与仓库均有泄露风险。 |
| **P0-2** | Headless | `apps/headless-server/src/server.mjs:71, 172, 221, 469, 636-657, 699` | `/mcp`（含 `shell_exec`/`fs_write`）、`/api/config`、`/chat`、`/qq/send` **零鉴权 + 全局 CORS `*`**（任意网页标签页可跨站调用本地 RCE）；静态资源校验用 `.startsWith(resolve(...))` 存在同前缀目录穿越且读目录会报 `EISDIR` 500。 |
| **P0-3** | Headless | `apps/headless-server/src/engine.mjs:1342, 1376, 1505` | `runLiteTurn` 多步工具循环把工具结果推入 `history`，但模型调用始终发旧的 `promptMessages`，导致第 2–8 步重复调用同一工具、白烧最高 8 倍 token 并重复执行副作用。 |
| **P0-4** | Headless | `apps/headless-server/src/engine-http.mjs:215, 221` | `init()` 回退 `HeadlessEngine` 的 `catch` 块写 `return info`（未定义变量），触发 `ReferenceError` 崩溃；且 `dispose()` 置 `this.disposed = true` 后 `init()` 从未复位，重载后事件泵永久退出。 |
| **P0-5** | Stardew | `apps/stage-tamagotchi/resources/stardew-play/stardew-play.mjs:91-102` | `stateSnapshot()`（供 `reset_context` 调用）正则双重转义（`/\\r?\\n/`、`/\\s*\\d+/`）且 `join('\\n')`，导致 `reset_context` 100% 报错失效。 |
| **P0-6** | Live2D | `packages/stage-ui-live2d/src/components/scenes/live2d/Canvas.vue:97`, `Model.vue:1270` | `Live2DModel` 注册在全局 `Ticker.shared`（未限帧、隐藏不暂停），绕过了 `app.ticker` 的 60fps 与窗口隐藏暂停逻辑，导致最小化/高刷屏仍满速算物理与顶点变形。 |

### P1 — 高优（稳定性、夜间插话漏洞、星露谷状态损坏、GPU 二次耗电）

| 编号 | 模块 | 位置 | 问题与后果 |
|---|---|---|---|
| **P1-1** | QQ 静音 | `apps/companion/src/main/ipc/settings-hub.ts:90, 537`；`qq-onebot.ts:2241, 2386-2407, 6208-6229` | `settings-hub.ts` 把 `proactive.enabled` 默认为 `true`（覆盖 `qq-onebot.ts` 的 `false`），保存设置即开启群聊冷启动插话；`reminderTick` 无视 `enable`/`quietAll`/`inQuietHours`/`allowWrite`；`proactiveTick` 的工程师推送也绕过静音检查（且 `:2393` 传了 `String(ownerId)` 给期望 `number` 的 `getConvo`）。 |
| **P1-2** | QQ 稳定性 | `apps/companion/src/main/qq/qq-onebot.ts:3928, 4321, 5457-5509, 6540-6560` | 无入站 `message_id` 去重（断线重连会重复回复）；启动时未启用则 4 个定时器永不创建，`reload()` 后依然为 `null`；`connectWs` 未解绑旧 socket 回调易并发重连；`void compactContext` 未 `await` 与当前回合竞争修改 `convo.context`；`qq_send_voice` 跳过 `stripToolText`/`sanitizeOutgoing` 可能念出工具标签。 |
| **P1-3** | Stardew | `stardew-play.mjs:1266-1267, 1296`；`director-runner.mjs:130` | `turn % 3 !== 1` 发 `get_state({ diff: true })`，省略字段时 `parseStardewState` 默认成 `gold=0, energy=0, hasPickaxe=false, freeSlots=99`，导致 **2/3 回合**的 FSM 驾驶舱与 Day Director 误判缺镐/低体力！另 `DIRECTOR_MODE` 未填充 `cropRect`/`pathRect`/`needsMachineReorg`/`hasSilo` 导致 3 个目标永不触发；`goldEnd` 记录的是执行前金币。 |
| **P1-4** | Live2D GPU | `Model.vue:631-633, 938-957`；`Stage.vue:470-485`；`polaroid.vue:60` | `Model.vue:633` 强行每帧重绘全部裁剪蒙版 FBO（`() => true`）；`updateDropShadowFilterLoop` 与 `startLipSyncLoop` 用未限帧 `requestAnimationFrame`（且不说话/隐藏时仍在空跑）；`polaroid.vue` 硬编码 `:resolution="3"`（9 倍像素填充）。 |
| **P1-5** | Headless | `server.mjs:78-84`；`engine.mjs:1318`；`scheduler.mjs:47`；`runtime-bootstrap.mjs:154`；`games.mjs:139-172`；`opencode.ts:214, 279, 322` | HTTP 收包无字节上限（OOM）；多处 `async` 回调无 `try/catch` 可致进程崩；Node 22+ Windows 直接 `execFileSync('npm.cmd')` 报 `EINVAL`；`gamesController` 无 `dispose()` 退出漏孤儿进程；`cfg.models` 备用链未启用且 429/5xx 无退避重试；打包版 Electron 启 headless 缺 `ELECTRON_RUN_AS_NODE=1` 且 `brainDegraded` 永久锁死。 |
| **P1-6** | 日志与内存 | `memory-store.mjs:268, 309`；`qq-onebot.ts:946, 1939`；`stardew-play.mjs:180, 211`；`game-core.mjs:298` | 多份 `.jsonl` 无限追加且热路径同步全量 `readFileSync`；`memberNameCache`/`convos`/`visionCache`/`workers`/`sessions` 只增不减。 |

### P2 / P3 — 中低优（体验修复、资源泄漏、可维护性）

- **P2-1**：`apps/companion/src/main/index.ts:262` `pet.on('did-fail-load')` 挂错对象（应为 `pet.webContents.on`）；`qq-onebot.ts:4769` 读不存在的 `cfg.model` 导致 `/status` 永远显示“模型：默认”；`ipc/index.ts` 漏导出 `IpcApi`、`vrc-library.ts:49` 类型不匹配。
- **P2-2**：`Live2D.vue:59` / `Canvas.vue:27` / `Stage.vue:65` 默认开 `preserveDrawingBuffer: true` 增加每帧拷贝；`globalThis.__pixiApp`/`__stageL2D` 卸载未清理；`Model.vue:525, 698` 与 `PetPrototype.vue:750-777` 卸载未清定时器/窗口监听；`index.ts:480` `will-quit` 未等待 `disposeVrcLibrary()`。
- **P2-3**：`stardew-play.mjs` `maybeRenew` 定时器与 `safeCall` 40 秒等待竞态 `stop()`；`constrained-llm.mjs` `Promise.race` 泄漏 `setTimeout` 且未中断 `fetch`；`pty-fallback.cjs` 多字节 UTF-8 截断与子进程树泄漏；`daily-grind.mjs:267` stdout 缓存无上限且漏删临时文件。
- **P2-4**：硬编码 `C:\Users\PC\...` / `C:\tmp\...` 路径散落多处；四个游戏 worker 重复实现 MCP HTTP/stdio 客户端与总线发送。

---

## 三、给 Gemini 4 Hydrogen 的分批执行方案

> 每批控制在 30–60 分钟可独立闭环，**先止血（安全/崩溃/逻辑错），再降本降 GPU，最后治理内存与代码债**。

### Batch 1：安全止血 + Headless 致命 Bug（P0-1 ~ P0-4）
1. **清理明文密钥**：将 `apps/companion/src/main/qq/qq-onebot.ts:313, 355, 2902` 的默认 token/key 改为空字符串 `''`，改为只从环境变量或 `userData` 配置读取。（完成后提醒主人轮换已泄露的 OneBot token 和智谱 key。）
2. **Headless 鉴权与 CORS 收紧**：在 `apps/headless-server/src/server.mjs` 增加 `AIRI_AUTH_TOKEN` 校验（非 `127.0.0.1` 绑定强制开启，敏感路由 `/mcp`、`/api/config`、`/chat`、`/qq/send`、`/conductor/dispatch` 校验 Bearer token），CORS 改为 `localhost` / `127.0.0.1` / `app://` 白名单；修复 `:699` 静态路径穿越（用 `relative(root, target)` 且校验 `statSync(target).isFile()`），并给 `readBody` 加字节上限（JSON 2 MB / 媒体 25 MB，超限回 413）。
3. **修复 `runLiteTurn` 工具循环**：在 `apps/headless-server/src/engine.mjs:1486-1508` 同步把 assistant `tool_calls` 与截断后的 `tool` 结果追加进 `promptMessages`（而不只推 `history`），补 1 个多步工具调用单元测试验证第 2 步能看到第 1 步工具输出。
4. **修复 `HttpEngine` 回退与重载**：`engine-http.mjs:215` 改为 `return this.getInfo()`；`init()` 顶部复位 `this.disposed = false`；`runTurn()` 改按 key 删除而非全局 `.clear()`。
5. **验收门**：运行 `headless.test.ts` + `conductor.test.ts` + 新增测试，全部通过且 `node --check` 0 错。

### Batch 2：QQ 防夜间插话 + 稳定性修复（P1-1, P1-2, P2-1）
1. **堵死夜间/静音漏发**：
   - `apps/companion/src/main/ipc/settings-hub.ts:90, 537`：`DEFAULT_QQ_SNAPSHOT_BASE.proactive.enabled = false`，解析改为 `raw.proactive?.enabled === true`。
   - `qq-onebot.ts:6208-6229`：`reminderTick` 增加 `cfg.enable && cfg.allowWrite !== false && !cfg.quietAll && !inQuietHours(cfg)` 闸门（静音期延后触发）；`proactiveTick` `:2386-2407` 工程师推送移到 `enable`/`quietAll` 校验之后且 `:2393` 传 `Number(cfg.ownerId)`。
2. **修去重、定时器、竞态与语音净化**：
   - `onMessage` 增加上限 2000 的 `${convoKey}:${message_id}` LRU/Set 去重。
   - 抽取 `ensureTimers()` 在 `start()` 与 `reload()` 共用；`connectWs()` 替换前先置空旧 socket 的 `onopen/onmessage/onclose/onerror`。
   - `:3928` 将 `void compactContext(convo, cfg)` 改为在 `convo.processing = true` 后 `await`。
   - `qq_send_voice`（`:4321`）先过 `stripToolText` + `sanitizeOutgoing`；`playWavOnDesktop` 改用环境变量传路径避免命令拼接。
   - 顺手修 `index.ts:262`（`pet.webContents.on`）、`qq-onebot.ts:4769`（显示 `cfg.tracks.draft`）与 `ipc/index.ts` 的 `IpcApi` 导出。
3. **验收门**：运行 `qq-protocol.test.ts` + `qq-intelligence.test.ts` + 新增“静音期不发提醒/不冷启、重复 `message_id` 丢弃”单测全绿。

### Batch 3：星露谷 Worker 关键 Bug 修复（P0-5, P1-3, P2-3）
1. **修 `reset_context` 正则**：将 `stardew-play.mjs:91-102` 所有双反斜杠正则改为单反斜杠，`join('\n')` 恢复真换行，并加单测验证。
2. **修 `get_state({ diff: true })` 污染**：在 `stardew-play.mjs:1266` 改为 `const useDiff = !FSM_MODE && !DIRECTOR_MODE && turn > 1 && (turn % 3 !== 1)`（确保 FSM / Director 每轮拿到完整状态，不再 2/3 回合误判缺镐/低体力）。
3. **补全 `DIRECTOR_MODE` 上下文与金币统计**：每日开局从 `farm_master_plan` / `get_farm_layout` 填充 `cropRect`、`pathRect`、`needsMachineReorg`、`hasSilo`；`DIRECTOR_MODE` 下跳过冗余 `VERIFY_TOOLS` 双重 layout 查询；`director-runner.mjs:130` 改用执行后状态更新 `goldEnd`，`finally` 避免同一天重复落盘。
4. **修 `stop()` 竞态与定时器泄漏**：保存并清理 `renewTimer`；`safeCall` 检查 `s.stopped` 提前退出；`constrained-llm.mjs` 的 `Promise.race` 加 `finally { clearTimeout(t) }`。
5. **验收门**：`stardew-play/*.test.ts` 全套（含新增 `reset_context` 与 diff 回归测试）全绿 + `node --check` 全部 `.mjs` 通过。

### Batch 4：Live2D 二次降 GPU 占用与泄漏清理（P0-6, P1-4, P2-2）
1. **根治 `Ticker.shared` 旁路**：`Model.vue` 构建 `Live2DModel` 时传 `{ autoUpdate: false }`，改为在 `app.ticker` 回调里显式 `live2DModel.update(app.ticker.deltaMS)`（或将 `Ticker.shared` 同步受 `live2dMaxFps` 与 `effectivelyPaused` 管控），确保最小化/隐藏时 0 物理与顶点计算。
2. **去掉每帧全量裁剪蒙版重绘**：`Model.vue:631-633` 仅在首帧、resize 或 WebGL context restore 后置脏 1 帧，不再永久 `() => true`。
3. **收口两个未限帧 rAF**：`updateDropShadowFilterLoop` 改挂 `app.ticker` 或按 `live2dMaxFps` 节流；`Stage.vue:470` `startLipSyncLoop` 仅在 `nowSpeaking.value && !document.hidden && !props.paused` 时运行。
4. **消除额外显存/拷贝**：`polaroid.vue:60` 默认改用 `live2dRenderScale`（仅拍照瞬间升分辨率）；`preserveDrawingBuffer` 默认改为 `false`（仅透明桌宠命中测试开启）；`onUnmounted` 清理 `globalThis.__pixiApp`/`__stageL2D`、`pixiApp.destroy(true)`、`Model.vue` 定时器及 `PetPrototype.vue` 3 个 `window` 监听器。
5. **验收门**：运行 `live2d.test.ts`；并在实机最小化/空闲态下核对任务管理器 Electron GPU 3D 引擎占用回落到低位。

### Batch 5：Headless/Companion 进程生命周期、日志轮转与内存有界化（P1-5, P1-6）
1. **共享日志轮转工具**：在 `game-core` 与 `headless-server` 抽取 `appendRotatingJsonl(file, line, maxBytes = 5_000_000)`，应用到 `qq-history.jsonl`、`qq-exchanges.jsonl`、`bus.jsonl`、`mistakes.jsonl`、`combat-log.jsonl`、`fsm-trace.jsonl`、`day-report.jsonl`；把 `memberNameCache`、`workers`、`sessions`、`visionCache` 改成有上限的 LRU/定时清理。
2. **进程健壮性**：
   - `opencode.ts:214`：用 `process.execPath` 启 `headless-server` 时注入 `ELECTRON_RUN_AS_NODE: '1'`；watchdog 改调 `stopBrainChildProcess()`；给 `brainDegraded` 加冷却自恢复。
   - `games.mjs` 增加 `dispose()` 并在 `server.mjs:stop()` 调用；`runtime-bootstrap.mjs:154` Windows 加 `shell: true`；LLM 调用抽统一重试 helper（429/5xx 指数退避 + 启用 `cfg.models` 备选链）；`scheduler.mjs` / `qq-onebot-client.mjs` 补齐 `try/catch`。
   - 清理重复的 `oc-brain.mjs` 进程，并在 `oc-brain.mjs` 加单实例锁文件（防以后双开）。
3. **外部 Mod 提醒**：`C:\tmp\stardew-board\fights.jsonl`（146 MB）由外部 `BlindWhaleFarmer.dll` 写入，建议清理当前大文件并在 mod 侧关闭逐帧写入或加大小上限。
4. **验收门**：全套 Vitest（11+ 文件）0 失败；重启验证无重复 `oc-brain`、退出无孤儿 `node` 进程。

### Batch 6：工作区整洁与可维护性收尾（P2-4）
1. 清理 `apps/stage-tamagotchi/out.bak-20261130-*` 等历史备份目录，按模块分批整理并提交 196 个未提交变更（切勿把密钥或 `C:\tmp` 缓存纳入提交）。
2. 将 `stardew-play` / `factorio-play` / `rimworld-play` 重复的 MCP HTTP/stdio 客户端收敛到 `game-core`；把高频硬编码的 `C:\Users\PC` 路径逐步改为 `userData` / `PATH` / 环境变量读取。
