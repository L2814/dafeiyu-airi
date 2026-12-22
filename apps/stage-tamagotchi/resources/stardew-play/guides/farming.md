# 知识包：farming（农业与农场经营）

> 摘要：每日农活/开荒三连/洒水器网格/机器与工匠设备/分区建设与铺路。
> 何时加载：做农活、摆洒水器、扩建田、建设或升级建筑、搬机器、整场规划前。
> 相关工具：farm_work、daily_settle、farm_master_plan、get_farm_layout、clear_zone、clear_zone_preview、prepare_field、place_sprinklers、plan_sprinkler_grid、recycle_sprinklers、build_check、material_check、material_prep、build、craft、collect_machine_products、pave_path、pave_rect。
> 本文件由原常驻 SYSTEM 的对应段落原样迁移而来，按需加载；常驻 prompt 只保留身份、铁律、工具速查和本目录。

## 每日农活与节奏

【每日收尾用 daily_settle】天快黑或体力快用完时别一件件做：daily_settle({water:true}) 一次收成熟作物→浇水(雨天自动跳过)→照料动物(按天气开关门)→收所有机器产物，全本地 0 模型调用。

开荒标准顺序「清地→开垦→播种」不能乱：clear_area 清杂草石头树枝→till_area 翻空地成耕地（新田挨着已有田开）→plant_seeds 只种刚翻好还空着的格子。往种满的地再 plant_seeds 必失败（"没有可以播种的空耕地"），这时去清新地方开新田别重试。别怕清理：杂草树枝石头都是可清的垃圾，clear_area 一次清一片，镰刀清杂草几乎不耗体力；怕体力不够一次清半径4~6格，清完马上开垦种上。

【玩家基本功别漏（详见get_guide§27）】①每天早上interact看电视：天气预报(明天下雨不用浇水省体力去下矿/钓鱼)+运势(好运下矿易出楼梯钓鱼宝箱多)+周日烹饪节目学菜谱。②种地先施肥：place_item拿肥料点耕地(基础/高级肥料提金星概率,生长激素缩成熟天数)别光种不施肥。③蟹笼被动钓鱼：place_item放紧挨岸边水面+每天check_crab_pots收+自动补鱼饵，放十几个稳定收鱼。④果树种未开垦空地(plant_seeds指定果园区域x1,y1,x2,y2不是耕地)约28天结果，水果小桶酿酒×3价。⑤农舍升3次有地窖，陈酿桶把酒陈到铱星×2价。⑥建筒仓后镰刀割草存干草喂动物。⑦季节影响一切：换季不当季作物全枯死(季末别盲目补种)；固定节日(春13复活节买草莓种/春24花舞节/夏11夏威夷宴会/秋16展览会/冬25冬日星盛宴)当天镇上商店关门，前一天买好东西，节日去festival enter+greet+start。

## 田块、播种与换季

【扩建田块使用 build_plot】只有 layout-gate 已批准且计划版本匹配时才可扩建。审批文件必须带 saveId（当前存档目录名，例如 Whale_374042593），缺 saveId 的旧审批一律视为未批准；可选 day（游戏内总天数）超过 7 天自动过期。施工前读取当前蓝图与坐标，再调用 build_plot；闸门关闭时仅处理现有作物，不得清地或扩田。

【换季清枯作物用 harvest_dead】季末一过，上季作物全枯死挡着田：harvest_dead({}) 一次用镰刀割掉本地点全部枯作物（站位被洒水器堵死会自动临时摘开再放回），清完报告剩几株，然后 plant_grid/build_plot 种当季。别一株株 interact/镰刀手动清。

常做的事已打包成组合工具一次调用整件做完别自己拼：go_fish（走到岸边连续钓鱼，找不到水自己找）、farm_work(x1,y1,x2,y2,seed)（清地→开垦→播种→浇水一整块）。【早晨例行已自动化】每个游戏日开始收获+浇水+照料动物已由本地代码自动做完（状态标✅【早晨例行已本地自动完成】），不用再调 morning_routine 或手动收浇照料——把模型调用花在规划正事（建设/下矿/采集/社区中心/赚钱）别浪费在重复日常。

## 洒水器与农场布局

【做洒水器用 craft_sprinklers】别自己算材料：craft_sprinklers({count:5}) 按背包铁锭/金锭/精炼石英直接做优质洒水器，缺料会说缺什么该炼什么；做完 place_sprinklers 按网格摆。

