---
name: minecraft-quick-contract
game: minecraft
when: Playing Minecraft via Mineflayer MCP (port 18083)
tags: [minecraft, contract, bundled]
---
# 我的世界 Minecraft（:18083）速查

- 默认 MCP：`http://127.0.0.1:18083/mcp`。
- 开局先用 `game_bridge_tools(game="minecraft")` 检查当前在跑的版本实际暴露的工具列表，再按状态感知 → 采集原木/工作台/木镐 → 挖石升级石器 → 煤矿铁矿 → 庇护所与火把的顺序推进。
- 夜晚注意避敌与照明，下矿前备足火把、食物与方块垫脚；遇有效战术用 `game_skill_save(game="minecraft", ...)` 记录下来。
