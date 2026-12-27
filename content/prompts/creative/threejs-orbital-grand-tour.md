---
title: 深空远航
tags: [Three.js]
description: 在 ORBITAL — The Grand Tour 里，跟随 ASTRA-02 掠过蓝色海洋、红色峡谷和炽热的恒星，收下它从深空传回的三张照片。
lang: zh-CN
publishedAt: '2026-12-21'
sources:
  - label: ORBITAL — The Grand Tour · 中文提示词原稿
  - label: ORBITAL — The Grand Tour · 提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/1c9e3cd319dd52d13f1f8fd887e086c76f582d7c/packages/experience-orbital/docs/remaster-prompt.md
    revision: 1c9e3cd
  - label: Orbital Playground · 重制前的工程
    url: https://github.com/cofy-x/threejs-x-space/tree/95e8bcbe094f2ee2704f1e391c1710c16dabc1e0/packages/experience-orbital
    revision: 95e8bcb
  - label: ORBITAL — The Grand Tour · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/1c9e3cd319dd52d13f1f8fd887e086c76f582d7c/apps/portal/src/components/orbital-cover.webp
    revision: 1c9e3cd
  - label: Pelagos · NASA/GSFC 海陆、云层与夜间灯光影像署名
    url: https://github.com/cofy-x/threejs-x-space/blob/1c9e3cd319dd52d13f1f8fd887e086c76f582d7c/packages/experience-orbital/ASSET_CREDITS.md
    revision: 1c9e3cd
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/1c9e3cd319dd52d13f1f8fd887e086c76f582d7c/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/1c9e3cd319dd52d13f1f8fd887e086c76f582d7c/apps/portal/src/components/orbital-cover.webp" width="1344" height="762" decoding="async" referrerpolicy="no-referrer" alt="金色的 ASTRA-02 探测器展开两翼太阳能板，身后是 Pelagos 的蓝色弧光和海面上旋转的白色云系。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/orbital) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/1c9e3cd319dd52d13f1f8fd887e086c76f582d7c/packages/experience-orbital) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/1c9e3cd319dd52d13f1f8fd887e086c76f582d7c/packages/experience-orbital/README.md) · [English](#english)

点「Launch expedition」出发。等三张照片传回，在「Mission Archive」里点开 Helios 的照片，把时间轴往回拖一点，再慢慢向前推。留意探测器的两翼是在哪一刻变成剪影的。

## 原始提示词

要复现这次重制，请用编程助手打开[重制前的 threejs-x-space 工程](https://github.com/cofy-x/threejs-x-space/tree/95e8bcbe094f2ee2704f1e391c1710c16dabc1e0)，再粘贴下方的中文原稿或英文译稿。如果从空目录起步，可先用[原版的搭建提示词](https://github.com/cofy-x/threejs-x-space/blob/95e8bcbe094f2ee2704f1e391c1710c16dabc1e0/packages/experience-orbital/docs/rebuild-prompt.md)复现 Orbital Playground 的飞行玩法。

```text
请对当前 threejs-x-space 工程中的第 02 个案例 Orbital Playground 进行一次全面的视觉重制、交互升级和游戏体验重构。

当前线上案例为：

https://cofy-x.github.io/threejs-x-space/experiences/orbital

当前工程目录为：

packages/experience-orbital

本次重制建议命名为：

ORBITAL — The Grand Tour

中文概念为《深空远航》。

请使用 Three.js、React Three Fiber、Blender、自定义 GLSL Shader、HDR 渲染、物理材质和高品质实时图形技术，在浏览器中实现一个具有电影级深空摄影质感、壮丽宇宙环境、可信航天器结构、实时引力轨迹计算和丰富交互体验的 3D 太空探索作品。

允许大幅度重构现有渲染架构、模型、场景、摄影机、材质、UI 和交互设计。

请保留现有已经验证的核心引力模拟、轨迹预测、飞掠计分和任务恢复机制。

本次任务必须实际完成代码、资产、浏览器运行、视觉评估、修复、测试和最终交付。

请严格遵守文末的任务范围、完成条件和结束协议。

════════════════════════════════════
一、核心艺术方向
════════════════════════════════════

我希望这个案例拥有高品质太空纪录片、科学可视化、深空摄影和电影级宇宙特效的视觉质感。

重点研究以下视觉方向：

- NASA、ESA、JPL 发布的真实太空摄影
- 载人航天器拍摄的地球曲率与大气层
- 深空探测器近距离飞掠行星的影像
- 高品质天文馆穹幕电影
- 真实航空航天器工业设计
- 宇宙尺度下的光照、阴影与曝光
- 太空环境中的巨大尺度差异与视觉孤独感

整个作品的情绪应该是宁静、宏伟、神秘、孤独，并且充满探索未知世界的好奇心。

场景需要让玩家感受到，一艘体积非常小的人造探测器，正在穿过远比自身庞大得多的天体世界。

避免普通太阳系教学模型的观感。

避免几个尺寸接近的球体漂浮在星空背景中，也避免廉价的紫色霓虹星云、密集粒子和过度 Bloom。

希望用户在关闭全部 UI 后，仍然能够从任意一个重要镜头截取具有高品质太空摄影效果的画面。

════════════════════════════════════
二、核心任务与玩法
════════════════════════════════════

保留现有 Orbital Playground 的核心任务。

玩家操控一艘名为 ASTRA-02 的深空探测器，通过设置发射方向与初速度，利用多个天体产生的引力改变飞行轨迹。

一次完整的引导航行依次经过：

01 — Pelagos
蔚蓝色海洋行星。

02 — Nyx
拥有巨大撞击坑和山地峡谷的红色岩石行星。

03 — Helios
拥有炽热表面与壮观日珥的恒星。

每个目标都需要拥有独立的美术设计、光照环境、飞掠演出和探索价值。

玩家可以选择两种主要体验方式。

GUIDED EXPEDITION — 引导航行

通过一个明确的主操作按钮开始预先验证的完整航行。

保留现有可成功完成三个飞掠目标的引导轨迹。

为引导航行增加电影级摄影机编排、飞掠慢动作、关键事件提示和任务摄影记录。

通过调整播放时间倍率，使整个电影体验具有约 45 至 75 秒的观看时长，同时保持原有模拟时间、轨道计算与计分结果。

引导演出可以跳过、暂停、继续或接管摄影机。

FREE FLIGHT — 自由发射

玩家可以直接拖动探测器，自行设计发射方向和速度，实时观察引力如何改变预测轨迹。

释放后立刻进入真实模拟。

允许玩家自由尝试不同的飞行路线、飞掠顺序和发射策略。

保留撞击、逃逸、成功飞掠、连续飞掠、重试及完整重置机制。

不要强制玩家观看开场动画才能进入游戏。

════════════════════════════════════
三、重新设计宇宙空间与尺度感
════════════════════════════════════

当前版本最大的问题之一是场景中的天体和探测器看起来像摆放在一起的微缩模型。

请重新设计视觉尺度、摄影机距离、构图和空间层次。

保留经过验证的逻辑坐标和飞行物理模型。

允许将视觉表现与物理计算解耦，通过独立的摄影机策略、渲染坐标转换、模型显示尺度和多层次场景渲染改善巨大尺度差异。

任何视觉尺度调整都必须与轨迹预览、飞行位置、交互拾取和碰撞表现保持一致。

不得出现探测器视觉上已经进入行星内部，但物理系统仍然认为安全的情况。

宇宙场景应当具有明确的三层空间关系。

近景：

- 精密的探测器结构
- 太阳能板与金属外壳
- 探测仪器
- 克制的推进器光效
- 近距离经过的少量空间岩石

中景：

- 巨大的行星轮廓
- 明暗分界线
- 大气层弧光
- 卫星
- 岩石碎片和小行星带
- 具有三维纵深的飞行轨迹

远景：

- 具有不同亮度、颜色和空间分布的恒星背景
- 极其克制且具有真实层次的银河尘埃
- 遥远星系的微弱轮廓
- 深邃的黑暗空间
- 与主光源相关的微弱散射光

请注意宇宙并非均匀亮度的蓝紫色环境。

大面积深黑色空间对于表现孤独感、距离感与巨大天体轮廓非常重要。

星空需要明暗层次丰富，亮星与暗星数量具有自然分布。

避免明显重复的星空贴图、均匀撒点和装饰性彩色粒子。

近距离进入强烈日照区域时，星空应当随着曝光变化自然变暗。

进入行星阴影后，随着摄影机曝光适应，远方星空逐渐恢复可见性。

════════════════════════════════════
四、第一颗行星 — PELAGOS
The Ocean World
════════════════════════════════════

请将 Pelagos 打造成整个作品最具有视觉吸引力的海洋行星。

它拥有广阔的深蓝色海洋、复杂大陆、海岸线、雪山、沙漠、极地冰层和巨大的白色气旋云系。

充分利用现有 NASA Blue Marble、云层与夜间灯光纹理。

根据需要获取分辨率更高、来源可靠且允许本项目分发的真实参考数据与纹理。

请实现分层的行星渲染系统。

第一层 — 地表

- 陆地、沙漠、冰雪和海洋具有不同的材质响应
- 海岸线与大陆具有细腻的颜色和地貌变化
- 海洋具有真实的太阳镜面高光（Sun Glint）
- 地表法线与粗糙度具有空间变化
- 极地冰盖具有区别于普通陆地的反射特性
- 夜间灯光主要在背光区域出现

第二层 — 云层

- 独立于地表的三维云层
- 具有不同厚度和高度感的大型云团
- 能够辨认的热带气旋和云系结构
- 细腻的卷云、层云和云带
- 云层具有独立而缓慢的运动
- 云层在地表形成方向正确的阴影
- 靠近地平线时表现云层的厚度和透光感

允许采用多层云壳、程序化噪声、预计算数据、局部体积采样等适合实时浏览器的技术。

第三层 — 大气散射

请重点制作具有真实层次的大气层。

参考 Rayleigh Scattering、Mie Scattering 及预计算大气散射技术。

表现：

- 从太空中看到的极薄蓝色大气弧线
- 清晰的蓝色地球边缘
- 日出和日落区域的金色与橙红色过渡
- 接近晨昏线时的多层光学变化
- 阳光擦过大气层形成的柔和透射
- 背光区域微弱的大气轮廓

避免将大气层制作成一圈厚重、均匀、发光的蓝色描边。

第四层 — 极光与夜间现象

在合适的夜侧高纬度区域制作非常克制的动态极光。

极光应当具有立体的帘幕结构、缓慢变化的条带和细腻的绿色或青色亮度过渡。

夜间可以看到大陆城市灯光与云层之间的遮挡。

【标志性飞掠镜头】

探测器进入 Pelagos 的阴影区域。

周围暂时变暗，远方星空逐渐出现。

摄影机缓慢移动到探测器侧后方，巨大的行星曲率占据画面。

随后恒星从行星边缘逐渐显现。

一道金色的光线首先照亮大气层，再扫过云层、海面、探测器的金色隔热膜和太阳能板。

这是整场体验最重要的标志性镜头之一。

如现有物理轨迹无法形成完整的日出遮挡，请在独立的行星观察模式或任务回放摄影机中实现这一构图，不得为了演出偷偷修改核心飞行轨迹。

════════════════════════════════════
五、第二颗行星 — NYX
The Rust World
════════════════════════════════════

Nyx 是一颗更加荒凉、沉寂而具有壮丽地貌的岩石行星。

参考真实火星、月球和深空岩石天体摄影。

采用红褐色、铁锈色、暗赭色、浅沙色和局部灰黑色岩石的色彩关系。

请重点制作：

- 巨大的撞击坑
- 峡谷和山脉
- 干涸的古老河床
- 火山与岩石高原
- 风化地貌
- 具有尺度变化的岩石和地表粗糙度
- 微弱的沙尘与薄大气层
- 靠近地平线时的橙红色透射光
- 明暗分界线上细腻的山体阴影

请尽可能利用具有真实地貌依据的高度图、法线贴图和地形细节。

不要简单地将颜色贴图直接作为唯一的高度图。

在近距离观察时，允许采用局部细分、分级地形细节、视差映射或独立区域地貌渲染。

保证远景具有完整行星轮廓，近景具有可信的地表起伏。

【标志性飞掠镜头】

探测器高速接近 Nyx，行星逐渐占满视野。

摄影机以接近地平线的切向角度观察。

巨大的撞击坑和峡谷在下方掠过，金色阳光拉出细长的山体阴影。

太阳能板和天线在前景形成清晰的剪影。

随着探测器受到引力影响，飞行方向逐渐发生变化，行星地平线从画面下方向侧面移动。

最后，探测器重新进入深空。

这一章节重点表现荒凉、速度、危险和巨大尺度感。

════════════════════════════════════
六、第三颗天体 — HELIOS
The Living Star
════════════════════════════════════

Helios 是整个航行的最终目标与视觉高潮。

请彻底升级现有的恒星着色器。

目标是呈现一颗具有持续变化的表面活动、复杂磁场结构和巨大能量感的恒星。

参考 NASA Solar Dynamics Observatory 的真实太阳观测影像。

重点实现：

- 多尺度太阳颗粒组织
- 缓慢变化的光球表面
- 具有层次结构的太阳黑子
- 高亮活动区
- 明亮的边缘结构
- 太阳临边昏暗效果
- 具有空间厚度的色球层
- 延伸至恒星外部的日冕
- 局部的日珥与磁力环
- 巨大的弧形等离子体结构
- 高动态范围发光和曝光适应

允许使用多尺度噪声、程序化流场、三维曲线、体积射线步进、预计算动画数据及定制 GLSL Shader 等技术。

请避免简单地将橙色噪声贴在一个球体上。

恒星的不同结构需要拥有明确的尺度差异、运动速度差异和空间层次。

日珥应该具有真实的弧形结构和连续流动的细丝，而不是随机向外喷射的火焰粒子。

需要合理控制亮度。

即使恒星是场景中最亮的物体，也要在适当的曝光下看到光球表面和黑子细节。

在可见光表现与艺术化太阳观测表现之间建立清晰区别。

【标志性飞掠镜头】

摄影机位于探测器后方，巨大的恒星占据远处视野。

随着探测器逐渐靠近，恒星边缘的日珥变得清晰可见，亮度逐渐增强。

在一个特别设计的侧面构图中，让探测器以深色剪影的形式，掠过恒星明亮的边缘。

探测器的金属边缘捕捉极其明亮的暖色高光。

背景中巨大的等离子体拱环缓慢流动。

最终，随着摄影机拉远，呈现探测器与恒星之间巨大的尺度差异。

请让这个镜头成为整个案例最具震撼力的画面。

════════════════════════════════════
七、ASTRA-02 深空探测器重制
════════════════════════════════════

当前机器已安装 Blender。

请充分使用 Blender CLI、Python 脚本和可用的 Blender MCP 工具，检查和升级现有 ASTRA-02 探测器模型。

当前已有：

- docs/blender/astra-probe.blend
- scripts/build-spacecraft.py
- src/assets/astra-probe.glb

允许对几何结构、材质、纹理和动画层级进行大幅度重构。

请研究真实深空探测器、人造卫星、行星探测任务和航天器制造工艺。

设计一艘具有独立辨识度的原创深空探测器。

重点制作：

- 具有真实结构逻辑的中央仪器舱
- 分层铝合金和陶瓷复合结构
- 金色多层隔热膜（MLI）
- 隔热膜的褶皱、拼接、接缝和表面光泽
- 深蓝色高精度太阳能电池阵列
- 单独可辨识的电池片、导电栅线和支撑框架
- 具有真实曲率的高增益通信天线
- 天线馈源及精细支撑杆
- 独立光学相机和传感器
- 散热器与热控装置
- 微型姿态控制喷口
- 具有精密结构的离子推进器
- 线束、接头、螺栓和固定夹具
- 天线、科学仪器与维护标识
- 原创 ASTRA-02 编号和任务标志

避免过于光滑、统一的白色塑料材质。

请让探测器具有真正的航空航天工业质感。

重点研究金色隔热膜在不同入射角下的反射、深蓝太阳能板的细密结构、金属边缘的高光和仪器之间的遮挡关系。

增加具有实际机械依据的动画：

- 太阳能板展开与合拢
- 太阳能阵列缓慢调整朝向
- 通信天线重新定向
- 光学相机转向目标
- 进入飞掠区域时科学仪器启动
- 离子推进器短暂点火与关闭
- 任务结束后的数据传输

需要将推进器视觉效果与飞行模型保持一致。

现有自由飞行模型以初始速度和引力为主，不应通过持续喷射的巨大火焰暗示不存在的持续加速。

滑行阶段减少或关闭主推进器光效。

【独立航天器观察模式】

允许用户暂停当前任务，进入具有真实太空光照的探测器检查模式。

支持：

- 360 度自由旋转
- 放大和微距观察
- 点击太阳能板、天线、相机及推进器
- 独立演示太阳能板展开
- 调整太阳光照方向
- 隐藏界面拍摄探测器
- 恢复当前任务

进入和退出观察模式不得改变实际飞行状态、计分和任务进度。

════════════════════════════════════
八、HDR 光照与真实太空摄影
════════════════════════════════════

请建立统一的线性 HDR 渲染管线。

结合当前项目已经验证的渲染技术，重新设计适合外太空环境的光照系统。

重点实现：

- 恒星作为主要方向性光照来源
- 航天器与天体之间方向正确的受光关系
- 行星表面对探测器产生的有色反射光（Planetshine）
- 行星和卫星造成的遮挡与日食阴影
- 精密航天器结构的自阴影
- 高品质金属及玻璃反射
- 行星大气透射
- 强光环境下的自动曝光
- 从背光区域进入直射光区域的平滑亮度适应
- 克制的 HDR Bloom
- 适度镜头耀斑与衍射效果
- 细微镜头畸变和胶片颗粒
- 高质量抗锯齿

请注意真实太空环境的光照特点。

近真空区域不应出现大范围地面式体积雾和普通空气光柱。

轮廓光、散射和柔和光晕应当具有明确来源，例如大气层、恒星日冕、稀薄尘埃、镜头光学效应或局部反射。

当恒星被行星遮挡时，对应的镜头耀斑与直接照明应正确衰减。

避免恒星已经完全被遮挡，耀斑仍然穿透行星显示。

避免过强的环境光将探测器所有表面平均照亮。

保留具有摄影美感的高动态范围和暗部层次。

════════════════════════════════════
九、引力模拟与轨迹可视化
════════════════════════════════════

现有游戏的引力模拟与自动化验证是重要资产。

请保留现有固定时间步长的核心积分器，以及预测轨迹与实际飞行共享同一计算模型的设计。

参考：

src/space-config.ts
scripts/verify-flight.ts

当前正确的基准结果为：

- 模拟步长 1/120 秒
- 预测时间范围 16 秒
- 默认引导航行约 9.625 秒模拟时间
- 默认顺序 Pelagos → Nyx → Helios
- 完整任务得分 8,400
- 引导航线最小碰撞安全余量约 0.244 模拟单位

除非发现明确缺陷，不要改变这些基础规则和验证结果。

请显著改善当前轨道交互。

玩家按住探测器向后拖动时，显示：

- 发射方向
- 初始速度
- 预测飞行轨迹
- 最接近天体的位置
- 预计飞掠目标
- 预测碰撞位置
- 可能的逃逸方向

轨迹应该是平滑、抗锯齿、能够正确体现空间深度的连续曲线。

避免使用大量肉眼可辨的独立小球作为主要航迹。

当轨迹经过天体背面时，应根据深度关系进行合理遮挡，或者通过明确的虚线说明不可见部分。

通过简洁的颜色与线型区分：

- 安全航线
- 有效飞掠
- 撞击风险
- 逃逸风险
- 已经完成的航迹

预测飞掠与最终结果需要正确表达。

例如一条航线可能首先完成飞掠，然后逃逸，界面应能够同时说明这两个信息。

不要为了使轨迹更加美观而让显示结果偏离实际模拟轨道。

【Gravity Lens 引力观察模式】

增加一个可切换的引力可视化功能。

允许用户观察引力场如何影响速度与飞行方向。

可以使用：

- 局部引力方向箭头
- 三维曲线构成的引力场
- 经过明确标识的辅助引力势能网格
- 探测器速度向量
- 合加速度向量
- 有引力与无引力的预测路线对比
- 最近接近点与飞掠区域

默认关闭复杂的教学辅助线。

用户主动开启观察模式后再显示。

所有辅助表现均应清晰说明其示意性质。

保留模型采用固定天体、简化重力和游戏化计分的事实。

避免将其描述为真实太阳系的精确轨道计算器，或将静态引力源造成的路径偏转错误描述为真实运动行星的净引力加速效果。

════════════════════════════════════
十、摄影机系统
════════════════════════════════════

请重新设计当前的 Overview 与 Chase Probe 摄影机。

当前版本中探测器可能与行星出现视觉上的不合理重叠，移动端追踪时也存在主体被遮挡的问题。

请提供四种完整摄影机模式。

01 — SYSTEM MAP

观察整个行星系统。

支持自由旋转、平移、缩放和恢复初始构图。

清晰展示探测器与三个目标的空间关系。

保持轨迹、目标和可交互区域可读。

根据不同屏幕比例独立计算构图，避免移动端只是将整个宇宙缩小。

02 — CHASE

跟随探测器航行。

摄影机位于探测器侧后方，保持合理的肩部偏移和前方观察空间。

使用速度方向、轨迹曲率和稳定的旋转参考系进行平滑跟随。

避免高速转向时摄影机突然翻转、旋转 180 度或产生剧烈抖动。

检查摄影机与行星的碰撞、主体遮挡和近裁剪问题。

探测器可以位于画面下方三分之一位置，为前方天体预留足够的空间。

03 — CINEMATIC

为三个目标分别编排独立电影镜头。

镜头变化由真实模拟事件、距离和飞行进度驱动。

包括：

- 探测器近距离揭示
- 星球地平线掠过
- 逆光太阳能板剪影
- 行星边缘日出
- 远距离长焦构图
- 高速近距离飞掠
- 恒星边缘的探测器剪影
- 最终航迹回顾

允许用户随时切换回手动摄影机。

04 — OBSERVATORY

独立观察天体与航天器。

允许点击目标后平滑移动至合适的观察位置。

提供行星自转、昼夜观察、云层观察、地表特写、恒星活动与探测器检查。

此模式必须能够暂停原任务，并在退出时准确恢复。

════════════════════════════════════
十一、深空摄影系统
════════════════════════════════════

请制作一个具有实际使用价值的 Photo Mode。

用户可以在航行、回放和观察过程中进入摄影模式。

进入后暂停模拟，隐藏非必要界面。

提供：

- 自由摄影机
- 环绕目标
- 焦距调整
- 相机滚转角
- 曝光补偿
- Bloom 强度
- 镜头耀斑开关
- 星空可见度
- 轨迹与标注开关
- 构图辅助线
- 4K PNG 导出

摄影模式的重要目标是让用户可以拍摄自己的太空艺术作品。

导出时需要根据设备支持情况处理最大纹理尺寸和显存限制。

导出完成后恢复原来的渲染分辨率、摄影机和飞行状态。

════════════════════════════════════
十二、任务摄影档案与航行回放
════════════════════════════════════

这是本次重制最有辨识度的新增功能。

每一次成功飞掠 Pelagos、Nyx 和 Helios 时，探测器都会记录一次具有实际任务数据的科学观测。

请在飞掠发生时保存真实的模拟位置、速度、探测器姿态、任务时间、目标和必要的摄影机信息。

使用这些真实状态从 Three.js 场景中生成一张经过独立构图的飞掠照片。

三张照片分别表现：

- Pelagos 的海洋、大气与晨昏线
- Nyx 的红色岩石地貌与巨大峡谷
- Helios 的炽热表面与探测器剪影

不能用与本次任务无关的预制静态宣传图代替实际飞掠记录。

用户在多次尝试中完成任务时，需要正确保留不同尝试所获得的观测照片。

不要凭空拼接一条从未实际飞行过的连续路线。

【Mission Replay】

保存完整飞行轨迹与关键事件，提供可交互的任务回放。

支持：

- 重播本次飞行
- 暂停
- 进度条拖动
- 慢速播放
- 快速播放
- 直接跳转至某次飞掠
- 切换不同摄影机
- 在回放中打开摄影模式

回放使用真实记录或可确定性重现的飞行数据。

回放不得修改正式游戏的分数和任务进度。

【Mission Archive】

完成全部三个目标后，进入一个具有收藏价值的深空任务档案页面。

展示：

- ASTRA-02 探测器名称
- 完成的三个天体
- 每次飞掠的实际顺序
- 三张任务观测照片
- 航行时间
- 飞掠得分
- 最近接近距离
- 完整飞行路径或分次航迹
- Replay Mission
- Fly Again
- Download Mission Report

任务档案应当具有高级科学考察手册、航天任务摄影画册和纪念明信片的视觉气质。

允许将三张照片、任务数据和轨迹整理为一张高分辨率的 PNG 纪念海报。

用户应该能够真正带走一份属于自己航行经历的纪念品。

════════════════════════════════════
十三、明确的游戏结局
════════════════════════════════════

当前版本完成三个飞掠后，主要通过状态文字和得分反馈结束任务。

请为本次重制设计完整、明确且具有情感记忆点的结局。

当第三个不同的天体完成飞掠时：

1. 立即确定任务完成状态，冻结本次正式计分。

2. 保存飞掠记录和任务快照。

3. 探测器调整姿态，通信天线缓慢转动。

4. 以克制的灯光与信号反馈表现最后一组观测数据正在传回。

5. 摄影机从探测器附近缓慢拉远，展现身后的恒星和此前经过的巨大空间。

6. 逐渐显示本次真实航迹与三个被记录的天体。

7. 画面淡入三张已经获得的观测照片。

8. 显示最终文字：

Three worlds.
One small traveller.
A signal sent home.

9. 进入稳定的 Mission Archive 完成页面。

结局演出持续约 8 至 15 秒。

允许用户跳过。

结局只触发一次，不允许重复计分、重复生成任务记录或无限循环。

结局演出属于展示层，不能继续改变已经完成的正式飞行状态。

进入完成页面后停止不必要的高负载动态计算。

玩家可以清楚地选择重新飞行、查看回放、下载任务档案或返回 Portal。

撞击和逃逸同样需要有明确的失败反馈与恢复操作，不得把玩家留在没有操作入口的深空画面中。

════════════════════════════════════
十四、UI 与交互重新设计
════════════════════════════════════

请重新设计目前偏向展示网页和信息面板的视觉布局。

目标是沉浸式的太空探索体验。

保留适当的科学观测信息，同时让宇宙场景占据主要视觉空间。

建议使用：

- 接近黑色的深空背景
- 温暖的象牙白字体
- 克制的琥珀金操作强调
- 冷蓝色轨迹
- 清晰的精密数字排版
- 极少量半透明背景
- 简洁的航天任务图标

避免传统 SaaS 仪表盘、过量的玻璃卡片、大标题遮挡天体、无关技术数据和赛博朋克式装饰。

首屏应该具有完整的视觉构图，能够看到探测器、主要行星和明确的出发操作。

保持以下功能容易发现：

- Launch
- Aim manually
- Camera
- Pause
- Reset
- Sound
- Fullscreen
- Photo Mode

飞行过程中收起大面积介绍文案。

当前任务进度可以收纳为紧凑的三个天体标识。

速度、时间和分数保留为简洁读数。

用户停止操作后，非必要界面自动淡出。

优先保证探测器、行星地平线、飞行方向和摄影主体不被控件覆盖。

【移动端】

必须为手机竖屏独立设计摄影机构图和操作布局。

在 390 × 844 等窄屏设备上，保证：

- 探测器具有足够的可见尺寸
- 太阳能板、主体和推进器不会被界面遮挡
- 行星不会在普通追踪镜头中遮住探测器
- 主要操作按钮可以单手触达
- 拖动探测器与旋转摄影机具有清晰区别
- 多点触摸缩放不会误触发发射
- 滑动页面和操作三维场景不会发生严重冲突
- 没有横向溢出或重要内容截断

更新 Portal 首页中第 02 个案例的预览图。

使用最终真实浏览器渲染的高质量画面作为封面，避免在 Portal 首页提前加载整个宇宙场景。

════════════════════════════════════
十五、声音与情绪设计
════════════════════════════════════

允许使用原创的程序化声音和合法可分发的音频资源。

制作安静、具有空间感的声音体验。

包括：

- 微弱的任务控制系统提示音
- 探测器内部设备运转声
- 发射时低频声音变化
- 进入飞掠区域时的科学仪器提示
- 通信链路与数据回传声音
- 接近恒星时逐渐增强的原创氛围音乐
- 最终完成任务时的简短旋律

遵循真实太空环境的表现逻辑。

真空中的外部机械运动不应像地球空气中一样直接传播巨大声音。

可以通过舱内传导、科学数据声化或非写实配乐表达情绪，并保持艺术表现的一致性。

音乐与声音需要由用户主动开启。

支持全局静音，并确保无声状态可以完成所有任务。

════════════════════════════════════
十六、开发流程与工作分配
════════════════════════════════════

请首先阅读：

AGENTS.md
.x/README.md
.x/design.md
.x/assets.md
packages/experience-orbital/README.md
packages/experience-orbital/ASSET_CREDITS.md
packages/experience-orbital/docs/rebuild-prompt.md
packages/experience-orbital/docs/spacecraft-prompt.md
packages/experience-orbital/docs/blender/README.md

检查当前分支和工作区状态，保留其他未提交修改。

正式修改前，请启动原有体验，在桌面端和手机端进行操作和截图。

至少记录原版的：

- 首屏
- 手动瞄准
- 引导发射
- 行星飞掠
- 追踪视角
- 任务完成

主动获取必要的真实参考图，并利用视觉理解工具研究行星摄影、太阳活动、航天器材质、太空摄影构图和曝光关系。

使用 NASA、ESA、JPL 及其他可靠、允许对应使用方式的资源。

所有新增第三方资源必须核实许可与署名要求。

在开始大规模功能开发前，优先建立一个具有封面级品质的 Pelagos 行星、探测器和恒星逆光组合镜头。

通过该镜头确定整个项目的色彩、曝光、模型精度、光照和后期处理标准。

如果当前执行环境允许使用子代理，请合理并行分配以下工作：

1. Pelagos 海洋行星、大气散射、云层及夜间灯光。
2. Helios 恒星表面、日冕和日珥，以及 Nyx 地貌。
3. Blender 探测器模型、材质、机械动画与资产导出。
4. 轨迹预览、引力可视化、飞行模拟回归测试。
5. 摄影机、飞掠演出、任务回放、观测照片与结局。
6. UI、响应式布局、声音和 Portal 集成。

根据实际可用并行数量分批完成。

由主代理负责统一美术方向、接口、模型尺度、渲染架构、最终集成和验收。

禁止将子代理的完成声明直接视为最终验收结果。主代理必须亲自验证集成后的实际体验。

════════════════════════════════════
十七、性能与工程质量
════════════════════════════════════

请保留以下工程约束：

- 保留案例编号 02。
- 保留 /experiences/orbital 路由。
- 保留 packages/experience-orbital 作为所属工程。
- 不破坏其他案例。
- 兼容 /threejs-x-space/ GitHub Pages 基础路径。
- 工程代码、公开文档、注释和界面使用英文。
- 游戏运行时主要资产本地化。
- 新增资产具有合法的公开分发权限。
- 保留可编辑 Blender 源文件、生成脚本及优化后的 GLB。
- 更新模型制作文档、README 与 ASSET_CREDITS.md。
- 保存本次原始重制需求的忠实英文翻译至 docs/remaster-prompt.md。
- 不提交构建输出、依赖目录、临时截图、缓存和大型未优化资产。

请采用合理的实时优化技术。

包括：

- 自适应像素比
- 分级行星材质
- 合理的纹理分辨率
- 按需加载高质量资源
- GPU 实例化
- Shader 优化
- 动态后期处理质量
- 轨迹数据复用
- 资源生命周期管理
- 视口外的渲染优化
- WebGL 上下文丢失恢复

桌面端以流畅运行作为目标。

移动端允许降低高成本体积效果、纹理和后期处理质量，同时保留核心玩法与主要视觉表现。

不要通过伪造帧率、固定录制帧率或只测试静止场景来宣称实时性能。

明确记录实际使用的浏览器、WebGL 渲染环境、分辨率和性能测试结果。

════════════════════════════════════
十八、必须执行的测试与验收
════════════════════════════════════

所有开发完成后，必须执行以下命令：

pnpm --filter @threejs-x-space/experience-orbital verify:flight
pnpm build
pnpm lint
pnpm typecheck

保留原有飞行验证脚本的重要断言，不得为了通过检查而删除、跳过或降低正确性要求。

增加必要的自动化测试，覆盖新引入的回放、任务完成、摄影记录和状态切换。

A. 飞行规则验收

- 默认引导航行可以成功完成。
- 默认飞掠顺序为 Pelagos → Nyx → Helios。
- 完整任务得分为 8,400。
- 模拟时间约为 9.625 秒。
- 最低碰撞安全余量大于 0.2 模拟单位。
- 原有五组预测及实际结果验证通过。
- 24、30、60、120、144 FPS 的固定时间步分组结果一致。
- 暂停时位置、速度、时间、得分与飞掠进度冻结。
- 恢复后最终结果与未暂停状态一致。
- 重试保留已获得的任务进度与得分。
- Reset 完整清除本次任务。
- 完成后不重复计分。
- 回放不会污染正式任务状态。
- 摄影模式不会修改飞行结果。

B. 浏览器交互验收

至少在以下视口进行实际验证：

- 1440 × 900 或相近桌面视口
- 390 × 844 手机竖屏
- 844 × 390 手机横屏

必须实际完成：

- 一次完整的引导航行
- 一次手动拖动发射
- 一次碰撞或逃逸后的重试
- 一次暂停与继续
- Overview 与 Chase 之间的切换
- 三个天体的独立观察
- 探测器独立观察
- 一次任务回放与时间轴拖动
- 一次摄影模式截图导出
- 一次完整任务档案生成
- 一次重新开始
- 返回 Portal 并重新进入
- 减少动态效果模式
- 生产基础路径访问及主要资源加载

检查浏览器控制台中的异常、Shader 编译失败、资源 404、WebGL 错误和未处理 Promise。

C. 视觉验收

至少保存并检查以下十二个真实浏览器画面：

01. 完整首屏
02. 探测器特写
03. Pelagos 海洋与云系
04. Pelagos 大气层日出
05. Nyx 地貌特写
06. Helios 恒星活动
07. 逆光探测器剪影
08. 手动轨迹预览
09. 行星飞掠追踪
10. 完整任务档案
11. 手机竖屏
12. 手机横屏

必须利用视觉理解能力查看实际截图。

不能仅依赖代码检查、自动化断言、截图文件存在或模型生成成功来判断视觉质量。

至少进行以下两轮明确的视觉评估：

第一轮，检查完整集成版本，记录具体的问题。

第二轮，针对第一轮发现的问题修复后，使用相同视角重新截图并验证。

重点检查：

- 行星是否仍然像简单贴图球体
- 探测器是否具有可信的金属和航天材质
- 云层是否具有真实的空间与明暗关系
- 大气层是否出现过厚的蓝色描边
- 恒星是否过曝或缺少表面结构
- 是否存在明显的物体穿插和摄影机穿模
- 追踪镜头是否稳定
- 是否出现明显轨迹锯齿和粒子串珠感
- 星空是否具有不自然的均匀分布
- 移动端是否遮挡主体
- UI 是否过度抢占画面
- 是否存在与太空环境不符的廉价特效

════════════════════════════════════
十九、明确的任务范围与优先级
════════════════════════════════════

本轮开发范围是有限且明确的。

必须完成以下核心交付：

P0 — 必须完成

1. 重制 Pelagos、Nyx、Helios 三个天体。
2. 升级 ASTRA-02 探测器资产与材质。
3. 重制太空环境、HDR 光照与后期处理。
4. 保持真实可交互的引力轨迹预测和飞行玩法。
5. 完成四种摄影机模式。
6. 完成三个目标的飞掠体验。
7. 实现摄影记录、任务回放与明确结局。
8. 完成任务档案与图像导出。
9. 重制桌面及移动端 UI。
10. 更新 Portal、相关文档并完成自动化与浏览器验证。

P1 — 在核心功能完成后执行

- 更复杂的局部体积云
- 更精细的极光和日珥模拟
- 高质量的独立音效与原创氛围音乐
- 额外的镜头预设和摄影参数
- 更高级的局部地表细节

P1 功能不能影响 P0 的完整交付。

明确排除以下扩展：

- 不新增第四个任务天体。
- 不扩展为完整太阳系模拟器。
- 不开发行星表面登陆玩法。
- 不开发多人游戏。
- 不开发用户账户与后端服务。
- 不开发 VR 或 AR 模式。
- 不重构其他独立体验。
- 不在任务完成后继续自行扩展新的玩法。

保留已有装饰性卫星与小行星带，不需要将它们扩展为新的任务目标。

除非用户另行要求，本轮完成上述范围后即应结束。

════════════════════════════════════
二十、Codex 执行边界与停止条件
════════════════════════════════════

请直接执行开发任务，不要只返回设计方案、技术建议、待办清单或伪代码。

在开发过程中主动解决常规技术问题，不需要用户逐步确认普通实现细节。

请遵守以下执行规则。

1. 在开始阶段建立有限的任务清单，明确当前重制范围、交付项和验证项。

2. 按照研究、原型、视觉开发、功能实现、集成、验证和交付的顺序推进。

3. 不要在已经能够继续执行的情况下停下来询问用户是否继续。

4. 不要因某一种实现方案失败就直接放弃，允许在任务范围内采用合理替代方案。

5. 每次视觉修复必须对应一个具体、可观察的问题。不要没有目标地反复调整已经合格的材质、颜色、尺寸或动画参数。

6. 至少完成两轮视觉检查。完成两轮后，仅继续修复尚未通过验收的明确问题。

7. 当全部 P0 功能完成、规定检查通过、浏览器交互和视觉验收完成后，立即进入最终交付阶段。

8. 不得因为仍然存在可选的视觉改善空间而无限延长任务。

9. 不得在已经达到完成条件后重新扩大任务范围、改变整体艺术方向或重新开始整个项目。

10. 用户另行指定的时间限制或系统提供的截止时间属于执行上限。无需刻意消耗全部剩余时间。所有完成条件达到后可以提前结束。

11. 如果遇到某个无法通过当前权限、现有工具和合理替代方案解决的真实阻塞，完成其余能够独立完成的工作后，明确报告阻塞原因、尝试过的解决方法和未完成项目。

12. 不允许将尚未运行的测试、未实际看到的画面或未验证的功能声明为完成。

13. 不创建自动化任务、定时任务、后台长期监控或与本次重制无关的工作。

14. 未经用户明确授权，不要执行 Git commit、push、远程部署或发布操作。

15. 结束前确认所有本次启动的构建、导出、测试、截图和录制任务已经执行完成或明确失败。清理自己创建的无用临时进程和中间产物，不影响用户原有进程及文件。

════════════════════════════════════
二十一、任务完成定义 Definition of Done
════════════════════════════════════

仅当以下条件全部满足时，才可以将本次任务标记为 COMPLETE。

[ ] 三个主要天体均已完成视觉重制。
[ ] ASTRA-02 已完成资产与材质升级。
[ ] 完整引导航行能够正常完成。
[ ] 手动发射、轨迹预测及失败恢复正常。
[ ] 三个任务目标都具有独立的飞掠表现。
[ ] 四种摄影机模式能够正常使用。
[ ] 摄影模式与图片导出正常。
[ ] 任务回放可以播放、暂停和拖动。
[ ] 最终任务档案能够展示真实飞掠记录和照片。
[ ] 游戏具有明确且仅触发一次的完成状态。
[ ] 桌面端、手机竖屏及横屏已经实际检查。
[ ] 完成规定的十二个浏览器截图及两轮视觉评估。
[ ] verify:flight 通过。
[ ] pnpm build 通过。
[ ] pnpm lint 通过。
[ ] pnpm typecheck 通过。
[ ] 生产基础路径与 Portal 导航验证通过。
[ ] README、资源署名和制作文档已经同步。
[ ] 没有已知的阻塞性运行错误。
[ ] 已检查最终 Git 差异及交付文件。

P1 可选功能的缺失不影响 COMPLETE 状态，但必须在最终回复中如实说明。

任何未通过的 P0 验收项都不得被静默忽略。

════════════════════════════════════
二十二、最终交付与明确结束协议
════════════════════════════════════

任务完成后，必须主动向用户发送一次明确的最终回复，并结束当前任务。

最终回复使用中文。

最终回复必须包括以下内容。

1. 任务结果

明确说明本次任务属于 COMPLETE、PARTIAL 或 BLOCKED 中的哪一种。

2. 已完成的改进

简洁列出完成的视觉、动画、交互与工程工作。

3. 运行方式

提供实际可用的本地启动命令和访问路径。

未部署时明确说明当前为本地版本，不要声称线上网站已经更新。

4. 视觉成果

提供可访问的截图、原版与新版对照，以及一段由真实浏览器场景录制的航行演示视频。

如果当前环境无法生成视频，请说明具体原因，并提供实际截图与交互验证作为替代证据。

5. 验证结果

使用表格列出各项检查及其实际结果，至少包含：

- verify:flight
- build
- lint
- typecheck
- 桌面端浏览器
- 移动端浏览器
- 引导航行
- 手动发射
- 任务档案
- 回放与图片导出
- 生产基础路径

6. 性能与限制

说明实际测试环境、已知问题、未完成的可选功能，以及无法验证的设备性能。

7. 工作区状态

说明主要修改目录和文件，是否存在未提交变更，以及是否执行过 commit、push 或部署。

最终状态只能使用以下三种之一。

COMPLETE

所有 P0 功能及强制验收项已完成，能够正常运行并交付。

PARTIAL

存在可以交付的可运行版本，但仍有部分 P0 功能或强制验收项没有完成，并且当前已达到明确的执行限制或无法继续解决的客观条件。

必须列出未完成项和原因。

BLOCKED

存在无法解决的关键依赖、权限、运行环境或其他技术阻塞，导致无法交付可运行的核心体验。

必须说明阻塞原因和恢复所需的具体条件。

最终回复的最后一行必须独立输出以下三个结束标记之一：

[ORBITAL_REMASTER_COMPLETE]

[ORBITAL_REMASTER_PARTIAL]

[ORBITAL_REMASTER_BLOCKED]

不得同时输出多个结束标记。

不得在中间进度更新中提前输出结束标记。

输出最终结束标记后，本轮任务正式结束。

不要继续调用工具、修改文件、创建新任务、追加可选功能或等待用户进一步指示。

不要以“我还可以继续优化”“是否需要我继续”或类似询问作为结尾。

在所有明确的完成条件已经满足时，直接完成交付并结束。

════════════════════════════════════
最终艺术目标
════════════════════════════════════

请让我在第一次看到 Pelagos 的大气层日出时感到震撼。

在探测器掠过 Nyx 的巨大峡谷时感受到速度与危险。

在一艘微小的人造探测器成为巨大恒星前的剪影时，感受到宇宙的壮丽与人类探索的渺小。

最后，当三张属于本次航行的深空照片被传回时，让我感受到这趟旅程真正发生过。

请将它制作成一部能够亲自操控、能够暂停、能够探索、能够摄影、能够重温，并且拥有明确结局的交互式深空电影。
```

<details class="prompt-language" lang="en" id="english">
<summary>English</summary>

````text
# ORBITAL — The Grand Tour

*English translation of the original remaster request*

Please give experiment 02, Orbital Playground, in the current `threejs-x-space` project a comprehensive visual remaster, an interaction upgrade and a redesign of the game experience.

The [current live experience](https://cofy-x.github.io/threejs-x-space/experiences/orbital) lives in `packages/experience-orbital` in the project. The suggested title for the remaster is **ORBITAL — The Grand Tour**. The Chinese concept translates as *A Voyage into Deep Space*.

Use Three.js, React Three Fiber, Blender, custom GLSL shaders, HDR rendering, physically based materials and high-quality real-time graphics to create a 3D space exploration experience in the browser. Give it the photographic quality of a cinematic deep-space film, magnificent cosmic environments, convincing spacecraft construction, real-time gravitational trajectory calculations and rich interaction.

You may substantially rework the rendering architecture, models, scenes, cameras, materials, UI and interaction design. Preserve the existing, verified core gravity simulation, trajectory prediction, flyby scoring and mission recovery mechanisms.

Actually complete the implementation and assets, run the experience in a browser, assess the visuals, fix problems, test the result and deliver it. Strictly observe the scope, completion conditions and closing protocol at the end of this request.

## 1. Core art direction

I want the visual quality of a first-rate space documentary, scientific visualization, deep-space photography and cinematic cosmic effects.

Study the following in particular.

- Real space photography published by NASA, ESA and JPL
- Earth's curvature and atmosphere photographed from crewed spacecraft
- Images from close planetary flybys by deep-space probes
- High-quality planetarium dome films
- The industrial design of real aerospace vehicles
- Lighting, shadow and exposure at cosmic scales
- Vast differences in scale and the visual sense of isolation in space

The mood should be peaceful, majestic, mysterious and solitary, full of curiosity about exploring unknown worlds. Make players feel that a tiny human-made probe is crossing a realm of celestial bodies vastly larger than itself.

Avoid the look of an ordinary classroom solar system model. Avoid similar-sized spheres floating against a star field, cheap purple neon nebulae, dense particles and excessive bloom.

I want users to be able to turn off the entire UI and take a frame from any major shot that stands on its own as high-quality space photography.

## 2. Core mission and gameplay

Keep the core mission of Orbital Playground. Players control a deep-space probe called ASTRA-02. They set the launch direction and initial speed and let gravity from several bodies bend the trajectory.

A complete guided voyage visits the following destinations in order.

1. **Pelagos** is an azure ocean planet.
2. **Nyx** is a red rocky planet with enormous impact craters and mountain canyons.
3. **Helios** is a star with a blazing surface and spectacular prominences.

Give each target its own art direction, lighting, flyby sequence and reasons to explore it. Offer two primary ways to play.

### Guided Expedition

Start the complete, previously verified voyage with a clear primary button. Keep the existing guided trajectory that successfully completes all three flybys.

Add cinematic camera choreography, slow motion at flybys, key event cues and a photographic mission record. Adjust playback speed so the whole film takes about 45 to 75 seconds to watch while preserving the original simulation time, orbital calculations and scoring results.

Let users skip, pause or resume the guided sequence and take over the camera.

### Free Flight

Let players drag the probe directly to design their own launch direction and speed. Show how gravity affects the forecast in real time. Start the actual simulation immediately on release.

Allow experimentation with routes, flyby orders and launch strategies. Retain collisions, escape, successful flybys, consecutive flybys, retry and full reset. Never force players to watch an introduction before playing.

## 3. Redesign space and the sense of scale

One of the main problems with the current version is that the bodies and the probe look like miniature models arranged together. Rethink the visual scale, camera distances, composition and depth.

Preserve the verified logical coordinates and flight physics. You may decouple presentation from physics using independent camera strategies, render coordinate transformations, display scales and layered rendering to convey extreme differences in size.

Keep every change of visual scale consistent with the trajectory preview, flight position, picking and collision presentation. The probe must never appear to have entered a planet while the physics model still considers it safe.

Create three clear planes of depth.

### Foreground

- Precision spacecraft structures
- Solar panels and metallic casing
- Scientific instruments
- Restrained thruster glow
- A few nearby passing space rocks

### Middle distance

- Immense planetary silhouettes
- Day-night boundaries
- Atmospheric arcs of light
- A moon
- Rocky fragments and an asteroid belt
- Flight paths with three-dimensional depth

### Background

- Stars with varied brightness, color and spatial distribution
- Extremely subtle galactic dust with convincing layers
- Faint outlines of distant galaxies
- Deep, dark space
- Faint scattered light associated with the primary light source

Avoid an evenly lit blue-purple universe. Large areas of deep black are essential to the sense of solitude and distance and the silhouettes of enormous bodies.

Give the sky a rich tonal range with a natural distribution of bright and faint stars. Avoid visibly tiled star maps, evenly scattered dots and decorative colored particles.

As the camera approaches intense sunlight, exposure changes should naturally dim the stars. In planetary shadow, distant stars should gradually become visible again as the camera adapts.

## 4. Pelagos — The Ocean World

Make Pelagos, the first planet, the most visually compelling ocean world in the experience. Give it vast deep-blue oceans, complex continents, coastlines, snowy mountains, deserts, polar ice and immense white cyclonic cloud systems.

Make full use of the existing NASA Blue Marble, cloud and night-light textures. Where needed, acquire higher-resolution real reference data and textures from reliable sources that permit redistribution in this project.

Use a layered planetary rendering system.

### Layer 1 — Surface

- Distinct material responses for land, desert, snow, ice and water
- Subtle color and terrain variations along coastlines and across continents
- Realistic specular reflections of the sun on water, or sun glint
- Spatial variation in surface normals and roughness
- Distinctive reflectance for polar ice caps compared with ordinary land
- Night lights visible mainly on the unlit side

### Layer 2 — Clouds

- Three-dimensional clouds separate from the surface
- Large cloud masses with a sense of varying thickness and altitude
- Recognizable tropical cyclones and weather systems
- Fine cirrus, stratus and cloud bands
- Slow, independent cloud movement
- Shadows cast onto the surface in the correct direction
- A sense of thickness and light transmission near the horizon

You may use multiple cloud shells, procedural noise, precomputed data, local volumetric sampling or other techniques suited to real-time rendering in a browser.

### Layer 3 — Atmospheric scattering

Pay special attention to a realistically layered atmosphere. Study Rayleigh scattering, Mie scattering and precomputed atmospheric scattering techniques.

Show the following effects.

- An extremely thin blue atmospheric arc as seen from space
- A crisp blue Earth-like limb
- Gold to orange-red transitions at sunrise and sunset
- Multiple layers of optical change near the terminator
- Soft transmission where sunlight grazes the atmosphere
- A faint atmospheric silhouette on the unlit side

Avoid a thick, evenly glowing blue outline around the planet.

### Layer 4 — Aurora and night phenomena

Add very subtle animated auroras at appropriate high latitudes on the night side. Give them three-dimensional curtains, slowly shifting bands and delicate green or cyan brightness gradients. At night, clouds should visibly obscure city lights on the continents.

### Signature flyby shot

The probe enters the shadow of Pelagos. The surroundings briefly darken and distant stars gradually appear. The camera moves slowly behind and to one side of the probe as the great curve of the planet fills the frame.

Then the star gradually emerges over the limb. A shaft of gold first lights the atmosphere, then sweeps across the clouds, the sea, the probe's gold insulation and its solar panels.

This is one of the most important signature shots in the whole experience. If the existing physical trajectory cannot produce a full sunrise from occultation, achieve this composition in an independent planetary observation view or the mission replay camera. Never secretly alter the core flight path for the sake of the sequence.

## 5. Nyx — The Rust World

Nyx, the second planet, is a more desolate, silent rocky world with spectacular terrain. Study real photographs of Mars, the Moon and rocky bodies in deep space.

Build a palette of reddish brown, rust, dark ocher and pale sand with patches of gray-black rock.

Focus on these features.

- Vast impact craters
- Canyons and mountain ranges
- Ancient, dry riverbeds
- Volcanoes and rocky plateaus
- Weathered landforms
- Rock and surface roughness at multiple scales
- Faint dust and a thin atmosphere
- Orange-red transmitted light near the horizon
- Fine mountain shadows along the terminator

Use height maps, normal maps and terrain details grounded in actual topography wherever possible. Do not simply use the color texture as the only height map.

For close views, you may use local subdivision, terrain levels of detail, parallax mapping or separate regional terrain rendering. Preserve the full planetary silhouette at a distance and believable surface relief up close.

### Signature flyby shot

The probe races toward Nyx as the planet gradually fills the view. The camera looks along a tangent close to the horizon. Enormous craters and canyons sweep by below, with golden sunlight drawing out long, slender mountain shadows. The solar panels and antenna form clear silhouettes in the foreground.

As gravity gradually turns the probe, the horizon slides from the bottom of the frame to the side. Finally, the probe reenters deep space.

This chapter should convey desolation, speed, danger and immense scale.

## 6. Helios — The Living Star

Helios, the third body, is the final destination and the visual climax of the journey. Completely upgrade the existing stellar shader.

The goal is a star with continuously changing surface activity, complex magnetic structures and a sense of immense energy. Study actual solar observations from NASA's Solar Dynamics Observatory.

Focus on the following.

- Solar granulation at multiple scales
- A slowly evolving photosphere
- Sunspots with layered structure
- Bright active regions
- Luminous structures at the edge
- Solar limb darkening
- A chromosphere with spatial thickness
- A corona extending beyond the star
- Local prominences and magnetic loops
- Enormous arches of plasma
- HDR emission and adaptive exposure

You may use multiscale noise, procedural flow fields, three-dimensional curves, volumetric ray marching, precomputed animation data and custom GLSL shaders.

Avoid applying simple orange noise to a sphere. Clearly differentiate the scale, motion speeds and depth of the various structures. Prominences should have realistic arcs and continuously flowing filaments. Avoid random particles of flame spraying outward.

Control brightness carefully. Even as the brightest object in the scene, the star should show photospheric and sunspot detail under suitable exposure. Clearly distinguish visible-light rendering from an artistic interpretation of solar observations.

### Signature flyby shot

The camera sits behind the probe with the enormous star filling the distant view. As the probe approaches, the prominences at the edge come into focus and brightness increases.

In a specially composed side view, show the dark silhouette of the probe skimming the star's bright edge. The metal edges of the spacecraft catch extremely bright warm highlights. Huge arches of plasma flow slowly in the background.

Finally the camera pulls away to reveal the immense difference in scale between the star and the probe. Make this the most breathtaking shot in the experience.

## 7. Remaster the ASTRA-02 deep-space probe

Blender is already installed on this machine. Make full use of the Blender CLI, Python scripts and any available Blender MCP tools to inspect and upgrade the existing ASTRA-02 model.

The existing files are `docs/blender/astra-probe.blend`, `scripts/build-spacecraft.py` and `src/assets/astra-probe.glb`.

You may substantially rework the geometry, materials, textures and animation hierarchy. Study real deep-space probes, artificial satellites, planetary exploration missions and spacecraft manufacturing.

Design an original, distinctive deep-space probe. Focus on these elements.

- A central instrument bay with a physically plausible structure
- Layered aluminum alloy and ceramic composite construction
- Gold multilayer insulation (MLI)
- Wrinkles, joins, seams and surface sheen on the insulation
- Finely detailed deep-blue photovoltaic arrays
- Individually discernible cells, conductive grid lines and supporting frames
- A high-gain communications antenna with realistic curvature
- An antenna feed and fine supporting struts
- A separate optical camera and sensors
- Radiators and thermal control equipment
- Small attitude control nozzles
- Precisely constructed ion propulsion
- Cable harnesses, connectors, bolts and mounting clips
- Antennas, scientific instruments and maintenance markings
- Original ASTRA-02 identification and mission insignia

Avoid overly smooth, uniform white plastic. Give the probe a genuine aerospace industrial finish. Study gold foil reflections at different angles of incidence, the intricate structure of deep-blue solar panels, metallic edge highlights and how the instruments occlude one another.

Add animations grounded in the actual mechanisms.

- Solar panels deploy and fold
- Solar arrays slowly adjust their orientation
- The communications antenna redirects
- The optical camera turns toward its target
- Science instruments activate as the probe enters a flyby region
- The ion thruster briefly fires and shuts down
- Data transmission follows mission completion

Keep the thruster effects consistent with the flight model. Free flight relies mainly on initial velocity and gravity. Avoid sustained large flames that would imply continuous acceleration absent from the model. Reduce or turn off the main thruster glow during coasting.

### Independent spacecraft observation

Let users pause their mission and inspect the probe under realistic space lighting.

- Rotate freely through 360 degrees
- Zoom in for macro inspection
- Click the solar panels, antenna, camera and thruster
- Demonstrate solar array deployment independently
- Adjust the direction of sunlight
- Hide the interface to photograph the probe
- Resume the current mission

Entering and leaving inspection must preserve the actual flight state, score and mission progress.

## 8. HDR lighting and realistic space photography

Build a unified linear HDR rendering pipeline. Draw on techniques already verified in the project to redesign lighting for outer space.

Focus on these effects.

- The star as the main directional light source
- Consistent illumination directions on the craft and celestial bodies
- Colored light reflected onto the probe from planetary surfaces, or planetshine
- Occlusion and eclipse shadows from planets and moons
- Self-shadowing across detailed spacecraft structures
- High-quality reflections on metal and glass
- Planetary atmospheric transmission
- Automatic exposure under intense light
- Smooth brightness adaptation between backlighting and direct illumination
- Restrained HDR bloom
- Moderate lens flare and diffraction
- Slight lens distortion and film grain
- High-quality antialiasing

Respect the characteristics of light in real space. Avoid widespread terrestrial volumetric fog and ordinary shafts of light through air in near-vacuum.

Rim light, scattering and soft halos must have identifiable sources such as an atmosphere, the stellar corona, thin dust, lens optics or local reflection.

When a planet obscures the star, attenuate lens flare and direct lighting appropriately. A fully occulted star must never produce flare shining through a planet. Avoid excessive ambient light that illuminates every surface of the probe equally. Preserve photographic dynamic range and detail in the shadows.

## 9. Gravity simulation and trajectory visualization

The existing gravity simulation and automated verification are important assets. Preserve the fixed-step core integrator and the shared computation model for forecasts and actual flights.

See `src/space-config.ts` and `scripts/verify-flight.ts`. The verified baseline is as follows.

- Simulation step of 1/120 second
- Prediction horizon of 16 seconds
- Default guided expedition lasting about 9.625 simulated seconds
- Default order of Pelagos → Nyx → Helios
- Complete mission score of 8,400
- Minimum guided collision safety margin of approximately 0.244 simulation units

Do not change these underlying rules or verification results unless you identify a clear defect.

Substantially improve orbital interaction. Show the following while the player holds and pulls back the probe.

- Launch direction
- Initial speed
- Predicted trajectory
- Point of closest approach to a body
- Expected flyby targets
- Predicted collision point
- Possible direction of escape

Render the path as a smooth, antialiased continuous curve with convincing spatial depth. Avoid a main trail built from large numbers of visibly separate small spheres.

When the path passes behind a body, use appropriate depth occlusion or clearly indicate the hidden portion with dashes.

Use simple colors and line styles to distinguish safe paths, valid flybys, collision risks, escape risks and paths already flown.

Communicate predicted flybys and the ultimate outcome correctly. A trajectory can earn a flyby and then escape. The interface should communicate both. Never let aesthetic adjustments move the displayed path away from the simulated orbit.

### Gravity Lens

Add a switchable visualization that lets users observe how gravity affects speed and direction. Possible techniques include the following.

- Local gravity direction arrows
- A gravity field formed from three-dimensional curves
- A clearly labeled illustrative gravitational potential grid
- The probe's velocity vector
- The net acceleration vector
- Predictions with and without gravity
- Closest approaches and flyby zones

Keep complex teaching aids off by default. Show them only after users explicitly enable the observation mode. Clearly explain that these visual aids are schematic.

Keep it clear that the model uses fixed bodies, simplified gravity and game scoring. Avoid describing it as a precise orbital calculator for the real solar system. Do not misrepresent deflection by stationary gravity sources as the net speed gain of a gravity assist from a real moving planet.

## 10. Camera system

Redesign the existing Overview and Chase Probe cameras. In the current version the probe and a planet can overlap in a visually implausible way, and the subject can be obscured in mobile tracking shots.

Provide four complete camera modes.

### 01 — System Map

Show the entire planetary system. Support free rotation, panning, zoom and restoration of the initial composition.

Make the spatial relationships between the probe and all three targets clear. Keep trajectories, targets and interactive areas legible. Calculate framing independently for different aspect ratios. Avoid simply shrinking the whole universe on mobile.

### 02 — Chase

Follow the probe in flight. Place the camera behind and slightly to the side of the spacecraft, with a reasonable shoulder offset and room to see ahead.

Use the velocity direction, trajectory curvature and a stable rotational frame of reference to track smoothly. Avoid sudden flips, 180-degree turns or severe shaking when the probe turns at high speed. Check for camera collisions with planets, occlusion of the subject and near-plane clipping.

The probe can sit in the lower third of the frame, leaving ample room for the bodies ahead.

### 03 — Cinematic

Choreograph distinct cinematic shots for each of the three targets. Drive shot changes from actual simulation events, distance and flight progress.

- Reveal the probe in close-up
- Skim a planetary horizon
- Silhouette backlit solar panels
- Watch a sunrise over a planet's limb
- Frame a distant telephoto shot
- Fly by at close range and high speed
- Silhouette the probe against the stellar limb
- Look back at the final trajectory

Allow users to return to a manual camera at any time.

### 04 — Observatory

Provide independent inspection of the celestial bodies and the spacecraft. Let users click a target and move smoothly to a suitable observation point.

Offer planetary rotation, day and night views, cloud observation, surface close-ups, stellar activity and probe inspection. Pause the original mission and restore it precisely on exit.

## 11. Deep-space photography

Create a genuinely useful Photo Mode. Let users enter it during flight, replay or observation. Pause the simulation and hide unnecessary interface elements on entry.

Provide these controls and capabilities.

- Free camera
- Orbit around a target
- Focal length adjustment
- Camera roll
- Exposure compensation
- Bloom intensity
- Lens flare toggle
- Star visibility
- Trajectory and annotation toggles
- Composition guides
- 4K PNG export

An important goal of Photo Mode is to let users make their own space art.

Respect each device's maximum texture size and graphics memory limits during export. Restore the original render resolution, camera and flight state afterward.

## 12. Mission photography archive and replay

This is the most distinctive addition in the remaster. Every successful flyby of Pelagos, Nyx or Helios should produce a scientific observation with actual mission data.

At each flyby, record the true simulated position, velocity, probe attitude, mission time, target and necessary camera information. Use these recorded states to render an independently composed flyby photograph from the Three.js scene.

The three photographs should depict the following subjects.

- Pelagos and its ocean, atmosphere and terminator
- The red rocky terrain and immense canyons of Nyx
- The blazing surface of Helios with the probe in silhouette

Do not substitute prebuilt promotional stills unrelated to the mission for real flyby records.

If a player completes the mission across several attempts, correctly retain the observation photographs earned on each attempt. Never connect separate flights to invent a continuous route that was never flown.

### Mission Replay

Save the complete trajectory and key events. Provide an interactive mission replay with the following features.

- Replay the flight
- Pause
- Scrub the timeline
- Slow playback
- Fast playback
- Jump directly to a particular flyby
- Switch cameras
- Open Photo Mode during replay

Use recorded flight data or data that can be reproduced deterministically. Replay must never change the official score or mission progress.

### Mission Archive

Once all three objectives are complete, enter a collectible deep-space mission archive page. Include the following.

- The probe name ASTRA-02
- The three completed bodies
- The actual order of the flybys
- Three mission observation photographs
- Flight time
- Flyby scores
- Closest approach distances
- The full flight path or separate tracks for each attempt
- Replay Mission
- Fly Again
- Download Mission Report

Give the archive the visual character of a fine scientific expedition handbook, a space mission photography book and a souvenir postcard.

You may combine the three photographs, mission data and trajectories into a high-resolution commemorative PNG poster. Users should be able to take home a genuine keepsake from their own voyage.

## 13. A clear ending

The current experience communicates the end of a mission primarily through status text and a score after three flybys. Design a complete, unmistakable and emotionally memorable ending for this remaster.

When the player completes a flyby of the third distinct body, follow this sequence.

1. Immediately mark the mission complete and freeze its official score.
2. Save the flyby records and a mission snapshot.
3. Have the probe adjust its attitude and the communications antenna turn slowly.
4. Use restrained lighting and signal feedback to convey the transmission of the final observations.
5. Pull the camera slowly away from the probe, revealing the star behind it and the vast space it has traversed.
6. Gradually reveal the actual flight paths and the three recorded bodies.
7. Fade in the three observation photographs earned on the journey.
8. Display the final words.

   > Three worlds.<br>
   > One small traveller.<br>
   > A signal sent home.

9. Enter a stable Mission Archive completion page.

The ending should last approximately 8 to 15 seconds and be skippable. Trigger it only once. Never repeat scoring, duplicate mission records or loop indefinitely.

The ending belongs to the presentation layer. It must leave the completed official flight state unchanged. Stop unnecessary high-cost dynamic calculations once the completion page opens.

Give players clear choices to fly again, view the replay, download their mission archive or return to the Portal.

Collisions and escapes also need clear failure feedback and recovery actions. Never leave players stranded in deep space without controls.

## 14. Redesign the UI and interactions

Redesign the current layout, which resembles a showcase webpage with information panels. Aim for immersive space exploration. Retain appropriate scientific observation information while giving most of the visual space to the universe.

Suggested design elements include the following.

- A nearly black deep-space background
- Warm ivory lettering
- Restrained amber-gold accents for actions
- Cool blue trajectories
- Clear, precise numerical typography
- Very few translucent backgrounds
- Simple space mission icons

Avoid conventional SaaS dashboards, excessive glass cards, large headings obscuring celestial bodies, irrelevant technical data and cyberpunk decoration.

Compose the entire opening view so the probe, the main planet and a clear departure action are visible. Keep these functions easy to discover.

- Launch
- Aim manually
- Camera
- Pause
- Reset
- Sound
- Fullscreen
- Photo Mode

Collapse large introductory passages during flight. Mission progress can be condensed into three compact symbols for the celestial bodies. Keep speed, time and score as concise readouts.

Automatically fade unnecessary UI after inactivity. Prioritize unobstructed views of the probe, planetary horizon, direction of flight and photographic subject.

### Mobile

Design a separate camera composition and control layout for portrait phones. On narrow screens such as 390 × 844, ensure the following.

- The probe is large enough to see clearly.
- The UI keeps the solar panels, main body and thruster visible.
- Planets do not hide the probe in normal tracking shots.
- Primary buttons are within one-handed reach.
- Dragging the probe and rotating the camera are clearly distinct.
- Pinch zooming never accidentally triggers a launch.
- Scrolling the page and manipulating the 3D scene do not seriously interfere.
- There is no horizontal overflow or clipping of important content.

Update the preview image for experiment 02 on the Portal home page. Use a high-quality frame rendered in a real browser from the final experience. Avoid loading the entire universe scene on the Portal home page.

## 15. Sound and emotional design

You may use original procedural audio and legally redistributable audio assets. Create a quiet soundscape with a sense of space.

- Subtle mission control cues
- The operation of equipment inside the probe
- Low-frequency changes at launch
- Scientific instrument cues on entering a flyby region
- Communications link and data return sounds
- Original ambient music that gradually builds as the probe approaches the star
- A short melody on final mission completion

Respect the logic of a real space environment. Avoid loud external mechanical sounds traveling through vacuum as if through air on Earth.

Use sound conducted through the interior, scientific data sonification or nonliteral scoring to convey emotion while keeping a consistent artistic approach.

Music and sound must require active opt-in. Support global mute and ensure every mission can be completed in silence.

## 16. Development process and division of work

Read these files first.

- `AGENTS.md`
- `.x/README.md`
- `.x/design.md`
- `.x/assets.md`
- `packages/experience-orbital/README.md`
- `packages/experience-orbital/ASSET_CREDITS.md`
- `packages/experience-orbital/docs/rebuild-prompt.md`
- `packages/experience-orbital/docs/spacecraft-prompt.md`
- `packages/experience-orbital/docs/blender/README.md`

Check the current branch and working tree. Preserve other uncommitted changes.

Before making changes, start the original experience, interact with it and take screenshots on desktop and mobile. Capture at least these original states.

- Opening view
- Manual aiming
- Guided launch
- Planetary flyby
- Tracking view
- Mission completion

Proactively obtain the necessary real reference images. Use visual understanding tools to study planetary photography, solar activity, spacecraft materials, space photography composition and exposure relationships.

Use resources from NASA, ESA, JPL and other reliable sources that permit the intended uses. Verify licenses and attribution requirements for all new third-party resources.

Before developing features at scale, prioritize a cover-quality composition showing Pelagos, the probe and backlighting from the star. Use this shot to set the project's standards for color, exposure, model detail, lighting and postprocessing.

If the execution environment supports subagents, divide the following work sensibly in parallel.

1. Pelagos, its ocean, atmospheric scattering, clouds and night lights
2. Helios, its stellar surface, corona and prominences, plus the terrain of Nyx
3. Blender probe model, materials, mechanical animation and asset export
4. Trajectory preview, gravity visualization and regression tests for the flight simulation
5. Cameras, flyby sequences, mission replay, observation photos and ending
6. UI, responsive layout, sound and Portal integration

Work in batches according to the number of parallel slots available.

The primary agent is responsible for consistent art direction, interfaces, model scale, rendering architecture, final integration and acceptance. Never treat a subagent's completion statement as final acceptance. The primary agent must personally verify the integrated experience in operation.

## 17. Performance and engineering quality

Retain the following engineering constraints.

- Keep experiment number 02.
- Keep the `/experiences/orbital` route.
- Keep `packages/experience-orbital` as the owning package.
- Preserve the other experiments.
- Support the `/threejs-x-space/` GitHub Pages base path.
- Use English for code, public documentation, comments and interface copy.
- Keep primary runtime assets local.
- Ensure new assets may legally be distributed publicly.
- Preserve the editable Blender source, generator scripts and optimized GLB.
- Update model authoring documentation, the README and `ASSET_CREDITS.md`.
- Save a faithful English translation of this original remaster request in `docs/remaster-prompt.md`.
- Do not commit build outputs, dependency directories, temporary screenshots, caches or large unoptimized assets.

Use appropriate real-time optimizations, including the following.

- Adaptive pixel ratio
- Planetary material quality levels
- Sensible texture resolutions
- On-demand loading of high-quality resources
- GPU instancing
- Shader optimization
- Dynamic postprocessing quality
- Reuse of trajectory data
- Resource lifecycle management
- Offscreen rendering optimizations
- Recovery from WebGL context loss

Target smooth desktop performance. Mobile may reduce expensive volumetric effects, texture resolution and postprocessing quality while retaining the core gameplay and primary visual effects.

Do not claim real-time performance using invented frame rates, fixed recording frame rates or static scenes alone. Clearly record the browser, WebGL rendering environment, resolution and actual performance results.

## 18. Mandatory tests and acceptance

Once all development is complete, run these commands.

```sh
pnpm --filter @threejs-x-space/experience-orbital verify:flight
pnpm build
pnpm lint
pnpm typecheck
```

Retain the important assertions from the original flight verification script. Never remove or skip them or weaken correctness requirements to pass checks.

Add the automated tests needed to cover replay, mission completion, photographic records and state transitions.

### A. Flight rules

- The default guided expedition succeeds.
- The default flyby order is Pelagos → Nyx → Helios.
- The complete mission earns 8,400 points.
- Simulation time is approximately 9.625 seconds.
- The smallest collision safety margin exceeds 0.2 simulation units.
- All five original prediction-versus-flight fixtures pass.
- Grouping fixed steps at 24, 30, 60, 120 and 144 FPS produces identical results.
- Pause freezes position, velocity, time, score and flyby progress.
- Resuming produces the same final outcome as an uninterrupted flight.
- Retry preserves earned mission progress and score.
- Reset completely clears the current mission.
- Completion never awards points again.
- Replay leaves the official mission state intact.
- Photo Mode preserves the flight result.

### B. Browser interactions

Actually test at least these viewports.

- Desktop at 1440 × 900 or a similar size
- Portrait phone at 390 × 844
- Landscape phone at 844 × 390

Actually complete the following checks.

- One full guided expedition
- One manual drag launch
- A retry after a collision or escape
- A pause and resume
- Switching between Overview and Chase
- Independent observation of all three bodies
- Independent probe inspection
- Mission replay and timeline scrubbing
- A screenshot export from Photo Mode
- Generation of a complete mission archive
- A fresh start
- Returning to the Portal and reentering the experience
- Reduced motion mode
- Access and primary asset loading under the production base path

Check the browser console for exceptions, shader compilation failures, asset 404s, WebGL errors and unhandled promise rejections.

### C. Visual acceptance

Save and inspect at least the following twelve actual browser views.

1. Full opening screen
2. Probe close-up
3. Pelagos oceans and cloud systems
4. Sunrise through the atmosphere of Pelagos
5. Close-up of Nyx terrain
6. Stellar activity on Helios
7. Backlit probe silhouette
8. Manual trajectory preview
9. Planetary flyby tracking shot
10. Complete mission archive
11. Portrait phone
12. Landscape phone

Use visual understanding to look at the actual screenshots. Code review, automated assertions, screenshot file existence and successful model generation are insufficient evidence of visual quality on their own.

Perform at least two explicit visual reviews.

1. Inspect the fully integrated version and record specific problems.
2. Fix the issues identified in the first round, then capture the same viewpoints again and verify the results.

Pay particular attention to these questions.

- Do the planets still look like simple textured spheres?
- Are the probe's metals and aerospace materials convincing?
- Do the clouds convey real depth and light and shadow?
- Is there an excessively thick blue outline around the atmosphere?
- Is the star overexposed or missing surface structure?
- Are there obvious object intersections or camera clipping?
- Is the tracking shot stable?
- Are the trajectories visibly jagged or made of beads?
- Are stars distributed unnaturally evenly?
- Does the mobile interface obscure the subject?
- Does the UI dominate the frame?
- Are there cheap-looking effects inconsistent with the space environment?

## 19. Explicit scope and priorities

The scope of this development round is finite and clearly defined. Complete the following core deliverables.

### P0 — Required

1. Remaster Pelagos, Nyx and Helios.
2. Upgrade the ASTRA-02 probe asset and materials.
3. Remaster the space environment, HDR lighting and postprocessing.
4. Maintain genuinely interactive gravitational trajectory prediction and flight gameplay.
5. Complete all four camera modes.
6. Complete the flyby experiences for all three targets.
7. Implement photographic records, mission replay and a clear ending.
8. Complete the mission archive and image exports.
9. Remaster the desktop and mobile UI.
10. Update the Portal and related documentation and complete automated and browser verification.

### P1 — After the core features

- More complex local volumetric clouds
- Finer aurora and prominence simulation
- High-quality individual sound effects and original ambient music
- Additional lens presets and photography parameters
- More advanced local surface detail

P1 features must never compromise complete delivery of P0.

### Explicit exclusions

- Do not add a fourth mission body.
- Do not expand the project into a full solar system simulator.
- Do not add planetary landings.
- Do not develop multiplayer.
- Do not add user accounts or backend services.
- Do not develop VR or AR modes.
- Do not refactor other independent experiences.
- Do not keep adding gameplay on your own after completion.

Keep the existing decorative moon and asteroid belt. They need no new mission objectives.

Unless the user requests otherwise, end this round when the scope above is complete.

## 20. Codex execution boundaries and stopping conditions

Carry out the development task directly. A design proposal, technical recommendations, a to-do list or pseudocode alone will not suffice.

Resolve routine technical issues proactively during development. Ordinary implementation details do not need the user's step-by-step confirmation.

Follow these rules.

1. Start with a finite task list defining this remaster's scope, deliverables and verification items.
2. Proceed through research, prototyping, visual development, feature implementation, integration, verification and delivery in that order.
3. Whenever you can proceed, keep working without stopping to ask the user whether to continue.
4. If an approach fails, pursue reasonable alternatives within scope before giving up.
5. Every visual correction must address a specific, observable problem. Avoid aimless repeated changes to materials, colors, dimensions or animation parameters that already meet the requirements.
6. Perform at least two visual reviews. After those two rounds, continue fixing only specific outstanding acceptance issues.
7. Move immediately to final delivery once all P0 features are complete, required checks have passed and browser interactions and visual acceptance are complete.
8. Do not extend the task indefinitely just because optional visual improvements remain possible.
9. After satisfying the completion conditions, do not expand scope, change the overall art direction or restart the project.
10. Any separate time limit from the user or deadline from the system is an upper bound. There is no need to use up the time remaining. Finish early when all completion conditions are met.
11. If a genuine blocker cannot be resolved with the current permissions, tools and reasonable alternatives, complete all independent work first. Then clearly report the cause, attempted solutions and unfinished items.
12. Never claim completion for tests you have not run, shots you have not actually seen or features you have not verified.
13. Do not create automations, scheduled jobs, long-running background monitoring or work unrelated to this remaster.
14. Without the user's explicit authorization, do not commit, push, deploy remotely or publish.
15. Before finishing, confirm that every build, export, test, screenshot and recording job started for this task has completed or explicitly failed. Clean up unnecessary temporary processes and intermediate artifacts you created. Leave the user's preexisting processes and files undisturbed.

## 21. Definition of Done

Mark the task COMPLETE only when every condition below is met.

- [ ] All three main celestial bodies have been visually remastered.
- [ ] The ASTRA-02 asset and materials have been upgraded.
- [ ] The full guided expedition completes successfully.
- [ ] Manual launch, trajectory prediction and failure recovery work.
- [ ] Each of the three targets has a distinct flyby presentation.
- [ ] All four camera modes work.
- [ ] Photo Mode and image export work.
- [ ] Mission Replay supports playback, pause and scrubbing.
- [ ] The final archive shows actual flyby records and photographs.
- [ ] The game has an explicit completion state triggered just once.
- [ ] Desktop, portrait phone and landscape phone layouts have actually been checked.
- [ ] The twelve required browser screenshots and two rounds of visual review are complete.
- [ ] `verify:flight` passes.
- [ ] `pnpm build` passes.
- [ ] `pnpm lint` passes.
- [ ] `pnpm typecheck` passes.
- [ ] Verification of the production base path and Portal navigation passes.
- [ ] The README, asset credits and authoring documentation are synchronized.
- [ ] There are no known blocking runtime errors.
- [ ] The final Git diff and deliverable files have been reviewed.

Missing optional P1 features do not prevent COMPLETE status. Report any such omissions honestly in the final response.

Never silently ignore a failed P0 acceptance item.

## 22. Final delivery and explicit closing protocol

Once the task is complete, proactively send the user one clear final response and end the current task.

Write the final response in Chinese. Include all of the following.

1. **Task result.** Explicitly state which status applies out of COMPLETE, PARTIAL and BLOCKED.
2. **Completed improvements.** Briefly list the visual, animation, interaction and engineering work completed.
3. **How to run.** Provide a working local startup command and access path. If there has been no deployment, state clearly that this is a local version. Do not claim that the live website has been updated.
4. **Visual results.** Provide accessible screenshots, a before-and-after comparison and a voyage demonstration video recorded from a real browser scene. If the environment cannot generate video, explain the specific reason and provide actual screenshots and interaction verification as alternative evidence.
5. **Verification results.** List checks and their actual outcomes in a table. At minimum include `verify:flight`, build, lint, typecheck, desktop browser, mobile browser, guided expedition, manual launch, mission archive, replay and image export, and the production base path.
6. **Performance and limitations.** Describe the actual test environment, known issues, unfinished optional features and any device performance you could not verify.
7. **Workspace state.** Identify the main modified directories and files, whether uncommitted changes remain and whether a commit, push or deployment occurred.

Use only one of the three final statuses below.

### COMPLETE

All P0 features and mandatory acceptance items are complete. The experience runs correctly and is ready to deliver.

### PARTIAL

There is a runnable version suitable for delivery, but some P0 features or mandatory acceptance items remain incomplete and an explicit execution limit or an objective condition preventing further resolution has been reached.

List the unfinished items and the reasons.

### BLOCKED

An unresolved critical dependency, permission issue, runtime constraint or other technical blocker prevents delivery of a runnable core experience.

Explain the cause and the specific conditions required to resume.

### Closing marker

The very last line of the final response must contain exactly one of the following markers on its own.

- `[ORBITAL_REMASTER_COMPLETE]`
- `[ORBITAL_REMASTER_PARTIAL]`
- `[ORBITAL_REMASTER_BLOCKED]`

Do not output multiple closing markers. Never include a closing marker in an intermediate progress update.

The task formally ends when you output the final marker. After that, do not call tools, modify files, create tasks, add optional features or wait for further user instructions.

Do not end with “I can keep optimizing,” “Would you like me to continue?” or similar offers or questions. When all stated completion conditions have been met, deliver the result directly and stop.

## Final artistic goal

I want the first sunrise I see through the atmosphere of Pelagos to take my breath away.

As the probe skims the immense canyons of Nyx, let me feel the speed and the danger.

When a tiny human-made probe becomes a silhouette against a vast star, let me feel the grandeur of the universe and the smallness of human exploration.

Finally, when three deep-space photographs from this very voyage are transmitted home, make me feel that the journey really happened.

Make this an interactive deep-space film I can pilot, pause, explore, photograph and relive, with a definite ending.
````

</details>
