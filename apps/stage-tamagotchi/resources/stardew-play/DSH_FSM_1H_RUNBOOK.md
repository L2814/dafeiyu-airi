# Stardew Valley「纯状态机调度 + SASH 记忆」1小时 DSH 子窗口实测方案 & 回滚手册

> 适用对象：交给 DSH 在子窗口中直接拉起 `stardew-play` 进行 **60 分钟实机对照实验**，检验将模型从「95+ 底层动作/坐标微操者」降维成「12 台闭环状态机（Micro-FSM）的战略调度员（Dispatcher）」后的实际游戏表现与智商/规划/稳定性变化。

---

## 一、备份与一键回滚（安全兜底，绝对不丢原版）

修改前已完整备份原始脚本，随时可秒级切回：

1. **原始全量备份文件**：
   - `E:\airi\apps\stage-tamagotchi\resources\stardew-play\stardew-play.mjs.bak-pre-fsm-20261203`（`128,278 bytes`，含 SASH++ 锯齿记忆，未启用 FSM 改造）
2. **方式 A：环境变量秒切回旧模式（免覆盖代码，最适合 AB 对比）**：
   ```powershell
   $env:STARDEW_FSM_MODE = '0'
   ```
   设为 `0` 时，`stardew-play.mjs` 完全走回原 `CORE_TOOLS + COMPOSITE_TOOLS + 全部旧提示块`；不设或设为 `1` 时默认走 **FSM Dispatcher 模式**。
3. **方式 B：文件级硬回滚（100% 还原修改前字节）**：
   ```powershell
   Copy-Item 'E:\airi\apps\stage-tamagotchi\resources\stardew-play\stardew-play.mjs.bak-pre-fsm-20261203' 'E:\airi\apps\stage-tamagotchi\resources\stardew-play\stardew-play.mjs' -Force
   ```

---

## 二、本次架构改造要点（供 DSH 快速理解测什么）

