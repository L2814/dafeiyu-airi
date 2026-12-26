<div align="center">
  <img src="./docs/assets/avatar.png" width="148" alt="大肥鱼小姐" />
  <h1>大肥鱼小姐 · DaFeiYu AIRI</h1>
  <p>基于 <a href="https://github.com/moeru-ai/airi">moeru-ai/airi</a> 深度定制的本地桌面与 QQ 原生多模态虚拟伴侣</p>
  <p>
    <a href="https://l2814.github.io/dafeiyu-airi/"><strong>🌐 访问介绍网页 (GitHub Pages)</strong></a>
    ·
    <a href="./config.example.json">⚙️ 脱敏配置模板</a>
  </p>
</div>

---

## 核心特性

- **💬 QQ 原生多模态群友大脑**（`apps/companion/src/main/qq/`）
  - 三轨制：快判要不要接话 → 按人设卡起草 → 自检去客服腔；
  - 支持引用溯源、防插嘴取消、多图识图哈希缓存、`gxh.vip.qq.com` 等受控媒体白名单与自然轮换表情包。
- **🫧 Live2D 与桌面「屏幕即窗户」空间桥接**（`apps/headless-server/src/milltina-bridge.mjs`、`packages/stage-ui-live2d/`）
  - 支持摄像头实时视线追踪与动作回执协议（`/intent`、`/speech`），群聊事件严格隔离敏感字段。
- **🎙️ 免提连续语音通话 & 嘴型同步**（`apps/stage-tamagotchi/src/renderer/components/opencode/useContinuousVoiceCall.ts`、`apps/companion/src/renderer/src/lib/voice.ts`）
  - VAD 语音检测与打断（Barge-in）、麦克风/扬声器自由选择，真实 TTS 包络按 `speechId + seq` 同步至嘴型。
- **🧠 本地长期记忆与持久化向量检索**（`apps/headless-server/src/memory-store.mjs`、`desktop-history.mjs`、`desktop-history-embedding.py`）
  - 分会话 `mtime+size` 缓存索引 + ONNX `--serve` 持久化 worker，支持撤销标记与会话级隐私隔离。
- **🎮 游戏 Agent 沙盒**（`apps/stage-tamagotchi/resources/stardew-play/`）
  - 围绕「干净状态视图、算账、少堆噪音」打磨《星露谷物语》FSM 技能树、存档作用域、蓝图引擎与自动化工具链。
- **🧩 Agent Core 抽离与安全加固**（`apps/headless-server/src/agent-core/`、`apps/companion/src/main/qq/qq-a1-*.ts`）
  - 独立契约、策略、队列、任务持久化与审计模块；单写者 `/tasks` 接口独立随机令牌鉴权（`timingSafeEqual`）、回环 `Host/Origin` 校验、速率/体积/容量限制并关闭外部 `/step` 变更入口。
- **🔊 语音长文本朗读与表情库保护**（`apps/companion/src/main/qq/`）
  - 闲聊与整段吟诗/长文本朗读分流、单条无缝 PCM 拼接与进度账本（`unknown` 回执暂停核对不跳句）、引用靶向校验、表情库保护池/自动池隔离与原子写入。
- **🎨 「清透海蓝」UI 覆盖层与稳定性收口**（`tools/ui-overlays/`）
  - `UI-UX-01` 直播间状态胶囊、只读状态面板、受控 TTS 语音条与消息快捷操作；
  - `UI-UX-02 / 03` 对「设置 / 百宝箱 / 工作舱 / 游戏库 / VRC素材库」做排版修复、去重折叠与运行时稳定性加固（竞态取消、音频引用清理、`textContent` 防 XSS、零自触发 Observer）。

## 最新版本：`v2026.12.26`

- 合入 `phase-f-r5` 最新 QQ / 语音 / A1 模块与 `agent-core`；
- 新增 `tools/ui-overlays/ui-ux-01.js`、`ui-ux-02.js`（已通过 `UI-UX-03` P0 稳定性与安全审查）；
- 继续严格剔除商业 Live2D Cubism SDK Core、密钥、Token、私有记忆/表情与群聊数据。

## 隐私与开源边界

- 本仓库为 **脱敏代码快照**，发布前已全量扫描并剔除：
  - 所有真实 API Key、OneBot Token、`.env` 文件；
  - 私人 QQ 聊天记录、记忆文件、向量库、日志与 QA 快照；
  - 所有付费 VRChat / BOOTH 3D 模型资产、贴图及预制体。
- 文中及测试里的 QQ 号、群号已统一替换为占位符（`100000001` / `200000001` 等），可参照 [`config.example.json`](./config.example.json) 配置本机运行环境。

## 致谢与协议

基于开源项目 [moeru-ai/airi](https://github.com/moeru-ai/airi) 构建与二次定制，保留原仓库开源协议（见 [`LICENSE`](./LICENSE)）。