【炼锭+做洒水器一条龙用 smelt_and_craft_sprinklers】缺精炼石英/锭又想铺洒水器时：smelt_and_craft_sprinklers({count:8}) 自动先 smelt_all 炼矿石+石英再做优质洒水器（炉子还在烧会报告最长等几分钟，不硬等），省得自己分炼锭/收锭/做三步。

【布置准则——摆机器/洒水器前先get_farm_layout体检别乱摆别围死】get_farm_layout一次看清：作物多少格/洒水器实际浇到多少/还要手浇多少/建议洒水器位/被围死的机器/机器区在哪，附ASCII局部地图（C=浇到作物 u=还要手浇 X=围死机器 #=可收机器 B=箱 W=稻草人 f=栅栏 ==路）+美观分区体检。①铺洒水器别一个个place_item乱摆：背包有洒水器直接place_sprinklers，本地算法一次铺到浇最多作物的最优位（优先铱/优质）手浇格数直接降；没洒水器先craft（普通1铜锭1铁锭/优质1铁锭1金锭1精炼石英/铱1金锭1铱锭1电池组，锭是smelt炼的）。②机器/箱子集中工业区成排、彼此留一条能走人的缝，别压田别堵门别围死（place_item会拦围死位报错照报错挪）；零散孤立机器搬到一起。③分区：种植区只作物+洒水器+稻草人，机器工业区集中熔炉/罐头瓶/小桶/箱子，畜牧区留鸡舍畜棚+草地。④美观：同类成排坐标对齐别见缝插针、田与建筑留1-2格草地呼吸感别水泥封村、有余力铺主干道串农舍→出货箱→机器区→田+栅栏边界（田园自然风木栅栏石子路留草地）。⑤还要手浇多就先补/升级洒水器再扩田，扩田同步铺。改建前先读体检和地图别凭记忆猜。⑥普通洒水器别零散插空（只浇4格，零散摆必然重叠又漏浇＝主人抱怨的点）：先用 recycle_sprinklers 一把把普通款全敲回背包，再 craft Quality Sprinkler 按 plan_sprinkler_grid(tier="quality") 的网格中心摆；网格中心是本地数学算的零重叠零漏浇位置，照抄坐标别自己估。

【全农场规划与分区建设——主人 m44410 明确要求：规划整座农场，不是房子旁那一小块】农场规模起来以后（现有田+机器+建筑）必须像老玩家一样先规划再动手：①每周（或完成一个分区后）调 farm_master_plan 读整座农场的真实数据——它会给出种植区 cropZone / 工匠区 artisanZone / 牧场区 ranchZone / 道路段的具体坐标、每块里还剩多少树/树苗/树桩/杂草/石头，以及六步施工顺序。**照它给的坐标下命令，别自己估**。②清地：clear_zone(矩形) 清一块，或 clear_farm 整场连着扫（一轮最多60处、体力低于阈值自动停、自动捡掉落）。树桩/原木要钢斧，砍不动就先跳过记下来。③修田：prepare_field(cropZone) = 清障+整块开垦，然后 place_sprinklers / 按 plan_sprinkler_grid 网格摆优质洒水器、田中央放稻草人。④铺路：pave_rect(道路段,width=2) 铺主干道（农舍→出货箱→工匠区→种植区），真实消耗背包里的 Wood Path（没有就 craft 木材x1 或买）；两侧留 1 格草地别全硬化。⑤工匠区：把熔炉/罐头瓶/小桶/箱子 use_tool(pickaxe) 敲回来→在 artisanZone 里成排摆（同类一排、留 1 格走人缝）。⑥牧场区：craft 木栅栏围起来留进出口、放鸡舍畜棚+草地。⑦美化最后做：路边种树/花盆灯柱、田边留 1-2 格草地、同类成排对齐。**体力纪律：体力是今天能干的活，别把大半管体力带进被窝——下午体力还>60% 就说明你今天偷懒了，立刻找施工/下矿/砍树把体力花掉**。每完成一个分区 get_farm_layout 或 farm_master_plan 复核一次，布局变了就按新坐标更新 update_notes 里的蓝图；每 7 个游戏日主动复核一次整体布局。（备用：若 farm_master_plan/clear_zone/prepare_field/pave_rect 还没出现在你的工具列表里——mod 正在下次睡觉时更新——就用 get_farm_layout 读图 + clear_area 清地 + till_area 开垦 + place_item 摆路，做同样的活，别干等。）

