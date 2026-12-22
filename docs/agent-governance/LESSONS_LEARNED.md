# AIRI & OpenCode 多 Agent 经验教训档案（LESSONS_LEARNED）

> 记录每一次系统事故、踩坑根因与经过实测验证的免疫机制，防止任何 Agent 重蹈覆辙。

---

## 教训 1：绝不能把核心代码仓库放在 Windows `%TEMP%` 目录下
- **事件**：2026-11-21 凌晨 `@opencode/*@2.3.0` 与 `reka-ui` 出现 0 字节损坏/缺失；2026-11-24 凌晨 01:20 之后 `C:\Users\PC\AppData\Local\Temp\ref\airi` 的 444 个 `.pnpm` 包与 207 个未提交源码再次被大规模清空。
- **根因**：Windows 注册表 `StorageSense\Parameters\StoragePolicy`（`01=1, 04=1`）默认定期清扫 `%LOCALAPPDATA%\Temp` 内久未访问的链接与文件。即使没有人为删除，系统后台计划任务也会把 `%TEMP%` 下的工程当临时垃圾清理掉。
- **永久对策**：
  1. 现役仓库已迁至 **`E:\airi`** 并纳入 Git 提交管理；
  2. 注册表已关闭 StorageSense 临时文件清理；
  3. 严禁任何 Agent 在 `C:\Users\*\AppData\Local\Temp` 下存放长期工程或修改代码。

## 教训 2：在非洁净 Lockfile 环境下严禁运行 `pnpm install --force`
- **事件**：2026-11-25 凌晨恢复依赖树时，运行 `pnpm install --force` 先删除重建 `E:\airi\node_modules`，随即因 `packages/stage-ui/package.json` 的 172 处 `catalog:` specifier 不匹配以及 npm 网络 `UND_ERR_DESTROYED` 中断退出，反而把原本能启动的 `apps/companion/node_modules/electron` 删没了。
- **永久对策**：
  - `.pnpm` 完整（523/523）时**禁止重跑全量 `pnpm install`**；
  - 单包缺失时使用「`C:\tmp` 独立 npm staging 安装 + `robocopy /E` 增量补齐」，零删除风险；
  - 构建统一加 `NODE_OPTIONS='--import tsx'` 以绕过 Node 24 对 `node_modules/@proj-airi/*` 中 TS 源码的类型剥离报错。

## 教训 3：严禁直接手改构建产物（`out/bundle`）充当热补丁，必须走源码构建
- **事件**：一方直接修补 `out/bundle/renderer/index.html` 的外挂脚本，另一方重跑 `electron-vite build` 时会瞬间抹掉手改内容；且此前 `apps/companion` 曾误读冷备路径的旧构建，出现“源码改了界面却不变”的幽灵现象。
- **永久对策**：
  - 统一通过 `COMPANION_RENDERER_ROOT=E:\airi\apps\stage-tamagotchi\out\bundle\renderer` 锁定加载路径；
  - 所有 UI 与资源改动一律落到 `src/` 并经标准构建命令编译验收。

## 教训 4：后台巡检与哨兵脚本必须内置「状态前提门控」，严禁无条件唤醒 LLM 或刷屏总线
- **事件**：
  - `airi-mine-tick.mjs` 在矿井实验队列连续 40 轮为空（`pending: []`）的情况下，依然每 40 分钟唤醒一次 `oc-brain` 大模型跑完整工具链；
  - `oc-brain.mjs` 哨兵与 `stardew-guard` 在主人没开游戏时，每 6 分钟/90 秒向总线与日志狂刷 `离线` 告警（超过数百条垃圾记录）。
- **永久对策**：
  - 周期脚本先在本地（Node/Python/TCP 450ms 探测）核查 `pending > 0` 或游戏 `desiredGamesUp === true`，条件不满足直接静默 `exit(0)`，绝不浪费 Token 或污染总线。

## 教训 5：纯 RL 奖励塑形与小模型单步微操都有明确天花板，必须用「确定性宏 + 安全护盾 + 里程碑 DAG」破局
- **事件**：
  - 星露谷矿井 RL 跑了 25 组纯粹调参奖励塑形实验，始终被锁死在 `dmg` 与 `mined` 的跷跷板里（改挖掘奖就多挨打，改减伤奖就消极避战）；
  - 环世界 `AICoopCompanion` 仅暴露 7 个工具与 126 条裸 CLI，`hy4-flash-free` 在增量状态丢游标后连续几十轮死循环；异星工厂让小模型手算传送带方向必然接反。
- **永久对策**：
  - **星露谷**：`v11_slow` 策略 + 推理期 4 条确定性安全护盾/梯子门控，一举将 `dmg` 从 `127.73` 压到 `106.25`、`mined` 拉到 `2.04` 过线晋升；
  - **环世界 / 异星工厂**：将坐标计算、闭合建房、自动铺带拐点转向、工作优先级配平封装进 MCP 确定性宏，LLM 只做战略选择并受 6 阶段里程碑 DAG 约束，连续受阻 2 轮自动升舱至战略大脑。

