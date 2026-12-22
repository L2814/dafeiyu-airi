# 多 Agent 防干扰协同守则（Multi-Agent Governance Charter）

> **适用对象**：Antigravity、DSH（`lead` / `engineer` / `resident-1` / `resident-2`）、OpenCode / AIRI 本体（`oc-brain`）以及所有后续接入本工作区的 AI Agent 与脚本。
> **生效日期**：2026-11-25
> **配套文档**：
> - 跨 Agent 变更台账：[CHANGELOG.md](./CHANGELOG.md)
> - 事故复盘与经验教训：[LESSONS_LEARNED.md](./LESSONS_LEARNED.md)
> - 系统修复评估报告：[AIRI_REPAIR_ASSESSMENT_20261125.md](./AIRI_REPAIR_ASSESSMENT_20261125.md)

---

## 一、唯一工作区与绝对禁止路径红线

1. **唯一现役主仓库：`E:\airi`**
   - 一切 AIRI 前端、桌面端（`apps/companion` / `apps/stage-tamagotchi`）、`packages/*`、`oc-brain` 与游戏执行器开发、构建和运行 **一律在 `E:\airi` 进行**。
   - **禁止使用 `%TEMP%` 存放工程或跑日常修改**：`C:\Users\PC\AppData\Local\Temp\ref\airi` 仅作为历史依赖冷备（Cold Backup），**只读禁止写入**。任何 Agent 不得再引导脚本或启动项回指该 `%TEMP%` 路径。
2. **外部运行目录固定清单（严禁私自迁移或删除）**：
   - `C:\tmp\oc-brain\ws\`：`oc-brain` 工作区与 `opencode.json`
   - `C:\tmp\engineer-comm\`：MCP 多 Agent 通信总线（`bus.jsonl`、`agent-comm-server.mjs`）
   - `C:\tmp\exec-run\`：游戏桥（`aicoop-http.mjs`、`factorio-mcp-http.mjs`）、`airi-mine-tick.mjs`、`stardew-guard.mjs`、`unfreeze.mjs`
   - `C:\tmp\airi-tools\`：自动生成工具总目录（289 个工具）
   - `C:\tmp\airi-game-plans\`：三游戏 6 阶段里程碑状态机持久化目录
   - `C:\tmp\stardew-combat-rl2\`：星露谷矿井战斗 RL 训练与评测目录

---

## 二、包管理与构建防破坏铁律（最重要）

1. **严禁对 `E:\airi` 运行 `pnpm install`、`pnpm install --force` 或 `pnpm up`！**
   - **原因**：`E:\airi\packages\stage-ui\package.json` 等文件经事故恢复后存在与 `pnpm-lock.yaml` 的 specifier 差异；`pnpm install --force` 会**先清空 `node_modules`**，一旦遇到锁文件校验失败或网络 `UND_ERR_DESTROYED`，会直接把已经能运行的 `.pnpm`（523/523）与 `apps\companion\node_modules\electron` 清空导致白屏宕机。
2. **「缺什么补什么」最小依赖修复法**：
   - 若遇到个别依赖报 `ERR_MODULE_NOT_FOUND`，只能在 `C:\tmp\<staging>` 用 `npm install --no-save <pkg>` 安装到临时目录，再通过 `robocopy /E` 补入对应 `node_modules` 子目录，**绝不删任何已有目录**。
3. **标准构建与启动方式**：
   - 构建 `stage-tamagotchi` 必须携带 `NODE_OPTIONS='--import tsx'`：
     ```powershell
     cd E:\airi\apps\stage-tamagotchi
     $env:NODE_OPTIONS='--import tsx'
     cmd /c "node ..\..\node_modules\electron-vite\bin\electron-vite.js build"
     ```
     （或使用 DSH 验证过的 `node node_modules\electron-vite\bin\electron-vite.js build`）。不带 `--import tsx` 会因 Node 24 拒绝解析 `node_modules/@proj-airi/*` 里的 `.ts` 源码而失败。
   - **严禁直接手改 `out/bundle/renderer/index.html`**：`electron-vite build` 会覆盖整个 `out/bundle/` 目录。一切 UI 修改必须在 `src/` 完成并走标准构建产物上线。

---

## 三、Agent 领地划分与防互相覆盖协议

| 领域 | 主责方 (Owner) | 协作者 (Collaborator) | 协同规则 |
| :--- | :--- | :--- | :--- |
| **`E:\airi\apps\companion` & `packages/*` 底层恢复** | DSH (`lead`) | Antigravity（架构评审/定点补丁） | 改 `packages/stage-ui` 或 `core-agent` 前，必须在总线声明拟修改文件列表，避免双方同时反推或重写同一占位桩。 |
| **`apps/stage-tamagotchi/src/renderer/components/opencode/*` UI 界面** | Antigravity | DSH (`lead`) | 修改后必须执行一次构建验证，并在 `CHANGELOG.md` 写明改动的 `.vue` 与验证截图/DOM。 |
| **`resources/oc-brain/`、`game-core/`、`rimworld-play/`、`factorio-play/`** | 共管核心（Antigravity + DSH） | AIRI（`oc-brain`） | 任何人重启 `oc-brain`（`:18800`）前必须通知总线，并在修改后跑通 `/health`、`/games/milestones`、`/fleet/status`。 |
| **`C:\tmp\exec-run\aicoop-http.mjs` & `factorio-mcp-http.mjs` & `game-skills\`** | Antigravity + `resident-1/2` | DSH (`engineer`) | 新增高层宏工具后必须重跑 `gen-tool-catalog.mjs` 更新 `C:\tmp\airi-tools\`。 |
| **`C:\tmp\stardew-combat-rl2\`** | AIRI + `lead` | Antigravity（护盾与模型导出） | 禁止直接删除或覆盖 `models\policy_cycle.pt`、`policy_desert_pre_v11.pt`。 |

### 并行修改防碰撞 4 步流程（改前必做）：
1. **查**：开工前先读 [CHANGELOG.md](./CHANGELOG.md) 最近 5 条记录与总线上近 20 条消息，确认没有其他 Agent 正在修改同一文件或处于恢复锁定期。
2. **告**：对共享文件（`oc-brain.mjs`、`game-core.mjs`、`opencode.vue`、`package.json`）动工前，调用 MCP 总线 `comm_send` 发送 `category="status"` 预告影响文件路径。
3. **做**：**严禁无差别杀进程**（如 `Stop-Process -Name node` 或 `python`），重启某个进程前必须先用 `Get-CimInstance Win32_Process` 按 `CommandLine` 精确锁定目标 PID。
4. **记**：改完后 **必须** 在 [CHANGELOG.md](./CHANGELOG.md) 追加一条「谁（Agent 身份 + 本机时间）+ 动了哪些文件 + 改了什么 + 实测命令与结果」，若有踩坑则同步写入 [LESSONS_LEARNED.md](./LESSONS_LEARNED.md)。

---

## 四、MCP 总线身份规范

- 所有 Agent 在调 `comm_send` 时，**`from` 字段必须填写自己真实的身份标识**（`antigravity` / `lead` / `engineer` / `airi` / `resident-1` / `resident-2`），禁止复用硬编码默认发件人名导致身份混淆（发现脚本硬编码应立即修复或显式覆写）。
- 哨兵与定时巡检脚本不得在目标服务正常休眠时向总线发送周期性告警刷屏，所有周期脚本必须先做**本地端口/队列短路预检**。
