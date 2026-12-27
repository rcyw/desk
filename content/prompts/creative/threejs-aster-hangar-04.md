---
title: 04 号机库的变形机甲
tags: [Three.js]
description: 在 Aster — Hangar 04 里逐帧观察四台机甲变形。跑车的前轮翻上肩头，摩托车的车架展开成机械黑豹的脊柱。
lang: zh-CN
publishedAt: '2026-12-15'
sources:
  - label: Aster — Hangar 04 · 中文提示词原稿
  - label: Aster — Hangar 04 · 提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/75051b7aae47fbae7eea4151d4b0e17ada01069f/packages/experience-robot/docs/remaster-prompt.md
    revision: 75051b7
  - label: Aster — Hangar 04 · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/75051b7aae47fbae7eea4151d4b0e17ada01069f/apps/portal/public/hangar-04.webp
    revision: 75051b7
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/75051b7aae47fbae7eea4151d4b0e17ada01069f/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/75051b7aae47fbae7eea4151d4b0e17ada01069f/apps/portal/public/hangar-04.webp" width="1240" height="992" decoding="async" referrerpolicy="no-referrer" alt="Vortex 站在雨后的 04 号机库里，跑车的前轮分列两肩，橙红色车灯嵌在胸甲两侧。湿漉漉的地面映出它的双脚。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/robot) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/75051b7aae47fbae7eea4151d4b0e17ada01069f/packages/experience-robot) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/75051b7aae47fbae7eea4151d4b0e17ada01069f/packages/experience-robot/README.md)

在 Vortex 的「Parts」里选「Left front wheel → Shoulder rotor」，打开「Show travel path」。收起面板，点「Transform」，看左前轮怎样翻上肩头。再拖动画面转到背后，找找那两扇车门。

## 原始提示词

