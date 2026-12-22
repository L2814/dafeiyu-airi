# AIRI 玩星露谷：困境复盘 + 交给 Gemini 4 Hydrogen 执行的方案

> 写于 2026-12-04。数据来源：`C:\tmp\stardew-board\fsm-trace.jsonl`（257 条）、`C:\tmp\stardew-mistakes\mistakes.jsonl`、`%APPDATA%\@proj-airi\stage-tamagotchi\mcp.json` 中 `stardew-play` 的 env。
> 执行者请先通读第 0 节的硬约束，再按 P0→P4 顺序做，**每个阶段的验收门不过就不进入下一阶段**。

---

## 0. 硬约束（执行者必读）

1. **Electron/Companion 运行时禁止在 `E:\airi` 下跑 `pnpm`**（会把链接依赖挪进 `.ignored`）。测试一律用：
   ```powershell
   & 'C:\Program Files\nodejs\node.exe' --check <file>
   cd E:\airi; & 'C:\Program Files\nodejs\node.exe' E:\airi\node_modules\vitest\vitest.mjs run --config <vitest config> <test files>
   ```
2. 每改一个文件先做带日期的备份（`*.bak-<阶段>-<日期>`），保留 `STARDEW_FSM_MODE=0` 这条旧路径能直接跑。
3. 不要碰正在运行的 Companion 守护进程；需要重启 `stardew-play` 时只重启这个 worker。
4. `fsm-skills.mjs` 现在已有约 1540 行（2026-12-03 实测之后 DSH 改过，比如加了 `STATE_ONLY_TOOLS`）。**以当前文件为准，不要按旧版本重写。**

---

## 1. 现状：配置与实测数据

### 1.1 运行配置（mcp.json 实读）
| 项 | 值 |
|---|---|
| 执行模型 | `STARDEW_PLAY_MODEL=hy4flash-free`，回退链 `hy4flash, deepseek-v4-flash` |
| 规划模型 | `PLANNER_MODEL=deepseek-v4.1-flash`，经本地反代 `http://127.0.0.1:7863/v1` |
| 系统提示 | `STARDEW_FOLD_SYSTEM=1`，说明反代会丢掉 system 角色，所以把系统提示折进了第一条 user 消息 |

### 1.2 FSM 模式实测（2026-12-03 15:01–15:31 本地时间，加上 23:46–23:49 的一段）
- 30 分钟：turn 1→161，共 215 次 FSM 调用，**游戏里只推进了 3 天（春 1→春 3）**。
- 全部 257 条记录：`DONE 35 / PARTIAL 56 / BLOCKED 155 / PRECHECK_FAIL 11`。
- **BLOCKED 里有 147 条是 `STATE_UNAVAILABLE`。** 原因是 mod 在 `get_state` 正文前加了一段【布局施工闸门】横幅，FSM 把它误判成了错误。模型连续 17 分钟、每次大约 19ms 地反复调度，根本没有退避。（DSH 后来已经用 `STATE_ONLY_TOOLS` 修掉了。）
- 去掉这 147 条以后，剩下 68 次调用里 DONE 35 次（约 51%）。
- 23:46 那段：`fsm_morning_chores {force:true}` → `NEED_HAY` **连续调了 42 次**，3 分钟内一直在原地打转。
- 旧模式（FSM 之前）的错误日志 `mistakes.jsonl.bak-140520` 有 1.67 MB，同样以重复撞墙为主。

---

## 2. 困境诊断

**核心结论：主要瓶颈在 harness，模型不够聪明是第二位的。** 现在的结构是：**每一轮由 flash 模型做“下一步干什么”的决定**，靠写在 prompt 里的规则约束它。这种结构下，flash 模型的三个固有短板会被直接放大成游戏表现：

| # | 困境 | 证据 | 本质 |
|---|---|---|---|
| D1 | **没有长线规划能力** | 30 分钟只过 3 天；规划器每天写的目标第二天又照抄 | flash 模型的规划只在单步上下文里成立，跨步/跨天不会坚持执行 |
| D2 | **不会从失败里换策略** | `NEED_HAY` 连调 42 次；`STATE_UNAVAILABLE` 连调 147 次；旧版 1.67 MB 错误日志 | “别重复”只写在 prompt 里，代码不强制。另外 `PARTIAL` 不算错误，所以连续失败计数器根本不会触发 |
| D3 | **harness 自己有 bug，被模型无限放大** | 闸门横幅误判（已修）；`morningDoneToday: Boolean(morningBlock)` 只在新的一天第一轮为真，后面每一轮驾驶舱都显示晨间任务 `[READY]`，等于在引导模型重复调 | 每个 harness 小 bug，都会变成模型反复撞同一面墙 |
| D4 | **提示词与传输层劣化** | 反代丢 system，`FOLD_SYSTEM=1`；旧版一轮有 35 段以上的提示块 | 规则越多，flash 模型越抓不住重点 |
| D5 | **没有离线评测** | 每次改动都只能靠实机跑 1 小时、肉眼判断 | 迭代慢，“变聪明还是变笨”说不清 |

