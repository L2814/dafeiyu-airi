---
name: factorio-quick-contract
game: factorio
when: Playing Factorio 2.1 via HTTP MCP bridge (port 18084)
tags: [factorio, contract, bundled]
---
# 异星工厂 Factorio 2.1（:18084）速查

- 默认 MCP：`http://127.0.0.1:18084/mcp`（如未启动可调用 `game_up(game="factorio")`）。
- 禁止调用旧版废弃名（`get_state` / `mine_nearest` / `craft_item` / `insert_into_entity` / `take_from_entity`）。
- 真实基础工具：`status`、`scan_area`、`walk_to`、`mine`、`craft_items`（参数 `recipe`）、`place_entity`（参数 `item`，不是 `name`）、`insert_items`（`items:{...}`）、`extract_items`、`run_plan`、`inspect_entity`。
- 高层宏：`fac_build_burner_loop_macro`、`fac_build_smelting_column_macro`、`fac_connect_belt_line_macro`、`fac_milestone_advise`。
- 有本地 `factorio:*` 详细攻略时，用 `game_skill_search(game="factorio")` 读取完整比率与 6 阶段 DAG。