```text
请对当前 threejs-x-space 工程中的第 04 个案例 /experiences/robot（Aster Robotics Lab）进行一次彻底的重新设计和重制。

我对当前案例的模型品质、机械复杂度、视觉效果、动画表现、场景设计与交互体验完全不满意。

允许推翻整个现有实现，重新设计产品概念、机器人造型、场景、动画系统、渲染管线、摄影机、UI 和交互逻辑。

请使用 Three.js、React Three Fiber、Blender、自定义 GLSL Shader 和支持 HDR 的全局光照（间接光、反弹光），用完整代码在浏览器中实现一个具有顶级科幻电影机械特效质感、极高机械细节密度、真实物理材质、震撼变形动画且能够实时交互的 3D 作品。

本次重制的名称建议为：

ASTER — HANGAR 04
Transformable Machines

目标是打造整个 threejs-x-space 项目中机械建模最精细、动画最震撼、最具视觉冲击力的案例之一。

【一、核心创意与艺术方向】

请参考高预算科幻电影中的机械生命体变形特效、顶级汽车广告摄影、航空航天工业设计、精密机械装配和高品质硬表面建模作品。

重点研究类似《变形金刚》中载具变形为巨大机械生命体时所体现的机械复杂度、连续运动、零件联动、金属重量感、尺度感和电影级摄影语言。

所有机甲、载具、面部设计、标志和世界观均采用原创设计，拥有自己的轮廓、比例、装甲语言和机械结构。

希望用户第一次打开页面，就能够看到一台细节极其丰富、具有强烈压迫感和真实物质感的巨大机械造物。

用户可以选择不同机甲，体验从载具形态到机械生命体形态的完整变形，也可以反向变形、慢速观看、暂停、自由旋转观察、逐帧拖动时间轴，以及拆解装甲观察内部结构。

整个作品应具有高品质科幻电影预告片、顶级汽车发布会和工业机械艺术展览的视觉完成度。

避免普通低多边形机器人、简单几何体拼装、廉价塑料玩具、儿童卡通机器人、缺乏机械结构的装甲人形、过度使用发光线条和传统科幻仪表盘模板。

请把主要精力投入到模型、机械结构、变形动画、灯光、材质和摄影上。

【二、独立机甲阵容】

请至少设计并制作四台具有明显差异的原创变形机甲。

每台机甲都需要拥有独立的载具形态、变形后的完整形态、机械骨架、变形路径、材质、动作性格和标志性演出。

禁止仅仅通过修改颜色、头部和少量装甲来伪装不同型号。

01 — VORTEX
高速型超级跑车 / 敏捷型人形机甲

这是整个作品的旗舰角色，也是默认进入页面时展示的机甲。

载具形态是一辆低矮、宽体、具有强烈空气动力学设计的原创未来超级跑车。

参考高性能耐力赛车、碳纤维超级跑车和未来电动原型车的工业设计语言。

重点制作：

- 极具张力的流线型车身曲面
- 宽大的前后轮拱
- 多层空气动力学进气结构
- 碳纤维前唇、侧裙及尾部扩散结构
- 独立灯罩、内部透镜及 LED 灯组
- 具有真实胎纹、轮毂、制动盘与悬挂的车轮
- 深色曲面玻璃、驾驶舱和内部机械结构
- 微小面板接缝、紧固件及独立车身覆盖件
- 极具辨识度的橙红色灯光设计

主体采用深黑色金属漆、枪灰色钛合金、碳纤维和少量烧橙色机械部件。

变形后形成一台约 4.5 至 5.5 米高的敏捷型人形机甲。

身体比例修长，肩部宽阔，腰部紧凑，具有明确的胸腔、腹部机械结构、反向折叠装甲、复杂膝关节和富有力量感的机械双腿。

设计独特的机械面部，具有多层面甲、光学眼睛、活动式颊板和精密的头部传感器。

变形后的角色仍然必须能够清晰辨认出原来的跑车零件。

车头灯组可以成为胸部两侧的识别特征，前轮转移到肩部外侧，后轮整合进小腿，车门经过多次翻折形成背部装甲，车顶与风挡组成胸背部中央保护结构，底盘展开形成机械骨架和四肢。

请保持造型原创，设计具有独立辨识度的零件分配与变形方案。

角色性格敏捷、自信、冷静，动作具有速度感和精确性。

02 — TITAN
重型工程运输车 / 工业机械巨人

载具形态是一台具有八个大型车轮的未来重型矿区工程运输车。

拥有巨大的轮胎、厚重底盘、独立悬挂、工程驾驶舱、散热格栅、外露液压系统、复杂的金属框架和大型动力模块。

主要材质使用工业黄、暗灰铸钢、氧化金属、黑色橡胶和局部褪色的工程标识。

请表现长期在矿山、工业区和恶劣天气中工作留下的痕迹，包括：

- 装甲边缘的脱漆
- 金属表面的擦伤
- 轮胎和底盘上的泥土
- 液压系统附近的油污
- 螺栓与连接位置的轻微锈迹
- 大面积金属部件上的雨水和灰尘

变形后形成约 7 至 9 米高的重型机械巨人。

与 VORTEX 形成明显的结构差异。

TITAN 拥有极宽的肩膀、巨大前臂、厚重机械手掌、宽阔的脚部支撑结构、外露的液压活塞和大型背部动力系统。

变形过程强调力量、惯性和重量：

- 工程车底盘先通过支撑结构抬升。
- 前后悬挂解除锁止并向外展开。
- 大型车轮重新分配到肩部、背部和腿部。
- 底盘纵梁通过多级机械关节展开为双腿。
- 运输平台分段折叠，形成背部及胸部装甲。
- 液压缸推动上半身缓慢直立。
- 双脚完成接地后，身体重量逐渐转移到支撑腿。
- 最后肩部装甲和头部机械结构完成重型锁止。

每次落脚和大型部件锁定时，产生克制的地面震动、积水飞溅、沉重的机械冲击声与少量蒸汽释放。

角色性格沉稳、可靠、具有压倒性的工业力量感。

03 — SERAPH
双涵道垂直起降飞行器 / 翼型机甲

载具形态为一架原创的未来垂直起降高速飞行器。

拥有优雅的机身曲线、双涵道涡轮、可倾转发动机、折叠式机翼、透明驾驶舱、起落架与精密的航空机械结构。

采用珍珠白陶瓷涂层、银色钛合金、深蓝色玻璃、少量金色结构件及冰蓝色光学系统。

变形后成为一台具有机械羽翼的高机动人形机甲。

重点设计：

- 机翼沿多个实际铰链展开并形成层叠式机械羽翼。
- 机身侧面分离并折叠为上臂和肩部装甲。
- 起落架与机腹机械结构展开形成腿部和脚部。
- 双涵道涡轮通过旋转支架移动至背部两侧。
- 飞行器驾驶舱整合为透明胸部结构。
- 尾部结构重新组合成为背部平衡翼。
- 头部拥有细腻、优雅且具备航空工业特征的机械造型。

羽翼需要有真实的厚度、独立的结构层次和逐级展开的机械运动。

请重点表现涡轮叶片旋转、减速、角度调整、空气扰动、薄雾被气流推开、地面积水受到气流吹动的效果。

SERAPH 可以具有一段从悬浮状态缓慢展开机翼、完成变形并落地的独特演出。

整体气质轻盈、优雅、精密，与重型工程机甲形成强烈对比。

04 — ONYX
未来概念摩托车 / 仿生机械黑豹

这台机甲请突破传统人形机器人的设计思路。

载具形态是一辆低重心、长轴距、宽轮胎的未来概念摩托车。

采用深色碳纤维、黑钛金属、紫黑渐变涂层、少量暗紫色和冷白色光学元件。

变形后成为一只具有真实四足动物解剖逻辑的机械黑豹。

请重点研究真实大型猫科动物的骨骼比例、肩胛运动、脊柱弯曲、足部结构与行走姿态。

设计具有：

- 多节机械脊柱
- 可滑动的肩胛骨结构
- 富有弹性的机械四肢
- 可独立活动的机械脚趾
- 由许多连续金属结构构成的尾巴
- 可调整方向的头部传感器
- 狭长锐利的光学眼睛
- 层叠式背部装甲
- 随脊柱弯曲自然滑动的碳纤维覆盖件

变形时，摩托车中央车架展开成为脊柱，前后车轮与悬挂分别重新组合为前后肢的机械组件，侧面装甲向下展开，车尾拆分为具有连续关节的长尾，车头灯与传感器翻转组成机械兽首。

设计一段令人印象深刻的低伏变形动作。

变形完成后，机械黑豹缓慢伸展身体，调整肩胛和脊柱，尾巴轻微摆动，抬头观察摄影机，并向前踏出几步。

四足动画需要具有正确的触地顺序、重心变化和躯干协调，避免机械肢体在空中划动或脚底滑行。

【三、Blender 高品质硬表面建模】

当前机器已经安装 Blender，可以使用 Blender CLI、Python 脚本及可用的 Blender MCP 工具。

请将 Blender 作为本次项目主要的资产制作工具。

当前旧版机器人由代码生成，资产结构可以完全重建。

请采用专业的硬表面建模（Hard Surface Modeling）工作流程。

特别注意以下三个细节层级：

一级结构 — 远距离轮廓

- 角色身材比例
- 载具轮廓
- 装甲体块
- 重量分布
- 关节位置
- 不同型号的造型辨识度
- 机械生命体的姿态与性格

二级结构 — 中距离机械细节

- 装甲分件与面板接缝
- 多层机械骨架
- 液压活塞、连杆和伸缩结构
- 涡轮、传动轴、齿轮与轴承
- 散热格栅与百叶窗
- 独立悬挂及减震器
- 执行器和关节外壳
- 电缆、软管与走线夹具
- 机械锁扣及面板连接结构

三级结构 — 近距离微观细节

- 内六角螺丝与紧固件
- 精密倒角和切削痕迹
- 焊缝与铸造纹理
- 金属拉丝
- 碳纤维织物纹理
- 激光刻印
- 编号、维护标识和警示贴花
- 细小划痕、指纹、灰尘和油迹
- 橡胶密封件
- 玻璃内部的光学镜片和传感器

请遵循真实机械设计的逻辑。每一个重要结构应具有明确的连接方式、活动方向、空间余量和视觉用途。

避免使用大量随机的小方块、随机管道与装饰零件制造虚假的信息密度。

充分使用 Blender 的倒角、布尔运算、镜像、阵列、曲线、几何节点、法线处理、高低模烘焙和实例化工作流程。

所有主要硬表面边缘需要具有合理倒角，使其能够在 HDR 环境中捕捉细腻高光。

保留完整的可编辑源文件、制作脚本、材质、UV、纹理、绑定、动画、零件层级和导出说明。

【四、变形动画系统 —— 整个作品最重要的部分】

请将机械变形动画作为本次重制的最高优先级。

我需要真正具有机械结构逻辑、可以从任何角度观察、能够逐帧检查和完全逆向播放的三维变形过程。

每台机甲都要拥有完整的载具形态、变形中间状态与机械生命体形态。

在正式制作高精度模型之前，先使用简化的机械分件完成运动学设计和变形验证。

请为每台机甲制定零件映射表。

明确每一个主要载具零件在变形后的归属位置、父子层级、旋转轴、移动方向和运动顺序。

例如：

- 左前轮 → 左肩机械组件
- 右前轮 → 右肩机械组件
- 左侧车门 → 左侧背部装甲
- 前部灯组 → 胸部光学识别组件
- 后部底盘 → 髋部及腿部支撑结构
- 车顶与风挡 → 中央胸背保护装甲

根据实际的造型与机械布局确定最终映射。

必须遵守以下原则：

1. 同一套真实三维零件完成主要变形。

2. 保持主要零件的连续性和可追踪性。

3. 禁止通过两个独立模型的透明度交叉淡入淡出实现变形。

4. 禁止通过突然隐藏整个载具并显示机器人来制造变形假象。

5. 禁止通过不合理的整体缩放，将大量零件缩小至不可见后重新出现。

6. 禁止通过大量烟雾、闪光、快速切镜或镜头遮挡掩盖错误的零件运动。

7. 零件必须围绕合理的铰链、轴心、滑轨、伸缩结构或机械连接点运动。

8. 允许真实的嵌套结构、装甲滑动、伸缩套筒、多级折叠和部分内部结构的显露与遮蔽。

9. 注意零件运动路径之间的碰撞，避免明显穿模、脱离骨架、突然断开和错误重叠。

10. 变形过程中保持合理的重量分布与地面支撑。机器人不能无缘无故漂浮起来。

建议每台机甲具有数十至上百个独立可动的机械组件。根据实际结构需求确定数量，优先保证运动质量。

建议使用 Blender 动画、骨骼、分层刚性零件、机械约束和 Three.js 程序化动画相结合的方式。

实现统一的归一化机械变形时间轴 t ∈ [0, 1]。

t = 0 表示完整载具形态。
t = 1 表示完整机甲形态。

任何时刻都能够直接根据 t 计算或采样出精确状态。

支持：

- 正向变形
- 逆向变形
- 任意时刻暂停
- 任意时间点拖动
- 逐帧前进和后退
- 0.1x、0.25x、0.5x、1x、2x 播放速度
- 重复循环
- 直接跳转到指定机械阶段
- 从中间状态立即改变播放方向
- 保持当前姿态自由旋转观察

完整变形建议持续约 6 至 12 秒，根据机甲性格调整。

以 VORTEX 为例，设计以下具有机械因果关系的动作节奏：

0% — 10%
电源唤醒。车灯亮起，悬挂轻微下沉，内部机械启动，装甲锁扣依次释放。

10% — 25%
外部车身面板分离，车门错位展开，轮拱向外移动，内部精密骨架开始显露。

25% — 45%
前后轮组重新定位，底盘分段展开，腿部机械结构伸出，脚部支撑开始形成。

45% — 65%
腿部接地承担重量，髋部及脊柱结构展开，机械身体从低姿态逐渐站立。

65% — 82%
肩部展开，双臂从折叠状态释放，机械手掌与手指逐节展开，胸部装甲重新组合。

82% — 95%
头部从保护结构内升起，多层面甲依次闭合，背部装甲折叠至最终位置。

95% — 100%
最后的机械锁扣闭合，眼部光学系统亮起，机甲完成站姿调整，产生一次富有重量感的最终动作。

请避免所有零件同时使用相同的缓动曲线。

变形中应有明显的节奏变化：

快速解锁、短暂停顿、液压推进、机械翻转、惯性减速、硬限位锁止、细微回弹和后续稳定。

大型机械组件与小型面板具有不同的加速度、速度与延迟。

液压活塞应根据两个真实连接点动态伸缩，连杆应跟随关节运动，线缆需要随着机械运动发生自然弯曲。

请让整个过程即使降低至 0.1 倍速度观看，也具有极高的机械观赏价值。

【五、电影级工业机库场景】

彻底重建当前简单的机器人实验室与圆形展示台。

场景设定为深夜暴雨过后的一座大型海岸工业测试机库。

整个空间具有真实的建筑尺度和巨大纵深，能够容纳多台数米高的机械生命体。

请重点构建：

- 巨大的钢结构屋架与承重梁
- 具有复杂轨道结构的桥式起重机
- 悬挂的吊钩、钢缆与机械维护装置
- 大型滑动式机库门
- 多层工业检修平台、楼梯、栏杆与猫道
- 大型通风管道、风扇和散热设备
- 成排的工业灯具、检修灯和黄色警示灯
- 带有编号和磨损痕迹的金属墙面
- 精密的地面机械接口、排水沟和检修盖板
- 带有轮胎印、磨损、机油和划痕的工业混凝土地面
- 小型维修车辆、工具柜、运输箱和移动照明设备
- 适当布置用于体现尺度的舱门、楼梯和工业设施

机库门外能够看到雨后的海港、远处的城市灯光、工业设施轮廓及尚未完全散去的低云。

地面被雨水打湿，存在大小不规则的浅水洼、薄水膜和部分干燥区域。

重点表现机甲、车辆灯光、顶部工业灯和机库门外冷色天空在湿润地面上形成的真实动态倒影。

机甲脚部落下、车辆移动或涡轮产生气流时，附近的积水能够产生涟漪、飞溅和扰动。

整体氛围应该具有黑暗、厚重、安静的工业空间感，同时拥有足够的照明来辨识复杂的机械结构。

不要让环境过度亮丽或杂乱，以免抢夺机甲主体的视觉焦点。

【六、HDR 全局光照与真实金属材质】

请采用高品质线性 HDR 渲染管线。

重点研究和实现：

- HDR 环境光照与真实环境反射
- 烘焙全局光照和多次漫反射反弹光
- 自定义光照探针或辐照度体积
- 大型工业面积光源与条形灯反射
- 动态阴影和接触阴影
- 高质量环境遮蔽
- 实时平面反射或合理的混合反射方案
- 粗糙度感知的反射模糊
- 体积雾与穿过机库的工业光束
- 局部动态发光元件对周围物体的实际照明
- 高动态范围曝光与电影感色调映射

允许采用 Blender Cycles 预计算静态环境光照、烘焙 Lightmap、反射探针、动态阴影和 WebGL 2 实时 Shader 相结合的方案。

请充分利用真实的金属材质差异。

至少精细制作：

- 多层汽车金属漆与透明清漆
- 拉丝铝合金
- 抛光不锈钢
- 深色钛合金
- 阳极氧化金属
- 碳纤维复合材料
- 铸铁与粗糙工业金属
- 陶瓷复合装甲
- 轮胎橡胶
- 深色曲面玻璃
- 透明光学镜片
- 油污、灰尘与湿润金属表面

每类材质具有合理的 Base Color、Metalness、Roughness、Normal、AO 以及必要的 Clearcoat、Anisotropy 等参数。

通过程序化纹理、手工贴图及 Blender 烘焙实现微小划痕、金属加工纹理、局部磨损、积灰、边缘露底和雨水残留。

避免所有金属具有相同的灰色、相同光泽和相同粗糙度。

尤其注意金属外观很大程度上取决于周围环境反射。

请在摄影机实际观看角度下设计大型矩形灯、顶部条形灯以及冷暖轮廓光，使装甲边缘、复杂曲面和高反射金属能够呈现丰富的高光变化。

希望最终达到高品质汽车广告、硬表面产品渲染和电影级机械角色的材质表现。

【七、电影摄影与后期处理】

请将相机设计为整个体验的重要组成部分。

提供至少以下四种观看模式。

1. CINEMATIC / 电影演出

为每台机甲独立设计一套具有电影叙事感的变形镜头。

从载具低角度特写开始，经过轮胎、车灯、金属接缝、机械解锁、内部结构、躯干展开、头部激活，最后来到具有压迫感的全身英雄镜头。

镜头运动需要具有惯性、速度变化和明确的视觉重点。

2. ORBIT / 自由观察

允许玩家通过鼠标和触摸操作进行 360 度自由环绕、俯仰、缩放和适当平移。

变形过程中也允许自由观察。

不需要播放完动画才能操作摄影机。

3. ENGINEERING / 机械结构观察

提供稳定的三分之四视角和较少的摄影机运动。

允许用户以固定镜头观看整个变形过程，检查每一件装甲、关节和机械组件的运动路径。

可以切换正面、侧面、背面、顶部以及接近正交的工程观察视图。

4. MACRO / 微距特写

聚焦机甲眼睛、复杂头部结构、轮毂、悬挂、机械手掌、活塞、装甲接缝、涡轮叶片和能源模块等位置。

使用适当的浅景深和精确对焦，表现微小金属划痕、材质差异和机械细节。

请提供以下克制的摄影效果：

- 自动曝光与平滑曝光适应
- 真实镜头景深
- 基于运动速度的适度运动模糊
- 高亮区域的 Bloom 和 Glare
- 轻微镜头畸变
- 细微色散
- 暗角
- 电影颗粒
- 大型机械落地和锁止时短暂的镜头震动

请始终保留一个可以关闭电影特效、完整观察机械结构的模式。

重要变形过程禁止完全依赖快速切镜。

每台机甲都必须能够在一个不切换的固定镜头中完成连续、清晰且具有说服力的完整变形。

【八、环境反馈与视觉特效】

请为不同类型的机械运动制作具有因果关系的环境反馈。

例如：

- 面板解锁时短暂释放少量冷凝气体
- 液压装置运动产生的微小油膜高光
- 轮胎压过积水形成的细小飞溅
- 脚部落地时向外扩散的水波
- 涡轮启动时吹动悬浮尘埃和地面薄雾
- 机甲高速旋转部件产生的空气扰动
- 机库顶部落下的少量水滴
- 机械内部照明依次点亮
- 车辆尾灯逐渐重新组合成机甲背部识别灯
- 光学眼睛启动后照亮周围的面甲结构
- 巨大机械运动带动周围线缆轻微摆动

所有粒子、烟雾、泛光和镜头震动都必须服务于真实的机械运动。

禁止将大量闪光、能量爆炸或粒子特效作为主要视觉表现手段。

【九、交互式机械博物馆功能】

请在电影级变形体验之外，提供真正值得反复探索的机械交互功能。

A. 机甲选择

提供四台机甲精美的选择界面。

每台机甲具有原创型号编号、代号、载具轮廓、完成形态缩略图、身高、机械特点和简短的背景介绍。

切换机甲时可以通过具有真实机械感的机库调度、照明变化和摄影机运动完成过渡。

B. TRANSFORM / 双向变形

整个页面最重要的交互按钮。

用户可以随时启动变形、暂停、继续、倒放和重新播放。

C. 连续机械时间轴

允许像视频剪辑软件一样精确地拖动机械变形过程。

时间轴上标记不同的机械阶段，例如：

- Unlock
- Deploy
- Articulate
- Align
- Lock
- Activate

拖动时所有机械部件必须立即与当前时间对应。

D. EXPLODED VIEW / 爆炸拆解视图

重新设计旧版的拆解功能。

提供多层机械拆解：

- 外部车身与装甲
- 次级支撑框架
- 关节与动力执行器
- 内部机械骨架
- 能源和控制模块

使用连续滑块控制拆解程度。

各个部件沿合理方向分离，保持原始连接关系的可读性。

点选任意重要机械部件后，可以聚焦该部件，并显示简洁的名称、功能和结构说明。

E. PART TRACKING / 零件追踪

这是本次作品独特且重要的交互功能。

用户可以在载具形态中选择一个零件，例如左前轮、车门或头灯。

随后播放变形。

被选择的零件在整个变形过程中保持细腻的轮廓高亮，摄影机可以选择性跟随它，用户能够亲眼看到它最终变成机甲身体的哪个部分。

例如点击跑车的车轮，观看它经过解锁、翻转、移动和锁止，最终成为肩部结构的一部分。

每台机甲至少有若干具有代表性的可追踪机械组件。

F. STUDIO / 材质与灯光展示

允许用户切换几个经过精心设计的外观预设，例如：

- Original Finish
- Obsidian Black
- Brushed Titanium
- Pearl Ceramic
- Industrial Weathering

提供不同灯光环境，例如：

- Rainy Hangar
- Automotive Studio
- Daylight Inspection

不同外观需要具有真实材质变化，同时保留各个角色的设计身份。

G. PHOTO MODE / 摄影模式

隐藏 UI，自由调整摄影机、焦距、景深、对焦点、曝光和构图。

支持导出高质量 4K PNG 截图。

H. SHOWREEL / 自动展演

提供一段约 45 至 90 秒的自动展演模式。

以具有电影感的镜头依次展示四台原创机甲及其代表性变形动作。

展演结束后可以回到自由观察模式。

整个展演使用实际 Three.js 3D 场景实时渲染，用户可以随时退出或接管摄影机。

【十、UI 与视觉设计】

请彻底重新设计旧版 Aster Robotics Lab 的界面。

整个产品的设计语言应具有高级工业设计、未来汽车配置器、精密机械控制系统和电影级互动展览的气质。

采用深炭灰、黑色、冷白色和克制的橙红色作为主要 UI 色彩。

不同机甲可以拥有自己的局部强调色。

使用高质量的现代无衬线字体、精致的等宽数字、细小技术标识、简洁图标、精确间距与清晰的信息层级。

整个 3D 场景尽可能铺满视口。

默认状态下机甲本体应占据画面绝大部分视觉空间，并确保完整轮廓不被 UI 遮挡。

建议布局：

左上角：
- ASTER / HANGAR 04
- 当前型号编号
- 当前机甲名称

右上角：
- 声音开关
- 摄影机控制
- 全屏
- 设置

左下角：
- 四台机甲的紧凑选择入口

底部中央：
- 醒目但精致的 TRANSFORM 主按钮
- 正向、反向、暂停和速度控制
- 可拖动的机械时间轴

右侧按需展开：
- 机械拆解
- 零件信息
- 视角预设
- 材质与灯光选项

用户停止操作后，非必要 UI 自动淡出。

避免大面积侧边栏、无意义的参数堆砌、大量悬浮卡片、过多解释文案、夸张的赛博朋克霓虹线框和占据大量面积的网页标题。

不要强制用户先完成初始化和诊断任务才能体验核心变形功能。

进入页面后应该能够立即看到高品质机甲，并通过一次点击启动完整的变形演出。

移动端重新设计竖屏构图、机甲选择器和底部时间轴，提供友好的触摸操作与全屏体验。

同时更新 Portal 首页第 04 个案例的名称、介绍、标签与预览图。

使用最终真实浏览器场景的高质量截图作为封面，保持首页的轻量加载。

【十一、机械声音设计】

机械变形的声音是整个体验的重要部分。

请制作原创的程序化机械音效，或使用允许公开分发的合法音频资产。

为不同机械动作匹配不同层次的声音：

- 电力系统唤醒
- 机械锁扣释放
- 电机加速
- 液压活塞伸缩
- 金属面板滑动
- 精密齿轮传动
- 大型关节旋转
- 涡轮启动和减速
- 金属结构最终咬合
- 重型脚步接地
- 低频机械共振
- 机库环境混响与远处雨声

VORTEX 的机械声音更加快速、精密。

TITAN 具有沉重的低频、液压与金属撞击。

SERAPH 具有涡轮、气流和细腻的高频机械声音。

ONYX 具有快速、克制、类似精密仿生机械的关节声音。

音效应与动画事件和时间轴同步。

暂停、倒放、拖动时间轴与切换角色时，正确处理持续音效和一次性机械事件，避免声音重复触发或残留。

音频由用户主动开启，允许独立调节和静音。

【十二、开发流程与并行制作】

这次任务属于高难度 3D 角色制作、机械工程动画与实时渲染项目。

请充分投入时间进行模型制作、外观开发、动画设计和反复验证，不要满足于第一版能够运行的结果。

第一阶段 — 研究与设计

1. 读取 AGENTS.md、.x/README.md、.x/design.md 和 .x/assets.md。
2. 检查现有 experience-robot 工程及其他案例中已经验证的渲染技术。
3. 参考 experience-after-rain 中适合本场景的 HDR、反射、曝光和后期处理实现。
4. 启动当前旧版，在桌面端和移动端截图，记录重制前画面作为对照。
5. 主动获取高品质视觉参考图并使用视觉理解工具研究。

重点研究：

- 电影级机械生命体概念设计
- 高品质原创硬表面机甲作品
- 超级跑车真实机械结构与汽车广告摄影
- 工程矿用车辆和大型液压机械
- 双涵道垂直起降飞行器
- 四足仿生机器人及猫科动物运动
- 高端钟表与工业设备的精密装配动画
- 巨型工业机库与航空维护设施
- 潮湿地面反射和夜间工业照明

建立统一的视觉参考、美术目标、尺度规范、材质规范和机械设计原则。

第二阶段 — 运动学原型

先完成 VORTEX 的简化载具与机甲造型。

在 Blender 和 Three.js 中验证完整的变形结构、零件归属、运动轴心、路径、脚部接触和逆向播放。

在运动学原型通过后，再投入大量时间完成高精度硬表面建模。

请不要在尚未确定变形逻辑时先制作两套无法互相转换的精细模型。

第三阶段 — 旗舰机甲外观开发

优先完成 VORTEX 的完整高品质版本，包括：

- 精细载具模型
- 机械生命体模型
- 真实双向变形
- PBR 材质
- 工业机库
- HDR 灯光
- 湿润地面反射
- 英雄镜头
- 机械音效
- 核心时间轴交互

建议在 Blender Cycles 中渲染高品质目标效果作为美术参照，并不断改善 Three.js 的实时渲染结果。

第四阶段 — 其他机甲制作

在旗舰机甲确定视觉标准与动画架构后，完成 TITAN、SERAPH 和 ONYX。

不同机甲可以共享基础动画框架、机械零件库、材质系统和渲染管线，但主要模型、变形拓扑和运动编排必须独立制作。

不得以简陋占位模型、低品质换色模型或静态模型充当其他机甲。

第五阶段 — 并行协作

如果新会话支持并允许使用子代理，请充分发挥并行开发能力。

建议合理分配：

- VORTEX 高精度硬表面建模与变形运动学
- TITAN 重型机械结构及工程载具建模
- SERAPH 飞行器、涡轮、机械翼及变形动画
- ONYX 四足机械生物结构与仿生动画
- 工业机库资产、环境纹理与地面材质
- HDR 全局光照、反射、体积雾与后期处理
- 动画时间轴、交互系统、UI、音效及自动化测试

根据实际可用的并行数量分批执行。

主代理负责整体美术指导、统一资产规范、机械接口、零件命名、动画系统、最终集成与视觉质量验收。

【十三、性能与工程质量】

目标是在现代桌面浏览器中实现流畅的实时机械变形和高品质观察体验，同时向移动设备提供合理的质量降级。

请采用：

- 优化后的 GLB 运行时模型
- 按机甲分包和按需加载
- LOD 与合理的三角形预算
- 重复零件实例化
- 高低模法线烘焙
- KTX2 或其他适用的纹理压缩方案
- 按活动组件划分的静态几何合并
- 合理的 Draw Call 管理
- 自适应像素比与阴影分辨率
- 材质和 Shader 预编译
- 合理的 GPU 内存管理
- 机甲切换时的资源释放
- 可配置的 High、Balanced、Performance 画质模式

优先加载默认旗舰角色，其他机甲根据实际需要加载。

记录每台机甲的模型体积、纹理体积、三角形数量、Draw Call、GPU 资源和实际渲染性能。

针对软件 WebGL 环境、集成显卡、独立显卡和移动设备分别评估能力。未经实际测试，不要虚报性能数据。

【十四、强制视觉验证与动画验收】

请不要只编写代码，也不要仅凭 Blender 的离线渲染结果判断最终质量。

必须将模型导入实际 Three.js 场景，在浏览器中运行和操作。

对每一台机甲至少检查以下状态：

- 完整载具形态
- 10% 变形状态
- 25% 变形状态
- 50% 变形状态
- 75% 变形状态
- 90% 变形状态
- 完整机甲形态
- 机械拆解状态
- 逆向变形状态
- 近距离机械细节

从正面、侧面、背面、顶部、低角度及四分之三视角进行观察。

特别检查：

- 载具是否具有高品质汽车或机械产品的可信度
- 机甲是否拥有独立且具有力量感的轮廓
- 是否存在未经设计的空洞和孤立零件
- 零件是否穿过彼此
- 是否存在突然消失、出现或不合理缩放
- 轮胎、玻璃、装甲和骨架能否在变形过程中被追踪
- 液压活塞、关节和线缆是否正确连接
- 脚部是否接地
- 四足运动是否具有正确重心
- 机械结构是否缺乏粗糙度和材质层次
- 动态反射是否与机甲运动同步
- 光照是否过曝、欠曝或遮蔽重要结构
- 是否存在过强 Bloom 和过度特效
- 时间轴快速拖动是否出现错误状态
- 暂停、倒放和反复切换机甲是否稳定
- 移动端是否能够看清主体和完成核心交互

建议编写自动化验证脚本，采样变形时间轴上的机械组件位置、旋转、包围盒及关键约束。

对于关键运动组件进行碰撞和连续性检查，并结合实际多角度截图进行视觉复核。

使用实际浏览器连续播放和慢速播放观察变形动画，反复进行外观开发（Look Development），持续修复问题。

【十五、工程与交付要求】

- 在现有 packages/experience-robot 中完成重制。
- 保留案例编号 04 和 /experiences/robot 路由。
- 可以将案例名称升级为 ASTER — HANGAR 04。
- 更新 Portal、根目录 README 和案例介绍。
- 旧版实验室初始化与诊断逻辑可以移除或重构，不需要为兼容旧设计牺牲新体验。
- 保留并升级有价值的拆解、自由观察、暂停、恢复和图形错误处理能力。
- 为新的变形状态机、时间轴、反向播放、机甲切换和零件追踪编写专项测试。
- 兼容 /threejs-x-space/ GitHub Pages 基础路径。
- 工程代码、注释、公开文档及界面统一使用英文。
- 所有角色、载具、机械、纹理和音频资产均需要能够合法分发于 MIT 许可的公开仓库。
- 禁止直接复制现有影视角色模型、游戏资产、品牌标志及未经许可的第三方资源。
- Blender 源文件、生成脚本、运动学说明、机械零件映射表、材质制作说明及优化后的 GLB 保存在所属案例中。
- 继续遵循仓库对于源文件、运行时资产和压缩优化的约定。
- 将本次完整重制需求的忠实英文翻译保存至 packages/experience-robot/docs/remaster-prompt.md，并从 README 链接。
- 在桌面端、390 × 844 手机竖屏及手机横屏进行实际浏览器验证。
- 执行 pnpm --filter @threejs-x-space/experience-robot test。
- 执行 pnpm build、pnpm lint 和 pnpm typecheck。
- 未经用户明确授权，不要 commit、push 或部署。

最终请提供：

1. 重制前后的直观画面对比。
2. 四台机甲各自的完整载具与机甲形态截图。
3. 多张机械变形中间状态截图。
4. 高质量机械零件和面部特写。
5. 机械拆解与零件追踪功能截图。
6. 一段展示四台机甲完整变形过程的浏览器实景录制视频。
7. 至少一段固定镜头、无剪辑、低速播放的完整变形视频，用于检查机械运动的真实性。
8. 完整的项目源码、Blender 可编辑资产和制作说明。
9. 真实的测试结果、性能数据和仍然存在的限制。

【最终验收目标】

当用户第一次打开这个案例时，第一眼应该被电影级工业机库与具有真实金属材质的机械造物吸引。

当用户按下 TRANSFORM 时，应该被精密、复杂、具有重量感且真实可追踪的机械变形过程震撼。

当用户暂停动画、旋转到背面、靠近某个关节，甚至将时间轴拖动到任意一个中间状态时，仍然应该能够看到完整、可信、经过精心设计的三维机械结构。

即使关闭所有粒子特效、Bloom、镜头震动、运动模糊和电影运镜，仅仅使用一个固定摄影机观察机械模型本身，整个变形过程依然应该足够精彩。

请以此作为本次重制最重要的质量标准。

充分使用可用的开发时间、Blender 建模能力、浏览器视觉理解工具和并行开发能力，将这个案例打磨到足以作为独立科幻机械作品集、电影级实时机械特效演示和高品质 Three.js 代表作的程度。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
# ASTER — HANGAR 04 remaster request

Please thoroughly redesign and remake experience 04 in the current `threejs-x-space` project, `/experiences/robot` (Aster Robotics Lab).

I am completely dissatisfied with the quality of the models, mechanical complexity, visual effects, animation, scene design and interactions in the current experience.
You may discard the entire existing implementation and redesign the product concept, robots, scene, animation system, rendering pipeline, cameras, UI and interaction logic.

Use Three.js, React Three Fiber, Blender, custom GLSL shaders and HDR-capable global illumination (indirect and bounced light). Write all the code needed to run a fully interactive, real-time 3D work in the browser, with the quality of mechanical effects seen in top science fiction films, an exceptionally high density of mechanical detail, physically realistic materials and spectacular transformation animation.

I suggest the following name for this remake.

**ASTER — HANGAR 04**

*Transformable Machines*

The aim is to make this one of the most visually striking experiences in all of `threejs-x-space`, with some of the project's most intricate mechanical modeling and most spectacular animation.

## 1. Core concept and art direction

Study mechanical life-form transformation effects in big-budget science fiction films, high-end automotive commercial cinematography, aerospace industrial design, precision mechanical assembly and outstanding hard-surface modeling.

Pay special attention to sequences like those in *Transformers*, in which vehicles turn into enormous mechanical life forms. Study their mechanical complexity, continuous motion, interplay of parts, sense of metallic weight and scale, and cinematic camera work.
Create original mechs, vehicles, faces, insignia and worldbuilding. Give the designs their own silhouettes, proportions, armor styling and mechanical construction.

The moment someone opens the page, I want them to see an enormous machine with extraordinary detail, an imposing presence and a tangible sense of physical substance.

Users should be able to choose different mechs and experience the full transformation from vehicle to mechanical life form. They should also be able to reverse it, watch in slow motion, pause, rotate freely to inspect the model, scrub the timeline frame by frame, and take the armor apart to examine the internal structure.

The entire work should have the visual polish of a high-end science fiction film trailer, a premier automotive launch and an exhibition of industrial mechanical art.

Avoid generic low-poly robots, assemblies of simple geometric primitives, cheap plastic toys, children's cartoon robots, armored humanoids with no underlying machinery, excessive glowing lines and stock science fiction dashboard templates.
Devote most of your effort to the models, mechanical construction, transformation animation, lighting, materials and cinematography.

## 2. A roster of distinct mechs

Design and build at least four original transforming mechs with striking differences between them.
Each mech needs its own vehicle form, complete transformed form, mechanical skeleton, transformation path, materials, movement style and signature sequence.
Do not pass off changes to the color, head and a few armor panels as different models.

### 01 — VORTEX

**High-speed supercar / Agile humanoid mech**

This is the flagship character and the mech shown by default when the page opens.

The vehicle form is an original, low-slung, wide-bodied supercar of the future with a strongly aerodynamic design.
Draw on the industrial design of high-performance endurance racers, carbon-fiber supercars and futuristic electric prototypes.

Give particular attention to these features.

- Taut, flowing body surfaces
- Broad front and rear wheel arches
- Multilayer aerodynamic intake structures
- A front lip, side skirts and rear diffuser made of carbon fiber
- Separate lamp covers, internal lenses and LED clusters
- Wheels with realistic tire tread, hubs, brake discs and suspension
- Dark curved glazing, a cockpit and internal mechanical structures
- Fine panel seams, fasteners and individual body panels
- A highly distinctive orange-red lighting design

The main finishes are deep black metallic paint, gunmetal-gray titanium alloy, carbon fiber and a small number of burnt-orange mechanical components.

The car transforms into an agile humanoid mech roughly 4.5 to 5.5 meters tall.
Give it long, lean proportions, broad shoulders, a compact waist, a well-defined rib cage, visible abdominal machinery, reverse-folding armor, complex knee joints and powerful mechanical legs.

Design a distinctive mechanical face with a multilayer faceplate, optical eyes, movable cheek plates and precision head sensors.

The original car parts must remain clearly recognizable in the transformed character.
The headlight clusters could become identifying features on either side of the chest. The front wheels could move to the outsides of the shoulders, the rear wheels could integrate into the lower legs, and the doors could fold several times to form back armor. The roof and windshield could form a central protective structure across the chest and back, while the chassis unfolds into the mechanical skeleton and limbs.
Keep the design original. Develop a distinctive way of assigning parts and carrying out the transformation.

The character is agile, confident and composed, moving with speed and precision.

### 02 — TITAN

**Heavy construction hauler / Industrial mechanical giant**

The vehicle form is a futuristic heavy-duty mining hauler with eight large wheels.

Give it huge tires, a massive chassis, independent suspension, an industrial cab, cooling grilles, exposed hydraulics, a complex metal frame and large power modules.

Use industrial yellow, dark gray cast steel, oxidized metal, black rubber and partially faded industrial markings as the main finishes.

Show the effects of long service in mines, industrial areas and harsh weather.

- Chipped paint along armor edges
- Scuffs on metal surfaces
- Mud on the tires and chassis
- Oil stains around the hydraulics
- Light rust on bolts and connections
- Rainwater and dust across large metal parts

The vehicle transforms into a heavy mechanical giant roughly 7 to 9 meters tall.

Make its construction clearly different from VORTEX.
TITAN has exceptionally broad shoulders, massive forearms, heavy mechanical hands, wide load-bearing feet, exposed hydraulic pistons and a large power system on its back.

Emphasize power, inertia and weight throughout the transformation.

- Supports lift the vehicle chassis first.
- The front and rear suspension unlock and spread outward.
- The large wheels redistribute to the shoulders, back and legs.
- The longitudinal chassis rails unfold through multiple stages of mechanical joints to form the legs.
- The load bed folds in sections to form back and chest armor.
- Hydraulic cylinders slowly bring the upper body upright.
- Once both feet touch down, the body's weight shifts gradually onto the supporting legs.
- A final heavy locking action secures the shoulder armor and head mechanisms.

Each footfall and each large component locking into place should cause a restrained ground tremor, splashes of standing water, a heavy mechanical impact sound and a small release of steam.

The character is steady and dependable, with an overwhelming sense of industrial power.

### 03 — SERAPH

**Twin-ducted-fan VTOL aircraft / Winged mech**

The vehicle form is an original futuristic high-speed aircraft capable of vertical takeoff and landing.

Give it an elegantly curved fuselage, twin ducted turbines, tilting engines, folding wings, a transparent cockpit, landing gear and precision aerospace mechanisms.

Use a pearl-white ceramic coating, silver titanium alloy, deep blue glass, a few gold structural parts and ice-blue optics.
It transforms into a highly maneuverable humanoid mech with mechanical wings.

Give the following elements particular attention.

- The wings unfold on multiple actual hinges to form layers of mechanical feathers.
- The sides of the fuselage separate and fold into the upper arms and shoulder armor.
- The landing gear and machinery under the fuselage unfold to form the legs and feet.
- Rotating brackets carry the twin ducted turbines to either side of the back.
- The aircraft cockpit becomes a transparent chest structure.
- The tail assembly reconfigures into stabilizing wings on the back.
- Give the head a refined, elegant mechanical design that clearly evokes aerospace engineering.

The wings and feathers need real thickness, distinct structural layers and mechanical motion that unfolds progressively.

Emphasize the spinning turbine blades, their deceleration and angle adjustments, the disturbance of the air, mist pushed aside by the airflow, and standing water blowing across the ground.

SERAPH could have a signature sequence in which it slowly spreads its wings while hovering, completes the transformation and lands.

Its overall character should be light, graceful and precise, in strong contrast to the heavy construction mech.

### 04 — ONYX

**Futuristic concept motorcycle / Biomimetic mechanical black panther**

Take this mech beyond conventional humanoid robot design.

The vehicle form is a futuristic concept motorcycle with a low center of gravity, a long wheelbase and wide tires.

Use dark carbon fiber, black titanium, a violet-to-black gradient finish, and a few dark purple and cool white optical elements.
The motorcycle transforms into a mechanical black panther with anatomically credible quadrupedal construction.
Carefully study the skeletal proportions, shoulder-blade motion, spinal flexion, paw structure and gait of real big cats.

Include all of these features.

- A segmented mechanical spine
- Sliding shoulder blades
- Springy mechanical limbs
- Independently moving mechanical toes
- A tail made up of many consecutive metal links
- Head sensors with adjustable aim
- Narrow, sharp optical eyes
- Layered back armor
- Carbon-fiber panels that slide naturally as the spine bends

During transformation, the motorcycle's central frame unfolds into the spine. The front and rear wheels and suspension reconfigure into the mechanical assemblies of the forelimbs and hindlimbs respectively. The side armor unfolds downward, the rear of the motorcycle divides into a long articulated tail, and the headlights and sensors flip over to form the mechanical animal's head.

Design a memorable transformation in a low crouch.
Once transformed, the mechanical panther slowly stretches, adjusts its shoulder blades and spine, gently sways its tail, raises its head to study the camera and takes several steps forward.
The quadruped animation must have the right sequence of ground contacts, weight shifts and torso coordination. Avoid limbs paddling in the air or paws sliding along the ground.

## 3. High-quality hard-surface modeling in Blender

Blender is already installed on this machine. You may use the Blender CLI, Python scripts and any available Blender MCP tools.
Make Blender the primary asset creation tool for this project.

The old robot was generated in code. You may rebuild the asset structure from scratch.
Use a professional hard-surface modeling workflow.

Pay particular attention to three levels of detail.

### Primary forms — Silhouette at a distance

- Character proportions
- Vehicle silhouette
- Main armor masses
- Weight distribution
- Joint placement
- Distinctive shapes that identify each model
- The posture and personality of each mechanical life form

### Secondary forms — Mechanical detail at medium range

- Separate armor components and panel seams
- Multilayer mechanical skeletons
- Hydraulic pistons, linkages and telescoping structures
- Turbines, drive shafts, gears and bearings
- Cooling grilles and louvers
- Independent suspension and shock absorbers
- Actuators and joint housings
- Cables, hoses and routing clamps
- Mechanical latches and panel connections

### Tertiary forms — Fine detail at close range

- Hex socket screws and fasteners
- Precision bevels and machining marks
- Weld seams and cast surface textures
- Brushed metal
- Woven carbon-fiber texture
- Laser engraving
- Numbers, maintenance markings and warning decals
- Fine scratches, fingerprints, dust and oil traces
- Rubber seals
- Optical lenses and sensors behind glass

Follow real mechanical design principles. Every important structure should have a clear means of attachment, direction of movement, room to move and visual purpose.
Avoid faking complexity with large numbers of random little blocks, arbitrary pipes and decorative parts.

Make full use of Blender's workflows for bevels, booleans, mirroring, arrays, curves, Geometry Nodes, normal editing, high-to-low-poly baking and instancing.

All major hard-surface edges need appropriate bevels to catch fine highlights in an HDR environment.
Preserve the complete editable source files, authoring scripts, materials, UVs, textures, rigs, animation, part hierarchies and export instructions.

## 4. The transformation animation system — The most important part of the entire work

Make mechanical transformation animation the highest priority of this remake.

I need a genuinely three-dimensional transformation with sound mechanical logic that can be viewed from any angle, inspected frame by frame and played entirely in reverse.
Each mech must have a complete vehicle form, intermediate transformation states and a complete mechanical life form.

Before making the high-detail models, finish the kinematic design and validate the transformation using simplified mechanical parts.

Create a part mapping table for each mech.
For each major vehicle part, identify its final destination, parent-child hierarchy, rotation axis, direction of travel and place in the motion sequence.

The following are examples of possible mappings.

- Left front wheel → left shoulder mechanism
- Right front wheel → right shoulder mechanism
- Left door → left back armor
- Front lamp cluster → optical identification assembly on the chest
- Rear chassis → hip and leg supports
- Roof and windshield → central protective armor across the chest and back

Determine the final mappings from the actual shapes and mechanical layout.

The following rules are mandatory.

1. Use the same set of real three-dimensional parts throughout the main transformation.

2. Preserve the continuity and trackability of major parts.

3. Do not create the transformation by cross-fading the opacity of two separate models.

4. Do not fake a transformation by abruptly hiding the entire vehicle and revealing the robot.

5. Do not use implausible overall scaling to shrink large numbers of parts out of sight and make them reappear.

6. Do not conceal incorrect part motion with heavy smoke, flashes, rapid cuts or obstructions in front of the camera.

7. Parts must move on plausible hinges, pivots, rails, telescoping mechanisms or mechanical connections.

8. Real nested structures, sliding armor, telescoping sleeves, multistage folds and partial exposure or concealment of internal structures are allowed.

9. Watch for collisions between moving parts. Avoid obvious clipping, parts separating from the skeleton, sudden disconnections and incorrect overlaps.

10. Maintain plausible weight distribution and ground support throughout the transformation. A robot must never float up without a reason.

I suggest giving each mech anywhere from a few dozen to more than a hundred independently movable mechanical assemblies. Choose the count to fit the structure and give motion quality priority.
I recommend combining Blender animation, bones, hierarchical rigid parts, mechanical constraints and procedural animation in Three.js.

Implement a common normalized transformation timeline with `t ∈ [0, 1]`.
`t = 0` is the complete vehicle.
`t = 1` is the complete mech.
At any time, it must be possible to compute or sample the precise state directly from `t`.

Support all of the following playback controls.

- Forward transformation
- Reverse transformation
- Pause at any moment
- Scrub to any point in time
- Step forward and backward frame by frame
- Playback at 0.1x, 0.25x, 0.5x, 1x and 2x speed
- Continuous looping
- Jump straight to a specified mechanical stage
- Immediately change direction from any intermediate state
- Freely orbit and inspect the current pose while holding it still

A complete transformation should ideally last about 6 to 12 seconds, adjusted to suit each mech's personality.

For VORTEX, for example, design a sequence in which each action has a mechanical cause and effect.

**0% — 10%**
Power up. The lights come on, the suspension settles slightly, internal machinery starts up and armor latches release in sequence.

**10% — 25%**
Exterior body panels separate, the doors shift out of alignment and open, the wheel arches move outward and the precision skeleton begins to show.

**25% — 45%**
The front and rear wheel assemblies reposition, the chassis unfolds in sections, leg mechanisms extend and the foot supports start to take shape.

**45% — 65%**
The legs make ground contact and take the load. The hips and spine unfold as the mechanical body gradually rises from a low stance.

**65% — 82%**
The shoulders spread, the folded arms release, the hands and fingers unfold joint by joint, and the chest armor reassembles.

**82% — 95%**
The head rises from its protective housing, layers of face armor close in sequence and the back armor folds into its final position.

**95% — 100%**
The last mechanical latches close, the optical eyes light up and the mech settles into its standing pose with a final movement that conveys real weight.

Avoid applying the same easing curve to all the parts at once.

The transformation should have clear changes of rhythm.
Use quick releases, brief pauses, hydraulic pushes, mechanical flips, inertial deceleration, locking against hard stops, slight rebounds and a final settling motion.
Large mechanical assemblies and small panels should differ in acceleration, speed and delay.

Hydraulic pistons should extend and retract dynamically between two real attachment points. Linkages should follow the joints and cables should bend naturally as the machinery moves.
Make the entire sequence mechanically fascinating to watch even at 0.1x speed.

## 5. A cinematic industrial hangar

Completely rebuild the current simple robotics lab and circular display platform.
Set the scene in a large coastal industrial test hangar late at night after a heavy rainstorm.
The space must have realistic architectural scale and enormous depth, with room for several mechanical life forms that each stand several meters tall.

Focus on building these features.

- Massive steel roof trusses and load-bearing beams
- An overhead bridge crane with a complex rail system
- Suspended hooks, steel cables and mechanical maintenance equipment
- Large sliding hangar doors
- Multiple levels of industrial service platforms, stairs, railings and catwalks
- Large ventilation ducts, fans and cooling equipment
- Rows of industrial lights, work lights and yellow warning lamps
- Numbered metal wall panels showing signs of wear
- Precision mechanical interfaces in the floor, drainage channels and access covers
- Industrial concrete flooring marked by tire tracks, wear, engine oil and scratches
- Small maintenance vehicles, tool cabinets, shipping crates and mobile lighting equipment
- Hatches, stairways and industrial fixtures placed to convey scale

Through the hangar doors, show a harbor after the rain, distant city lights, silhouettes of industrial facilities and low clouds that have yet to clear.

Rain has soaked the floor. Include irregular shallow puddles of different sizes, thin films of water and patches of dry concrete.
Pay particular attention to realistic, dynamic reflections of the mech, vehicle lights, overhead industrial lights and cool sky outside the hangar doors on the wet floor.

Nearby puddles should ripple, splash and shift when a mech steps down, a vehicle moves or a turbine produces airflow.

The industrial space should feel dark, heavy and quiet, with enough light to make the intricate machinery legible.
Keep the environment from becoming so bright or cluttered that it draws attention away from the mech.

## 6. HDR global illumination and realistic metal materials

Use a high-quality linear HDR rendering pipeline.

Give priority to researching and implementing these techniques.

- HDR environment lighting and realistic environmental reflections
- Baked global illumination and multiple bounces of diffuse light
- Custom light probes or irradiance volumes
- Large industrial area lights and reflections of strip lights
- Dynamic shadows and contact shadows
- High-quality ambient occlusion
- Real-time planar reflections or a suitable hybrid reflection technique
- Reflection blur that accounts for surface roughness
- Volumetric fog and shafts of industrial light crossing the hangar
- Dynamic local emitters that actually light nearby objects
- High dynamic range exposure and cinematic tone mapping

You may combine static environment lighting precomputed in Blender Cycles with baked lightmaps, reflection probes, dynamic shadows and real-time WebGL 2 shaders.
Make full use of the real differences between metallic materials.

At a minimum, create detailed versions of these materials and finishes.

- Multilayer automotive metallic paint with a transparent clearcoat
- Brushed aluminum alloy
- Polished stainless steel
- Dark titanium alloy
- Anodized metal
- Carbon-fiber composites
- Cast iron and rough industrial metals
- Ceramic composite armor
- Tire rubber
- Dark curved glass
- Clear optical lenses
- Oil stains, dust and wet metal surfaces

Give each class of material appropriate Base Color, Metalness, Roughness, Normal and AO properties, plus Clearcoat, Anisotropy and other parameters where needed.

Use procedural textures, hand-authored maps and Blender baking to create fine scratches, machining patterns, localized wear, accumulated dust, the underlying material showing through at edges, and traces of rainwater.
Avoid giving every metal the same shade of gray, gloss and roughness.

Pay particular attention to how strongly the appearance of metal depends on reflections of the surroundings.
Design the large rectangular lights, overhead strips and warm and cool rim lights from the actual camera viewpoints. They should produce a rich variety of highlights on armor edges, complex curves and highly reflective metals.

I want the final materials to match the quality of premium automotive commercials, hard-surface product renders and cinematic mechanical characters.

## 7. Cinematography and post-processing

Make the camera an important part of the experience.

Provide at least the following four viewing modes.

### 1. CINEMATIC / Cinematic presentation

Design a distinct sequence of transformation shots for each mech with a cinematic sense of storytelling.
Begin with a low-angle close-up of the vehicle. Move through the tires, lamps, metal seams, mechanical releases, internal structures, unfolding torso and head activation. Finish on an imposing full-body hero shot.
The camera movement needs inertia, changes of speed and a clear visual focus.

### 2. ORBIT / Free inspection

Allow users to orbit freely through 360 degrees, tilt up and down, zoom and pan within reasonable limits using a mouse or touch.
Keep free inspection available during the transformation.
Users must be able to move the camera before the animation finishes.

### 3. ENGINEERING / Mechanical inspection

Provide a stable three-quarter view with little camera motion.
Let users watch the entire transformation from a fixed camera to check the path of every armor panel, joint and mechanical assembly.
Offer front, side, back, top and near-orthographic engineering views.

### 4. MACRO / Macro close-ups

Focus on the mech's eyes, complex head mechanisms, wheel hubs, suspension, mechanical hands, pistons, armor seams, turbine blades and power modules.
Use appropriately shallow depth of field and precise focus to show tiny scratches on metal, differences between materials and mechanical details.

Apply the following camera effects with restraint.

- Auto-exposure with smooth adaptation
- Realistic lens depth of field
- Moderate motion blur based on movement speed
- Bloom and glare around highlights
- Slight lens distortion
- Subtle chromatic aberration
- Vignetting
- Film grain
- Brief camera shake when large mechanisms land or lock

Always retain a mode that disables cinematic effects and allows full inspection of the machinery.

Important parts of the transformation must never depend entirely on rapid cuts.
Each mech must be able to complete a continuous, clear and convincing transformation in a single uncut shot from a fixed camera.

## 8. Environmental feedback and visual effects

Create environmental reactions that follow directly from different kinds of mechanical movement.

Examples include the following effects.

- A brief, small puff of condensation as a panel unlocks
- Tiny highlights on the oil film as a hydraulic mechanism moves
- Small splashes as tires pass through standing water
- Ripples spreading outward when a foot touches down
- Suspended dust and ground mist blown aside as a turbine starts
- Air disturbed by fast-spinning components of the mech
- The occasional drop of water falling from the hangar roof
- Internal lights switching on in sequence
- Vehicle taillights gradually reorganizing into identification lights on the mech's back
- The optical eyes lighting the surrounding face armor when activated
- Nearby cables swaying slightly as a huge mechanism moves

All particles, smoke, bloom and camera shake must serve the underlying mechanical motion.
Do not rely on large quantities of flashes, energy explosions or particle effects as the main visual attraction.

## 9. Interactive mechanical museum features

Alongside the cinematic transformation experience, provide ways to interact with the machinery that are genuinely worth exploring repeatedly.

### A. Mech selection

Create a polished selection interface for all four mechs.
Give each mech an original model number, code name, vehicle silhouette, thumbnail of the completed form, height, mechanical characteristics and a short background story.
Transitions between mechs can use hangar handling operations with a convincing mechanical feel, changes in lighting and camera movement.

### B. TRANSFORM / Bidirectional transformation

This is the most important interactive button on the page.
Users can start the transformation, pause, resume, reverse and replay at any time.

### C. Continuous mechanical timeline

Let users scrub through the transformation with the precision of video editing software.
Mark distinct mechanical stages on the timeline, using labels such as the following.

- Unlock
- Deploy
- Articulate
- Align
- Lock
- Activate

As the user scrubs, every mechanical component must immediately match the current time.

### D. EXPLODED VIEW / Mechanical disassembly

Redesign the old disassembly feature.

Provide multiple layers of mechanical disassembly.

- Exterior bodywork and armor
- Secondary support frames
- Joints and powered actuators
- Internal mechanical skeleton
- Energy and control modules

Use a continuous slider to control the amount of separation.
Move components apart in plausible directions so their original connections remain easy to understand.
Clicking or tapping any important mechanical part should allow users to focus on it and see its name, function and a concise explanation of its construction.

### E. PART TRACKING / Following individual parts

This is a distinctive and important interactive feature of the work.

Let users select a part in vehicle form, such as the left front wheel, a door or a headlight.
They can then play the transformation.
Keep a subtle outline highlight on the selected part throughout the transformation. The camera can optionally follow it so that users can see exactly which part of the mech it becomes.
For example, users can click a sports car wheel and watch it unlock, flip, move and lock into place as part of the shoulder assembly.

Each mech needs at least several representative mechanical assemblies that can be tracked.

### F. STUDIO / Materials and lighting

Allow users to switch among several carefully designed appearance presets. Here are some examples.

- Original Finish
- Obsidian Black
- Brushed Titanium
- Pearl Ceramic
- Industrial Weathering

Offer different lighting environments, such as the following.

- Rainy Hangar
- Automotive Studio
- Daylight Inspection

The finishes must produce real changes in material properties while preserving the design identity of each character.

### G. PHOTO MODE / Photography

Hide the UI and allow free adjustment of the camera, focal length, depth of field, focus point, exposure and composition.
Support high-quality 4K PNG screenshot export.

### H. SHOWREEL / Automatic presentation

Provide an automatic presentation mode lasting about 45 to 90 seconds.
Use cinematic shots to show the four original mechs in sequence, each performing its signature transformation.
Allow users to return to free inspection once the presentation ends.
Render the entire presentation in real time using the actual Three.js 3D scene. Users can exit or take over the camera at any moment.

## 10. UI and visual design

Completely redesign the interface of the old Aster Robotics Lab.

The product should evoke high-end industrial design, a futuristic car configurator, a precision machine control system and a cinematic interactive exhibition.

Use deep charcoal gray, black, cool white and restrained orange-red as the main UI colors.
Each mech can have its own localized accent color.

Use high-quality modern sans-serif type, refined monospaced numerals, small technical markings, simple icons, precise spacing and a clear information hierarchy.

Let the 3D scene fill as much of the viewport as possible.
By default, the mech itself should occupy most of the visual space in the frame. Keep its full silhouette clear of the UI.

### Suggested layout

**Upper left**

- ASTER / HANGAR 04
- Current model number
- Current mech name

**Upper right**

- Sound toggle
- Camera controls
- Fullscreen
- Settings

**Lower left**

- A compact selector for the four mechs

**Bottom center**

- A prominent yet refined TRANSFORM button as the primary action
- Forward, reverse, pause and speed controls
- A draggable mechanical timeline

**Right side, expandable on demand**

- Mechanical disassembly
- Part information
- View presets
- Material and lighting options

Fade out nonessential UI automatically when the user stops interacting.

Avoid large sidebars, meaningless collections of parameters, excessive floating cards and explanatory copy, exaggerated cyberpunk neon wireframes, and page titles that take up a large part of the screen.

Do not force users through initialization and diagnostic tasks before they can experience the core transformation.
Users should see a high-quality mech as soon as they enter the page and be able to start the entire transformation sequence with one click.

Redesign the portrait composition, mech selector and bottom timeline for mobile. Provide comfortable touch controls and a good fullscreen experience.

Also update the name, description, tags and preview image for experience 04 on the Portal home page.
Use a high-quality screenshot from the final live browser scene as the cover and keep the home page lightweight to load.

## 11. Mechanical sound design

The sound of mechanical transformation is an important part of the whole experience.
Create original procedural mechanical sound effects or use legally obtained audio assets licensed for public redistribution.

Match different layers of sound to the different mechanical actions.

- Power system wake-up
- Mechanical latch release
- Motors accelerating
- Hydraulic pistons extending and retracting
- Metal panels sliding
- Precision gears transmitting motion
- Large joints rotating
- Turbines starting up and slowing down
- Metal structures engaging at the end of their travel
- Heavy footsteps making ground contact
- Low-frequency mechanical resonance
- Hangar reverberation and distant rain

VORTEX has faster, more precise mechanical sounds.
TITAN has heavy bass, hydraulics and metal impacts.
SERAPH has turbine noise, airflow and subtle high-frequency mechanical sounds.
ONYX has quick, restrained joint sounds like those of a precision biomimetic machine.

Keep the sound effects synchronized with animation events and the timeline.
Handle continuous sounds and one-shot mechanical events correctly during pauses, reverse playback, scrubbing and character changes. Avoid repeated triggers or lingering sounds.
Users must actively enable audio. Allow independent volume adjustment and muting.

## 12. Development process and parallel production

This is a demanding project in 3D character creation, mechanical engineering animation and real-time rendering.
Invest ample time in modeling, look development, animation design and repeated validation. Do not settle for the first version that runs.

### Phase 1 — Research and design

1. Read `AGENTS.md`, `.x/README.md`, `.x/design.md` and `.x/assets.md`.
2. Inspect the existing `experience-robot` project and rendering techniques that have already proved effective in other experiences.
3. Study the HDR, reflection, exposure and post-processing implementations in `experience-after-rain` that suit this scene.
4. Run the current version and capture desktop and mobile screenshots to document the experience before the remake for comparison.
5. Actively obtain high-quality visual references and study them with visual understanding tools.

Focus the research on these areas.

- Cinematic concept design for mechanical life forms
- High-quality original hard-surface mech designs
- Real mechanical construction of supercars and automotive commercial cinematography
- Construction and mining vehicles and large hydraulic machines
- Twin-ducted-fan vertical takeoff and landing aircraft
- Biomimetic quadruped robots and feline movement
- Precision assembly animations for fine watches and industrial equipment
- Enormous industrial hangars and aircraft maintenance facilities
- Wet-floor reflections and nighttime industrial lighting

Establish shared visual references, artistic goals, scale and material standards, and mechanical design principles.

### Phase 2 — Kinematic prototype

Complete simplified vehicle and mech forms of VORTEX first.
Validate the entire transformation structure, part assignments, pivots, motion paths, foot contacts and reverse playback in both Blender and Three.js.

Only after the kinematic prototype passes validation should you invest substantial time in high-detail hard-surface modeling.
Do not build two detailed models that cannot transform into one another while the transformation logic is still undecided.

### Phase 3 — Flagship mech look development

Prioritize completing a full, high-quality version of VORTEX with all of the following.

- Detailed vehicle model
- Mechanical life-form model
- Genuine bidirectional transformation
- PBR materials
- Industrial hangar
- HDR lighting
- Wet-floor reflections
- Hero shots
- Mechanical sound effects
- Core timeline interactions

I recommend rendering a high-quality target image in Blender Cycles as an art reference and continually improving the real-time Three.js result.

### Phase 4 — Production of the other mechs

Complete TITAN, SERAPH and ONYX once the flagship mech has established the visual standard and animation architecture.
The mechs may share a basic animation framework, mechanical parts library, material system and rendering pipeline. The main models, transformation topology and motion choreography must be created independently.
Do not use crude placeholders, low-quality recolors or static models in place of the other mechs.

### Phase 5 — Parallel collaboration

If the new session supports and permits subagents, make full use of parallel development.

I suggest dividing the work sensibly across these areas.

- VORTEX high-detail hard-surface modeling and transformation kinematics
- TITAN heavy mechanical structures and construction vehicle modeling
- SERAPH aircraft, turbines, mechanical wings and transformation animation
- ONYX quadrupedal mechanical anatomy and biomimetic animation
- Industrial hangar assets, environment textures and floor materials
- HDR global illumination, reflections, volumetric fog and post-processing
- Animation timeline, interaction system, UI, sound effects and automated testing

Work in batches according to the actual number of parallel slots available.
The lead agent is responsible for overall art direction, consistent asset standards, mechanical interfaces, part naming, the animation system, final integration and visual quality acceptance.

## 13. Performance and engineering quality

Aim for smooth real-time mechanical transformations and high-quality inspection in modern desktop browsers, with reasonable reductions in quality on mobile devices.

Use the following techniques and controls.

- Optimized GLB runtime models
- Separate bundles for each mech and on-demand loading
- LOD and appropriate triangle budgets
- Instancing for repeated parts
- High-to-low-poly normal baking
- KTX2 or another appropriate texture compression method
- Merging static geometry within each moving assembly
- Sensible draw call management
- Adaptive pixel ratio and shadow resolution
- Material and shader precompilation
- Responsible GPU memory management
- Resource disposal when switching mechs
- Configurable High, Balanced and Performance quality modes

Load the default flagship character first. Load the other mechs as needed.
Record model size, texture size, triangle count, draw calls, GPU resources and actual rendering performance for each mech.
Evaluate software WebGL environments, integrated GPUs, discrete GPUs and mobile devices separately. Do not claim performance figures without testing.

## 14. Mandatory visual validation and animation acceptance

Please do not stop after writing the code or judge the final quality solely from offline renders in Blender.
You must import the models into the actual Three.js scene, run it in a browser and interact with it.

For each mech, check at least the following states and details.

- Complete vehicle form
- 10% transformed
- 25% transformed
- 50% transformed
- 75% transformed
- 90% transformed
- Complete mech form
- Exploded view
- Reverse transformation
- Mechanical details at close range

Inspect each model from the front, side, back, top, a low angle and a three-quarter view.

Check the following points in particular.

- Is the vehicle believable as a high-quality automotive or mechanical product?
- Does the mech have a distinctive, powerful silhouette?
- Are there unintended holes or isolated parts?
- Do parts pass through one another?
- Do parts suddenly disappear, appear or change scale implausibly?
- Can the tires, glazing, armor and skeleton be tracked throughout the transformation?
- Are hydraulic pistons, joints and cables correctly connected?
- Do the feet make contact with the ground?
- Is the center of gravity correct during quadrupedal movement?
- Does the machinery lack variation in roughness or material layering?
- Do dynamic reflections stay in sync with the mech's motion?
- Is the lighting overexposed, underexposed or obscuring important structures?
- Is there excessive bloom or overuse of effects?
- Does rapid scrubbing produce incorrect states?
- Are pause, reverse playback and repeated mech changes stable?
- Can mobile users see the subject clearly and perform all core interactions?

I recommend writing automated validation scripts to sample the positions, rotations, bounding boxes and key constraints of mechanical components along the transformation timeline.
Check critical moving assemblies for collisions and continuity, then review actual screenshots from multiple angles to verify the result visually.
Watch the transformation in continuous playback and slow motion in a real browser. Repeat the look development process and keep fixing problems.

## 15. Engineering and delivery requirements

- Complete the remake in the existing `packages/experience-robot` package.
- Keep experience number 04 and the `/experiences/robot` route.
- You may rename the experience ASTER — HANGAR 04.
- Update the Portal, the root README and the experience description.
- You may remove or rework the old lab's initialization and diagnostic logic. There is no need to compromise the new experience for compatibility with the old design.
- Retain and improve the useful capabilities for disassembly, free inspection, pausing, resuming and graphics error handling.
- Write dedicated tests for the new transformation state machine, timeline, reverse playback, mech switching and part tracking.
- Keep the experience compatible with the `/threejs-x-space/` GitHub Pages base path.
- Use English throughout the project code, comments, public documentation and interface.
- All character, vehicle, machinery, texture and audio assets must be legal to distribute in a public repository under the MIT license.
- Do not directly copy existing film or television character models, game assets, brand logos or unlicensed third-party resources.
- Keep the Blender source files, generation scripts, kinematics notes, mechanical part mapping tables, material authoring instructions and optimized GLB files in the owning experience.
- Continue following the repository conventions for source files, runtime assets, compression and optimization.
- Save a faithful English translation of this entire remake request to `packages/experience-robot/docs/remaster-prompt.md` and link to it from the README.
- Validate in a real browser on desktop, at 390 × 844 in phone portrait orientation and in phone landscape orientation.
- Run `pnpm --filter @threejs-x-space/experience-robot test`.
- Run `pnpm build`, `pnpm lint` and `pnpm typecheck`.
- Do not commit, push or deploy without the user's explicit authorization.

### Please provide the following in the final delivery

1. A clear visual comparison of the experience before and after the remake.
2. Screenshots of the complete vehicle and mech forms of each of the four mechs.
3. Multiple screenshots of intermediate stages of mechanical transformation.
4. High-quality close-ups of mechanical parts and faces.
5. Screenshots of the exploded view and part tracking features.
6. A video recording of the live browser experience showing the full transformations of all four mechs.
7. At least one complete transformation video at slow speed, in a single uncut shot with a fixed camera, to check the authenticity of the mechanical movement.
8. The complete project source code, editable Blender assets and authoring instructions.
9. Actual test results, performance figures and remaining limitations.

## Final acceptance target

When users first open this experience, the cinematic industrial hangar and the machine with its realistic metallic materials should capture their attention immediately.

When they press TRANSFORM, the precision, complexity and weight of the mechanical transformation should astonish them, and they should be able to follow the actual parts throughout.
When users pause, rotate to the back, move in close to a joint or even scrub to any intermediate point, they should still see a complete, believable and carefully designed three-dimensional mechanical structure.

Even with all particle effects, bloom, camera shake, motion blur and cinematic camera moves turned off, the entire transformation should be compelling to watch with just a fixed camera on the mechanical model itself.
Make this the most important quality standard for the remake.

Make full use of the available development time, Blender modeling capabilities, browser visual analysis tools and parallel development capacity. Polish this experience until it can stand on its own as a science fiction mechanical design portfolio, a cinematic real-time mechanical effects demonstration and an outstanding showcase of Three.js.
```

</details>
