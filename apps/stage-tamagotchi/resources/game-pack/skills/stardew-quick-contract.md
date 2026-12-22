---
name: stardew-quick-contract
game: stardew
when: Playing Stardew Valley via BlindWhaleFarmer MCP (port 18080)
tags: [stardew, contract, bundled]
---
# 星露谷物语（BlindWhaleFarmer :18080）速查

- 默认 MCP：`http://127.0.0.1:18080/mcp`（需要游戏运行 SMAPI 且加载 `BlindWhaleFarmer`）。
- 未进入存档时可调用 `get_state` 确认标题画面，再调用 `load_save` 载入存档。
- 先读共享看板与季节计划：用 `game_skill_read` 查看 `stardew-board` 与 `stardew-season-plan`，再结合 `stardew-guide:farming` / `mining` / `market` / `fishing` / `combat` / `quests`。

## 高频宏工具与铁律
- `get_state` / `get_farm_layout` / `farm_master_plan`：看现状与农田精确坐标，禁止靠记忆猜坐标。
- `clear_zone_preview` → `clear_zone` / `prepare_field` → `plant_seeds`：必须先清草石、再翻地、再种，且留意当季剩余天数。
- `craft_sprinklers` / `smelt_and_craft_sprinklers` / `plan_sprinkler_grid` / `place_sprinklers` / `recycle_sprinklers`：洒水器按网格铺设，避免手浇与重叠。
- `daily_settle({water:true})`：每日收尾一键收菜/浇水/照料动物/收机器。
- `explore_mine` / `ship_haul` / `build` / `donate_bundles`：按体力与社区中心缺口推进；06:00-20:00 体力充足时不许用 `sleep` 混过白天。