| 维度 | 旧版 (`STARDEW_FSM_MODE=0`) | 新版 FSM Dispatcher (`STARDEW_FSM_MODE=1`, 默认) |
|---|---|---|
| 模型职责 | 既规划又拼坐标/开箱/判时间/发底层点击 | **纯 N 选 1 调度员**：只看规划+实时预检台，选 1 台 `fsm_*` 传高层参数 |
| 暴露工具 | ~95 个游戏工具 + 3 个组合宏 | **12 台闭环状态机 (`fsm_*`)** + 16 个只读/紧急弹窗工具 + `report_to_engineer` |
| 状态机模块 | 无统一 precheck/postcheck | [fsm-skills.mjs](file:///E:/airi/apps/stage-tamagotchi/resources/stardew-play/fsm-skills.mjs) 严格执行 `precheck → execute → postcheck` |
| 失败拦截 | 走到铁匠铺/木匠铺才报错再循环翻箱 | **先代码级 Precheck**：时间不对/少锭/缺钱/包满直接阻断并返回精确缺口 + `nextSuggestedFsm` |
| 记忆管理 | SASH++ 上层 Episode + 下层 Lower Sash | 每完成 1 台闭环 FSM 自动推进 Upper Sash 会议纪要并清空下层繁琐细节 |

### 12 台闭环状态机清单

1. `fsm_morning_chores`：清包→回农场→收获→晴天浇水→照料动物（自动识别缺挤奶桶/缺干草）
2. `fsm_ship_and_tidy`：出货变现+清钓鱼垃圾→存箱留必备物（箱满且木头≥50自动做宝箱放置）
3. `fsm_farm_plot`：支持 `master_clear` / `build_plot` / `pave_path` / `plant_only` / `craft_scarecrow`，强制带前后 `get_farm_layout` LIVE 验收 diff
4. `fsm_sprinkler_upgrade`：网格体检 (`plan_sprinkler_grid`)→可选回收旧款→校验/取锭合成→铺优质/铱洒水器
5. `fsm_smelt_and_machines`：`cycle` / `smelt` / `rearrange` / `tappers`，炼锭前先预检 5矿+1煤并自动从箱取出
6. `fsm_upgrade_tool`：预检铁匠铺时间(9-16)+武器/工具当前档位+5锭(自动先从箱取)+金币，缺任何一项绝不空跑
7. `fsm_mine_expedition`：自动腾出≥8空位+强检武器与镐子+按目标矿产选电梯层(铁40/煤45/金80)+梯故障回退
8. `fsm_shop_and_build`：严格预检商店营业/公休时间、包内材料、金币后再出门采购或雇 Robin 建房
9. `fsm_forage_and_cc`：野外拾荒 + 收集包捐赠 + 博物馆捐赠 + 铁匠砸晶球
10. `fsm_fishing`：预检鱼竿/体力/空位→文字地图水边寻路连钓→自动清包出货
11. `fsm_social_and_festival`：节日参加 + 送礼防当日重复（每日每人1次校验）
12. `fsm_end_day_sleep`：防白天提前睡觉→夜晚/低体力时出货存箱结算就寝

---

## 三、DSH 1 小时子窗口实测执行步骤

### 前置确认
1. 确认星露谷 SMAPI + BlindWhaleFarmer MCP 服务已就绪（默认 `http://127.0.0.1:18080/mcp`）。
2. 如为孤立对比实验，建议先**备份/记录实验开始前状态**：
   - 清空或归档旧遥测文件，确保统计干净（1 小时窗口只算本次数据）：
     ```powershell
     $dir = 'C:\tmp\stardew-board'
     New-Item -ItemType Directory -Force $dir | Out-Null
     @('fsm-trace.jsonl','plan-ledger.jsonl','sash-memory.json') | ForEach-Object {
       $p = Join-Path $dir $_
       if (Test-Path $p) { Move-Item $p "$p.bak-$(Get-Date -Format 'HHmmss')" -Force }
     }
     if (Test-Path 'C:\tmp\stardew-mistakes\mistakes.jsonl') {
       Move-Item 'C:\tmp\stardew-mistakes\mistakes.jsonl' "C:\tmp\stardew-mistakes\mistakes.jsonl.bak-$(Get-Date -Format 'HHmmss')" -Force
     }
     ```
3. 在 DSH 子窗口启动（确保运行在 `STARDEW_PLAY_MAX_MINUTES=60`，`STARDEW_FSM_MODE=1` 默认即开启）：
   - 设置环境：
     ```powershell
     $env:STARDEW_FSM_MODE = '1'
     $env:STARDEW_PLAY_MAX_MINUTES = '60'
     $env:STARDEW_PLAY_MAX_TURNS = '180'
     ```
   - 通过 MCP 调用 `stardew-play` 的 `health` 检查返回里确认为 `"fsmMode": true`，然后调用 `play` 开跑，记录开始时的游戏内日期/金币/体力/农田布局。

---

## 四、1 小时后客观验收清单 & 统计脚本

跑满 **60 分钟**（或调用 `stop` 结束）后，在 PowerShell 跑下方汇总命令，直接把输出贴回给主机评估：

```powershell
& 'C:\Program Files\nodejs\node.exe' -e '
const fs = require("fs");
const tracePath = "C:/tmp/stardew-board/fsm-trace.jsonl";
const rows = fs.existsSync(tracePath)
  ? fs.readFileSync(tracePath, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
  : [];
const byStatus = {};
const byFsm = {};
for (const r of rows) {
  byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const k = `${r.fsm}:${r.status}`;
  byFsm[k] = (byFsm[k] || 0) + 1;
}
const mistakes = fs.existsSync("C:/tmp/stardew-mistakes/mistakes.jsonl")
  ? fs.readFileSync("C:/tmp/stardew-mistakes/mistakes.jsonl", "utf8").trim().split(/\r?\n/).filter(Boolean).length
  : 0;
const sash = fs.existsSync("C:/tmp/stardew-board/sash-memory.json")
  ? JSON.parse(fs.readFileSync("C:/tmp/stardew-board/sash-memory.json", "utf8"))
  : null;
console.log(JSON.stringify({
  totalFsmCalls: rows.length,
  byStatus,
  byFsm,
  mistakesLines: mistakes,
  sashEpisodes: sash?.episodes?.length ?? 0,
  sashPitfalls: sash?.failures?.length ?? 0,
  lastDay: rows[rows.length - 1]?.day ?? null,
}, null, 2));
'
```

### 判定「变聪明还是变蠢」的核心对比指标

1. **有效闭环率 (`DONE / totalFsmCalls`)**：目标 **>= 65%**，`BLOCKED` 占比应明显低于 **15%**。
2. **Precheck 挡掉废动作的能力 (`PRECHECK_FAIL` 后的下一跳)**：检查 `fsm-trace.jsonl` 里是否不再出现「连续 4 轮撞同一个关闭的铁匠铺/空背包建房/包满强行下矿」——正常表现应为收到一次 `PRECHECK_FAIL`（如 `NO_INGOTS`）后，下一跳立刻切到 `nextSuggestedFsm`（如 `fsm_smelt_and_machines` / `fsm_mine_expedition`）。
3. **1 小时内游戏进度**：
   - 度过了多少游戏日（每日是否完成清地/铺路/网格洒水器/下矿/收集包至少 1 项核心建设，而非每天早起浇水钓鱼睡觉空转）；
   - 农田手浇格数是否下降、机器是否不再被堵死、金币/收集包/工具等级是否有真实推进；
   - `status` 返回的 `usage.prompt_tokens` 与总出错条数 (`mistakes.jsonl`) 是否显著低于旧版。

---

## 五、Day Director 模式（P1-P3 新架构）启动与三模式对照

新增代码驱动调度模式 **`STARDEW_DIRECTOR_MODE=1`**（默认 `0`，保留完整三档切换）：

| 模式 | 环境变量 | 执行方式 |
|---|---|---|
| 旧版 Legacy | `STARDEW_FSM_MODE=0` | ~95 底层工具 + 旧提示块 |
| FSM 调度员 | 默认（`STARDEW_FSM_MODE=1`） | 12 台闭环状态机 + LoopBreaker + flash 选工具 |
| **Day Director** | `STARDEW_DIRECTOR_MODE=1` | 代码打分/HTN 链/跨天卡住账本 + LoopBreaker；每日 1 次枚举规划 + 仅平手时裁决 |

启动 Day Director 实测：
```powershell
$env:STARDEW_DIRECTOR_MODE = '1'
$env:STARDEW_PLAY_MAX_MINUTES = '60'
```
`health` 返回 `"directorMode": true` 即生效；回滚只需清除或设为 `'0'`。

每日战报落在 `C:\tmp\stardew-board\day-report.jsonl`。跑完一轮后可运行离线教练（仅调 `director-policy.json` 权重并自带回放校验与自动回滚）：
```powershell
& 'C:\Program Files\nodejs\node.exe' 'E:\airi\apps\stage-tamagotchi\resources\stardew-play\offline-coach.mjs' --dry-run
```

---

## 六、如果发现某台状态机边界不合预期，最常见的微调点

- 如果出现某些中文物品名在 `item_index` 中解析不到：检查 [fsm-skills.mjs](file:///E:/airi/apps/stage-tamagotchi/resources/stardew-play/fsm-skills.mjs) 的 `parseItemIndexCounts` 并补充匹配正则是秒级改动。
- 如果模型在某件事上死脑筋反复挑 `PRECHECK_FAIL` 且不听 `nextSuggestedFsm`：可立刻切 `STARDEW_FSM_MODE=0` 回旧版，同时把那段 `fsm-trace.jsonl` 发回来微调 `evaluateFsmCandidates` 权重或该状态机提示语即可。
