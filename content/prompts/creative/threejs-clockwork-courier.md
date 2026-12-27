---
title: 发条邮差
tags: [Three.js]
description: 在 Clockwork Courier 里，帮 Pip 用一颗能源核心启动三道机关，点亮灯塔，为迷航的邮政飞艇引路。
lang: zh-CN
publishedAt: '2026-12-14'
sources:
  - label: Clockwork Courier · 中文提示词原稿
  - label: Clockwork Courier · 提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/b5557c626a69041a03815f135ba4dfd562af39d6/packages/experience-courier/docs/remaster-prompt.md
    revision: b5557c6
  - label: Clockwork Courier · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/b5557c626a69041a03815f135ba4dfd562af39d6/apps/portal/public/clockwork-courier.webp
    revision: b5557c6
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/b5557c626a69041a03815f135ba4dfd562af39d6/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/b5557c626a69041a03815f135ba4dfd562af39d6/apps/portal/public/clockwork-courier.webp" width="1280" height="960" decoding="async" referrerpolicy="no-referrer" alt="Clockwork Courier 浏览器截图，戴着红色邮差帽的发条机器人 Pip 站在邮局前的石板路上，身旁的能源核心在黄铜支架里发着金光。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/courier) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/b5557c626a69041a03815f135ba4dfd562af39d6/packages/experience-courier) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/b5557c626a69041a03815f135ba4dfd562af39d6/packages/experience-courier/README.md)

点「Begin Delivery」或按回车键出发。点石板路让 Pip 走到发光的核心旁，按 E 或点「Pick up the core」拾取。用它放下吊桥后，怎样才能把这颗核心也带到对岸？

## 原始提示词

