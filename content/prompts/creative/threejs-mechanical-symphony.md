---
title: 机械交响诗
tags: [Three.js]
description: 在 OPUS — Mechanical Symphony 里，六台机械合奏两分钟。涡扇低鸣，腕表打着拍子，机械蜂鸟脚下的音乐盒奏出旋律。
lang: zh-CN
publishedAt: '2026-12-15'
sources:
  - label: OPUS — Mechanical Symphony · 中文提示词原稿
  - label: OPUS — Mechanical Symphony · 提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/6ddf34f08e387369a628de795dc3d2ab7a89aeac/packages/experience-mechanical-symphony/docs/original-prompt.md
    revision: 6ddf34f
  - label: OPUS — Mechanical Symphony · 陀飞轮腕表浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/6ddf34f08e387369a628de795dc3d2ab7a89aeac/apps/portal/public/opus.webp
    revision: 6ddf34f
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/6ddf34f08e387369a628de795dc3d2ab7a89aeac/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/6ddf34f08e387369a628de795dc3d2ab7a89aeac/apps/portal/public/opus.webp" width="1400" height="1080" decoding="async" referrerpolicy="no-referrer" alt="OPUS 陀飞轮腕表的玫瑰金色表壳围着深蓝色镂空表盘，金色齿轮在指针下方交错，六点钟位置露出陀飞轮和红色轴承宝石。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/mechanical-symphony) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/6ddf34f08e387369a628de795dc3d2ab7a89aeac/packages/experience-mechanical-symphony) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/6ddf34f08e387369a628de795dc3d2ab7a89aeac/packages/experience-mechanical-symphony/README.md)

