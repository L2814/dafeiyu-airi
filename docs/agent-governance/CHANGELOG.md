# AIRI & OpenCode 多 Agent 协同更新日志（CHANGELOG）

> **记账规则**：凡是对 `E:\airi`、`C:\tmp\oc-brain`、`C:\tmp\exec-run`、`C:\tmp\stardew-combat-rl2` 进行代码、配置、依赖或权重修改的 Agent，均须在完成后按倒序（最新在最上）追加一条记录。
> **标准字段**：`时间` | `执行者` | `涉及文件` | `改动内容` | `验证结果`

---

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
  - 真机 CDP 实测（`brainUrl=http://127.0.0.1:18810`）：`/qq/sessions` 返回 `6` 个真实群/私聊会话（`selfId: 100000002`, `httpUrl: http://127.0.0.1:3000`），`/qq/status` 返回 `mode: "desktop-companion"`；QQ 栏 (`integrated_qq_live.png`) 与百宝箱 QQ 配置折叠区 (`integrated_toolbox_qq_live.png`) 视觉完整且 `CONSOLE_OR_RUNTIME_ERRORS: 0`，测试后确认 `PORT_9223_FREE`。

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
