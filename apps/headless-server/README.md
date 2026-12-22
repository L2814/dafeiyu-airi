# `@proj-airi/headless-server` — AIRI 无头一体化智能体底座

将裁剪整合后的 **OpenCode Core 适配层（带跨平台 `pty-fallback.cjs` 降级）** + **内置纯 JS Tool-Calling 兜底内核** + **记忆 / 日程 / QQ OneBot / DSH 多 Agent 总线 MCP** + **Web UI 与可自举 Live2D Core 运行时目录** 收束进单一纯 Node 进程，可无缝跑在：

1. **NAS Docker (`amd64` / `arm64`，可直接从干净 GitHub 源码多阶段构建 `@proj-airi/stage-web` 并默认剥离专有 Live2D Core)**：
   ```sh
   cd apps/headless-server
   cp .env.example .env
   docker compose up -d --build
   ```
   *(若仅需最轻 ~120MB 纯 JS 内核版，在 build arg 中设 `INSTALL_OPENCODE_SDK=0` 即可)*
2. **Android 手机 Linux / Termux / 树莓派等小主机**：
   ```sh
   pkg install nodejs   # Android Termux 仅需 Node >= 22，无需编译 node-pty
   ./scripts/termux-start.sh
   ```
3. **Windows 伴侣远程回连模式**：在浏览器或 Electron `companion` 设置模型/大脑地址指向 NAS `http://<NAS-IP>:18800`，桌面端通过 `/api/nodes/register` 把本地 Unity/游戏工具注册成远程 MCP 工具。

## GitHub 开源仓库剔除 Live2D Core 后的对话装回方式

本服务优先从持久化可写目录 `<AIRI_DATA_DIR>/runtime-assets/live2d-core/live2dcubismcore.min.js` 响应 `/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js`。
当源码仓库未内置专有 Live2D 二进制时，只需在聊天里告诉 AIRI：
> “请帮我下载并安装 Live2D Cubism Core 到运行时目录。”

AIRI 会自动触发内置 MCP 工具 `airi_install_live2d_core`，从官方源拉取 ZIP、纯 JS 解压并校验 SHA-256 写入数据卷，页面无需重启即可通过 `window.__airiReloadLive2DCore()` 热加载生效。