打开[封面上的腕表](https://cofy-x.github.io/threejs-x-space/experiences/mechanical-symphony?piece=tourbillon)，慢慢转动播放键外圈的手轮，看看六点钟位置的陀飞轮怎么转。再进入[终章](https://cofy-x.github.io/threejs-x-space/experiences/mechanical-symphony?piece=finale)，点「Sound off」开启声音。留意银幕上的蜂鸟，它会出现在织机的锦缎上，最后展开金属翅膀。

## 原始提示词

```text
请对当前 threejs-x-space 工程中的第 01 个案例 /experiences/turbofan 进行一次彻底的重新设计与重制。

允许完全推翻现有的产品定位、页面布局、模型、材质、动画、交互、渲染架构和工程目录。

本次重制不再局限于涡扇发动机。请将它升级为一个以机械之美、工业设计、精密制造、运动规律和电影级摄影为核心的交互式 3D 数字艺术展览。

作品名称：

OPUS — Mechanical Symphony

副标题：

From the breath of a turbine to the wings of a hummingbird.

中文概念为《机械交响诗》。

请使用 Three.js、React Three Fiber、Blender、物理材质、自定义 GLSL Shader，以及支持 HDR 的全局光照（间接光、反弹光），在浏览器中通过完整代码构建一个具有极高艺术品质、机械细节密度、摄影美感和交互深度的实时 3D 作品。

我希望它能够成为整个 threejs-x-space 项目的旗舰案例之一。

【一、核心创意与艺术定位】

机械不仅具有功能，也具有独特的视觉语言、运动节奏和艺术价值。

一组高速旋转的航空叶片，一套不断往复运动的活塞，一枚精密运作的机械腕表，一台将光线变成影像的古老放映机，一架通过机械编码织出图案的提花织机，以及一只由齿轮和发条驱动的机械蜂鸟。

这些看似完全不同的装置，背后都存在精密的秩序、力量、节奏和运动之美。

请将整个案例设计为一场由六个独立篇章组成的交互式机械艺术展览。

每一个篇章都拥有独立的：

- 高精度原创三维机械模型
- 真实可信的内部运动结构
- PBR 材质与精细纹理
- 专属摄影棚或环境布景
- HDR 光照与反射环境
- 电影级开场镜头
- 微距摄影与细节观察
- 实时机械动画
- 独立的交互方式
- 机械音效和声音节奏
- 拆解、剖面或内部观察功能

整体艺术方向参考：

- 顶级汽车工业广告摄影
- 高端机械腕表品牌的微距广告
- 航空航天工业纪录片
- 真实奢侈品摄影棚布光
- 高品质机械装配动画
- 专业产品级硬表面渲染
- 精密工业博物馆
- 艺术装置与动态雕塑展览
- 电影级微距摄影和慢动作摄影

所有机械装置均采用原创设计，参考真实机械结构和工业设计规律。

希望每一个画面在隐藏 UI 后，都可以单独作为一张极具品质的工业艺术摄影作品。

避免普通教学演示软件的视觉风格、大量仪表盘、廉价科技感、简单几何体堆砌、无意义的发光线框和缺乏真实材质的 CAD 模型观感。

【二、第一篇章 — BREATH / 呼吸】

High-Bypass Turbofan

重新制作现有的航空涡扇发动机，将其提升至整个作品的旗舰视觉品质。

这是一台安装在大型航空发动机检修支架上的高涵道比民用涡扇发动机。

场景位于一座安静、巨大、具有真实建筑尺度的航空维护机库中。

机库门外是清晨微亮的天空。冷蓝色天光穿过高处窗户，照亮漂浮的微小尘埃。顶部大型矩形灯具在弯曲的钛合金风扇叶片上形成连续移动的高光。

地面为略有磨损的工业混凝土地面，存在少量反射、轮胎印、检修标线、排水沟和油污。

远处能够隐约看到维护平台、工具箱、运输设备和机库钢结构，利用景深与空气透视建立尺度感。

请重点重建发动机的机械结构。

- 具有真实空间扭转、后掠、弦长变化和厚度变化的宽弦风扇叶片
- 风扇叶片根部与轮盘的连接结构
- 风扇整流锥与螺旋识别标记
- 多层进气道和完整的发动机短舱
- 外涵道与内部核心机
- 多级压气机转子和静子叶片
- 同心布置的机械轴系
- 环形燃烧室的示意结构
- 高压与低压涡轮组件
- 排气与尾部结构
- 外部附件齿轮箱
- 管路、线束、传感器、支架和紧固件
- 检修盖板、维护标识、铆钉与装配接缝
- 完整的检修托架与支撑结构

允许沿用现有经过验证的叶片几何算法，但需要重新审视叶片比例、结构真实性、材质和整体视觉表现。

使用真实的金属材料差异。

风扇叶片具有细腻的钛合金或复合材料纹理，前缘具有不同的金属处理，内部高温部件表现克制的氧化色差、热变色和使用痕迹。

不要将整个发动机做成统一的亮银色金属。

【专属电影镜头】

开场从极近距离的叶片表面开始。

一道狭长的白色高光沿着弯曲的金属表面缓慢移动，镜头能够看到细小的加工纹理、前缘、划痕和精密倒角。

随着镜头逐渐后退，一片叶片变成一组巨大的环形叶片阵列，最终揭示完整发动机。

随后发动机开始低速转动，空气中的尘埃受到扰动，视觉上形成一种巨大的机械造物正在缓慢呼吸的感觉。

【专属交互】

- 启动与停止发动机
- 平滑控制展示转速
- 完整外壳与内部剖面切换
- 连续拖动剖切平面
- 沿发动机轴线展开不同结构
- 单独选择并观察风扇叶片
- 观察各级压气机和涡轮的相对运动
- 选择冷空气外涵道和核心气流
- 进入发动机内部的摄影机路径
- 高速运行与超慢动作观察

气流可视化使用细腻、具有空间连续性的流线和粒子表现，默认保持克制，允许单独开启。

转子和静子需要具有真实的结构区分。不同轴系拥有合理的相对转速。

涉及转速、推力、温度和流速的数值应当明确说明为示意模拟，避免将艺术化可视化描述成真实工程仿真。

请解决高速旋转叶片的锯齿、闪烁和时间采样混叠问题，通过适当的运动模糊、时间采样或速度相关渲染方式保持视觉稳定。

【三、第二篇章 — PULSE / 脉搏】

Naturally Aspirated V12

制作一台高精度、原创设计的自然吸气 V12 汽车发动机。

这是一件拥有强烈机械力量感与节奏感的工业艺术作品。

场景设置在一座极具高级汽车广告质感的深色摄影棚内。

发动机安装于精密的金属展示支架上，周围存在经过精心布置的大型条形柔光灯、深色反射墙和暗红色环境光。

主体设计采用深酒红色金属漆气门室盖、银色铝合金机体、深色机械骨架、精密抛光钢材、碳纤维与少量金铜色结构。

请充分使用 Blender 制作：

- 左右两排独立的气缸结构
- 十二组活塞和活塞环
- 连杆、连杆轴承和曲轴
- 曲轴配重与主轴承
- 凸轮轴与凸轮轮廓
- 气门、弹簧与气门驱动机构
- 正时传动系统
- 进气歧管和独立进气喇叭口
- 排气歧管
- 飞轮与前端附件
- 机油通道的示意结构
- 外部线束、管路、螺栓和机械支撑结构

发动机内部运动必须具有可信的运动学关系。

使用统一的曲轴相位驱动所有活塞、连杆、凸轮轴、气门和正时传动结构。

根据选定的机械布局核实对应的运动关系，保持完整四冲程循环的相位一致性。

不要让所有活塞通过相同正弦函数随意上下运动。

重点表现连杆倾斜、活塞速度变化、曲轴配重运动、凸轮推动气门及弹簧压缩之间的关系。

【专属电影镜头】

从十二个进气喇叭口形成的阵列缓缓掠过，条形灯在抛光金属表面形成不断变化的反射。

气门室盖通过精密拆解动画抬升，摄影机沿着凸轮轴前进，进入透明剖面。

随着机械结构逐渐运转，镜头沿曲轴运动方向穿过整台发动机，展现十二组活塞依次往复运动的机械韵律。

局部采用超慢动作，观察活塞到达上止点、气门闭合与连杆改变方向的瞬间。

【专属交互】

- 鼠标拖动曲轴手轮，直接驱动整台发动机
- 手动推进完整的机械循环
- 自由调整运动速度
- 选择单独气缸
- 进气、压缩、做功、排气的阶段观察
- 切换完整机体、半剖面与透明机体
- 沿气缸方向连续拆解
- 独立观察曲轴和配气机构
- 暂停并逐帧观察机械运动

请让用户感受到机械系统内部严密的时间关系和极强的力量感。

【四、第三篇章 — TIME / 时间】

Flying Tourbillon

制作一枚具有顶级高级制表工艺质感的原创镂空飞行陀飞轮机械腕表。

这个篇章需要将微观机械细节、材质与摄影品质推向极致。

请以真实高级机械腕表机芯、瑞士制表工艺、机械钟表博物馆和高端腕表微距摄影作为研究方向。

不使用现有商业品牌标志和具有明确辨识度的成品表款设计。

整体视觉采用：

- 18K 玫瑰金质感的表壳
- 深午夜蓝色珐琅表盘
- 香槟金色轮系
- 蓝钢螺丝
- 透明红宝石轴承
- 抛光钢制擒纵结构
- 蓝宝石玻璃
- 深色手工缝制皮革表带

精细制作以下结构：

- 发条盒
- 主传动轮系
- 独立齿轮及轮齿
- 中心轮、过轮与秒轮相关结构
- 摆轮与游丝
- 擒纵轮与擒纵叉
- 飞行陀飞轮框架
- 表冠与上链结构
- 夹板、桥板与微型螺丝
- 宝石轴承
- 时针、分针和秒针
- 镂空表盘与精密刻度
- 玻璃表镜和透明背盖

请保留高级制表中特有的表面处理：

- 日内瓦条纹
- 珍珠圆纹
- 精细拉丝
- 镜面抛光
- 手工倒角
- 放射状太阳纹
- 微小镌刻
- 螺丝头部高光
- 红宝石内部透光
- 金属边缘与玻璃的多层反射

机芯运动需要建立在正确的传动关系与明确的机械相位上。

摆轮来回振荡，游丝产生自然收缩与展开，擒纵机构按节奏释放轮系，陀飞轮框架缓慢旋转。

齿轮之间需要具有正确的相对旋转方向、速比和啮合位置。

请避免所有齿轮随意旋转，或者只是装饰性地穿过彼此。

【专属电影镜头】

黑暗中，一颗透明的红宝石轴承首先捕捉到微小高光。

镜头缓慢移动并完成焦点转移，逐渐揭示蓝钢螺丝、镀金齿轮、摆轮和细密的螺旋游丝。

镜头穿过镂空夹板，来到陀飞轮运动的核心位置。

采用极具摄影美感的微距浅景深，让不同层级的机械结构依次进入焦点。

最后摄影机逐渐拉远，展现完整腕表。

希望这一篇章拥有高端机械腕表商业广告般的视觉说服力。

【专属交互】

- 拖动表冠进行手动上链
- 观察机械储能过程
- 调整时间
- 切换表盘正面与透明背盖
- 进入机芯内部的微距观察
- 单独观察擒纵结构
- 连续拖动轮系时间
- 超慢动作观察摆轮游丝
- 按实际装配层级逐层展开
- 选择一枚齿轮并追踪动力传递路径
- 切换金属与表盘外观
- 使用当前本地时间作为可选展示状态

整个机械腕表应该成为一个值得用户长时间观察的微型机械艺术品。

【五、第四篇章 — LIGHT / 光影】

35mm Mechanical Film Projector

制作一台具有历史感和精密机械结构的经典 35mm 胶片放映机。

场景设置在一间老式电影院放映室中。

周围为深色胡桃木桌面、墨绿色墙壁、金属胶片盒、旧式开关、磨损的纸质标签和缓慢旋转的胶片盘。

房间大部分区域处于黑暗中，放映窗口透出微弱环境光。

放映机点亮后，一束温暖而明亮的光线穿过空气中漂浮的尘埃，在远处的银幕上形成真实投影。

重点制作：

- 独立上片盘和收片盘
- 具有真实厚度的胶片
- 胶片边缘连续排列的齿孔
- 多组导向轮、张力轮和齿形输片轮
- 间歇输片机构
- 十字槽轮等经典机械传动结构
- 旋转遮光快门
- 镜头内部的多组光学玻璃
- 独立的调焦与光圈结构
- 片门和压片板
- 金属机壳、散热结构与机械开关
- 铸铁表面、黄铜旋钮、橡胶传动带
- 模拟放映光源及光学反射系统

请研究真实机械放映机的工作方式。

表现连续输片、胶片缓冲环、间歇走片、画面停留和旋转快门之间的关系。

胶片卷盘的有效半径和旋转速度应具有合理变化，胶片沿真实路径运动，不允许穿过导轮或无故中断。

【专属电影镜头】

一只黄铜开关被拨动。

放映机内部微弱的工作灯首先亮起，电机缓慢启动，胶片盘开始旋转，胶片轻微颤动，齿孔依次进入输片轮。

随后放映光源点亮。

摄影机从齿轮机构内部缓缓移向镜头，穿过具有真实体积感的投影光束，最终看到银幕上开始播放的画面。

银幕内容可以使用本项目中其他机械篇章的原创实时渲染画面，或由其生成的优化影像。

这里的光影应当具有真实的胶片颗粒、轻微画面漂移、微小灰尘、克制的亮度变化和镜头光晕。

【专属交互】

- 启动和停止放映
- 手动转动输片手轮
- 逐格推进胶片
- 观察间歇输片机构
- 调整放映速度
- 调整镜头焦距与对焦
- 开启内部机械剖面
- 单独观察旋转快门
- 切换不同的原创胶片内容
- 在放映机与银幕之间切换摄影机

当用户逐格转动手轮时，应当能够亲眼看到一个连续运动如何通过机械装置转变成一幅幅静止画面。

【六、第五篇章 — WEAVE / 经纬】

Mechanical Jacquard Loom

制作一座具有真实木质结构、金属连接件、织物纤维和复杂机械编码系统的古典提花织机。

这是整个作品中最具有东方艺术色彩和机械编程意味的篇章之一。

场景设置在一间安静的传统纺织工坊中。

午后的阳光透过高处木窗照射进来，空气中存在非常细微的纤维浮尘。

深色木梁、旧木地板、黄铜机械结构、成排的纱线、手工线轴和半成品丝织物共同组成富有历史感的场景。

主要色彩采用深胡桃木、象牙白丝线、朱红色丝绸、靛青色和香槟金。

请仔细构建：

- 大型木质承重框架
- 具有穿孔编码的提花纹板
- 纹板输送机构
- 独立提拉钩与综丝结构
- 成排张紧的经线
- 梭子与纬线输送结构
- 打纬机构
- 导向杆、滑轮、绳索及配重
- 卷布辊
- 木质线轴和纱线绕组
- 正在逐行形成的提花织物

请重点开发高质量丝绸材质。

纤维具有随视角变化的各向异性反射，能够看到纺织纹理、交织方向、织物表面的细小起伏和光泽变化。

通过真实三维经纬线、实例化、程序化几何、Shader 和精细纹理相结合的方式，支持近距离观察织物结构。

请让织机真正根据输入图案生成不同的交织结果。

机械动作按开口、引纬、打纬、送经和卷布等过程协调运动。

【专属艺术设计】

设计一幅精美的原创提花织物图案。

一只拥有金色羽毛的蜂鸟，正在接近一朵盛开的朱红色花朵。

随着机械持续运转，图案从一根根独立的丝线逐渐形成。

这幅蜂鸟图案也将成为第六篇章的视觉伏笔。

【专属交互】

- 手动摇动织机
- 自动运行
- 逐行织造
- 调整机械速度
- 观察单根经线和纬线
- 在微距镜头下检查纤维结构
- 编辑简化的提花穿孔图案
- 切换线材颜色与织物图案
- 实时观察图案如何转化为实际织物
- 导出当前完成的原创织物图像

让用户通过操作机械装置，直观感受到信息、机械运动和艺术图案之间的联系。

【七、第六篇章 — LIFE / 生命】

The Mechanical Hummingbird

这是整个作品的艺术高潮。

请制作一件具有顶级手工珠宝、机械钟表、自动机械人偶和精密金属雕塑质感的原创机械蜂鸟音乐盒。

一只由数百个具有明确结构用途的微型机械部件组成的蜂鸟，栖息在一朵机械花朵旁。

整个装置安装在具有精细木雕、黄铜镶边、透明玻璃和复杂齿轮结构的音乐盒上。

蜂鸟使用：

- 抛光黄金质感的金属骨架
- 翡翠绿色珐琅覆盖件
- 孔雀蓝与紫色渐变的多层金属羽片
- 细小的宝石眼睛
- 极薄的机械羽翼
- 独立关节和微型传动连杆
- 精密的尾部平衡机构
- 能够轻微转动和俯仰的头部

羽毛需要表现类似真实蜂鸟羽毛的角度相关色彩变化。

通过各向异性反射、薄膜干涉近似、精密法线和金属珐琅材质，形成随着光线和摄影机角度变化的蓝绿渐变高光。

下方的音乐盒内部具有：

- 手动上链钥匙
- 发条储能结构
- 减速齿轮组
- 转速调节结构
- 带有独立凸点的旋转音筒
- 不同长度的金属音梳
- 控制蜂鸟姿态的凸轮和连杆
- 控制机械花朵开放的传动系统

请设计真实可信的机械传动路径。

当用户旋转上链钥匙后，内部发条逐渐储存能量。

释放机构启动后，音筒缓慢转动，金属音梳被凸点依次拨动，发出一段原创音乐盒旋律。

齿轮组通过凸轮和连杆逐步驱动机械蜂鸟：

- 蜂鸟缓慢抬起头部
- 尾部羽片逐渐展开
- 胸腔内部的微型机械结构开始运动
- 翅膀从收拢状态逐层展开
- 蜂鸟开始拍动翅膀
- 隐藏式机械支撑将蜂鸟缓慢托起
- 蜂鸟向机械花朵靠近
- 花瓣按照机械顺序逐层打开
- 蜂鸟低下头部，轻轻接触花蕊
- 最后缓慢回到原来的姿态

请研究真实蜂鸟的振翅轨迹、身体平衡、悬停姿态和头部运动。

适当降低展示速度，使用户能够看清机械羽翼和精密关节的联动。

音乐盒需要真正根据音筒凸点与音梳的接触事件触发声音。

支持用户编辑简化的旋律，让不同的音符排列改变音乐盒的演奏内容。

【专属电影镜头】

从一枚正在转动的小型黄铜齿轮开始。

摄影机沿着精密的传动结构移动，经过发条、音筒、音梳和凸轮。

焦点从金属齿轮逐渐移向蜂鸟身上一片发出蓝绿色高光的羽毛。

随着摄影机拉远，完整的机械蜂鸟第一次被展现。

音乐响起，花朵开放，蜂鸟缓慢振翅。

最后，摄影机靠近不断运动的金属羽翼，羽翼掠过镜头的形态与第一篇章的航空发动机叶片形成视觉呼应。

整个作品由一次机械的呼吸开始，以一次仿佛拥有生命的振翅结束。

【八、隐藏终章 — FINALE / 机械交响乐】

请额外制作一段能够独立进入、实时运行的机械合奏模式。

将前六件机械装置的运动与声音组织成一段原创的机械交响演出。

不同机械装置承担不同的声音与节奏角色。

- 涡扇发动机提供持续而不断变化的低频与气流声。
- V12 发动机提供具有节拍感的低音与机械律动。
- 陀飞轮与擒纵机构提供精确的高频节拍。
- 胶片放映机提供规律的机械敲击和连续摩擦声。
- 提花织机提供具有空间感的木质打击节奏。
- 机械蜂鸟音乐盒提供主要旋律。

使用 Web Audio API 或其他适当方案建立统一的演奏时钟。

机械声音与对应的三维运动事件需要同步。

请设计一段约 90 至 150 秒的原创演出。

可以通过不同篇章的电影镜头、机械特写、节奏匹配剪辑和连续运动转场来组织演出。

例如：

旋转的风扇叶片通过构图匹配转场为曲轴配重。

曲轴旋转的圆形结构逐渐切换为陀飞轮框架。

陀飞轮的运动连接到放映机的齿轮和旋转快门。

胶片上的蜂鸟轮廓转换为提花织机正在编织的图案。

金色丝线最终过渡为机械蜂鸟的羽毛。

所有转场需要通过实际的三维摄影、构图、光线和运动关系实现。

允许用户在演出过程中暂停、接管镜头、调整节拍、独奏或静音某个机械声部。

终章可以在用户探索全部六件作品后进行特别提示，同时提供可直接访问的入口。

请注意控制 GPU 资源，不要求六台高精度装置同时以最高质量加载到同一画面中。

通过合理的资源预加载、场景调度和镜头切换保持流畅。

所有主要画面均由浏览器中的真实三维场景实时生成。

【九、统一机械交互系统】

请为六个篇章建立统一、优雅且具有深度的交互系统。

整个作品最有辨识度的交互是一只精密的机械手轮。

用户可以直接拖动屏幕中的手轮，或直接抓住场景中对应的机械零件，驱动整套机构运转。

当手轮缓慢旋转时，用户能够看清每一个齿轮、活塞、凸轮、叶片和连杆之间的运动关系。

请实现以下通用模式：

01 — RUN

正常机械运行。

支持启动、暂停、继续、停止和速度调整。

02 — HAND CRANK

手动驱动机械。

用户能够通过拖动主轴、手轮、表冠或指定部件精确推进动作。

对允许逆向观察的机构提供逆向时间采样。对具有不可逆逻辑的过程，使用明确标识的演示回放，避免将其描述为实际反向运行。

03 — EXPLODE

高品质爆炸拆解视图。

沿着真实装配方向逐级分离机械结构。

首先拆开外壳，再展开支撑框架和主要组件，最终露出核心运动机构。

支持连续调整分离距离、单独隔离组件、选择部件、聚焦观察和一键复原。

拆解后依然保持可理解的装配关系，避免将零件随机散落在空气中。

04 — SECTION

实时剖面观察模式。

允许用户拖动剖切位置和角度。

使用正确的截面封口与材质处理，表现真实零件厚度，避免显示空心三角面和模型内部错误。

剖面颜色可以采用克制的金铜色或氧化红色，与金属结构形成清晰区分。

05 — FOLLOW THE MOTION

动力传递追踪模式。

用户选择一个输入组件，系统依次展示它如何驱动其他机械组件。

例如从机械腕表的发条盒追踪至轮系、擒纵机构和摆轮。

采用局部高亮、摄影机聚焦和克制的动画引导。

避免将整个屏幕覆盖大量文字、发光线条和箭头。

06 — MACRO

微距摄影观察。

允许用户靠近细小的机械部件，通过点击指定对焦位置。

支持微调焦距、景深和曝光，观察金属划痕、镜面倒角、轮齿、宝石轴承和机械运动。

07 — PHOTO

隐藏所有 UI，提供自由摄影体验。

支持：

- 摄影机旋转与平移
- 焦距调整
- 对焦距离调整
- 景深强度
- 曝光补偿
- 环境灯光角度
- 背景与摄影棚预设
- 4K PNG 图像导出

所有模式需要能够平滑切换，保存合理的当前观察状态，并拥有明确的恢复方式。

【十、Blender 高品质机械资产制作】

当前机器已安装 Blender，可以充分利用 Blender CLI、Python 脚本和可用的 Blender MCP 工具。

请将 Blender 作为本项目主要的机械资产制作工具之一。

允许使用 Three.js 程序化几何实现适合参数化生成的叶片、齿轮、螺旋弹簧、织物和重复结构。

请采用专业硬表面建模工作流。

包括：

- 多层次机械分件
- 精细倒角
- 正确平滑法线与硬边
- 精密布尔切割
- 独立机械轴心与父子层级
- 参数化齿轮与叶片生成
- 高低模烘焙
- UV 展开与纹理制作
- 材质分区
- 机械约束与动画
- 微观加工纹理
- 合理的实例化和模型优化

每件机械作品需要同时满足三个观察尺度。

远景能够辨认完整轮廓和工业设计。

中景能够看到机械装配、材料差异与运动关系。

近景能够经得起微距观察，看到螺丝、轴承、齿轮、细小倒角和表面加工痕迹。

请特别注意以下问题：

- 所有主要机械零件拥有真实厚度。
- 所有机械组件具有可信的连接关系。
- 齿轮应具有真实可读的轮齿结构和合理啮合。
- 旋转部件拥有正确的轴心。
- 连杆具有正确的旋转和约束关系。
- 轴承、螺栓、紧固件和支架具备明确用途。
- 避免零件悬空、明显穿模、错误拓扑和重复表面闪烁。
- 避免为了堆砌复杂度随机增加机械细节。

请在 Blender 中使用 Cycles 渲染每件作品的目标效果参考图。

通过多角度渲染检查模型、材质与光照，再让 Three.js 中的实际实时渲染结果不断向该视觉目标靠近。

保留经过优化和压缩的 .blend 编辑源文件、生成脚本、材质、纹理、动画、构建说明、运动学说明及浏览器使用的优化 GLB 资产。

【十一、电影级 HDR 光照与材质开发】

这是整个作品最重要的视觉环节之一。

请采用线性 HDR 渲染流程，并根据不同篇章设计独立的摄影棚布光和环境光照。

允许使用：

- Blender Cycles 烘焙全局光照
- 原创 HDR 环境
- PMREM 环境反射
- 辐照度探针
- 局部反射探针
- 动态阴影
- 接触阴影
- 高品质环境遮蔽
- 屏幕空间反射
- 实时平面反射
- 面积光与条形柔光灯
- 自定义 GLSL 材质
- 体积光和空气散射
- 高动态范围泛光
- 电影级色调映射

请重点研究高端工业产品广告中的布光逻辑。

金属的真实感很大程度上来自它所反射的环境。

需要精心设计柔光箱、黑色遮光板、长条形白色灯带、顶部面积光和侧后方轮廓光。

让金属曲面随视角产生连续、优美、具有渐变层次的高光。

避免简单使用强烈的环境光将整个模型平均照亮。

避免高光大面积过曝、暗部完全死黑、所有金属呈现相同灰色的问题。

请建立高品质物理材质库。

重点包含：

- 拉丝铝合金
- 钛合金
- 抛光不锈钢
- 铸铁
- 蓝钢
- 氧化金属
- 黄铜
- 玫瑰金
- 镀金表面
- 珐琅
- 陶瓷
- 碳纤维复合材料
- 橡胶
- 深色胡桃木
- 光学玻璃
- 蓝宝石玻璃
- 红宝石
- 皮革
- 细腻丝绸与天然纤维

不同材料具有独立且可信的基础颜色、金属度、粗糙度、法线、微观表面结构和角度相关反射。

通过多尺度程序化纹理或原创贴图，表现细小划痕、加工纹路、局部磨损、润滑油膜、边缘抛光及轻微灰尘。

不同篇章的材质应符合其实际历史和使用背景。

航空发动机应具有工业精密感，V12 发动机具有机械力量感，机械腕表具有奢侈品般的精致感，放映机具有年代与使用痕迹，提花织机具有温暖的手工质感，机械蜂鸟具有珠宝艺术品的华丽感。

【十二、摄影机与电影级后期处理】

请将整个案例的摄影设计提升到与三维模型同等重要的程度。

每一件作品都需要拥有经过独立设计的电影镜头，而不是只有简单的 OrbitControls 旋转观察。

请设计：

- 开场揭示镜头
- 低角度英雄镜头
- 具有压缩感的长焦产品摄影
- 机械内部穿行镜头
- 微距机械运动镜头
- 精密焦点转移
- 具有空间纵深的环境镜头
- 稳定的工程观察镜头
- 完整的爆炸拆解与重新装配演出

适当使用不同的等效摄影焦段：

- 24 至 35mm 用于环境和机械内部穿行
- 50 至 85mm 用于主要机械产品摄影
- 90 至 150mm 用于微距和局部细节

请根据实际模型尺度进行调整。

实现克制且高品质的后期处理：

- 平滑自动曝光
- 手动曝光补偿
- 物理景深或高质量景深近似
- 高亮散景
- 运动模糊
- 轻微镜头暗角
- 细微胶片颗粒
- 克制的镜头光晕
- 轻微镜头畸变
- 适度色散

注意微距景深需要正确处理前景、背景和主体边缘，避免明显的光晕、错误模糊及画面溢出。

工程观察模式需要允许关闭主要摄影特效。

所有作品必须在没有景深、Bloom、烟雾和镜头运动的情况下，仍然拥有足够精美的三维模型与材质。

【十三、视觉界面与交互产品设计】

请彻底重做当前涡扇发动机案例的大标题、右侧数据面板、边框和技术仪表盘布局。

把整个体验设计成一个具有高级艺术指导、精密工业设计和收藏级数字展览质感的网站。

统一名称为 OPUS — Mechanical Symphony。

视觉语言参考高级机械腕表产品网站、现代工业博物馆、精品艺术画册和电影章节设计。

采用低饱和度深色背景、暖白色细腻字体、精密的数字排版、克制的金色或铜色交互强调。

每个篇章允许拥有独立的环境色彩与主题细节。

整个体验尽可能使用完整视口展示真实的三维场景。

避免使用传统 SaaS 仪表盘、卡片网格、大量悬浮面板、通用玻璃拟态和过度复杂的可视化参数。

【入口页面】

打开案例后进入一个具有强烈视觉冲击力的机械艺术展览序章。

默认展示旗舰涡扇发动机的微距机械画面，一道高光沿着金属叶片移动。

页面只保留必要的信息：

OPUS
Mechanical Symphony
Six studies in motion.

以及进入当前作品和切换篇章的操作入口。

避免使用大面积空白首页和必须点击才能加载任何实际内容的启动屏。

用户进入后应该能够立即看到真实的机械作品。

【篇章选择】

设计一个电影感的横向章节选择器或收藏级画册式索引。

使用实际最终场景截图作为每件作品的预览。

章节具有：

- 罗马数字编号
- 英文名称
- 机械装置名称
- 极简描述
- 专属视觉色彩
- 独立访问链接

支持键盘、鼠标滚轮、触摸和明确的前后切换按钮。

切换篇章时使用精心设计的摄影匹配、光线变化、机械运动和短暂的淡入淡出。

【操作界面】

左上角展示 OPUS 品牌与当前篇章。

右上角提供作品目录、声音、摄影、全屏和设置。

底部提供精密的机械操作手轮、播放按钮、暂停、速度调整和当前运动进度。

侧边按需展开机械结构、材质和观察模式。

详细技术信息和说明仅在用户主动查看时展开。

当用户停止操作时，非必要控件平滑淡出，让机械艺术本身成为画面主体。

界面所有交互细节需要精致，包括按钮按压、悬停反馈、数字变化、手轮阻尼、细微机械刻度和章节动画。

移动端需要独立设计竖屏构图和触控布局，不能只是缩小桌面页面。

【十四、机械声音设计】

每一件机械作品都应具有独立的声音设计。

优先使用原创程序化音效、Web Audio API 合成，以及许可允许公开分发的音频资源。

声音需要与实际机械运动事件同步。

包括：

- 航空发动机的气流与机械旋转声
- V12 发动机的低频脉冲与机械传动声
- 机械腕表的擒纵滴答与上链声
- 放映机的间歇走片与卷盘声
- 提花织机的木质敲击和丝线摩擦
- 音乐盒的金属音梳与清脆旋律

在微距观察时可以适当强化当前机械部件的局部声音。

切换镜头和观察距离时，音效具有合理的空间变化。

暂停、时间轴拖动、速度调整及切换篇章时正确处理声音状态。

音频默认由用户主动开启，支持全局静音和独立音量调节。

【十五、开发流程与质量标准】

本次任务是一项大型机械艺术作品的完整开发。

请充分投入时间，执行专业的研究、设计、建模、动画、渲染、交互和视觉验证流程。

第一阶段 — 现有工程与视觉研究

首先读取 AGENTS.md、.x/README.md、.x/design.md 和 .x/assets.md。

检查现有 experience-turbofan 的全部实现、叶片几何算法、气流系统、模拟状态、测试与重建文档。

启动旧版，在桌面端和移动端实际操作并截图，作为重制前对照。

参考当前仓库其他已经完成的高质量案例中值得复用的 HDR、后期处理、材质生成、Blender 资产制作及交互实践。

主动获取大量高品质真实视觉参考图，利用视觉理解工具分析每一件机械作品。

重点研究：

- 真实工业机械的结构和加工工艺
- 机械运动学及传动关系
- 高品质工业产品广告
- 高级腕表微距摄影
- 机械装配与拆解动画
- 金属摄影棚布光
- 纤维和丝绸的真实光学表现
- 自动机械人偶和机械珠宝艺术品

参考图仅用于视觉研究和结构理解。不得直接复制未经授权的模型与纹理资产。

第二阶段 — 建立统一品质基准

优先将第一篇章的航空发动机与第三篇章的机械腕表制作到高品质状态。

航空发动机用来验证大型工业机械、航空金属、空间照明和高速运动。

机械腕表用来验证微观机械、精密加工、宝石材质、微距摄影和齿轮运动。

通过这两个不同尺度的代表性作品，建立统一的材质系统、渲染架构、摄影机与交互标准。

随后按照同一品质标准完成其余篇章。

不要批量生成六件粗糙的占位模型后，只依靠调整光照和 UI 掩盖模型质量问题。

第三阶段 — 并行制作

如果新会话支持并允许使用子代理，请充分发挥并行开发能力。

建议按以下领域合理分工：

- 航空涡扇发动机高精度建模与气流系统
- V12 发动机建模、曲轴和配气运动学
- 陀飞轮机械腕表、齿轮与擒纵系统
- 机械胶片放映机、胶片路径和光学投影
- 提花织机、织物生成和机械编码
- 机械蜂鸟、自动机械音乐盒与仿生运动
- HDR 渲染管线、PBR 材质库和电影摄影
- UI、机械手轮、时间轴、音效与机械合奏

根据实际可用的并行数量分批执行。

主代理负责统一资产规范、坐标轴、物理尺度、材质命名、运动学接口、全局渲染品质、艺术方向和最终集成。

第四阶段 — Blender 与浏览器双重外观开发

在 Blender 中分别完成模型审查与高质量离线目标渲染。

将资产导入实际 Three.js 场景后，在浏览器中反复截图，与目标效果及真实参考图对照。

请认真检查：

- 模型尺度和比例
- 机械传动的合理性
- 金属反射和粗糙度
- 光照方向与高光形状
- 细节密度和视觉层次
- 暗部是否存在死黑
- 高光是否过曝
- 机械零件是否穿模或悬空
- 微距观察时的模型精度
- 旋转叶片、细齿轮和纤维的锯齿与闪烁
- 景深是否正确
- 是否存在明显的廉价 CG 感
- 用户操作是否能够真实影响机械装置

请反复进行外观开发与真实浏览器验证，直到每件作品具有足够的独立展示价值。

第五阶段 — 动态验证

每一台机械装置都需要进行完整运动周期检查。

必须验证：

- 正常运行
- 慢动作
- 暂停与继续
- 手动拖动
- 快速拖动
- 任意时间采样
- 完整拆解与复原
- 近距离自由观察
- 切换篇章
- 连续多次切换后的资源占用
- 图形上下文丢失与恢复
- 音效同步
- 移动端操作
- 减少动态效果模式

对于可计算的机械组件，使用自动化测试检查运动周期、齿轮速比、相位关系、组件连接点、状态连续性和数值有效性。

【十六、性能与渲染工程】

六件机械作品需要拥有高品质的独立资产，同时保持浏览器端可用性。

请采用合理的性能优化方案：

- 按篇章动态加载
- GLB 模型优化
- Meshopt 等适用的几何压缩方案
- KTX2 或其他适合的纹理压缩
- 高低模烘焙
- 不同观察尺度的 LOD
- 重复机械零件实例化
- 固定结构按材质合并
- 自适应像素比
- 动态阴影质量
- 分级后期处理
- 着色器预编译
- GPU 资源缓存和释放
- 有限的相邻篇章预加载
- 合理的纹理和几何内存预算

不要在打开首页时一次性加载所有高精度机械模型。

用户进入某一篇章时优先完成当前装置与环境的加载。

在慢速设备上可以减少反射分辨率、体积效果、阴影成本及微观装饰密度，同时尽可能保留核心机械结构、材质和运动品质。

提供 High、Balanced 和 Performance 画质选项，并支持合理的自动选择。

实际记录每个篇章的模型大小、纹理资源、三角形数量、Draw Call、渲染表现和已验证的平台。

禁止使用静态渲染图片、预录视频或二维形变来替代主要三维机械装置。

【十七、路由与工程结构调整】

允许将原有 packages/experience-turbofan 重构为：

packages/experience-mechanical-symphony

建议新的访问路径为：

/experiences/mechanical-symphony

支持通过独立 URL 直接打开不同篇章，例如：

/experiences/mechanical-symphony?piece=turbofan
/experiences/mechanical-symphony?piece=v12
/experiences/mechanical-symphony?piece=tourbillon
/experiences/mechanical-symphony?piece=projector
/experiences/mechanical-symphony?piece=loom
/experiences/mechanical-symphony?piece=hummingbird
/experiences/mechanical-symphony?piece=finale

保留案例编号 01。

旧地址 /experiences/turbofan 以及其 .html 形式需要继续可访问，并自动进入新作品的航空发动机篇章。

请同步更新：

- apps/portal 中的体验注册
- 路由及旧地址兼容处理
- GitHub Pages 的静态入口生成
- Portal 导航
- 首页预览图
- 根目录 README
- 工作区依赖与锁文件
- 体验包名称及导出
- 案例说明与资产文档
- 原有测试和新增测试

更新 Portal 首页第 01 个案例的预览。

建议使用实际浏览器最终渲染的机械腕表、涡扇发动机或机械蜂鸟摄影作品，作为具有强烈视觉吸引力的封面。

保持 Portal 首页轻量加载。

所有体验必须兼容 /threejs-x-space/ GitHub Pages 基础路径。

避免在迁移过程中破坏其他案例。

【十八、资产与文档】

所有模型、纹理、声音、字体和环境光资源必须能够合法分发于 MIT 许可的公开仓库。

优先使用原创建模、原创程序化纹理、原创声音和自主生成的 HDR 环境。

不得直接复制现有商业机械产品的品牌标识、未经授权的模型或受限制的商业贴图。

在所属体验包中保留：

- 每台机械装置的可编辑 Blender 源文件
- 原创模型生成脚本
- 原创纹理生成脚本
- 优化后的 GLB 和运行时资源
- 材质制作说明
- 动画和运动学说明
- 机械结构与简化处理说明
- HDR 与光照制作说明
- 资源许可和来源记录
- 完整的开发与重建文档

遵守仓库关于源文件压缩、资源优化和禁止提交大型未优化资产的约定。

工程代码、公开文档、代码注释和界面文案统一使用英文。

将本次完整创作需求的忠实英文翻译保存至：

packages/experience-mechanical-symphony/docs/original-prompt.md

另外整理一份与最终实现同步的可复现重建 Prompt，包含场景结构、机械参数、材质、光照、制作过程和验证标准。

从案例 README 链接以上文档，并保留旧版值得参考的叶片构建与验证记录。

【十九、最终验证与交付】

完成全部开发后执行：

pnpm build
pnpm lint
pnpm typecheck

运行所有新增与保留的专项测试。

在真实浏览器中验证：

- 1920 × 1080 桌面端
- 1440 × 900 桌面端
- 390 × 844 手机竖屏
- 手机横屏
- 每一篇章的独立访问链接
- 旧版涡扇地址兼容
- GitHub Pages 基础路径
- 触摸交互与键盘操作
- 全屏与摄影模式
- 机械合奏演出
- 资源加载与失败恢复
- 减少动态效果模式

最终请提供：

1. 旧版涡扇发动机与新版作品的实际画面对比。
2. 六个独立机械篇章各自的完整展示截图。
3. 每台机械装置的微距机械特写。
4. 爆炸拆解、剖面和动力传递追踪截图。
5. 每台机械装置的真实浏览器运行演示。
6. 一段完整的机械交响演出视频。
7. 一组适合作为作品集的高分辨率摄影图。
8. 可继续编辑的 Blender 原始资产和完整项目源代码。
9. 实际执行的测试结果、性能数据和仍然存在的限制。

未经用户明确授权，不要 commit、push 或部署。

【最终艺术验收标准】

请把整个作品当作一次真正的数字机械艺术展览来制作。

我希望用户面对航空发动机时感受到人类工业文明的力量。

面对 V12 发动机时感受到运动与节奏。

面对机械腕表时感受到微观世界的极致精密。

面对胶片放映机时感受到机械如何创造光影与记忆。

面对提花织机时感受到机械、信息与艺术之间的联系。

面对机械蜂鸟时感受到冰冷的金属结构也能够表现出生命与情感。

最后，在机械交响演出中，让这些不同的机械装置共同构成一件完整的艺术作品。

请始终遵循一条最重要的标准：

即使关闭 UI、粒子、Bloom、景深、运镜和所有装饰性特效，仅仅通过一个稳定的摄影机观察机械模型本身的材质、结构和运动，也应该足够令人着迷。

充分发挥你的想象力、创造力、机械建模能力、渲染能力和艺术指导能力。

允许在开发过程中主动提出并实施更优秀的设计，持续审查视觉结果，反复打磨直到整个作品具备高品质独立数字艺术展览、电影级工业设计作品集和顶级 Three.js 交互体验的完成度。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

````text
# OPUS — Mechanical Symphony

*English translation of the original creative request*

Please completely redesign and remake example 01, `/experiences/turbofan`, in the current `threejs-x-space` project.

You may reconsider everything about the existing product positioning, page layout, models, materials, animation, interactions, rendering architecture and project directories.

Expand the scope of this remake beyond the turbofan engine. Turn it into an interactive 3D digital art exhibition centered on the beauty of machinery, industrial design, precision manufacturing, the laws of motion and cinematic photography.

**Title**

OPUS — Mechanical Symphony

**Subtitle**

From the breath of a turbine to the wings of a hummingbird.

The Chinese concept is *A Mechanical Symphonic Poem*.

Use Three.js, React Three Fiber, Blender, physically based materials, custom GLSL shaders and HDR-capable global illumination, including indirect and bounced light. Build the complete experience in code, running in real time in a browser, with an exceptionally high standard of artistry, mechanical detail, photography and depth of interaction.

I want it to become one of the flagship experiences in the entire threejs-x-space project.

## 1. Core concept and artistic position

Machinery has its own visual language, rhythms of movement and artistic value alongside its function.

Consider a set of high-speed rotating aircraft blades, a bank of reciprocating pistons, a precisely working mechanical wristwatch, an old projector that turns light into moving pictures, a Jacquard loom that weaves patterns from mechanical codes and a mechanical hummingbird driven by gears and a mainspring.

These seemingly different devices all embody precise order, power, rhythm and the beauty of motion.

Design the entire experience as an interactive exhibition of mechanical art in six independent chapters.

Give each chapter its own

- Highly accurate original 3D mechanical model
- Credible working internal mechanism
- PBR materials and fine textures
- Dedicated studio or environmental set
- HDR lighting and reflection environment
- Cinematic opening shot
- Macro photography and close inspection
- Real-time mechanical animation
- Individual forms of interaction
- Mechanical sound effects and rhythms
- Disassembly, sectioning or internal inspection

Draw on these references for the overall art direction

- Top automotive advertising photography
- Macro advertising for luxury mechanical watches
- Aerospace engineering documentaries
- Authentic luxury product studio lighting
- High-quality animation of mechanical assembly
- Professional product-grade hard-surface rendering
- Museums of precision engineering
- Art installations and kinetic sculpture exhibitions
- Cinematic macro and slow-motion photography

All devices must be original designs informed by real mechanical construction and industrial design principles.

I hope every frame, with the UI hidden, can stand alone as a fine work of industrial art photography.

Avoid the visual language of ordinary educational demonstrations, extensive dashboards, inexpensive-looking tech styling, piles of simple primitives, meaningless glowing wireframes and CAD-like models with unconvincing materials.

## 2. Chapter I — BREATH

### High-Bypass Turbofan

Rebuild the existing aircraft turbofan to serve as the visual flagship for the whole experience.

This is a civil high-bypass turbofan mounted on a large aircraft engine service stand.

The scene takes place inside a vast, quiet aircraft maintenance hangar with credible architectural scale.

Just beyond the doors, the sky is growing light at dawn. Cool blue daylight enters through high windows, catching minute particles of floating dust. Large rectangular overhead fixtures create continuous traveling highlights on the curved titanium fan blades.

The slightly weathered industrial concrete floor shows subtle reflections, tire marks, maintenance markings, drainage channels and oil stains.

In the distance, suggest maintenance platforms, tool chests, transport equipment and the steel structure of the hangar. Use depth of field and atmospheric perspective to establish scale.

Concentrate on rebuilding the mechanical construction of the engine.

- Wide-chord fan blades with genuine spatial twist, sweep, variable chord and variable thickness
- Connections between the fan blade roots and the disk
- Spinner with a spiral identification mark
- Multilayer intake and complete nacelle
- Bypass duct and inner core
- Multiple stages of compressor rotor and stator blades
- Concentric mechanical shafts
- Schematic construction of an annular combustor
- High- and low-pressure turbine assemblies
- Exhaust and tail structures
- External accessory gearbox
- Pipes, wiring harnesses, sensors, brackets and fasteners
- Access panels, maintenance markings, rivets and assembly seams
- Complete service trolley and supporting structure

You may reuse the proven blade geometry algorithm. Re-examine the blade proportions, structural credibility, materials and overall visual quality.

Show genuine differences between metal finishes.

Give the fan blades subtle titanium or composite texture and a distinct treatment on the leading edge. Show restrained changes of oxidation color, heat tinting and signs of use on the hot internal components.

Avoid a uniform bright silver finish across the entire engine.

### Cinematic sequence

Start extremely close to the surface of one blade.

A narrow white highlight travels slowly across the curved metal. We can see fine machining marks, the leading edge, scratches and precise bevels.

As the camera pulls back, the single blade becomes a huge circular array of blades, finally revealing the complete engine.

The engine then begins to turn slowly. The dust in the air stirs, giving the impression of an enormous mechanical creation beginning to breathe.

### Interactions

- Start and stop the engine.
- Control the display speed smoothly.
- Switch between the complete casing and an internal section.
- Drag the cutting plane continuously.
- Expand the structures along the engine axis.
- Select and study a single fan blade.
- Observe the relative movement of the compressor and turbine stages.
- Select the cold bypass and core air streams.
- Enter a camera path through the inside of the engine.
- Observe high-speed operation and extreme slow motion.

Show the flow with delicate, spatially continuous streamlines and particles. Keep it restrained by default and let the visitor enable it independently.

Clearly distinguish the structure of the rotors from that of the stators. Give the different spools reasonable relative speeds.

Clearly label all speed, thrust, temperature and flow velocity figures as illustrative simulations. Avoid presenting an artistic visualization as a real engineering simulation.

Address jagged edges, flicker and temporal aliasing on rapidly spinning blades. Maintain visual stability through suitable motion blur, temporal sampling or speed-dependent rendering.

## 3. Chapter II — PULSE

### Naturally Aspirated V12

Create a highly detailed original naturally aspirated V12 automobile engine.

This work of industrial art should convey a powerful sense of mechanical force and rhythm.

Stage the engine in a dark studio with the sophistication of a premium car advertisement.

Mount it on a precision metal display stand, surrounded by carefully arranged long strip softboxes, dark reflective walls and deep red ambient light.

Use deep burgundy metallic paint on the valve covers, silver aluminum alloy for the engine body, dark structural members, precisely polished steel, carbon fiber and a small amount of gold and copper detailing.

Make extensive use of Blender for

- Two independent cylinder banks, left and right
- Twelve sets of pistons and piston rings
- Connecting rods, rod bearings and crankshaft
- Crankshaft counterweights and main bearings
- Camshafts and cam profiles
- Valves, springs and valve actuation
- Timing drive
- Intake manifolds and individual intake trumpets
- Exhaust manifolds
- Flywheel and front accessories
- Illustrative oil passages
- External wiring, pipework, bolts and mechanical supports

The motion inside the engine must have credible kinematic relationships.

Use a single crankshaft phase to drive all pistons, rods, camshafts, valves and timing mechanisms.

Verify the motion relationships for the chosen mechanical layout and maintain consistent phase through the entire four-stroke cycle.

Do not move all the pistons arbitrarily up and down with one sine function.

Emphasize the relationships among rod inclination, changing piston velocity, counterweight motion, cams pushing the valves and compression of the springs.

### Cinematic sequence

Glide slowly over the array of twelve intake trumpets. Strip lights create changing reflections on the polished metal.

Lift the valve covers in a precise disassembly animation. Move along the camshaft into a transparent section.

As the mechanism comes to life, pass through the entire engine along the direction of the crankshaft, revealing the mechanical rhythm of twelve sets of pistons reciprocating in sequence.

Use extreme slow motion in places to observe the instant a piston reaches top dead center, the valve closes and the connecting rod changes direction.

### Interactions

- Drag the crankshaft handwheel with the mouse to drive the entire engine directly.
- Advance the complete mechanical cycle by hand.
- Adjust speed freely.
- Select a single cylinder.
- Observe the intake, compression, power and exhaust strokes.
- Switch between a complete engine, a half section and a transparent body.
- Separate the components continuously along the cylinder axes.
- Inspect the crankshaft and valve train independently.
- Pause and study the motion frame by frame.

Let the visitor feel the rigor of the timing between systems and the exceptional sense of power.

## 4. Chapter III — TIME

### Flying Tourbillon

Create an original skeletonized mechanical wristwatch with a flying tourbillon and the craftsmanship of the finest haute horlogerie.

Push microscopic mechanical detail, material quality and photography to their limits in this chapter.

Research real high-end mechanical movements, Swiss watchmaking, watch museums and premium macro photography.

Use no existing commercial brand marks or clearly recognizable designs of finished watch models.

Use the following visual palette

- A case with the appearance of 18K rose gold
- A deep midnight-blue enamel dial
- Champagne gold wheel train
- Blued steel screws
- Transparent ruby bearings
- Polished steel escapement
- Sapphire crystal
- Dark, hand-stitched leather strap

Model the following structures with precision

- Mainspring barrel
- Main going train
- Individual gears and teeth
- Center, intermediate and seconds wheel assemblies
- Balance and hairspring
- Escape wheel and pallet fork
- Flying tourbillon cage
- Crown and winding train
- Plates, bridges and miniature screws
- Jewel bearings
- Hour, minute and seconds hands
- Skeleton dial with precision graduations
- Front crystal and transparent case back

Retain the distinctive surface treatments of fine watchmaking

- Geneva stripes
- Circular graining or perlage
- Fine brushing
- Mirror polishing
- Hand-finished bevels
- Radial sunburst
- Tiny engravings
- Highlights on screw heads
- Light transmitted inside rubies
- Layered reflections at metal edges and in glass

Base the movement on correct transmission relationships and explicit mechanical phases.

The balance oscillates, the hairspring contracts and expands naturally, the escapement releases the train rhythmically and the tourbillon cage turns slowly.

Ensure the correct relative rotation, speed ratios and mesh positions between gears.

Avoid arbitrary gear rotations and decorative gears that pass through one another.

### Cinematic sequence

In the dark, a transparent ruby bearing is the first to catch a tiny highlight.

The camera moves slowly and pulls focus, gradually revealing blued screws, gilded gears, the balance and the fine spiral of the hairspring.

Pass through the openwork bridges into the heart of the moving tourbillon.

Use beautiful macro photography with a shallow depth of field to bring different layers of the mechanism into focus in sequence.

Finally, pull back to reveal the whole watch.

This chapter should have the visual persuasiveness of a top mechanical watch commercial.

### Interactions

- Drag the crown to wind the watch manually.
- Observe the storage of mechanical energy.
- Set the time.
- Switch between the front dial and the transparent back.
- Enter a macro view of the movement.
- Inspect the escapement independently.
- Scrub the time of the going train continuously.
- Observe the balance and hairspring in extreme slow motion.
- Separate the watch layer by layer following the real assembly order.
- Select a gear and trace the path of power transmission.
- Change the appearance of the metal and dial.
- Optionally display the current local time.

The watch as a whole should be a miniature mechanical work of art that rewards prolonged observation.

## 5. Chapter IV — LIGHT

### 35mm Mechanical Film Projector

Make a classic 35mm film projector with a sense of history and precise mechanical construction.

Set the scene in the projection room of an old cinema.

Surround it with a dark walnut tabletop, deep green walls, metal film cans, old switches, worn paper labels and slowly turning film reels.

Most of the room is in shadow. A little ambient light comes through the projection window.

When the projector comes on, a bright, warm beam of light passes through dust floating in the air and puts a genuine projected image on a distant screen.

Pay particular attention to

- Separate feed and take-up reels
- Film with real thickness
- Continuous rows of perforations along the edges
- Multiple guides, tension rollers and toothed transport sprockets
- Intermittent film advance
- Classic mechanical drives such as a Geneva cross
- Rotating shutter
- Several groups of optical glass inside the lens
- Independent focusing and iris mechanisms
- Gate and pressure plate
- Metal casing, cooling structures and mechanical switches
- Cast-iron surfaces, brass knobs and rubber drive belts
- A simulated projection light source and optical reflector system

Research how a real mechanical projector works.

Show the relationships among continuous transport, film loops, intermittent advance, the stationary image and the rotating shutter.

The effective radii and rotational speeds of the film rolls should change reasonably. The film must move along a real path without passing through rollers or breaking off for no reason.

### Cinematic sequence

A brass switch is thrown.

A dim work light inside the projector comes on first. The motor slowly starts. The reels turn, the film trembles slightly and the perforations engage the sprocket teeth one by one.

Then the projection light comes on.

Move the camera slowly from inside the gears toward the lens, through a beam of light with a genuine sense of volume, finally reaching the image beginning to play on the screen.

The projected content may be original live renders of other mechanical chapters in this project or optimized imagery generated from them.

Give this light and image authentic film grain, slight gate weave, tiny dust specks, restrained variation in brightness and lens flare.

### Interactions

- Start and stop projection.
- Turn the film transport handwheel manually.
- Advance the film one frame at a time.
- Observe the intermittent movement.
- Adjust the projection speed.
- Adjust the focal length and focus of the lens.
- Open a section through the mechanism.
- Inspect the rotating shutter on its own.
- Switch between different original films.
- Move the camera between the projector and the screen.

As visitors turn the handwheel one frame at a time, they should see with their own eyes how a mechanism transforms continuous motion into a series of still pictures.

## 6. Chapter V — WEAVE

### Mechanical Jacquard Loom

Build a classical Jacquard loom with genuine wooden construction, metal connections, textile fibers and a complex mechanical coding system.

This chapter should be especially rich in East Asian artistry and the idea of mechanical programming.

Stage it in a quiet traditional textile workshop.

Afternoon sunlight pours through high wooden windows. Very fine lint drifts in the air.

Dark timber beams, old wooden floors, brass mechanisms, rows of yarn, handmade bobbins and unfinished silk cloth create a setting steeped in history.

Use a palette of dark walnut, ivory thread, vermilion silk, indigo and champagne gold.

Carefully construct

- A large load-bearing timber frame
- Punched Jacquard cards
- The card feed
- Individual lifting hooks and heddles
- Rows of taut warp threads
- A shuttle and weft insertion mechanism
- A beating mechanism
- Guide bars, pulleys, ropes and counterweights
- A cloth take-up roller
- Wooden bobbins and windings of yarn
- Jacquard fabric forming row by row

Put particular effort into a high-quality silk material.

Fibers have anisotropic reflections that change with the viewing angle. Show the textile texture, interlacing directions, fine relief on the surface of the cloth and variations in sheen.

Combine actual three-dimensional warp and weft threads with instancing, procedural geometry, shaders and fine textures for close inspection of the fabric structure.

Have the loom genuinely produce different interlacings from the input pattern.

Coordinate the mechanism through shedding, weft insertion, beating up, warp let-off and cloth take-up.

### Special art direction

Design an exquisite original Jacquard motif.

A hummingbird with golden feathers is approaching a vermilion flower in full bloom.

As the mechanism continues working, the pattern gradually forms from individual silk threads.

This hummingbird design also foreshadows the sixth chapter.

### Interactions

- Crank the loom manually.
- Run it automatically.
- Weave one row at a time.
- Adjust the speed of the mechanism.
- Observe a single warp or weft thread.
- Inspect the fiber structure under a macro lens.
- Edit a simplified Jacquard punch pattern.
- Change the thread colors and textile design.
- Watch the pattern turn into actual woven cloth in real time.
- Export an image of the original textile completed so far.

Through operating the machine, visitors should feel the connection between information, mechanical motion and artistic pattern.

## 7. Chapter VI — LIFE

### The Mechanical Hummingbird

This is the artistic climax of the entire work.

Create an original mechanical hummingbird music box with the quality of fine handmade jewelry, mechanical horology, automata and precision metal sculpture.

A hummingbird made of hundreds of tiny working mechanical parts perches beside a mechanical flower. Every component should have a clear structural purpose.

Mount the whole arrangement on a music box with finely carved wood, brass edging, clear glass and intricate gearing.

Give the hummingbird

- A metal skeleton with a polished gold finish
- Emerald-green enamel covers
- Layered metal feathers with a gradient from peacock blue to violet
- Tiny jewel eyes
- Extremely thin mechanical wings
- Independent joints and miniature drive linkages
- A precise tail balancing mechanism
- A head that can turn and nod slightly

The feathers should change color with viewing angle like the feathers of a real hummingbird.

Use anisotropic reflection, an approximation of thin-film interference, detailed normals and metallic enamel to produce blue-green highlights that shift with the light and camera angle.

Inside the music box below are

- A manual winding key
- A spring energy store
- Reduction gears
- A governor
- A revolving music cylinder with individual pins
- A metal comb with teeth of differing lengths
- Cams and links that control the bird's posture
- A drive that opens the mechanical flower

Design a credible mechanical transmission path.

As the visitor turns the winding key, the internal spring gradually stores energy.

Once the release starts the mechanism, the cylinder turns slowly. Its pins pluck the teeth of the metal comb in sequence to play an original music-box melody.

Through cams and linkages, the train drives the following sequence.

- The bird slowly raises its head.
- Its tail feathers gradually spread.
- Miniature mechanisms inside its chest begin to move.
- Its folded wings unfurl layer by layer.
- The bird begins to beat its wings.
- A concealed mechanical support slowly lifts it.
- The bird approaches the mechanical flower.
- The petals open in layers according to the mechanical sequence.
- The bird lowers its head and gently touches the stamens.
- Finally it returns slowly to its original pose.

Research a real hummingbird's wingbeat path, body balance, hovering posture and head movements.

Slow the display enough for visitors to see the linked movement of the mechanical wings and precision joints.

The music box must actually trigger sound from the contacts between pins and comb teeth.

Let visitors edit a simplified melody so that different note arrangements change what the music box plays.

### Cinematic sequence

Begin with a small rotating brass gear.

Travel along the precision transmission, passing the spring, music cylinder, comb and cams.

Shift focus from the metal gears to a feather on the bird catching a blue-green highlight.

The camera pulls back to reveal the complete mechanical hummingbird for the first time.

The music starts, the flower opens and the bird slowly beats its wings.

Finally, move the camera close to the moving metal wings. As they sweep past the lens, their forms recall the aircraft engine blades of the first chapter.

The entire work begins with a mechanical breath and ends with a beat of wings that almost seems alive.

## 8. Hidden chapter — FINALE

### Mechanical Symphony

Create an additional independently accessible, real-time mechanical ensemble mode.

Arrange the movements and sounds of the first six devices into an original mechanical symphony.

Give the different mechanisms distinct timbral and rhythmic roles.

- The turbofan provides continuous, changing bass frequencies and rushing air.
- The V12 contributes rhythmic bass and mechanical groove.
- The tourbillon and escapement supply precise high-frequency beats.
- The projector produces regular mechanical knocks and continuous friction.
- The loom supplies spatial, wooden percussion.
- The hummingbird music box carries the main melody.

Use the Web Audio API or another suitable solution to establish a shared performance clock.

Synchronize the mechanical sounds with their corresponding 3D motion events.

Design an original performance of approximately 90 to 150 seconds.

You can organize it with cinematic views of the chapters, mechanical close-ups, rhythmically matched cuts and transitions through continuous motion.

Some possibilities follow.

- Match the composition of rotating fan blades to crankshaft counterweights.
- Let the circular form of the rotating crankshaft become the tourbillon cage.
- Connect the movement of the tourbillon to the gears and rotating shutter of the projector.
- Transform the silhouette of a hummingbird on film into the motif on the Jacquard loom.
- Finally, pass from a golden silk thread to the feather of the mechanical hummingbird.

All transitions should be realized through actual three-dimensional photography, composition, lighting and relationships of motion.

During the performance let visitors pause, take over the camera, adjust tempo, solo individual mechanical voices or mute them.

You may give a special invitation to the finale after visitors have explored all six works. Also provide a direct entrance.

Manage GPU resources carefully. There is no need to load all six high-detail mechanisms into one frame at the highest quality.

Maintain fluidity with appropriate preloading, scene scheduling and camera changes.

All main images must come from real-time 3D scenes in the browser.

## 9. A common system of mechanical interaction

Build a unified, elegant and deep system of interaction for all six chapters.

The most distinctive interaction in the entire work is a precision mechanical handwheel.

Visitors can drag the on-screen wheel directly or take hold of the corresponding mechanical part in the scene to drive the entire mechanism.

When the handwheel turns slowly, visitors should be able to see how each gear, piston, cam, blade and linkage moves.

Provide the following common modes.

### 01 — RUN

Normal mechanical operation.

Support starting, pausing, resuming, stopping and speed adjustment.

### 02 — HAND CRANK

Drive the mechanism manually.

Let visitors advance actions precisely by dragging a main shaft, handwheel, crown or designated component.

Support reverse time sampling on mechanisms that permit backward observation. For irreversible processes, clearly label reverse viewing as a demonstration replay. Avoid implying actual reverse operation.

### 03 — EXPLODE

A high-quality exploded view.

Separate structures in stages along the real directions of assembly.

Remove the outer casing first, then expand the supporting framework and principal assemblies, finally exposing the moving core.

Support continuous adjustment of separation, isolation of individual assemblies, part selection, focused inspection and one-action restoration.

Ensure the assembly relationships remain understandable after separation. Avoid parts scattered randomly in space.

### 04 — SECTION

Real-time section inspection.

Allow visitors to drag the position and angle of the cutting plane.

Use proper section caps and materials to show actual part thickness. Avoid hollow triangles and errors inside the model.

A restrained golden copper or oxide red section color can distinguish the cut from the surrounding metal.

### 05 — FOLLOW THE MOTION

Trace the transmission of power.

The visitor selects an input component. The system then shows, step by step, how it drives other parts.

For instance, trace the path from a watch barrel through the wheel train to the escapement and balance.

Use local highlights, camera focus and restrained animated guidance.

Avoid covering the screen with text, luminous lines and arrows.

### 06 — MACRO

Macro photographic inspection.

Let visitors approach tiny parts and click a particular point to focus.

Support fine adjustments to focal length, depth of field and exposure for examining metal scratches, polished bevels, gear teeth, jewel bearings and mechanical motion.

### 07 — PHOTO

Provide a free photographic experience with all UI hidden.

Support

- Camera orbit and pan
- Focal length
- Focus distance
- Strength of depth of field
- Exposure compensation
- Environment lighting angle
- Background and studio presets
- 4K PNG export

All modes should transition smoothly, preserve a sensible observation state and have a clear way to return.

## 10. High-quality mechanical asset production in Blender

Blender is installed on this machine. Make full use of the Blender CLI, Python scripting and any available Blender MCP tools.

Use Blender as one of the principal tools for producing the project's mechanical assets.

You may use Three.js procedural geometry for elements well suited to parametric generation, such as blades, gears, spiral springs, textiles and repeated structures.

Use a professional hard-surface modeling workflow, including

- Mechanical components separated at multiple levels
- Fine bevels
- Correct smooth normals and hard edges
- Precise Boolean cuts
- Independent pivots and parent-child hierarchies
- Parametric gears and blades
- High-to-low-poly baking
- UV unwrapping and texture creation
- Material regions
- Mechanical constraints and animation
- Microscopic machining textures
- Appropriate instancing and model optimization

Each work must stand up to viewing at three scales.

From a distance, its entire silhouette and industrial design should be legible.

At medium range, show the assembly, material differences and relationships of motion.

At close range, it must withstand macro observation. Screws, bearings, gears, small bevels and surface machining marks should be visible.

Pay special attention to the following.

- All major mechanical parts must have real thickness.
- Connections between components must be credible.
- Gears need real, readable teeth and reasonable meshing.
- Rotating parts require correct pivots.
- Connecting rods require correct rotations and constraints.
- Bearings, bolts, fasteners and brackets need clear purposes.
- Avoid floating parts, obvious intersections, incorrect topology and flicker from coincident surfaces.
- Avoid adding random mechanical details just to increase complexity.

Use Cycles in Blender to render reference images for the intended appearance of each work.

Check models, materials and lighting from multiple rendered angles. Bring the actual real-time Three.js rendering successively closer to that visual target.

Retain optimized, compressed, editable `.blend` sources, generation scripts, materials, textures, animations, build instructions, kinematic notes and the optimized GLB assets used in the browser.

## 11. Cinematic HDR lighting and material development

This is one of the most important visual aspects of the work.

Use a linear HDR rendering pipeline and design independent studio lighting and environments for the different chapters.

You may use

- Global illumination baked in Blender Cycles
- Original HDR environments
- PMREM environment reflections
- Irradiance probes
- Local reflection probes
- Dynamic shadows
- Contact shadows
- High-quality ambient occlusion
- Screen-space reflections
- Real-time planar reflections
- Area lights and strip softboxes
- Custom GLSL materials
- Volumetric light and aerial scattering
- High-dynamic-range bloom
- Cinematic tone mapping

Study the lighting principles of high-end industrial product advertisements in particular.

Much of the realism of metal comes from the environment reflected in it.

Design softboxes, black flags, long white strip lights, overhead area lights and rear three-quarter rim lights carefully.

Make highlights on curved metal travel continuously with the viewing angle and show beautiful, graduated tonal variation.

Avoid lighting the entire model evenly with intense ambient light.

Avoid broad clipped highlights, completely crushed shadows and identical gray finishes across all metals.

Build a high-quality physical material library covering

- Brushed aluminum alloy
- Titanium alloy
- Polished stainless steel
- Cast iron
- Blued steel
- Oxidized metal
- Brass
- Rose gold
- Gold plating
- Enamel
- Ceramic
- Carbon fiber composites
- Rubber
- Dark walnut
- Optical glass
- Sapphire crystal
- Ruby
- Leather
- Fine silk and natural fibers

Give each material its own credible base color, metalness, roughness, normals, microscopic surface structure and angle-dependent reflections.

Use multiscale procedural textures or original maps to show tiny scratches, machining marks, local wear, lubricating oil films, polished edges and slight dust.

The materials in each chapter should be appropriate to its history and use.

Convey industrial precision in the aero engine, mechanical power in the V12, luxury craftsmanship in the watch, age in the projector, warm handwork in the loom and the splendor of a jewel in the mechanical hummingbird.

## 12. Camera and cinematic postprocessing

Give the photography as much attention as the 3D models.

Each work needs independently designed cinematic shots beyond simple rotation with OrbitControls.

Design

- An opening reveal
- A low-angle hero shot
- Long-lens product photography with perspective compression
- A fly-through of the mechanism
- Macro views of mechanical motion
- Precisely timed focus pulls
- Environmental shots with spatial depth
- Stable engineering views
- A complete performance of exploded disassembly and reassembly

Use suitable equivalent focal lengths.

- 24 to 35 mm for environmental shots and internal fly-throughs
- 50 to 85 mm for main product photography
- 90 to 150 mm for macro views and local detail

Adjust them to the actual scale of the models.

Implement restrained, high-quality postprocessing.

- Smooth auto exposure
- Manual exposure compensation
- Physical depth of field or a high-quality approximation
- Highlight bokeh
- Motion blur
- Slight lens vignetting
- Subtle film grain
- Restrained lens flare
- Mild lens distortion
- Appropriate chromatic dispersion

Take particular care with foreground, background and subject edges in macro depth of field. Avoid obvious halos, incorrect blurring and image spill.

Provide a way to turn off the main photographic effects in engineering inspection mode.

Every work should retain beautiful three-dimensional modeling and materials with depth of field, bloom, mist and camera motion disabled.

## 13. Visual interface and interaction design

Completely redo the current turbofan experience's large heading, right data panel, borders and technical dashboard layout.

Design the entire experience as a website with sophisticated art direction, precision industrial design and the quality of a collectible digital exhibition.

Use the unified name OPUS — Mechanical Symphony.

Take visual inspiration from high-end watch product sites, modern industrial museums, boutique art books and cinematic chapter design.

Use a muted dark background, refined warm-white typography, precise numerical typesetting and restrained gold or copper interaction accents.

Each chapter may have its own environmental colors and thematic details.

Use as much of the viewport as possible for the actual 3D scene.

Avoid traditional SaaS dashboards, card grids, excessive floating panels, generic glassmorphism and overly complicated visual parameters.

### Entry page

Opening the experience should bring visitors into a visually arresting prologue to a mechanical art exhibition.

By default, show a macro view of the flagship turbofan with a highlight traveling across a metal blade.

Keep the page to the essential information

> OPUS
> Mechanical Symphony
> Six studies in motion.

Provide entries for the current work and for switching chapters.

Avoid large blank landing pages and launch screens that demand a click before any real content loads.

Visitors should see an actual mechanical work immediately.

### Chapter selection

Design a cinematic horizontal chapter selector or an index in the spirit of a collector's art book.

Use actual screenshots of the finished scenes to preview the works.

Give each chapter

- A Roman numeral
- An English name
- The name of the machine
- A minimal description
- Its own identifying color
- An independent link

Support keyboard, mouse wheel, touch and explicit previous and next controls.

When changing chapters, use carefully designed camera matches, changes of light, mechanical motion and short fades.

### Operating interface

Display the OPUS identity and current chapter in the upper left.

Put the index, sound, photography, full screen and settings in the upper right.

At the bottom, provide a precision mechanical handwheel, playback, pause, speed adjustment and motion progress.

Expand the structure, materials and observation modes from the side on request.

Reveal detailed technical data and explanations only when the visitor asks.

When the visitor is idle, fade secondary controls smoothly to give the mechanical art the frame.

Refine the details of every interaction, including presses, hover feedback, numerical changes, handwheel damping, fine mechanical graduations and chapter animation.

Create a dedicated portrait composition and touch layout for mobile. Simply shrinking the desktop page will not suffice.

## 14. Mechanical sound design

Give each device its own sound design.

Prioritize original procedural sound effects, Web Audio API synthesis and audio resources licensed for public distribution.

Synchronize sounds with actual mechanical events, including

- Airflow and mechanical rotation in the aero engine
- Low-frequency pulses and transmission noise in the V12
- Escapement ticks and winding sounds in the watch
- Intermittent advance and reel motion in the projector
- Wooden impacts and the friction of silk in the loom
- The metal comb and clear melody of the music box

You can accentuate the local sound of the current component in a macro view.

Sound should change its spatial character appropriately with camera changes and observation distance.

Handle audio state correctly during pauses, timeline scrubbing, speed changes and chapter switches.

Sound should require an explicit visitor action to enable by default. Support global mute and individual volume controls.

## 15. Development process and quality standard

This task is the full development of a substantial work of mechanical art.

Invest the necessary time. Follow a professional process of research, design, modeling, animation, rendering, interaction and visual verification.

### Phase 1 — Existing project and visual research

First read `AGENTS.md`, `.x/README.md`, `.x/design.md` and `.x/assets.md`.

Inspect the entire existing `experience-turbofan` implementation, blade geometry algorithm, airflow system, simulation state, tests and reconstruction documents.

Start the old version, operate it on desktop and mobile and capture screenshots to use as the before images for the remake.

Look through the repository's other finished high-quality experiences for reusable practices in HDR, postprocessing, material generation, Blender asset production and interaction.

Actively gather a substantial number of high-quality real-world reference images. Use visual understanding tools to analyze every machine.

In particular, study

- The construction and fabrication processes of real industrial machinery
- Mechanical kinematics and transmission relationships
- High-quality industrial product advertising
- Luxury watch macro photography
- Mechanical assembly and disassembly animation
- Studio lighting for metal photography
- Real optical behavior of fiber and silk
- Automata and mechanical jewelry

Use reference images only for visual research and structural understanding. Do not directly copy unauthorized models or textures.

### Phase 2 — Establishing a common quality benchmark

First bring the Chapter I aircraft engine and Chapter III mechanical watch to a high standard.

Use the aircraft engine to validate large industrial machinery, aviation metals, spatial lighting and high-speed motion.

Use the watch to validate microscopic mechanisms, precision machining, jewel materials, macro photography and gear motion.

Establish common material, rendering, photography and interaction standards through these two representative works at different scales.

Then complete the remaining chapters to the same standard.

Do not mass-produce six rough placeholders and try to conceal poor modeling with lighting and UI adjustments.

### Phase 3 — Parallel production

If the new session supports and allows subagents, make full use of parallel development.

A suggested division of work follows.

- High-precision turbofan modeling and airflow
- V12 modeling, crankshaft and valve train kinematics
- Mechanical tourbillon watch, gears and escapement
- Mechanical film projector, film path and optical projection
- Jacquard loom, fabric generation and mechanical encoding
- Mechanical hummingbird, automaton music box and biomimetic motion
- HDR rendering pipeline, PBR material library and cinematic photography
- UI, mechanical handwheel, timeline, sound effects and ensemble

Work in batches according to the practical degree of parallelism available.

The lead agent should be responsible for common asset standards, coordinate axes, physical scale, material names, kinematic interfaces, overall rendering quality, art direction and final integration.

### Phase 4 — Look development in both Blender and the browser

Review each model and make high-quality offline target renders in Blender.

After importing assets into the real Three.js scenes, take repeated browser screenshots and compare them with the target renders and real-world references.

Check closely for

- Model scale and proportions
- Credibility of the mechanical transmission
- Metal reflections and roughness
- Direction of light and shape of highlights
- Density of detail and visual hierarchy
- Crushed shadows
- Clipped highlights
- Intersecting or floating components
- Modeling precision at macro distances
- Jagged edges and flicker on spinning blades, fine gears and fibers
- Correctness of depth of field
- Any conspicuously inexpensive CG appearance
- Whether visitor actions genuinely influence the mechanical devices

Keep iterating on appearance and verifying it in a real browser until each work merits an independent exhibition.

### Phase 5 — Dynamic verification

Check the complete motion cycle of each device.

Verify

- Normal running
- Slow motion
- Pause and resume
- Manual dragging
- Rapid dragging
- Arbitrary time sampling
- Full disassembly and restoration
- Free close-range observation
- Chapter changes
- Resource use after repeated changes
- Loss and restoration of the graphics context
- Audio synchronization
- Mobile operation
- Reduced motion mode

Use automated tests for computable mechanical components. Check motion periods, gear ratios, phase relationships, connection points, state continuity and numerical validity.

## 16. Performance and rendering engineering

The six works need high-quality independent assets while remaining usable in a browser.

Use appropriate optimization strategies, including

- Dynamic loading by chapter
- GLB model optimization
- Suitable geometry compression such as Meshopt
- KTX2 or other appropriate texture compression
- High-to-low-poly baking
- Levels of detail for different observation scales
- Instancing repeated components
- Combining fixed structures by material
- Adaptive pixel ratio
- Dynamic shadow quality
- Tiered postprocessing
- Shader precompilation
- GPU resource caching and disposal
- Limited preloading of adjacent chapters
- Reasonable texture and geometry memory budgets

Do not load all six high-precision models at once when the home page opens.

When a visitor enters a chapter, prioritize loading the current device and its environment.

On slower devices you can reduce reflection resolution, volumetric effects, shadow cost and microscopic decoration density. Preserve the quality of the central mechanical structures, materials and motion as much as possible.

Offer High, Balanced and Performance quality options, with sensible automatic selection.

Record actual model sizes, texture resources, triangle counts, draw calls, rendering performance and verified platforms for every chapter.

Do not substitute still renders, recorded videos or 2D deformation for the main three-dimensional machines.

## 17. Routes and project structure

You may refactor `packages/experience-turbofan` into

`packages/experience-mechanical-symphony`

Suggested new route

`/experiences/mechanical-symphony`

Support individual chapter URLs such as

- `/experiences/mechanical-symphony?piece=turbofan`
- `/experiences/mechanical-symphony?piece=v12`
- `/experiences/mechanical-symphony?piece=tourbillon`
- `/experiences/mechanical-symphony?piece=projector`
- `/experiences/mechanical-symphony?piece=loom`
- `/experiences/mechanical-symphony?piece=hummingbird`
- `/experiences/mechanical-symphony?piece=finale`

Keep example number 01.

The old address `/experiences/turbofan` and its `.html` form must remain accessible and automatically enter the aircraft engine chapter of the new work.

Update the following together.

- Experience registration in `apps/portal`
- Routing and compatibility with old addresses
- Static entry generation for GitHub Pages
- Portal navigation
- The home page preview
- Root README
- Workspace dependencies and lockfile
- Experience package name and exports
- Experience notes and asset documentation
- Existing and new tests

Update the preview for example 01 on the Portal home page.

Consider a striking photograph of the mechanical watch, turbofan or mechanical hummingbird from the actual final browser rendering.

Keep the Portal home page lightweight.

All experiences must remain compatible with the `/threejs-x-space/` GitHub Pages base path.

Avoid breaking other experiences during migration.

## 18. Assets and documentation

All models, textures, sounds, fonts and lighting environments must be suitable for legal distribution in an MIT-licensed public repository.

Prioritize original models, original procedural textures, original sound and self-generated HDR environments.

Do not copy commercial product branding, unauthorized models or restricted commercial textures.

Keep the following in the owning experience package.

- Editable Blender source files for each mechanical device
- Original model generation scripts
- Original texture generation scripts
- Optimized GLB and runtime resources
- Material production notes
- Animation and kinematic notes
- Mechanical construction and simplification notes
- HDR and lighting production notes
- License and provenance records for the resources
- Complete development and reconstruction documentation

Observe the repository's conventions for source file compression and asset optimization, including the rule against committing large unoptimized assets.

All project code, public documentation, code comments and UI copy must be in English.

Save a faithful English translation of this complete creative request in

`packages/experience-mechanical-symphony/docs/original-prompt.md`

Also prepare a reproducible reconstruction prompt synchronized with the final implementation. Include scene structure, mechanical parameters, materials, lighting, production process and verification criteria.

Link these documents from the experience README and preserve the useful blade construction and validation records from the old version.

## 19. Final verification and delivery

After all development is complete, run

```sh
pnpm build
pnpm lint
pnpm typecheck
```

Run all new and retained specialized tests.

Verify the following in a real browser.

- 1920 × 1080 desktop
- 1440 × 900 desktop
- 390 × 844 phone in portrait
- Phone in landscape
- Independent links to each chapter
- Compatibility with the old turbofan address
- GitHub Pages base path
- Touch interaction and keyboard operation
- Full screen and photography
- Mechanical ensemble performance
- Resource loading and recovery from failure
- Reduced motion mode

Please deliver

1. A comparison of actual views of the old turbofan engine and the new work.
2. Full presentation screenshots of each of the six mechanical chapters.
3. Mechanical macro close-ups of each device.
4. Screenshots of exploded assembly, sections and power transmission tracking.
5. A genuine browser demonstration of each device running.
6. A video of the complete Mechanical Symphony performance.
7. A set of high-resolution photographs suitable for a portfolio.
8. Editable original Blender assets and complete project source.
9. Actual test results, performance data and remaining limitations.

Do not commit, push or deploy without explicit authorization from the user.

## Final artistic acceptance criteria

Approach the entire work as a genuine exhibition of digital mechanical art.

I want visitors to feel the power of human industrial civilization in the aircraft engine.

In the V12 they should feel motion and rhythm.

In the mechanical watch they should appreciate the utmost precision of the microscopic world.

In the film projector they should feel how machinery creates light, images and memories.

In the Jacquard loom they should feel the relationship between mechanics, information and art.

In the mechanical hummingbird they should sense how cold metal structures can convey life and emotion.

Finally, in the mechanical symphony, let these different mechanisms form a single complete work of art together.

Always follow the most important criterion.

Even with the UI, particles, bloom, depth of field, camera moves and all decorative effects turned off, the materials, construction and motion of the mechanical models alone, seen through a steady camera, should be fascinating enough.

Make full use of your imagination, creativity, mechanical modeling, rendering and art direction skills.

You may proactively propose and implement stronger designs during development. Keep reviewing the visual results and iterating until the work reaches the standard of a high-quality independent digital art exhibition, a cinematic industrial design portfolio and a top-tier interactive Three.js experience.
````

</details>