## 教训 6：多 Agent 共用总线必须严守真实身份与改前通告
- **事件**：`send-to.mjs` 硬编码 `from: 'engineer'` 曾导致 `lead` 与 `engineer` 身份混淆；双端同时对 `airi` 排障若无共享变更记录，极易互相误判“是不是对方删了文件”。
- **永久对策**：建立本治理目录（`AGENT_PROTOCOL.md` + `CHANGELOG.md` + `LESSONS_LEARNED.md`），每次改动必留痕、身份不混用、改共管核心前先通告。

## 教训 7：Vite 构建优先解析 `node_modules\<pkg>` 根提升副本而非 `.pnpm` 补丁目录
- **事件**：`E:\airi\patches\tab-election@4.6.2.patch` 已应用在 `.pnpm\tab-election@4.6.2_patch_ha_...\node_modules\tab-election`，但根目录 `E:\airi\node_modules\tab-election` 保留着未打补丁的副本，导致重构建后的 `main-*.js` 依然持续抛出 `No deferred found for call 29`。
- **永久对策**：在禁止 `pnpm install` 的环境里，核查依赖补丁是否生效必须检查**打包产物或根提升副本**，同步 `.pnpm` 补丁文件至 `E:\airi\node_modules\<pkg>` 后再清 `.vite` 缓存重建。

## 教训 8：Bing 无 JS/RSS 接口存在中文相关性漂移与反爬假页，联网检索必须实测真实中文查询
- **事件**：仅看 HTTP 200 时，`cn.bing.com` 与无地域校准的 `www.bing.com/search?format=rss` 对「星露谷物语 1.6 攻略」返回了日语恒星科普或风马牛不相及的广告/假页（如 `DeepSeek`、`ELISA试剂盒`）。
- **永久对策**：QQ `webSearchTool` 主路由必须优先使用经实测在中文查询下高相关的 `https://html.duckduckgo.com/html/` 与 `https://www.so.com/s`（360 搜索），Bing RSS 仅作最后兜底；任何联网工具修改必须拿至少 2 条真实中文测试词校验标题与摘要相关性。

## 教训 9：Electron 43 主进程中访问公网 HTTPS 必须走 `electron.net.fetch`，不能直接依赖 `globalThis.fetch`
- **事件**：在外部独立 Node.js 脚本测试 `web_search` 正常，但一旦跑在开启系统代理（`HTTP_PROXY=http://127.0.0.1:7890`）的 `E:\airi\apps\companion` Electron 43.8.4（Node 24.22.1）主进程里，`globalThis.fetch`（undici）与 `node:https` 对 `html.duckduckgo.com`、`so.com` 及 QQ 图片/表情包 CDN 全数报错 `TypeError: fetch failed` 或超时，导致联网检索 15 次全败、群图/表情无法下载、且 3 轮工具耗尽后静默无回复。
- **永久对策**：
  1. 公网 HTTP(S) 请求（搜索、抓取、图片/表情 CDN、外部视觉/绘图接口）统一通过 `electron.net.fetch`（已封装为 `externalFetch()`），本地回环服务（SnowLuma / `oc-brain` / `oc2api` / STT / TTS）继续直连 `127.0.0.1`；
  2. 联网与构建后验证不能只靠纯 Node 脚本，必须启动真实无头 `electron.exe` 验证 `net.fetch` 及主进程完整干跑链路。

## 教训 10：混合推理执行模型必须无条件显式关闭思考链，且执行器必须对齐父进程 env 与工具白名单
- **事件**：星露谷执行器（`stardew-play.mjs`）开局收获动物后背包满（`0` 空位），随即连续 20+ 轮出现 `modelCalls=1 actions=0`、`cumCompletion` 每轮精确增加 `1000`（`max_tokens`）、角色彻底原地卡死；同时哨兵因仅探测 `18080` 端口而误报 `✅ 巡检正常`。
- **根因叠加**：
  1. `oc-brain.mjs` 启动执行器时漏传 `mcp.json` 里的 `STARDEW_FOLD_SYSTEM=1`，而 `stardew-play.mjs` 把 `reasoning_effort: 'none'` 绑死在 `FOLD_SYSTEM` 上，导致 `hy4flash-free` 把全部 `1000` 输出预算烧在隐式 `thinking` 上（`finish_reason='length', toolCalls=[]`）；
  2. `CORE_TOOLS` 白名单漏掉了系统提示反复要求使用的 `ship_haul`、`mine_prep`、`auto_store`、`scavenge_map`，模型根本无法调用批量清包工具；
  3. `autoMorning()` 晨间收获+照料动物后未检查背包空位做自动 `ship_haul`/`auto_store`。
- **永久对策**：
  1. 执行环路默认无条件携带 `reasoning_effort: 'none'`，禁止将 `finish_reason='length'` 空消息写入历史，并在 `compactHistory()` 折叠早期状态全文；
  2. `oc-brain` 透传完整 `stardew-play.env` 且执行器自检兜底读取 `mcp.json`；看门狗检查近期日志是否连续 `actions=0`；
  3. 晨间例行前后对低空位（`<=2 / <=4`）先跑零 LLM 成本的 `ship_haul` / `auto_store` 清包保护。