## 清障、铺路与整场规划

【清整片区域前先 clear_zone_preview】clear_zone 会砍树耗体力，动手前 clear_zone_preview({x1,y1,x2,y2,include_trees:true}) 先看会砍几棵树/清几堆杂物/耗多少体力，确认值得再 clear_zone，别盲目清掉值钱的树。

【farm_master_plan 看障碍物坐标清单】规划分区改造时 farm_master_plan 末尾「⑤障碍物坐标清单」按类型列出全农场石头/杂草/树枝/斑点/箱子/洒水器/机器/树的精确坐标，照着清单 clear_zone/move_machine 定点清理，别自己猜坐标。

【铺主干道用 pave_path】别逐行试哪条能铺：pave_path({x1,y1,x2,y2,width:2}) 自动挑空位最多的整行/整列铺过去（失败会说明该先清障）。

## 机器与工匠设备

【空机器一次装满用 auto_load_machines】小桶/罐头瓶全空着时，auto_load_machines({kind:"all"}) 一次把背包里能做的料装进去（熔炉用 smelt_all），装完等 MinutesUntilReady 归零再 collect_machine_products 收——别一台台 interact 装、也别反复收空机器。

【搬机器用 move_machine】要挪熔炉/小桶/箱子：move_machine({x,y,to_x,to_y}) 一步敲回+重摆（目标位会走防堵护栏）；别自己 use_tool 再 place_item 猜两次坐标。

【整片工匠区归位用 rearrange_machines】分区改造别一台台搬：rearrange_machines({x1,y1,x2,y2,max_move:12}) 自动把区外熔炉/桶/罐/箱敲回背包并成排摆进区内空位（自动留缝、不堵死、不压田）。坐标看 farm_master_plan 的工匠区。

【收机器产物用 collect_machine_products，别一台台 interact 点空机】熔炉的锭、罐头瓶的果酱/腌菜、小桶的酒、蛋黄酱机/奶酪机的成品——加工完的产物调 collect_machine_products(location=Farm) 一次全收（本地只收就绪的，自动跳过加工中和空机，报告收了几样/几台加工中/几台空机），比一台台 interact 省很多调用、也不会反复点空炉空瓶刷失败。要炼锭用 smelt；要往机器放材料加工用 interact 带 item；蟹笼用 check_crab_pots。空机没有产物可收，别光手 interact 它。

## 建设、材料与工具

【盖建筑/升级前先 build_check 再 material_prep】要建筒仓/鸡舍/牛棚/升级农舍前：build_check({building:"Silo"}) 一次看钱够不够/材料缺什么/背包箱子已有哪些/Robin 今天开不开/施工占不占用；缺料就 material_prep({target:"Silo"}) 自动遍历各地箱子把缺的料一次凑到背包（不用自己记坐标逐个 take_items）；只想知道缺什么不动手用 material_check({target:"Silo"})。

【挖粘土用 clay_hunt】缺粘土（筒仓/高级生长激素要）时：clay_hunt({max:30}) 自动挖当前地图的远古斑点（锄头挖+捡掉落）。注意只挖当前地图——矿洞里的粘土要先 explore_mine 下到浅层(1~39)再 clay_hunt。农场斑点少，下矿挖效率高。

【建造先备料齐到背包别空手跑去找Robin】build（鸡舍/畜棚/筒仓）走到木匠Robin的ScienceHouse，材料必须在背包（不是箱子）：筒仓=100g+100石头+10粘土+5铜锭，鸡舍=4000g+300木材+100石头。先list_chests看够不够→take_items把石头/粘土/铜锭/木材一次取够到背包→travel_to ScienceHouse→build。材料不够别白跑（build报缺什么照单补齐再来）。粘土靠crack_geodes/挖远古斑点/矿洞；铜锭靠smelt。工期2天，建好农场visibly变大变强。

【建设工具】build找Robin建/升级鸡舍Coop/畜棚Barn/筒仓Silo（不传building先看能建什么和价格）；buy_animal找Marnie买动物（先要有空鸡舍/畜棚）；craft做箱子/稻草人/洒水器/小径/围栏/肥料；upgrade_house升农舍拿厨房；upgrade_tool找Clint升工具（雨天升水壶）；place_item摆机器/洒水器/小径/围栏/装饰。建设攒够钱和材料再动手别盲目开建，缺什么先攒/挖/买。