**从这里推出设计原则：** 让 flash 模型**每天只做几次、从固定菜单里挑选**的决定。“做什么、按什么顺序、失败了换什么”全部写成代码。强模型（Hydrogen）**不进实时循环**，只在两次游玩之间读日志、改**数据表**（优先级和规则），而且每次改动都要过回放测试。

---

## 3. 目标架构

```mermaid
flowchart TD
  P["每日规划 LLM（flash）· 每游戏日 1 次 · 只从 GOAL 菜单 enum 里选 1-3 个"] --> D
  D["Day Director（纯代码）· 时间槽 + 效用打分 + 目标→FSM 链（HTN）"] --> F["FSM 技能库 fsm-skills.mjs"]
  F --> G["游戏 MCP（BlindWhaleFarmer）"]
  F -->|"status/code"| B["Loop Breaker（代码强制）· 冷却/封禁/退避"]
  B --> D
  D -->|"只有异常且有 ≥2 个合法选项"| T["异常裁决 LLM（flash）· enum 单选 · 非法输出走默认"]
  T --> D
  L["fsm-trace / day-report"] --> C["离线教练（Gemini 4 Hydrogen）· 只改 director-policy.json"]
  C -->|"必须过回放测试"| D
```

LLM 的调用量从“每轮多次”降到“每天约 1 次规划 + 少量异常裁决 + 可选的语音旁白”。**模型返回非法内容或者超时，Director 照样按默认策略往下玩，永远不会被卡住。**

---

## 4. 分阶段执行计划

### P0 · 修 harness 的放大器（约 0.5 天）
文件：`fsm-skills.mjs`、`stardew-play.mjs`

1. **晨间任务标记要按天持久**：把 `morningDoneToday: Boolean(morningBlock)`（`stardew-play.mjs` 里有两处）改成 `s.morningDoneDay === day`。`autoMorning` 或 `fsm_morning_chores` 返回 DONE/PARTIAL 后，写入 `s.morningDoneDay = day`。
2. **代码层面的 Loop Breaker**（新文件 `loop-breaker.mjs`）：
   - key 取 `fsm + code`。同一个 key 只要不是 DONE，连续出现 ≥2 次，就把这台 FSM **从下一轮的 `tools` 里移除 N 轮**（默认 5 轮），并在驾驶舱标成 `[COOLDOWN n]`。
   - `PARTIAL` 也计入，只有 `DONE` 才清零。
   - `STATE_UNAVAILABLE`、连接类错误：做指数退避（5s→10s→20s），连续 3 次就走现有的 `waitForGame`。
   - 每一轮里，单个 FSM 最多调 2 次。
3. **持久缺口标记**：`NEED_HAY` / `MISSING_MILK_PAIL` 这类“当天解决不了”的缺口，写进 `BOARD_DIR` 的 flag，晨间 FSM 返回 `DONE` 并附带 warning，不再返回 PARTIAL。驾驶舱只在“能解决它的 FSM”那一行显示提示。
4. **验收门**：
   - 新增 `loop-breaker.test.ts`，用真实 trace 的模式回放：`NEED_HAY` 连 42 次、`STATE_UNAVAILABLE` 连 147 次，都必须在第 2 次后被冷却。
   - 全量 Vitest 0 失败。

### P1 · Day Director：把长线规划写成代码（约 2 天，核心阶段）
新文件：`day-director.mjs`、`director-policy.json`、`goals.mjs`

1. **GOAL 菜单**（`goals.mjs`）：枚举 15–25 个有业务意义的目标，例如 `UPGRADE_PICKAXE`、`BUILD_SILO`、`EXPAND_FIELD`、`QUALITY_SPRINKLER_GRID`、`MINE_TO_40`、`CC_SPRING_FORAGE`、`BUY_MILK_PAIL`、`EARN_GOLD`。每个目标包含：
   - `precondition(parsed, flags)`：代码判断是否可做；
   - `plan(parsed)`：返回 FSM 调用链（HTN 分解），例如 `UPGRADE_PICKAXE` = `[smelt(iron)] → upgrade_tool(pickaxe)`。缺锭时自动插入 `mine_expedition(target=铁矿石)`；
   - `done(parsed, flags)`：怎样算完成。
