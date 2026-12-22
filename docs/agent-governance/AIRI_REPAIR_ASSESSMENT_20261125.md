# AIRI 系统现状检查与修复加固评估报告

**评估时间**：2026-11-25 03:45 (+08:00)  
**评估对象**：`E:\airi`（现役主仓库）、`oc-brain`（`:18800`）、桌面伴侣（`apps/companion`，CDP `:9223`）及辅助/游戏子系统  
**评估结论**：**当前系统核心链路已恢复可用（评级：B+，可稳定陪伴对话与开玩，但仍带 31 个历史失文件占位桩与若干外围小毛病，需按 P0→P1→P2 渐进修补）**

---

## 一、实时运行态全面体检结果

| 子系统 / 端口 | 当前状态 | 实测证据与说明 |
| :--- | :---: | :--- |
| **桌面伴侣 Electron (`E:\airi\apps\companion`, CDP `:9223`)** | ✅ **在线可用** | 加载 `E:/airi/apps/stage-tamagotchi/out/bundle/renderer/index.html#/opencode`；Live2D Canvas (`1720x1472`) 正常绘制，5 视图按钮全齐；仅存在 1 条非阻塞 IPC 告警（`No deferred found for call 29`）。 |
| **`oc-brain` 核心大脑 (`:18800`)** | ✅ **在线正常** | HTTP 200（`o2a/hy4-flash-free` ↔ `deepseek/hy4flash-free` 双链热备），`/games/milestones`、`/fleet/status`、`/qq/sessions` 均正常返回；哨兵已不再离线刷屏。 |
| **依赖环境 (`E:\airi\node_modules\.pnpm`)** | ✅ **已稳固** | `.pnpm` 下 **523 / 523** 包目录全部非空（`pnpm_empty=0`），`electron-vite build` 可正常编译产出。 |
| **MCP 总线 (`:18795`) & SAPI TTS (`:8931`)** | ✅ **在线正常** | HTTP 200，消息收发与本地语音合成就绪。 |
| **语音识别 STT (`:8932`)** | ⚠️ **懒加载待激活** | `/health` 返回 `200 {"ok": false}`（因 `STT_PRELOAD=0`，收到首条音频请求时才加载 Faster-Whisper；实际进程 `PID 188944` 存活）。 |
| **三大游戏栈（`:18080` / `:18087` / `:18084`）** | ⏸️ **休眠待命** | 三款游戏本体当前均关闭。其中 `aicoop_mcp.py (PID 113804)` 正在随 DSH 子进程驻留，HTTP 桥 `:18087` 与 `:18084` 随开随用。 |

---

## 二、遗留源码损伤精确盘点（11-24 Temp 清扫后的剩余 31 个占位桩）

经逐一核对磁盘当前文件字节数与源码占位标记（`LooksStub=True`），在 DSH 已成功抢救恢复 4 个 `.vue` 组件（`assistant-item.vue` 9.1KB、`notice-item.vue` 1.7KB、`voice-input-button.vue` 21.6KB、`Stage.vue` 29.8KB）和 `speech-habits.ts`（4.1KB）之后，**目前仍存留 31 个占位桩/空壳文件**，按真实影响分为三类：

### 1. 🔴 P0 核心可达占位桩（5 个，已被打包进主入口或设置页，优先修复）
1. **`packages/stage-ui/src/stores/modules/pet-chatter.ts`（570 B 占位）**
   - **影响**：桌宠闲置自言自语气泡、碎片念叨逻辑退化为空实现；被 `PetPrototype.vue` 与 `use-pet-mirror.ts` 引用。
   - **修复方案（高可行性）**：冷备构建包 `C:\tmp\airi-out-backup-2320\bundle\renderer\assets\pet-chatter-DI5UY9yy.js`（3,076 B）完整保留了编译后源码！可直接据此 1:1 还原 TypeScript 实现。
2. **`packages/stage-ui/src/stores/modules/surface-opening-voice.ts`（421 B 占位）**
   - **影响**：开机/切屏主动开场语音触发器失效；被 `use-dsh-watch.ts`、`use-surface-opening.ts` 引用。
   - **修复方案**：从 `backup-2320` 相关 chunk 或重实现开场问候防抖状态机恢复。
3. **`packages/stage-ui/src/types/memory.ts`（399 B 占位）**
   - **影响**：长期记忆界面类型定义精简为最小兼容，缺少检索权重与过期字段；被 `memory-long-term-memories.vue` 等 3 处引用。
   - **修复方案**：对照 `E:\airi\apps\stage-tamagotchi\resources\airi-memory\airi-memory.mjs` 数据结构与 `backup-2320\...\memory-long-term-memories-*.js` 补全字段。
