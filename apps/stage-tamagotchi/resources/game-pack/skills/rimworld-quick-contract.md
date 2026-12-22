---
name: rimworld-quick-contract
game: rimworld
when: Playing RimWorld via AICoop v9 HTTP bridge (port 18087)
tags: [rimworld, contract, bundled]
---
# 环世界 RimWorld（AICoop :18087）速查

- 默认 MCP：`http://127.0.0.1:18087/mcp`。
- 禁止调用旧版 UI 点击工具（`select_pawn` / `open_panel` / `click_button` / `map_drag` / `build_blueprint` 等已移除）。
- 首选状态：`rw_read_colony_digest`；执行 CLI v9 指令：`cli_execute`；查单指令：`cli_catalog({tool_name})`；读攻略：`reference_read` 或 `game_skill_search(game="rimworld")`。
- 常用宏：`rw_assign_work_auto`、`rw_build_room_macro`（勿覆盖已有墙/房）、`rw_secure_food_chain`。
- 禁止改动玩家控制小人的装备与优先级（仅调度 AI 殖民者）。
