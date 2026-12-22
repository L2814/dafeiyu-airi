---
name: common-playstyle
game: common
when: Starting any game session or getting stuck in repetitive queries
tags: [contract, playstyle, agent-loop]
---
# AIRI 游戏通用执行契约

## 核心工作流
1. 开局前先用 `game_pack_catalog` 确认哪些游戏桥在线（`stardew:18080` / `factorio:18084` / `rimworld:18087` / `minecraft:18083`）；如果离线且需要启动，走 `game_status` / `game_up`。
2. 动手前先用 `game_skill_search` + `game_skill_read` 按需加载该游戏的 `00-tool-contract` 与对应专题攻略，再用 `game_milestone_status` 看当前通关阶段，不要盲猜废弃工具名。
3. 通过 `game_bridge_tools(game)` 获取当前游戏真实暴露的 MCP 工具与参数签名，再用 `game_bridge_call(game, tool, arguments)` 操作。

## 反空转铁律
- 禁止连续两轮以上只做只读查询（状态/背包/列表/任务板）：查清现状后必须立刻执行一个真正改变世界的高层动作。
- 优先使用高层宏工具，少拆成零散微操。
- 同一动作失败 1 次后应换策略或查附近环境/缺料，不要原地死循环重试。
- 每次踩坑验证出新规律时，用 `game_skill_save` 沉淀成简短经验，方便下次直接复用。