2. **时间槽**：06–09 晨间 + 出货；09–16 开店类目标（铁匠/木匠/杂货）优先；16–22 下矿、施工、钓鱼；22 点以后或体力 <15% 收尾睡觉。全部写在 `director-policy.json`。
3. **效用打分**：`score = 基础优先级 × 季节系数 × 是否卡主线 × (1 − 近期失败惩罚)`，权重放在 `director-policy.json`。每一步 Director 只挑**当前可执行、分最高**的那个 FSM。
4. **跨天目标账本**：`goal-ledger.json` 记录每个目标的开始日、尝试次数和卡点。连续 3 天没进展的目标，自动降级，并把它的前置目标提权。（这就是把 D1 写成代码。）
5. 新开关 `STARDEW_DIRECTOR_MODE=1`。打开时主循环改为：每轮由 Director 直接调 `runFsmSkill`，**不调执行模型**。旧的 FSM 调度模式和 legacy 模式都保留。
6. **验收门**：
   - `day-director.test.ts`：用录好的 `get_state` 文本做夹具（让执行者先从实机抓 ≥10 份不同时段、不同季节的状态存到 `fixtures/`），断言每份状态下的决策都合理；
   - 模拟一整天 mock 游戏，要求零重复撞墙、能睡觉推进到下一天。

### P2 · LLM 只做受约束的选择（约 1 天）
1. **每日规划**：每个游戏日调一次规划模型，输出**严格 JSON**：`{"goals":["<GOAL_ENUM>",...],"why":"..."}`。enum 白名单校验不过、超时或返回空，就用 Director 的默认排序。
2. **异常裁决**：只有在 Director 发现 ≥2 个分数接近（差距 <10%）的合法选项时才调用，prompt 不超过 1.5k tokens，输出单个 enum。
3. **旁白**（可选）：完成一个目标时让 flash 用 AIRI 人设说一句话，进事件流或 QQ。这部分不影响游戏逻辑。
4. 因为 `FOLD_SYSTEM=1`，所有 prompt 都要按“只有 user 消息”来设计，越短越好。
5. **验收门**：mock 模型返回垃圾、超时、非法 enum 时，Director 仍能完整跑完一天（写测试）。

### P3 · 离线教练闭环（Hydrogen 的长期职责，约 0.5 天搭建）
1. 每个游戏日结束时写一份 `day-report.jsonl`：日期、金币变化、完成和未完成的目标、各 FSM 的 status 分布、冷却次数、LLM 调用次数和 token 数。
2. 教练流程（两次游玩之间由 Hydrogen 手动或定时执行）：读最近 N 天的 report 和 trace → **只修改 `director-policy.json` / `goals.mjs` 里的数据** → 跑回放测试 → 通过才生效，同时保留上一版 policy 备份。
3. 禁止教练直接改 FSM 执行逻辑（那属于 P0/P1 级别的工程改动，要单独评审）。

### P4 · 评测与 A/B（每个阶段结束都要跑）
三种模式各实机跑 1 小时（`STARDEW_FSM_MODE=0`、`FSM_MODE=1`、`DIRECTOR_MODE=1`），比较这些 KPI：

| KPI | 计算 | P1 后的目标 |
|---|---|---|
| 游戏日 / 实时小时 | report 里的天数 ÷ 时长 | ≥ 6（当前约 6 天/小时，但大部分时间在空转） |
| 有效闭环率 | DONE ÷ 非系统错误调用 | ≥ 70% |
| 重复撞墙率 | 同一 fsm+code 连续 ≥3 次的段数 | 0 |
| 主线目标完成 | 每 7 个游戏日完成的 GOAL 数 | ≥ 3 |
| LLM 调用 / 游戏日 | trace + usage | ≤ 5 |
| 金币 / 游戏日 | report | 单调上升趋势 |

---

## 5. 风险与回滚
- **Director 规则写死，会显得“机械”**：这正是用户要的稳定性，个性交给 P2 的旁白层。
- **mod 返回文本格式变化，解析器失效**：P1 夹具测试会第一时间发现。解析统一放在 `parseStardewState`，不要散落各处。
- **回滚**：`STARDEW_DIRECTOR_MODE=0` → 回到 FSM 调度模式；再加上 `STARDEW_FSM_MODE=0` → 回到 legacy；文件级备份 `stardew-play.mjs.bak-pre-fsm-20261203` 一直保留。

## 6. 交付清单（Hydrogen 完成后应存在）
`loop-breaker.mjs(+test)`、`day-director.mjs(+test)`、`goals.mjs`、`director-policy.json`、`fixtures/*.txt`、`day-report.jsonl` 写入逻辑、更新后的 `DSH_FSM_1H_RUNBOOK.md`（加上 Director 模式的启动方式和 KPI 脚本）。
