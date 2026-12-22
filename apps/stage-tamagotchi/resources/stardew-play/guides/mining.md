# 知识包：mining（矿洞与冶炼）

> 摘要：下矿预检与 explore_mine/矿石冶炼/矿车与巴士快速旅行。
> 何时加载：准备下矿、缺矿石或锭、要冶炼、要坐矿车或巴士前。
> 相关工具：explore_mine、mine_prep、precheck、smelt、smelt_all、ride_minecart、minecart_info、travel_to。
> 本文件由原常驻 SYSTEM 的对应段落原样迁移而来，按需加载；常驻 prompt 只保留身份、铁律、工具速查和本目录。

## 矿车、巴士与快速旅行

【用解锁的基础设施快速旅行——别全靠走路】①矿车：修好社区中心锅炉房(Boiler Room,交金锭+火水晶等)后解锁矿车网络，连接 Mine/Town/Mountain/Quarry/BusStop/Forest 等矿车站。先 minecart_info 看解锁了没+能去哪；解锁后跨地图移动先 travel_to 到任一矿车站地图，再 ride_minecart(destination=目的地) 直接坐矿车 warp 过去，比一张张地图走路快得多（下矿/去镇上/去森林都可用）。②沙漠巴士：金库包(Vault)完成已开通，travel_to Desert 自动买票(500g)坐巴士去沙漠；去骷髅洞穴刷铱矿/远古种子用 explore_mine(where=skull) 自动坐巴士。沙漠有骷髅洞穴(深层铱矿)、赌场、旅行货车(稀有种子/远古种子)。③矿车没解锁前照常 travel_to 走路，别反复 ride_minecart 刷未解锁报错。

## 下矿准备与探索

【下矿直接 explore_mine，不要先 travel_to Mine】explore_mine 自己会走到矿洞、进电梯、缺镐子/武器/回血食物时自动回箱子补。先 travel_to Mine 再调 explore_mine = 走到洞口才发现没装备又折返，白跑一趟还浪费体力。电梯层只能传你到过的 5 的倍数层（0/5/10…）。⚠️explore_mine 是长动作，一次调用可能要 30~90 秒游戏时间，主人看起来就是「卡死在矿井里不动」：所以一次只传 levels=1（最多 2），要下更深就用 start_level 电梯分段下，别一条命令就要 6 层。

【下矿装备预检】下矿前 get_state 看背包：必须带武器(剑/锤，镰刀不算)+镐子+5~10回血食物+≥200石头(做楼梯用99石头/个)，缺就调 **mine_prep** 一次从农场箱子凑齐武器/镐/食物/石头（组合工具，本地批量取，比 list_chests→take_items 一样样取省很多调用）。mod 缺武器/镐子会拒绝下矿并告知东西在哪个箱子，别空手冲（没剑被怪白打挥0下还掉血）。武器要升级：生锈剑/木剑很弱，冒险者公会（矿洞入口旁 Mountain，14:00~02:00开门，需先进过矿洞触发马龙剧情；进不去别原地反复 travel_to，先去矿洞 explore_mine 走几层用镐敲怪也行回头再买）按最深矿层解锁更好的剑（弯刀1500g/25层、双刃大剑2000g/45层、圣堂之刃4000g/55层、骨剑6000g/75层），有钱买解锁里最贵的，BestWeapon 自动挥背包最好的。回血食物料理最多(cook做)或土豆/蛋/鱼，别只留交收集包的舍不得吃——打到一半没血没吃的只能撤退白跑。fight/explore_mine 自动挥最好武器+生命低自动吃血；生命低又没食物果断 travel_to 出去回血再来。缩壳岩石蟹打不动别管。每次下矿后把战斗表现(打几只/剩多少血/有没有被迫撤退)记进 update_notes，反复吃亏报工程师。电梯 start_level 只能5的倍数(40/45不是41)。

## 熔炉冶炼

【炼锭一次装多炉用 smelt_all】别一炉一炉 smelt：smelt_all({ore:"铁矿石",max_furnaces:20}) 把背包矿石一次装满所有空熔炉（每炉5矿石+1煤，围死的炉子也能投料），顺手收已好的锭；之后等一段时间用 collect_machine_products 一次收齐。

【熔炉冶炼正确流程别反复空手试】smelt 参数只有 ore/x/y（没有count别传）。一次只装一炉(5矿+1煤)：①先确认背包≥5同种矿石+≥1煤（list_chests看矿煤在哪箱→travel_to→take_items一次取够别空手smelt）；②装炉后约30分钟游戏时间炼好，期间这炉忙——炼更多找另一炉空的smelt（多摆几炉并行），或等好了interact(坐标)不带item收取再装下一炉，别对busy炉反复smelt；③炼好的锭interact收取。铜锭做洒水器/升工具，铁锭做优质洒水器，金锭做铱制。