4. **`packages/core-agent/src/index.ts`（4.5 KB stub 导出层）**
   - **影响**：虽然主对话已走 OpenCode B 方案（`oc-brain.mjs`），但 `packages/agents` 仍从这里导入 `streamFrom`、`VoiceController`、`judgeDecision` 等符号；若使用旧聊天/音频链可能触发运行时降级。
   - **修复方案**：保持现有导出兼容不报错，逐个将真正用到的 `VoiceController` / `Categorize` 实装回填。
5. **`packages/provider-inference/src/providers/index.ts`（379 B stub）**
   - **影响**：旧版内置 Provider 矩阵枚举（当前聊天走 `oc-brain` 的 `o2a` / `deepseek` 网关，因此不影响 `#/opencode` 主界面）。

### 2. 🟡 P1 功能性扩展占位桩（8 个，影响高级功能但不阻塞日常使用）
- **记忆与视觉拓展模块（4 个）**：`image-memory.ts`（看图记忆）、`memory-decay.ts`（记忆衰减）、`memory-recall-trace.ts`（回忆追踪）、`room-diary.ts`（小屋日记）——**好消息是这 4 个在 `C:\tmp\airi-out-backup-2320\bundle\renderer\assets\` 中均有完整编译后 `.js`（7KB~41KB）**，可按需逐步反推回写。
- **小屋 3D 房间脚手架（4 个）**：`apps/stage-tamagotchi/room/{app,avatar,environment,hotspots}.js`（在 `backup-2320\bundle\renderer\feiyu-room\` 存在完整源码/资产）。
- **IPC 控制台噪音（1 处）**：排查 `apps/companion/src/main/ipc.ts` 修复前端挂载时抛出的 `No deferred found for call 29`。

### 3. 🟢 P2 可暂缓或已退役占位桩（18 个，无需急修）
- `packages/core-agent/src/runtime/*` 下的 8 个旧运行时文件（`action-budget.ts`、`circuit-breaker.ts`、`tool-loop-limit.ts` 等）：B 方案已由 `@opencode/sdk` 与 `oc-brain.mjs` 全面接管推理与工具循环，这些旧 runtime 文件在 `#/opencode` 下不再被调用；
- `apps/stage-tamagotchi/electron-builder.config.ts`、`font-cjkfonts-allseto` 等包装文件（仅在打安装包或字体包时才需要）。

---

## 三、推荐分阶段修复路线图（按投入产出比排序）

| 阶段 | 修复任务 | 预计工作量 | 风险与前置守则 |
| :--- | :--- | :---: | :--- |
| **第一阶段（今日内可做 · 立竿见影）** | 1. 从 `C:\tmp\airi-out-backup-2320` 反推还原 **P0 3 个 `stage-ui` 模块**（`pet-chatter.ts`、`surface-opening-voice.ts`、`types/memory.ts`）；<br>2. 排查并消除 `apps/companion` 启动时的 `No deferred found for call 29` IPC 报错；<br>3. 给 `supervise-airi.mjs` 的 `stt-server.py` 设置 `STT_PRELOAD=1`（或明确懒加载状态文案），避免监控误报 `ok: false`。 | ~1~2 小时 | 全程不运行 `pnpm install`；改完跑 `NODE_OPTIONS='--import tsx' node node_modules\electron-vite\bin\electron-vite.js build` 验绿。 |
| **第二阶段（本周稳固）** | 1. 从 `backup-2320\...\assets\{image-memory,memory-extraction,memory-long-term-*}.js` 恢复看图记忆与长期记忆完整前端体验；<br>2. 回迁 `backup-2320\...\feiyu-room\` 资源至 `apps/stage-tamagotchi/room/`；<br>3. 若要真正锁死依赖，挑网络稳定时段**先全盘备份 `E:\airi\node_modules` 再补齐 `packages/stage-ui/package.json` 版本号**，不冒险直接重装。 | 半天 | 修改前在 MCP 总线向 `lead` 发锁定通告，完成后更新 `CHANGELOG.md`。 |
| **第三阶段（长期工程化）** | 1. 在 `E:\airi` 配置每日定时本地轻备份（仅备份 `src/` 与 `resources/` 到 `E:\airi-src-backups\`，绕开 `node_modules` 体积）；<br>2. 开启 **《环世界》/《异星工厂》/《星露谷》实机 15 分钟无人值守通关测试**，验收 `game-core v2.0` 的 6 阶段里程碑推进与双脑破局效果。 | 持续运行 | 由 AIRI 调度与游戏执行器自动沉淀经验至 `C:\tmp\game-skills\`。 |