```text
请对当前 threejs-x-space 工程中的第 05 个案例 Clockwork Courier（发条邮差）进行一次彻底的重制与艺术品质升级。

请使用 Three.js、React Three Fiber、Blender，以及支持 HDR 的全局光照（间接光、反弹光），通过完整代码在浏览器中实现一个拥有电影级微缩模型质感、精密机械结构、壮丽云海环境、丰富交互表现且可实时运行的 3D 解谜冒险游戏。

允许对现有角色模型、环境、建筑、机械机关、动画系统、材质、光照、天空、摄影机和 UI 进行大幅度重构。

请保留现有游戏经过验证的核心解谜机制，以最终视觉品质、游玩体验和艺术完整性为最高目标。

【一、世界观与核心艺术方向】

游戏发生在一个漂浮于无边云海之上的古老天空邮政群岛。

这个世界曾经拥有繁忙的空中运输网络。巨大的黄铜机械、古老的风车、架空缆索、木质吊桥、精密的升降装置和高耸的灯塔，维持着群岛之间的联系。

一场暴风雨刚刚过去，云层逐渐散开，夕阳重新照亮天空。负责引导航空邮船的灯塔已经熄灭，许多维持群岛运转的机械也陷入沉睡。

玩家将操控一台名为 Pip 的小型发条邮政机器人，携带唯一的一颗能源核心，穿越数座浮空岛屿，通过重新启动和锁定各种机械机关，最终将能源核心送入灯塔，使失去方向的邮政飞艇重新找到回家的路。

整体艺术方向融合：

- 高品质手工微缩模型（Miniature Diorama）
- 真实的定格动画电影布景与材质
- 复古机械工程与精密钟表结构
- 古老山地欧洲小镇的建筑氛围
- 轻度蒸汽朋克与架空航空工业设计
- 雨后黄金时刻的壮丽云海
- 温暖、宁静、略带孤独感的童话冒险

所有角色、建筑、机械和环境均采用原创设计。

希望最终游戏中的任意一个静止画面，都具有可以单独作为高品质游戏宣传海报的视觉完成度。

避免普通 Low Poly 模板感、简单几何体堆叠、过度扁平化的卡通材质、廉价的塑料玩具感和缺乏空间层次的纯色背景。

【二、浮空群岛与世界空间】

彻底重做当前规则方形平台式的浮岛。

请构建四座具有独立轮廓、不同地貌、建筑风格和视觉记忆点的浮空岛屿。

浮岛应当具有真实的三维体积和令人信服的结构。

岛屿顶部由草地、石板路、木质栈道、建筑地基、围墙和机械设施构成。岛屿边缘是不规则的断裂岩层、裸露的土壤、悬垂的树根、苔藓和藤蔓。

浮岛下方逐渐收缩为巨大的悬空岩体，并结合古老的机械支撑框架、黄铜齿轮、悬挂式配重、管道、缓慢旋转的机械环及隐藏在岩层中的能源装置。

部分小块浮石、机械残骸和植物可以悬浮在主岛附近，增强失重感与世界观。

请让各座浮岛之间具有明显的高度差、距离差和空间纵深，使玩家在穿过桥梁时能够感受到脚下翻涌的巨大云海。

同时保留现有游戏逻辑中的导航网格和可达性规则。

可以通过不规则地形、装饰性建筑、边缘扩展、自然铺路和材质变化隐藏规则网格，让玩家感觉自己正在探索一个真实的小型世界。

保证玩家看到的道路、平台、机关连接与实际可通行区域一致。

【三、四座岛屿的独立场景设计】

01 — The Sky Post Office / 天空邮局

这是玩家的出生点，也是整个游戏第一次向玩家展示世界观的地方。

请制作一个充满温度、具有生活气息的小型天空邮政站。

主要建筑是一座拥有橙红色瓦屋顶、奶油色砂浆墙面、深色木梁、铜制雨水管、圆形阁楼窗户和小钟楼的老邮局。

仔细打磨以下细节：

- 层层叠放、略有色差与风化的陶瓦
- 木质百叶窗、窗框和温暖的室内灯光
- 黄铜门把手、铰链、门铃和邮局标志
- 老式红色邮筒、邮袋、信封、木箱、包裹和麻绳
- 邮政分拣台、邮戳、邮票和纸质标签
- 门口的花盆、攀爬植物、杂草和野花
- 木质围栏、石板小径和雨后尚未干燥的路面
- 风向标、旗帜、老式街灯及小型机械时钟
- 一座延伸至云海边缘的飞艇停靠码头

能源核心放置在邮局附近一个经过精心设计的机械托架上，被玻璃罩和黄铜结构保护着。

画面中应当能够一眼发现 Pip、能源核心、第一座吊桥，以及远方等待点亮的灯塔。

02 — The Wind Garden / 风之花园

这是一座被植被覆盖、利用风力维持机械运转的花园岛屿。

岛上有一座具有真实机械传动结构的大型复古风车，木质叶片缓慢旋转，通过可见的齿轮、传动轴和皮带连接岛内机械。

请制作：

- 一座圆形石砌风车塔楼
- 略有破损和修补痕迹的帆布叶片
- 小型玻璃温室与金属窗框
- 成片随风摆动的青草和野花
- 薰衣草、雏菊、蕨类、灌木及形态各异的树木
- 木质长椅、洒水壶、花车和园艺工具
- 蓄水池、细小流水和从岛屿边缘落入云海的瀑布
- 由黄铜导轨、钢索和配重组成的机械升降机

该岛的视觉感受更加轻盈、柔和，与其他机械感较强的岛屿形成对比。

03 — The Clockwork Observatory / 发条天文台

这是一座位于更高海拔、拥有复杂机械装置和天文观测设施的岛屿。

主要建筑是一座具有氧化铜穹顶、可开启观测窗口、巨大望远镜和黄铜机械结构的复古天文台。

请重点展示精密机械工程的美感：

- 带有真实轮齿结构的大小齿轮组
- 能够正确啮合并以合理速比旋转的传动系统
- 铜制管道、法兰、铆钉、轴承、压力表和阀门
- 精密的机械钟盘、刻度、指针与星象仪
- 斑驳的铸铁框架、木质检修平台和金属楼梯
- 星图、图纸、工具箱和维修工作台
- 大型旋转桥梁使用的环形导轨、驱动齿轮和锁止装置

让这里具有真实的机械工坊气质。

每一个重要的机械部件都应该具有合理的结构用途，避免把齿轮随机贴在建筑表面作为装饰。

04 — The Lighthouse / 云海灯塔

这是整个冒险的最终目的地和最重要的远景地标。

请制作一座具有强烈轮廓辨识度、充满历史感的高大灯塔。

灯塔拥有风化的浅色石砌塔身、褪色的红色涂装、狭窄窗户、外部检修平台、螺旋楼梯、金属栏杆，以及顶部精密的玻璃灯室和铜制屋顶。

灯室内部制作具有真实层次的菲涅尔透镜、旋转底座、黄铜反射结构和能源传输装置。

灯塔未被点亮时略显安静、孤独，周围长满植物，只有少量维修照明。

当能源核心被成功送达后，整个灯塔应经历一次具有仪式感的机械启动过程。

从底部开始逐层恢复光亮，机械结构逐渐转动，透镜内部积聚明亮的金色光芒，最终一道巨大的灯塔光束缓缓扫过云海。

【四、角色 Pip 的 Blender 高品质重建】

当前机器已安装 Blender。

请充分利用 Blender CLI、Python 脚本及可用的 Blender MCP 工具，重新设计并制作具有角色魅力、机械结构可信度和近距离细节的小型邮政机器人。

现有项目中的 tools/build_courier.py 和 courier.glb 可以作为参考。

Pip 的整体设计方向是一台服役多年、被精心维修和保养的复古发条邮政机器人。

它应该具有温暖、可靠、略显笨拙而又十分认真的性格。

建议采用：

- 圆润但具有明确工业设计逻辑的奶油白搪瓷金属外壳
- 具有邮政识别特征的橙红色涂装
- 黄铜铆钉、螺丝、面板缝隙和可见的机械关节
- 深色弧形玻璃面罩和具有灵动表情的发光眼睛
- 头顶一根带弹性的短天线或小型旋转发条钥匙
- 结构清楚的肩关节、肘关节、手腕、机械手指和膝关节
- 具有橡胶鞋底和金属保护板的小型机械靴
- 真实皮革材质的邮差挎包、肩带、搭扣和缝线
- 背部固定能源核心的专用机械支架
- 微小的邮政编号、压印铭牌和维修标记

角色表面需要表现真实使用痕迹。

例如搪瓷边缘的轻微脱漆、露出的暗色金属、细小划痕、黄铜氧化、关节处的润滑油、皮革自然褶皱和鞋底沾染的泥土。

避免过度做旧，仍然要让 Pip 看起来受到珍惜，并具备令人喜爱的角色魅力。

请在 Blender 中完成高质量倒角、合理拓扑、独立材质分区、关节轴心、必要的骨骼绑定、UV 和纹理制作。

允许使用高模烘焙法线、AO、曲率和粗糙度贴图的方式，在保留视觉品质的同时降低实时渲染成本。

请从正面、侧面、背面和游戏实际摄影机角度检查模型。

特别注意角色在游戏默认镜头中的尺寸与辨识度。即使在手机屏幕上，玩家仍然应该能够看清 Pip 的眼睛、邮差包、动作和所携带的能源核心。

【五、角色动画与生命感】

彻底改善当前简单的位移插值和四肢摆动动画。

请为 Pip 制作细腻且具有机械重量感的动作系统。

至少包括：

- 自然的站立待机与视线变化
- 眨眼、歪头、观察周围环境
- 轻微的天线弹性与发条转动
- 起步、行走、转身、减速和停止
- 左右脚交替落地和重心转移
- 邮差包随步伐产生惯性摆动
- 俯身拾取能源核心
- 双手托起并将核心固定到背部
- 从背部取下核心并插入机械插槽
- 握住并拉动机械拉杆
- 乘坐升降机时保持平衡
- 在岛屿边缘向下观察云海
- 完成任务后的放松与喜悦动作

使用骨骼动画、程序化动画、IK、动作混合或其他合理技术。

注意脚部与地面的接触，避免明显滑步、漂浮和穿模。

携带能源核心后，应适当改变角色的重心、行走节奏和姿态。

能源核心需要真正进入角色的背部托架，并随身体同步运动，避免遮挡头部、眼睛或穿过角色身体。

拾取、插入、拔出和交付过程中，要有完整的物体接触和交接动画，避免能源核心直接在空间中瞬移或突然消失。

【六、能源核心与机械解谜系统】

能源核心是整个游戏最重要的道具，也是场景中最具有辨识度的视觉元素之一。

请重新设计为一颗装有微型太阳般发光物质的精密能源装置。

它由透明厚玻璃外壳、黄铜保护框架、陶瓷绝缘结构、机械锁扣和内部缓慢旋转的金色发光核心组成。

核心内部具有柔和的能量流动、微小悬浮光点和轻微的亮度变化。

使用 HDR 发光、受控 Bloom、局部动态照明、玻璃折射和环境反射，让它能够真实地照亮 Pip 的身体、周围地面与机械插槽。

保留原有的一颗能源核心解决三个机械障碍的玩法。

第一关 — 机械吊桥

玩家将核心插入邮局岛屿的供能装置。

机械锁扣闭合，能源沿管道传递，压力表指针上升，齿轮组启动，绞盘旋转，钢索逐渐放松，木质吊桥围绕实际铰链缓缓下降。

桥梁落到对岸时产生轻微震动并被支座接住。

玩家需要过桥，操作另一端的机械锁止拉杆，再返回取回能源核心。

未锁止时取走能源，吊桥应重新升起。

第二关 — 花园升降机

将能源核心装入升降机后，玩家必须实际站到升降平台上才能启动。

请表现导轨、滑轮、钢缆、液压结构和配重之间的联动。

平台上升时具有合理的加速和减速过程，配重同步下降，Pip 随平台运动产生轻微的身体平衡动作。

到达上层后，机械棘爪锁定平台。取走核心后平台能够保持高度，也允许重新供能后返回。

第三关 — 旋转机械桥

玩家需要启动天文台附近的大型旋转桥梁，使桥梁围绕固定端的真实机械轴心转动。

每一次旋转都应当经过明确的齿轮驱动、转动、减速、定位及锁止反馈。

当桥梁与灯塔岛屿正确对齐时，桥头的机械定位销和指示装置产生可见反馈。

玩家需要到达另一端并锁定桥梁，再返回取走核心，最终前往灯塔。

所有机关的机械状态、视觉表现、导航可达性和交互规则必须严格一致。

禁止角色在桥梁尚未完成动作时踏入悬空区域，禁止玩家通过点击跳过机关或复制能源核心。

【七、HDR 全局光照与电影级云海】

请将天空、云海与光照作为本次重制最重要的渲染工作之一。

时间设定为暴风雨过后的黄金时刻，随着冒险推进，天空逐渐过渡到日落和蓝色时刻。

太阳位于较低角度，温暖的金色阳光从侧后方穿过云层，照亮浮岛边缘、树冠、风车叶片、建筑屋顶和 Pip 的金属外壳。

天空中具有巨大的立体积云，从靠近太阳的金黄色、橘粉色逐渐过渡到远处的浅紫色、冷蓝色和深蓝色。

浮岛下方是具有真实体积、纵深和缓慢流动感的云海。

部分云层从浮岛之间穿过，偶尔遮蔽远处的山峰和机械结构，阳光从云层缝隙中形成具有体积感的光柱。

请实现：

- 线性 HDR 渲染与合理的色调映射
- 天空环境光与间接反弹光
- 具有方向感的日落光照
- 柔和而清晰的动态阴影
- 建筑、机械和角色之间的接触阴影
- 环境遮蔽和局部颜色反弹
- 植被逆光透射
- 具有真实粗糙度差异的金属反射
- 水洼与潮湿石板的局部镜面反射
- 空气透视、大气散射和远景雾化
- 具有光照和自阴影效果的体积云
- 云层投射到浮岛上的缓慢移动阴影
- 克制的镜头泛光、自动曝光与胶片颗粒

允许采用 Blender 烘焙、预计算 GI、Light Probe、Lightmap、动态 Shadow Map、实时局部光源，以及自定义 GLSL Shader 的混合渲染方案。

静态环境可以预计算间接光照。角色、机械、能源核心和灯塔需要正确响应动态光照变化。

时间变化建议由解谜进度驱动，让玩家能够从容探索，不设置倒计时。

初始阶段是温暖的雨后金色下午。

完成吊桥后，云层逐渐呈现橘粉色。

到达天文台后，夕阳靠近地平线，建筑窗户陆续亮起。

最终到达灯塔时，天空进入冷暖交织的蓝色时刻。灯塔启动后，温暖的巨大光束穿透深蓝色云海，形成整个游戏最壮观的画面。

【八、真实材质与微缩模型质感】

希望整个游戏具有专业模型工匠亲手制作的精密微缩场景质感。

请为主要材质制作具有真实尺度和丰富细节的原创贴图，而非主要依靠纯色材质。

重点打磨：

- 黄铜的氧化、磨损与局部抛光
- 铸铁的颗粒感、锈迹和油污
- 铜制屋顶的青绿色铜锈
- 木板的纹理、节疤、裂缝、钉孔和边缘磨损
- 石板与砖墙的风化、砂浆缝隙和青苔
- 雨后湿润与干燥表面的粗糙度差异
- 瓦片的层叠、厚度、色差与雨水痕迹
- 玻璃窗户的反射、透光和室内暖光
- 草地、花朵、藤蔓与树叶的自然色差
- 帆布、绳索、皮革和邮袋的纤维结构
- 纸质信封、盖章纹理和褪色的邮政标识

使用高质量 PBR 贴图、程序化纹理、法线、粗糙度、环境遮蔽、顶点颜色及局部细节贴花。

注意不同材质之间的视觉对比和统一的物理尺度。

尤其要避免全部物体具有相同的光滑度、色彩饱和度与边缘锐利程度。

【九、摄影机与构图设计】

请参考真实微缩模型摄影、移轴摄影以及高品质等距视角冒险游戏的构图方式。

设计三个相互协调的镜头模式。

1. Cinematic / 电影镜头

用于开场、重要剧情和最终交付。

开场镜头可以从阳光照耀的云海中缓慢推进，掠过风车与浮岛边缘，经过屋顶、旗帜和晾晒的邮袋，最终来到正在邮局前等待的 Pip 身边。

镜头应当让玩家在很短时间内理解世界规模、主角与最终目标。

开场运镜允许跳过，不能妨碍玩家立即开始游戏。

2. Follow Pip / 角色跟随

正常游玩时的主要镜头。

采用具有轻微透视感的高角度三分之四构图，或经过精心调整的正交构图。

保证 Pip 在屏幕中具有足够的可视尺寸，并能够同时观察下一处关键机关和附近道路。

镜头具有平滑跟随、轻微的移动方向预判和合理的遮挡处理。

遇到高建筑、树木或大型机械时，避免遮挡玩家角色。必要时对遮挡物进行局部淡化或调整镜头。

保持稳定的方向感，不要在移动过程中频繁改变操作坐标轴。

3. Island Map / 群岛全景

提供能够观察完整群岛结构和解谜路线的精美全景镜头。

四座岛屿应该形成富有节奏感和空间纵深的构图。远处灯塔成为清晰的视觉终点。

允许玩家在独立观察模式下适度旋转和缩放镜头，欣赏微缩模型细节，并一键恢复游戏视角。

合理使用物理景深与移轴摄影效果。开场、特写和全景模式可以表现更明显的微缩摄影感。正常游玩时必须保证角色、可通行道路和目标机关清晰可读。

【十、环境动态与世界生命力】

请确保场景在玩家静止不动时依然充满生命感。

例如：

- 风车叶片在风力作用下转动
- 机械齿轮以合理速度运转
- 高处的布旗、风向袋、绳索与晾晒布料随风摆动
- 树叶、草丛和花朵受到同一风场影响
- 烟囱冒出缓慢消散的白烟
- 管道偶尔排出少量蒸汽
- 雨后的屋檐仍有水滴落下
- 小瀑布从悬浮岛边缘落入云海
- 远处有少量飞鸟掠过
- 云层缓慢移动，远方岛屿若隐若现
- 天色变暗后，窗户、街灯和机械指示灯陆续点亮
- 夕阳照亮空气中极细微的浮尘和水汽

这些动态需要具有统一的天气和风向逻辑，并注意控制频率与强度。

避免让所有物体同时以相同的周期运动。

【十一、具有情感记忆点的结局】

请重新设计通关后的演出，使玩家能够直观感受到自己完成这次任务的意义。

在玩家将唯一的能源核心插入灯塔后：

Pip 双手将核心推入机械插槽。

黄铜锁扣闭合，内部齿轮开始运转。

金色能源沿着塔身内部逐层向上传递。

原本熄灭的窗户依次亮起。

巨大的菲涅尔透镜缓缓旋转，塔顶迸发出温暖而明亮的光芒。

摄影机从 Pip 身边平滑拉远，展现整座灯塔和辽阔的蓝色云海。

灯塔光束扫过天空，远处一艘隐藏在云层中的大型复古邮政飞艇逐渐显露轮廓。

飞艇拥有巨大的布质气囊、吊舱、木质甲板、旋转螺旋桨、绳索、暖色舷窗与邮政旗帜。

飞艇通过闪烁的信号灯和低沉悠长的汽笛回应灯塔。

Pip 抬头望向飞艇，眼睛微微弯起，举起小小的机械手挥手。

最后，飞艇沿着重新点亮的航线驶向群岛。

请让这个结局具有安静、温暖与治愈感，成为整个案例最值得记住的视觉瞬间。

结局演出支持跳过、重新观看和重新开始游戏，并尊重减少动态效果的系统偏好。

【十二、UI 与交互设计】

请彻底重构当前的大面积浅色背景、侧边栏与仪表盘式布局。

游戏采用沉浸式全屏优先设计，让实际 3D 世界成为页面的主要内容。

UI 的视觉语言来自复古航空邮政系统、旧旅行车票、印刷信封、邮戳、皮革和黄铜标牌。

需要具有精致、克制、现代的排版与交互体验。

开场界面：

- 使用实际实时渲染的壮丽群岛景色作为主画面
- 保留 Clockwork Courier 标题
- 一个简短而富有温度的故事引导
- 一个明确的 Begin Delivery 按钮
- 避免大面积文字和遮挡场景的白色面板

游玩界面：

- 左上角显示紧凑的当前目标和邮政任务信息
- 右上角显示邮票收集数量、声音、地图与暂停
- 靠近可交互物体时出现轻量的情境操作提示
- 键盘移动提示只在必要时显示
- 能源核心的状态尽量通过角色、机械装置和环境本身表达
- 帮助信息、详细操作说明及设置按需展开
- 增加全屏模式与无需 UI 的摄影模式

保留并完善原有功能：

- WASD 与方向键移动
- 点击或触摸可达道路自动寻路
- E 键与情境操作按钮
- 取回能源核心与次要操作
- 移动端触摸方向控制
- 地图与跟随视角切换
- 暂停、继续、重新开始
- 返回检查点
- 三枚可选收集邮票
- 完成时间、移动步数及最佳记录
- 通关后的邮政签收凭证

将三枚收集邮票设计为具有独立插画和名称的精美纪念邮票，分别体现邮局、风车花园和天文台的特色。

通关界面可以呈现一封盖有真实邮戳质感的航空信件，记录本次冒险及收集成果。

移动端请独立设计竖屏构图与触摸操作布局。

尤其避免当前手机端主角过小、环境画面占比不足、大量文字与固定控件占据屏幕的问题。

同步重做 Portal 首页的第 05 个案例预览，使用最终实时场景的高质量浏览器截图作为封面，保持预览轻量加载。

【十三、声音设计】

如果条件允许，请制作原创或具有合法分发许可的环境音与机械音效。

包括：

- 高空柔和的风声
- 远处的风铃和鸟鸣
- 木质栈道上的机械脚步声
- 金属与石板路上不同的脚步反馈
- 发条上紧、黄铜齿轮、机械棘轮与链条声音
- 能源核心插入时的锁扣与低频共鸣
- 升降机、吊桥和转桥具有区别的机械声音
- 风车转动与远方的流水声
- 最终灯塔点亮和飞艇回应的声音

使用具有空间距离衰减的音频表现。

声音需要由用户主动开启，支持静音，并保证无声状态下所有玩法与反馈仍然完整。

【十四、开发流程与质量标准】

1. 首先阅读工程中的 AGENTS.md、.x/README.md、.x/design.md、.x/assets.md，以及当前 experience-courier 的 README、游戏规则、测试、角色生成脚本和现有重建文档。

2. 在修改前实际启动旧版游戏，使用浏览器完成一次完整解谜流程，并分别记录桌面端、移动端、角色近景和各机关的截图，进行视觉问题分析。

3. 主动获取真实的高品质参考图片，并使用视觉理解工具分析。

重点研究：

- 专业微缩模型摄影与手工场景模型
- 欧洲山地小镇、古老邮局和机械风车
- 真实云海、山地日落和穿透云层的阳光
- 黄铜钟表机械与古老工业设备
- 复古航空邮政、邮政飞艇和航空灯塔
- 搪瓷金属、皮革、木材与铜锈的真实材质
- 原创机械角色设计和定格动画布景

参考图用于研究构图、材质、机械结构和光照，最终使用原创设计及合法可分发资产。

4. 在正式开发前建立统一的美术方向和尺度标准。

推荐先完成一个包含 Pip、邮局建筑、能源核心、吊桥、植被和云海的高品质代表性场景，验证材质、光照和整体视觉效果后，再将统一的品质推广到其余岛屿。

5. 充分利用机器上的 Blender。

使用独立的 Blender 进程进行角色建模、机械结构制作、建筑资产制作、材质烘焙与多角度渲染检查。

建议使用 Blender Cycles 制作一张高品质的目标效果参考图，以实际浏览器渲染结果不断向该视觉标准靠拢。

保留经过优化的可编辑 Blender 源文件、程序化生成脚本、制作说明、纹理和运行时 GLB 导出文件。

6. 如果新会话支持并允许使用子代理，请充分发挥并行开发能力，合理分配以下任务：

- Pip 的 Blender 高品质角色建模、材质、绑定与动作系统
- 四座浮岛、建筑、地形、植被和环境细节制作
- 吊桥、升降机、旋转桥、灯塔与飞艇的机械资产和动画
- HDR 全局光照、天空、体积云、天气系统与后期处理
- 游戏交互、摄影机、UI、声音及全流程自动化验证

由主代理统一世界坐标、模型尺寸、艺术方向、场景接口、游戏规则和最终视觉验收。

7. 不要只写代码就结束。

必须实际在浏览器中运行游戏，完成解谜与交付流程，从多个视角和不同游戏阶段截图，使用视觉理解工具反复评估和改进。

重点识别以下问题：

- 浮岛仍然具有简单棋盘或方形平台感
- 角色在实际游玩时过小或被道具遮挡
- 建筑和环境细节不足
- 机械结构不合理或没有真实传动关系
- 材质过于光滑、均匀或缺乏尺度感
- 光照平淡，缺乏间接光与接触阴影
- 云海看起来像简单的白色圆球或平面贴图
- 角色脚部漂浮、手部穿模、物品瞬移
- UI 占据过多画面
- 视觉上可通行的道路与实际路径不一致
- 移动端操作困难或重要场景被裁切

请经过多轮外观开发和完整试玩，直到画面具有令人印象深刻的艺术品质，并且游戏体验流畅、自然、可靠。

8. 所有主要场景必须是真实的实时三维场景。

允许使用烘焙光照、预计算散射和优化后的远景表现技术。禁止使用预渲染视频、整张静态背景插画或简单二维变形替代主要三维世界与角色动作。

9. 注重实时运行性能。

合理使用 InstancedMesh、静态几何合并、LOD、纹理压缩、按需加载、光照烘焙、视锥裁剪、自适应分辨率和着色器优化。

根据设备性能调整阴影、云层采样、后期效果和远景密度。

避免为了性能直接牺牲主要角色、核心机关与近景资产的视觉质量。

【十五、工程约束与最终交付】

- 在当前 packages/experience-courier 中完成重制。
- 保留第 05 个案例的身份、Clockwork Courier 名称以及 /experiences/courier 路由。
- 保留现有 src/game.ts 中经过验证的核心规则、状态机、路径查找和检查点机制，必要时合理扩展。
- 保证一颗能源核心的唯一性。
- 保证吊桥、升降机和旋转桥的解谜流程完整可通关。
- 保留三枚可选邮票、成绩记录和无惩罚探索机制。
- 不加入倒计时、战斗或不必要的失败惩罚。
- 保留并扩展游戏规则自动化测试。
- 所有代码、公开文档、注释和界面文案使用英文。
- 所有资源必须能够合法分发于 MIT 许可的公开仓库。
- 原创 Blender 资产保留可编辑源文件、生成脚本、制作说明和优化后的运行时资产。
- 兼容 /threejs-x-space/ GitHub Pages 部署基础路径。
- 更新 Portal 首页预览、案例 README、Blender 制作文档和资产说明。
- 保留旧版重建文档的历史价值，将本次完整重制需求的忠实英文翻译保存至 packages/experience-courier/docs/remaster-prompt.md，并从 README 链接。
- 测试桌面端和 390 × 844 移动端。
- 在真实浏览器中至少完成一次收集全部三枚邮票的完整通关流程。
- 验证暂停、恢复、重新开始、各检查点恢复、异常操作、资源加载失败及减少动态效果模式。
- 执行 pnpm --filter @threejs-x-space/experience-courier test。
- 执行 pnpm build、pnpm lint、pnpm typecheck。
- 最终提供旧版与新版画面对比、至少八张不同场景的高清浏览器实际截图，以及一段展示完整冒险过程和结局的实景录制视频。
- 未经用户明确授权，不要 commit、push 或部署。

【最终验收标准】

希望最终呈现的是一个可以被真正探索、具有故事感、精密机械美感和温暖情感的天空微缩世界。

即使玩家暂时不操作角色，仅仅观察云海流动、风车旋转、光照变化、机械运转和 Pip 的待机动作，也应该具有足够的观赏价值。

当玩家完成一次机关操作时，应该能够通过真实可见的机械结构和动作理解它是如何工作的。

当玩家最终点亮灯塔，看到光束穿透云层、远处邮政飞艇缓缓出现时，应该能够感受到这趟小小旅程的意义。

请将这个案例打磨到可以作为独立游戏宣传片、个人作品集代表作和高品质 Three.js 交互艺术作品展示的程度。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
# Clockwork Courier remaster brief

Please remake Clockwork Courier, experience 05 in the current `threejs-x-space` project, from the ground up and substantially raise its artistic quality.

Use Three.js, React Three Fiber, Blender and HDR global illumination, including indirect and bounced light. Provide the complete code for a real-time, browser-based 3D puzzle adventure with the cinematic quality of a miniature set, finely engineered mechanisms, a spectacular sea of clouds and rich interactive detail.

You may extensively rework the existing character model, environment, buildings, mechanisms, animation system, materials, lighting, sky, cameras and UI.

Preserve the game’s proven core puzzle mechanics. Give the highest priority to visual quality, the experience of playing and the artistic integrity of the finished work.

## I. The world and its artistic direction

The game takes place in an ancient archipelago of sky post stations floating above an endless sea of clouds.

This world once had a busy air transport network. Enormous brass machines, old windmills, overhead cables, wooden drawbridges, precision lifts and towering lighthouses kept the islands connected.

A storm has just passed. The clouds are parting and the setting sun lights up the sky again. The lighthouse that guides the mailships has gone dark, and many of the machines that keep the islands running lie dormant.

Players control Pip, a small clockwork postal robot carrying the only energy core. They cross several floating islands, restarting and locking mechanisms along the way. At last they deliver the core to the lighthouse so the lost postal airship can find its way home.

Bring these influences together in the art direction.

- Exquisite handcrafted miniature dioramas
- The physical sets and materials of stop-motion films
- Vintage mechanical engineering and precision clockwork
- The architecture and atmosphere of an old European mountain town
- A light touch of steampunk and the industrial design of an imagined age of aviation
- A spectacular golden-hour sea of clouds after rain
- A warm, peaceful fairy-tale adventure with a hint of loneliness

Create original designs for all characters, buildings, machines and environments.

Aim for a level of finish that would let any still frame from the game stand on its own as a high-quality promotional poster.

Avoid a generic low-poly template look, stacks of basic primitives, overly flat cartoon materials, cheap plastic toy surfaces and solid-color backgrounds with no sense of depth.

## II. The floating islands and the space between them

Completely redesign the current floating islands with their regular square platforms.

Build four floating islands, each with a distinct silhouette, terrain, architectural style and memorable visual landmarks.

Give the islands real three-dimensional volume and a convincing structure.

Across their tops, combine grass, flagstone paths, wooden walkways, building foundations, walls and mechanical installations. Break up the edges with irregular fractured rock strata, exposed earth, dangling roots, moss and vines.

Underneath, taper each island into a massive suspended rock formation. Integrate old mechanical support frames, brass gears, hanging counterweights, pipes, slowly rotating rings and energy devices hidden in the rock.

A few smaller floating rocks, fragments of machinery and plants can hover near the main islands to suggest weightlessness and enrich the world.

Vary the islands’ elevations and the distances between them. Create enough depth that players crossing a bridge can feel the vast sea of clouds churning beneath their feet.

Preserve the navigation grid and reachability rules in the existing game logic.

You can conceal the grid with irregular terrain, decorative buildings, extended edges, natural paving and variations in materials. Give players the feeling of exploring a real world in miniature.

Make sure the roads, platforms and mechanical connections that players see agree with the areas they can actually traverse.

## III. Individual designs for the four islands

### 01 — The Sky Post Office

This is where players start and get their first glimpse of the world.

Build a small sky post station that feels warm and lived in.

The main building is an old post office with an orange-red tiled roof, cream-colored rendered walls, dark timber beams, copper downpipes, round attic windows and a little clock tower.

Give particular care to these details.

- Overlapping clay tiles with slight color variations and weathering
- Wooden shutters, window frames and warm interior lighting
- Brass door handles, hinges, a doorbell and a post office sign
- A vintage red postbox, mailbags, envelopes, wooden crates, parcels and hemp rope
- A mail sorting table, postmarking stamps, postage stamps and paper labels
- Flowerpots, climbing plants, weeds and wildflowers by the door
- Wooden fences, flagstone paths and paving still damp from the rain
- A weather vane, flags, vintage streetlamps and a small mechanical clock
- An airship mooring pier stretching out to the edge of the sea of clouds

Place the energy core in a carefully designed mechanical cradle near the post office, protected by a glass cover and brass framework.

Frame the scene so players can see Pip, the energy core, the first drawbridge and the distant lighthouse waiting to be lit, all at a glance.

### 02 — The Wind Garden

This garden island is covered in vegetation and uses wind power to keep its machinery running.

Give the island a large vintage windmill with a working mechanical drive. Its wooden sails turn slowly, connected to the island’s machinery by visible gears, drive shafts and belts.

Include all of the following.

- A round stone windmill tower
- Canvas sails with small tears and visible repairs
- A small glass greenhouse with metal window frames
- Swathes of grass and wildflowers swaying in the wind
- Lavender, daisies, ferns, shrubs and trees of varied shapes
- Wooden benches, watering cans, a flower cart and gardening tools
- A reservoir, small streams and a waterfall spilling over the island’s edge into the clouds
- A mechanical lift with brass guide rails, steel cables and counterweights

Give this island a lighter, softer feel to distinguish it from its more mechanical neighbors.

### 03 — The Clockwork Observatory

This island sits at a higher elevation and houses intricate machinery and astronomical instruments.

Its main building is a vintage observatory with a patinated copper dome, an observation slit that opens, a huge telescope and brass mechanisms.

Show the beauty of precision engineering in these features.

- Large and small gear trains with accurately shaped teeth
- Transmissions that mesh correctly and turn at plausible gear ratios
- Copper pipes, flanges, rivets, bearings, pressure gauges and valves
- Precision clock faces, graduations, hands and an orrery
- Weathered cast-iron frames, wooden maintenance platforms and metal stairs
- Star charts, technical drawings, toolboxes and a repair bench
- A circular track, drive gears and a locking mechanism for the large swing bridge

Make this feel like a real mechanical workshop.

Give each important component a plausible structural or mechanical purpose. Avoid sticking gears randomly onto buildings for decoration.

### 04 — The Lighthouse

This is the adventure’s final destination and its most important distant landmark.

Build a tall lighthouse with an unmistakable silhouette and a strong sense of history.

Give it a weathered pale stone tower, faded red paint, narrow windows, exterior maintenance platforms, spiral stairs, metal railings and a finely detailed glass lantern room under a copper roof.

Inside the lantern room, build a Fresnel lens with distinct physical layers, a rotating base, brass reflectors and an energy transmission system.

While the lighthouse is dark, it should feel quiet and a little lonely, overgrown with plants and lit only by a few maintenance lights.

Once the energy core arrives, give the whole lighthouse a ceremonial mechanical startup sequence.

Light returns one level at a time from the base upward. The machinery begins to turn, bright golden light gathers inside the lens and at last an enormous beam sweeps slowly across the sea of clouds.

## IV. Rebuilding Pip in Blender to a high standard

Blender is installed on this machine.

Make full use of the Blender CLI, Python scripts and any available Blender MCP tools. Redesign and build a small postal robot with a distinctive personality, believable mechanisms and details that hold up in close-up.

The project’s existing `tools/build_courier.py` and `courier.glb` may serve as references.

Pip is a vintage clockwork postal robot with many years of service and a history of careful repair and maintenance.

Pip should feel warm, dependable, slightly clumsy and deeply earnest.

Consider these design elements.

- A rounded cream-white enameled metal shell with a clear industrial design rationale
- Distinctive orange-red postal livery
- Brass rivets, screws, panel seams and exposed mechanical joints
- A dark, curved glass faceplate and lively, expressive glowing eyes
- A short springy antenna or a small rotating winding key on the head
- Clearly articulated shoulders, elbows, wrists, mechanical fingers and knees
- Small mechanical boots with rubber soles and protective metal plates
- A convincingly textured leather mail satchel with a shoulder strap, buckles and stitching
- A dedicated mechanical mount for securing the energy core on Pip’s back
- Tiny postal identification numbers, an embossed nameplate and maintenance marks

Give Pip’s surfaces authentic signs of use.

Examples include small chips along enamel edges exposing dark metal, fine scratches, oxidation on brass, oil at joints, natural creases in leather and mud on the soles.

Keep the wear subtle. Pip should still look well loved and have an endearing personality.

Use Blender for high-quality bevels, sound topology, distinct material regions, joint pivots, any necessary skeletal rigging, UVs and texture creation.

You may bake normal, ambient occlusion, curvature and roughness maps from a high-resolution model to preserve visual quality while reducing real-time rendering costs.

Inspect the model from the front, side, rear and actual in-game camera angle.

Pay particular attention to Pip’s size and legibility in the default game view. Even on a phone, players should be able to see Pip’s eyes, satchel, actions and the energy core being carried.

## V. Character animation and personality

Thoroughly improve the current simple movement interpolation and swinging limbs.

Build a nuanced motion system that conveys Pip’s mechanical weight.

Include at least the following actions.

- Natural standing idle poses and shifts of gaze
- Blinking, tilting the head and looking around
- Subtle spring in the antenna and rotation of the winding key
- Setting off, walking, turning, slowing and stopping
- Alternating footfalls and weight transfer
- The satchel swinging with the inertia of each step
- Bending down to pick up the energy core
- Lifting the core with both hands and securing it on the back
- Removing the core from the back and inserting it into a mechanical socket
- Gripping and pulling a mechanical lever
- Keeping balance while riding the lift
- Looking down at the sea of clouds from an island’s edge
- Relaxation and joy on completing the mission

Use skeletal animation, procedural motion, inverse kinematics, animation blending or other suitable techniques.

Pay attention to contact between the feet and the ground. Avoid visible sliding, hovering and clipping.

When Pip carries the energy core, adjust the center of gravity, walking rhythm and posture to reflect its weight.

The core must physically settle into the back mount and follow the body’s motion. Keep it clear of Pip’s head and eyes and prevent it from passing through the body.

Animate contact and the entire handoff during pickup, insertion, removal and final delivery. The core must never teleport or suddenly disappear.

## VI. The energy core and mechanical puzzles

The energy core is the most important object in the game and one of the scene’s most recognizable visual elements.

Redesign it as a precision energy device containing something that glows like a miniature sun.

Give it a thick transparent glass shell, a protective brass cage, ceramic insulators, mechanical catches and a slowly rotating golden light source inside.

Within the core, show gentle currents of energy, tiny floating points of light and subtle changes in brightness.

Use HDR emission, controlled bloom, dynamic local lighting, glass refraction and environmental reflections so the core convincingly lights Pip’s body, the surrounding ground and the mechanical sockets.

Keep the original puzzle of overcoming three mechanical obstacles with one energy core.

### First challenge — The mechanical drawbridge

The player inserts the core into the power unit on the post office island.

Mechanical catches close, energy flows through pipes, the pressure gauge needle rises, the gears engage, the winch turns and the steel cables gradually slacken. The wooden drawbridge slowly lowers on its actual hinges.

The bridge shudders slightly as it lands on its supports on the opposite bank.

The player must cross the bridge, operate the mechanical locking lever at the far end and return to retrieve the energy core.

If the player cuts the power before locking the bridge, it should rise again.

### Second challenge — The garden lift

Once the energy core is installed, the player must physically step onto the lift platform before activating it.

Show how the guide rails, pulleys, steel cables, hydraulics and counterweights work together.

As the platform rises, give it plausible acceleration and deceleration. The counterweight descends in sync and Pip makes subtle adjustments to stay balanced.

At the upper landing, a mechanical pawl locks the platform in place. The platform holds its height when the core is removed. Restoring power should allow a return trip.

### Third challenge — The mechanical swing bridge

The player must activate the large swing bridge near the observatory so it rotates around a real mechanical pivot at its fixed end.

For each turn, give clear feedback as the gears drive the bridge, it rotates, decelerates, settles into position and locks.

When the bridge lines up correctly with the lighthouse island, show a visible response from the locating pin and indicator at the bridgehead.

The player must reach the far end and lock the bridge, then return for the core before heading to the lighthouse.

The mechanical state, visual presentation, navigable areas and interaction rules for every mechanism must always agree.

Prevent Pip from stepping into open air before a bridge has finished moving. Players must never be able to click past a mechanism or duplicate the energy core.

## VII. HDR global illumination and a cinematic sea of clouds

Make the sky, sea of clouds and lighting one of the highest rendering priorities of this remaster.

Begin at golden hour just after a storm. As the adventure progresses, let the sky gradually move through sunset into blue hour.

The sun hangs low. Warm golden light streams through the clouds from behind and to one side, catching the edges of the floating islands, treetops, windmill sails, rooftops and Pip’s metal shell.

Towering cumulus clouds fill the sky. Their colors shift from gold and peach near the sun to pale violet, cool blue and deep blue in the distance.

Below the floating islands lies a slowly flowing sea of clouds with convincing volume and depth.

Some clouds drift between islands, occasionally hiding distant peaks and machinery. Shafts of sunlight pour through gaps in the clouds with visible volume.

Implement the following effects.

- Linear HDR rendering and appropriate tone mapping
- Skylight and indirect bounce lighting
- Strongly directional sunset light
- Soft, well-defined dynamic shadows
- Contact shadows between buildings, machines and the character
- Ambient occlusion and local color bounce
- Light transmitted through backlit vegetation
- Metallic reflections with realistic variations in roughness
- Local specular reflections on puddles and wet flagstones
- Aerial perspective, atmospheric scattering and distant haze
- Volumetric clouds with lighting and self-shadowing
- Slowly moving cloud shadows across the islands
- Restrained lens bloom, auto-exposure and film grain

You may combine Blender baking, precomputed global illumination, light probes, lightmaps, dynamic shadow maps, real-time local lights and custom GLSL shaders.

Indirect lighting may be precomputed for static environments. The character, mechanisms, core and lighthouse must respond correctly to changes in dynamic lighting.

I suggest tying the passage of time to puzzle progress so players can explore at their own pace. Do not add a countdown.

Begin on a warm golden afternoon after rain.

After the drawbridge puzzle, let the clouds gradually take on orange and pink hues.

By the time players reach the observatory, the sun approaches the horizon and lights begin to come on in the windows.

When players reach the lighthouse, warm and cool tones mingle in the blue hour sky. Once the lighthouse starts up, its enormous warm beam pierces the deep blue sea of clouds in the game’s most spectacular image.

## VIII. Realistic materials and a handcrafted miniature finish

Give the whole game the precision and tactile quality of a miniature scene handmade by a professional model maker.

Create original textures for the major materials with realistic scale and rich detail. Avoid relying primarily on flat colors.

Pay particular attention to these details.

- Oxidation, wear and locally polished areas on brass
- Grain, rust and oil stains on cast iron
- Blue-green verdigris on copper roofs
- Grain, knots, cracks, nail holes and edge wear on wooden planks
- Weathering, mortar joints and moss on flagstones and brick walls
- Differences in roughness between wet and dry surfaces after rain
- Overlap, thickness, color variation and rain streaks on roof tiles
- Reflections, light transmission and warm interior light in glass windows
- Natural color variation in grasses, flowers, vines and leaves
- Fibers in canvas, rope, leather and mailbags
- Paper envelopes, stamped impressions and faded postal markings

Use high-quality PBR maps, procedural textures, normals, roughness, ambient occlusion, vertex colors and localized detail decals.

Maintain a consistent physical scale and a clear visual distinction between materials.

In particular, avoid giving everything the same smoothness, color saturation and edge sharpness.

## IX. Camera design and composition

Draw on the compositions used in real miniature photography, tilt-shift photography and high-quality isometric adventure games.

Design three coordinated camera modes.

### 1. Cinematic

Use this for the opening, major story moments and final delivery.

The opening shot could slowly push through a sunlit sea of clouds, skim past the windmill and island edges, pass rooftops, flags and mailbags hung out to dry and arrive beside Pip waiting in front of the post office.

Help players quickly grasp the scale of the world, who the main character is and the final goal.

Make the opening camera move skippable. Players must be able to start playing immediately.

### 2. Follow Pip

This is the main camera during normal play.

Use a high-angle three-quarter view with mild perspective or a carefully adjusted orthographic composition.

Keep Pip large enough on screen while showing the next important mechanism and the nearby paths.

Follow smoothly, look slightly ahead in the direction of movement and handle obstructions sensibly.

Keep tall buildings, trees and large machines from hiding Pip. Where necessary, fade the obstructing area or adjust the camera.

Maintain a stable sense of direction. Avoid frequent changes to the control axes during movement.

### 3. Island Map

Offer a beautiful panoramic view that reveals the entire archipelago and the puzzle route.

Arrange the four islands in a composition with a sense of rhythm and depth. Make the distant lighthouse a clear visual destination.

In a separate inspection mode, allow players to rotate and zoom the camera within reasonable limits to admire the miniatures. Give them a single control to restore the gameplay view.

Use physical depth of field and tilt-shift effects thoughtfully. The opening, close-ups and panoramic mode can emphasize the miniature photography look. During normal play, keep Pip, walkable paths and target mechanisms clearly legible.

## X. A living environment

Keep the scene alive even when the player stands still.

Possible details include the following.

- Windmill sails driven by the wind
- Gears turning at plausible speeds
- Flags, windsocks, ropes and fabric hung out to dry moving in the wind high above the ground
- Leaves, grasses and flowers responding to the same wind field
- White smoke slowly dispersing from chimneys
- Occasional small puffs of steam from pipes
- Drops of rainwater still falling from the eaves
- Small waterfalls spilling from the island edges into the clouds
- A few birds flying past in the distance
- Slowly drifting clouds that reveal and conceal faraway islands
- Windows, streetlamps and mechanical indicators lighting up in succession as dusk falls
- Very fine dust and moisture in the air caught by the setting sun

Use consistent weather and wind direction for these motions. Control their frequency and intensity.

Avoid making every object move at once on the same cycle.

## XI. An emotionally memorable ending

Redesign the ending so players can immediately feel why their delivery mattered.

Stage the sequence around the player inserting the only energy core into the lighthouse.

Pip pushes the core into the mechanical socket with both hands.

Brass catches close and gears start turning inside.

Golden energy travels upward through the tower, level by level.

Dark windows light up one by one.

The enormous Fresnel lens slowly turns and a brilliant warm light bursts from the top of the tower.

The camera smoothly pulls back from Pip to reveal the entire lighthouse and the vast blue sea of clouds.

The lighthouse beam sweeps across the sky. In the distance, the silhouette of a large vintage postal airship gradually emerges from the clouds.

Give the airship a vast fabric envelope, a gondola, wooden decks, turning propellers, ropes, warmly lit portholes and postal flags.

The airship answers the lighthouse with a flashing signal light and a long, low whistle.

Pip looks up at the airship. The glowing eyes curve into a slight smile and a small mechanical hand rises to wave.

Finally, the airship follows the newly illuminated route toward the islands.

Make the ending quiet, warm and comforting. Let it be the most memorable visual moment of the entire experience.

Allow players to skip the ending, watch it again and restart the game. Respect the system preference for reduced motion.

## XII. UI and interaction design

Completely rethink the current large areas of pale background, sidebar and dashboard layout.

Design for an immersive, full-screen experience first. Give the real 3D world the largest share of the page.

Draw the UI’s visual language from vintage airmail systems, old travel tickets, printed envelopes, postmarks, leather and brass plaques.

Keep the typography and interactions refined, restrained and modern.

### Opening screen

- Use a spectacular real-time view of the archipelago as the main image
- Keep the Clockwork Courier title
- Offer a short, warm introduction to the story
- Provide a clear **Begin Delivery** button
- Avoid long blocks of text and white panels that cover the scene

### In play

- Show a compact current objective and postal assignment in the upper left
- Place the stamp count, sound, map and pause controls in the upper right
- Show a discreet contextual action prompt near interactive objects
- Show keyboard movement hints only when necessary
- Convey the core’s state through Pip, the mechanisms and the environment wherever possible
- Expand help, detailed instructions and settings on demand
- Add a full-screen mode and a photography mode with no UI

### Existing features to preserve and improve

- Movement with WASD and the arrow keys
- Automatic pathfinding when the player clicks or taps a reachable path
- The E key and a contextual action button
- Retrieving the energy core and performing secondary actions
- Touch-based directional controls on mobile
- Switching between the map and follow views
- Pausing, resuming and restarting
- Returning to a checkpoint
- Three optional collectible stamps
- Completion time, step count and personal bests
- A postal proof of delivery upon completion

Design the three collectibles as beautiful commemorative stamps, each with a unique illustration and name capturing the character of the post office, windmill garden or observatory.

The completion screen could take the form of an airmail letter with an authentic-looking postmark, recording the adventure and the stamps collected.

Design a dedicated portrait composition and touch layout for mobile.

In particular, address the current phone layout’s tiny character, limited space for the environment and excessive space taken up by text and fixed controls.

Also remake the preview for experience 05 on the Portal homepage. Use a high-quality browser screenshot of the final real-time scene as its cover and keep the preview lightweight to load.

## XIII. Sound design

If feasible, create original ambient and mechanical sounds or use sounds licensed for redistribution.

Include the following sounds.

- Gentle wind at high altitude
- Distant wind chimes and birdsong
- Mechanical footsteps on wooden walkways
- Distinct footstep feedback on metal and flagstones
- A winding spring, brass gears, ratchets and chains
- A locking catch and low-frequency resonance when the core is inserted
- Distinct mechanical sounds for the lift, drawbridge and swing bridge
- The turning windmill and distant running water
- The lighthouse lighting up and the airship’s reply in the finale

Use spatial audio with distance attenuation.

Players must actively enable sound and be able to mute it. All gameplay and feedback must remain complete with sound off.

## XIV. Development process and quality standards

### 1. Read the project first

Read `AGENTS.md`, `.x/README.md`, `.x/design.md` and `.x/assets.md`, along with the existing `experience-courier` README, game rules, tests, character generation script and reconstruction documentation.

### 2. Play the existing game before making changes

Launch the old game and complete the entire puzzle sequence in a browser. Capture desktop and mobile views, character close-ups and screenshots of each mechanism. Analyze the visual problems.

### 3. Gather and analyze visual references

Seek out real, high-quality reference images and analyze them with visual understanding tools.

Focus on these subjects.

- Professional miniature photography and handmade scenic models
- European mountain towns, old post offices and mechanical windmills
- Real seas of clouds, mountain sunsets and sunlight breaking through clouds
- Brass clockwork and historic industrial equipment
- Vintage airmail, postal airships and airway beacons
- Real enamel-coated metal, leather, wood and copper patina
- Original mechanical character designs and stop-motion sets

Use the references to study composition, materials, mechanical structures and lighting. Use original designs and legally redistributable assets in the finished work.

### 4. Establish a common art direction and scale before starting development

I recommend first completing a representative high-quality scene with Pip, the post office building, the energy core, the drawbridge, vegetation and the sea of clouds. Validate the materials, lighting and overall look, then extend the same standard to the remaining islands.

### 5. Make full use of Blender on this machine

Use separate Blender processes for character modeling, mechanical construction, architectural assets, material baking and render checks from several angles.

I recommend making a high-quality target image in Blender Cycles and continually refining the actual browser rendering to approach that standard.

Keep optimized editable Blender sources, procedural generation scripts, construction notes, textures and runtime GLB exports.

### 6. Organize parallel development

If the new session supports and permits subagents, make full use of parallel development and distribute the following work sensibly.

- Pip’s high-quality Blender model, materials, rig and motion system
- The four floating islands, architecture, terrain, vegetation and environmental details
- Mechanical assets and animations for the drawbridge, lift, swing bridge, lighthouse and airship
- HDR global illumination, sky, volumetric clouds, weather system and post-processing
- Gameplay interactions, cameras, UI, sound and automated end-to-end validation

The lead agent should establish a shared world coordinate system, model scale, art direction, scene interfaces and game rules, and oversee final visual acceptance.

### 7. Continue beyond writing the code

You must run the game in a browser, solve the puzzles and complete the delivery. Capture screenshots from multiple views and at different stages of the game. Use visual understanding tools to evaluate the results repeatedly and make improvements.

Look specifically for these problems.

- Islands that still look like simple checkerboards or square platforms
- A character too small to see during play or obscured by props
- Insufficient detail in buildings and the environment
- Implausible machinery or a lack of functional connections between moving parts
- Overly smooth or uniform materials or textures with no sense of scale
- Flat lighting with insufficient indirect light and contact shadows
- Clouds that look like simple white spheres or flat textures
- Floating feet, hands clipping through objects or items teleporting
- UI that occupies too much of the view
- Visible paths that disagree with the actual walkable routes
- Awkward mobile controls or important parts of the scene cropped out

Go through several rounds of visual development and complete playthroughs until the imagery reaches an impressive artistic standard and the game feels smooth, natural and reliable.

### 8. Build all major scenes in real-time 3D

Baked lighting, precomputed scattering and optimized techniques for distant scenery are acceptable. Do not substitute prerendered video, a single static background illustration or simple 2D warping for the main 3D world or character motion.

### 9. Pay close attention to real-time performance

Use `InstancedMesh`, static geometry merging, levels of detail, texture compression, on-demand loading, baked lighting, frustum culling, adaptive resolution and shader optimization where appropriate.

Adjust shadows, cloud sampling, post-processing and distant scenery density to the device’s capabilities.

Preserve the visual quality of the main character, key mechanisms and foreground assets when optimizing performance.

## XV. Engineering constraints and final deliverables

- Complete the remaster within the existing `packages/experience-courier` package.
- Keep its identity as experience 05, the name Clockwork Courier and the `/experiences/courier` route.
- Preserve the proven core rules, state machine, pathfinding and checkpoints in the existing `src/game.ts`. Extend them sensibly if needed.
- Guarantee that only one energy core exists.
- Keep the entire drawbridge, lift and swing bridge puzzle sequence solvable through to the end.
- Retain the three optional stamps, score records and penalty-free exploration.
- Do not add a countdown, combat or unnecessary penalties for failure.
- Preserve and expand automated tests for the game rules.
- Use English for all code, public documentation, comments and UI copy.
- All assets must be legally redistributable in an MIT-licensed public repository.
- For original Blender assets, keep editable source files, generation scripts, construction notes and optimized runtime assets.
- Support the `/threejs-x-space/` GitHub Pages deployment base path.
- Update the Portal homepage preview, experience README, Blender authoring guide and asset documentation.
- Preserve the historical value of the old reconstruction documents. Save a faithful English translation of this complete remaster request to `packages/experience-courier/docs/remaster-prompt.md` and link it from the README.
- Test on desktop and at 390 × 844 on mobile.
- Complete at least one full playthrough in a real browser, collecting all three stamps.
- Verify pause, resume, restart, recovery at every checkpoint, unexpected inputs, asset loading failures and reduced motion mode.
- Run `pnpm --filter @threejs-x-space/experience-courier test`.
- Run `pnpm build`, `pnpm lint` and `pnpm typecheck`.
- Deliver a visual comparison of the old and new versions, at least eight high-resolution screenshots of different scenes taken in the actual browser and a gameplay recording showing the entire adventure and ending.
- Do not commit, push or deploy without the user’s explicit authorization.

## Final acceptance criteria

I want the finished work to be a miniature world in the sky that players can truly explore, with a sense of story, the beauty of precision machinery and emotional warmth.

Even when the player leaves Pip standing still, it should be a pleasure simply to watch the clouds flow, the windmill turn, the light change, the machinery run and Pip idle.

After operating a mechanism, players should understand how it works from the physical structure and motion they can see.

When they finally light the lighthouse and watch the beam pierce the clouds as the distant postal airship slowly emerges, they should feel why this little journey mattered.

Polish this experience to a standard worthy of an indie game trailer, a centerpiece of a personal portfolio and a showcase of high-quality interactive art made with Three.js.
```

</details>
