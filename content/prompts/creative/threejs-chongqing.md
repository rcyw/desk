---
title: 雨后的重庆梯坎
tags: [Three.js]
description: 夏日暴雨刚停，顺着小面馆门前的石阶往下走。绕过最后一面石墙，大桥、江面和对岸的万家灯火在几步之间铺满视野。
lang: zh-CN
publishedAt: '2026-12-26'
sources:
  - label: Chongqing — River Steps · 中文提示词原稿
  - label: Chongqing — River Steps · 原始提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/093b742681869da0b4d06bdb8ed2b0e43f56c726/packages/experience-chongqing/docs/original-prompt.md
    revision: 093b742
  - label: Chongqing — River Steps · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/093b742681869da0b4d06bdb8ed2b0e43f56c726/apps/portal/public/chongqing.webp
    revision: 093b742
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/093b742681869da0b4d06bdb8ed2b0e43f56c726/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/093b742681869da0b4d06bdb8ed2b0e43f56c726/apps/portal/public/chongqing.webp" width="1440" height="900" decoding="async" referrerpolicy="no-referrer" alt="从重庆老城区的屋顶上方望向长江，晚霞映亮厚重的云层，斜拉桥横跨江面，桥灯和对岸的楼灯在水中拖出细碎的倒影。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/chongqing) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/093b742681869da0b4d06bdb8ed2b0e43f56c726/packages/experience-chongqing) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/093b742681869da0b4d06bdb8ed2b0e43f56c726/packages/experience-chongqing/README.md) · [原始提示词英译全文](https://github.com/cofy-x/threejs-x-space/blob/093b742681869da0b4d06bdb8ed2b0e43f56c726/packages/experience-chongqing/docs/original-prompt.md)

点亮扬声器图标，按空格键或点「Auto walk」沿石阶下行。快到最后一个转角时暂停，自己往前挪几步。留意墙边那道缝里最先露出什么。走到栏杆前，再回头找一找刚才穿过的巷口。

想从零复刻，可以把下方整段提示词交给能写代码、操作浏览器的 Agent。验收时，把第 5 至 9 个机位的截图排在一起，看看江景从哪一步开始显露，再连着走一遍，检查从暗巷到江边的曝光变化。

## 原始提示词

```text
请使用 Three.js，采用支持 HDR 的全局光照（间接光、反弹光），用完整代码在浏览器中实现一个尽可能逼真、令人印象深刻、可实时运行的 3D 场景。

请将视觉质量尽可能推向浏览器实时渲染的极限，追求接近真实摄影、电影级环境美术以及 AAA 级写实游戏场景的表现力。

整个场景应该充满真实的生活气息、地域特色、岁月痕迹和强烈的空间层次感，让人产生一种真实存在于这个地方的沉浸感。


【场景与主题】

场景设定为中国重庆，一场夏季暴雨刚刚结束的傍晚。

请参考重庆渝中区的山城巷、十八梯、白象居、老居民区以及长江沿岸的真实城市风貌，设计一条依山而建、蜿蜒曲折、具有巨大高低落差的山城老巷。

玩家从一条狭窄、幽深、潮湿的老居民区小巷中出发，沿着斑驳的石阶一路向下行走，穿过错落的居民楼、老旧的挡土墙、茂密的黄葛树和狭窄的建筑间隙。

最终，当玩家走出最后一段被建筑和墙体遮挡的狭窄通道时，眼前的视野突然彻底打开。

一条宽阔的长江横贯眼前。

远处是横跨江面的巨大桥梁、沿江层层叠叠的高楼、密密麻麻亮起的万家灯火、薄雾中若隐若现的山峦，以及被晚霞和城市灯光共同染亮的天空。

脚下是依山而建、层层跌落的老城区屋顶。

江面上有缓慢驶过的船只，城市灯光在波动的江水中拉出绵长而破碎的彩色倒影。

请营造一种从极度狭窄、压抑、充满生活气息的空间，突然进入极其开阔、壮丽、具有巨大纵深感的城市景观的震撼体验。

这是整个场景最重要的视觉高潮。

请围绕这一刻来设计整个场景的空间结构、建筑布局、行走路线、光照、大气和视觉构图。


【核心体验与空间叙事】

请将整个场景设计成一段连续、完整、可以自由探索的第一人称漫步体验。

建议主要行走路线长度约为 50–80 米，具有约 8–15 米的垂直高低落差，并根据实际视觉效果进行调整。

整个行走过程可以分为以下几个阶段。


第一阶段 —— 幽深的老居民区

玩家出生在一条宽度约为 1.5–2.5 米的狭窄老巷中。

两侧是高大的老旧居民楼和挡土墙，建筑距离很近，抬头只能看到一小部分黄昏的天空。

空调外机、雨棚、晾衣杆、电线、树枝和建筑阳台从头顶交错伸出。

刚刚下过大雨，地面湿润，墙体渗水，屋檐不断滴落雨水。

远处有一盏昏黄色的老式路灯，一家小面馆透出温暖的灯光。

此时玩家完全看不到长江和远处的城市天际线。

请充分利用建筑遮挡、狭窄的视野和近距离的丰富细节建立沉浸感与空间压迫感。


第二阶段 —— 沿着山城梯坎向下行走

小巷开始出现连续的石阶、转折和高低平台。

道路顺着山体不断下降，经过几段宽窄不一的楼梯、老树下的休息平台、居民楼底部的架空空间和建筑之间的狭窄通道。

玩家可以近距离观察居民区的日常生活细节。

随着逐渐向下行走，环境中的冷色天光开始略微增强。

偶尔可以通过建筑缝隙看到远处朦胧的灯光、天空的一角，或者听到从很远的地方传来的船笛声。

请控制这些信息的出现程度，让人隐约感受到前方存在一个更加开阔的世界，同时始终保留完整江景的神秘感。


第三阶段 —— 最后的狭窄通道

请重点设计这一段空间。

在接近江景出口时，玩家需要经过一段更加狭窄的通道。

一侧是长满青苔、布满雨水痕迹的巨大石砌挡土墙，另一侧是老居民楼的外墙、潮湿的水泥柱和锈迹斑斑的铁栏杆。

头顶有居民楼伸出的雨棚或架空结构，进一步压低视野。

通道尽头存在一个自然的转角。

请利用真实的建筑几何结构、错位墙体和转角进行视线遮挡，使玩家在抵达最后几步之前，始终无法看到完整的江面和城市天际线。

在转角附近，可以看到从外部渗入的蓝紫色天光，以及湿润地面上逐渐明显的城市灯光反射。

请让玩家自然地产生想要继续向前走、看看转角后面有什么的冲动。


第四阶段 —— 走出老巷，整座重庆突然出现在眼前

这是整个作品最重要的时刻，请投入最多的美术和技术精力进行打磨。

当玩家沿着最后几级台阶走下，绕过挡住视线的最后一面墙，踏出狭窄通道时，原本被建筑完全遮挡的视野应当在短短几步之内迅速展开。

请精心设计这一过程中的视觉变化。

首先看到远处被晚霞染成蓝紫色的天空。

随后看到横跨长江的大桥和对岸密集的高楼灯光。

再向前走一两步，完整的长江江面、沿江建筑群、远处的群山、脚下层层叠叠的老城区屋顶，以及整个立体的重庆夜景同时进入视野。

在这一瞬间，玩家的视觉空间从身边不足两米宽的老巷，突然扩展到数公里尺度的城市景观。

请让这种巨大的尺度变化产生强烈的视觉冲击力，令人情不自禁地停下脚步。

整个过程必须由连续的真实三维空间和自然的视线遮挡变化实现。

保持第一人称视角的连续性，不使用黑屏、切换场景、强制运镜、突然传送、预渲染视频或脚本触发的镜头切换。

玩家应该能够自主控制前进、后退、停留和转头，并能够反复体验这个视野逐渐展开的过程。

请特别注意玩家侧身行走、提前转头或站在不同位置时的视觉效果，避免提前泄露完整的江景，也避免建筑或远景突然加载出现。


第五阶段 —— 江边的老城区观景平台

走出通道后，玩家来到一个依山而建的小型公共平台。

这里可以是一块重庆老居民区中非常普通的水泥空地，带有老旧的石质护栏、锈蚀的铁栏杆、几张长椅、一棵巨大的黄葛树以及一盏温暖的路灯。

平台应当具有足够的自由活动空间，允许玩家走到栏杆边缘，向下俯瞰老城区，向远处眺望江面和城市天际线，或者回头观察刚刚走出来的狭窄老巷。

避免过于现代化、商业化的观景台设计。

请让这里像是附近居民每天晚上乘凉、聊天、看江景的普通生活空间。

这种平凡的近景与极其壮丽的远景之间形成的反差，是整个作品最重要的情感表达之一。


【重庆老城区建筑与生活细节】

请充分参考重庆真实老城区的建筑特色，尤其是依山而建、层层叠叠、错落复杂的立体空间结构。

请表现出重庆特有的山地城市感。

一栋建筑的一楼可能是另一条街道的楼顶，一条小巷可以从居民楼的中间穿过，楼梯、平台、道路、屋顶和居民入口处于完全不同的高度。

请避免将所有建筑简单排列在同一个水平地面上。

建筑以 20 世纪八九十年代修建的老式居民楼、砖混结构住宅、灰色水泥楼房、局部红砖建筑和传统山城民居为主。

请彻底打磨以下细节。

- 斑驳、开裂、局部脱落的水泥砂浆外墙。
- 暴露出来的红砖、修补过的墙面和新旧不同的建筑材料。
- 长满青苔的巨大石砌挡土墙。
- 外墙上由长期雨水冲刷形成的深色水痕。
- 不规则的石阶、磨损的台阶边缘、破损的水泥平台。
- 老式绿色、蓝色或暗红色的防盗窗。
- 锈迹斑斑的铁门、铁栏杆和楼梯扶手。
- 伸出建筑外部的封闭式阳台。
- 老旧的铝合金窗户、磨砂玻璃和半透明窗帘。
- 空调外机、支架、铜管、冷凝水管和外机风扇。
- 错综复杂的雨水管、燃气管道、电表箱、水表和电缆。
- 横跨小巷的电线、通信线、入户线和老式电线杆。
- 不同年代安装的塑料雨棚、铁皮雨棚和遮阳棚。
- 晾衣杆、晾晒的衣物、床单、毛巾和衣架。
- 门口摆放的塑料盆、陶瓷花盆、旧水桶、竹椅和小板凳。
- 停靠在平台上的自行车、摩托车和电动车。
- 墙面上的旧门牌、社区公告栏、褪色的小广告和生活标识。
- 路边的排水沟、排水格栅、井盖、积水和散落的树叶。
- 楼道内部的昏暗照明、楼梯转角及可见的室内空间。
- 居民楼窗户内隐约可见的家具、吊灯和生活用品。

可以在小巷中加入一家具有重庆特色的小面馆、一间老式副食店或者一家街角小卖部。

小面馆门口摆放着几张折叠桌、塑料凳子、调料罐和保温桶，室内有温暖的灯光，锅里升起细微的白色蒸汽。

请确保这些细节具有真实合理的尺寸、安装结构和使用逻辑，避免物体悬空、重复排列、互相穿模或出现明显的程序化复制感。

整个街区应当具有几十年居民不断生活、修缮、改造和使用后形成的复杂性与历史感。


【植被与重庆湿润气候】

请着重表现重庆湿润、多雨、植被茂盛的亚热带山城气候。

在小巷与居民楼之间布置高大、枝繁叶茂的黄葛树、榕树和其他常绿阔叶树。

尤其要精心制作重庆具有代表性的黄葛树。

表现粗壮、弯曲、相互缠绕的树干，暴露在外的巨大根系，从挡土墙石缝中伸出的树根，垂落的气生根，以及向建筑和小巷上方延伸的巨大树冠。

在墙角、石阶、排水沟、挡土墙缝隙和长期背阴的位置布置青苔、蕨类植物、杂草、藤蔓和小型灌木。

门前可以摆放绿萝、龟背竹、万年青、吊兰、芭蕉等常见植物。

树叶应当表现雨后湿润的高光、自然的透光感以及丰富的深浅绿色变化。

部分叶片上可以残留水珠，并偶尔有雨水从树叶上滴落。

请让树木与建筑相互交织，让植被真正融入城市空间之中。

可以加入轻微的风，使树枝、树叶、晾晒的衣物以及雨棚边缘产生非常自然、克制的动态变化。


【长江与重庆城市夜景】

请将远处的长江和重庆城市景观作为整个场景的核心视觉目标之一。

请参考重庆渝中半岛、南岸区、南滨路、东水门长江大桥、长江两岸城市天际线以及重庆山地城市的真实摄影资料。

可以进行合理的艺术化组合，同时保持可信的地理关系、建筑尺度、桥梁结构和城市空间逻辑。

请构建具有真实纵深感的多层次城市景观。


近景层，约 0–30 米

- 老旧观景平台和栏杆。
- 被雨水打湿的水泥地面。
- 近处的树木与树枝。
- 从画面边缘伸出的电线和建筑结构。
- 屋顶、瓦片、水箱、空调机组和太阳能热水器。
- 带有暖色灯光的居民窗户。


中近景层，约 30–300 米

- 顺着山坡不断向下延伸的老城区建筑群。
- 高低错落的屋顶和密集的居民楼。
- 穿梭在建筑之间的道路、楼梯与高架桥。
- 道路上缓慢移动的汽车灯光。
- 密集且具有随机亮灯规律的居民窗户。
- 局部被树木和建筑遮挡的沿江道路。


中景层，约 300–1500 米

- 宽阔的长江江面。
- 横跨长江的大型桥梁，包括可信的桥墩、桥塔、钢梁、拉索或桁架结构。
- 桥面上连续排列的路灯。
- 双向移动的白色汽车前灯和红色尾灯。
- 缓缓行驶的货船、客轮或小型游船。
- 船只经过后产生的尾流和水面波纹。
- 沿江码头、河岸建筑和滨江道路。
- 大桥与城市灯光在江面上的长距离动态倒影。


远景层，约 1–5 公里

- 密集的高层住宅楼群。
- 具有辨识度的现代城市天际线。
- 高耸的写字楼与摩天大楼。
- 玻璃幕墙上残留的夕阳反射。
- 局部建筑轮廓灯和航空障碍灯。
- 大量亮度、颜色、尺寸和开关状态各不相同的窗户。
- 沿着山体延伸的城市灯光。
- 城市之间逐渐增强的空气透视与湿润薄雾。


极远景层，约 5–20 公里

- 层层叠叠的山峦轮廓。
- 逐渐消失在蓝紫色空气中的远处建筑。
- 低垂的云层与山间水汽。
- 城市灯光对低空云层产生的微弱漫反射。
- 天空与山体之间自然柔和的色彩过渡。


请避免仅使用一张城市全景图片作为远景。

尽可能使用真实的分层三维几何结构、程序化建筑群、实例化建筑、LOD、远景代理模型和具有视差变化的远景表现技术。

城市远景应当随着玩家移动产生可信的视差。

近处的树木、栏杆、屋顶、建筑、桥梁、江面和远处天际线之间需要具有明确的前后遮挡关系和空间层次。

请避免所有建筑高度相近、造型重复、窗户排列过于均匀，或者整座城市像由简单发光方块堆叠而成。

尤其注意城市亮灯密度和颜色的真实性。

重庆的夜景应该壮丽、复杂、温暖、潮湿且具有真实的城市生活感。

避免过度霓虹化、赛博朋克化，以及不符合现实的高饱和度商业灯光。


【雨后材质与水体表现】

请将雨后的湿润材质作为整个场景最重要的视觉表现之一。

重庆老巷中的石阶、水泥地面、青石板、砂浆墙面、红砖、木材、金属栏杆和建筑屋顶应当具有各自不同的吸水性、粗糙度和反射特性。

请重点表现以下效果。

- 暴雨过后尚未完全干燥的石阶。
- 被长期踩踏磨平的石板表面。
- 石阶边缘因磨损产生的圆角与缺损。
- 台阶凹陷处形成的小型水洼。
- 水沿着楼梯边缘、墙角和排水沟缓缓流动。
- 从屋檐、空调外机和树叶滴落的雨水。
- 雨滴落入水洼后产生的同心圆波纹。
- 水泥墙体吸水后形成的深浅颜色变化。
- 长期潮湿形成的青苔、霉斑和水渍。
- 金属栏杆表面的锈蚀、剥漆和湿润高光。
- 尚未淋到雨的屋檐下方相对干燥的地面。
- 湿润树叶和塑料雨棚上的镜面反射。

尤其要强调湿润表面、浅水水洼与干燥粗糙表面之间强烈而自然的粗糙度差异。

请使用高质量的 PBR 材质、法线贴图、粗糙度贴图、环境遮蔽、微表面细节、程序化噪声和必要的几何细分，使材质在近距离观察时仍然具有真实的物理质感。

请避免整个场景出现统一的塑料反光或所有地面都像镜子一样光滑。

长江水面需要单独进行高质量的水体着色器开发。

请表现宽阔江面上的多尺度波浪、缓慢的水流方向、风引起的细微波纹、船只航行产生的尾流，以及远处城市灯光在波动水面上的动态破碎反射。

江水应保留长江本身略带浑浊的深沉色泽，并受到蓝紫色天空、晚霞和沿岸人工照明的共同影响。

请特别打磨桥梁路灯、建筑灯光、船只灯光在江面上形成的纵向拉长、闪烁、破碎的高光倒影。

这些倒影应当具有强烈的摄影真实感。


【光照与大气表现】

时间设定为重庆夏季一场暴雨结束后的黄昏，正处于黄金时刻向蓝色时刻过渡、城市灯光逐渐亮起的魔法时刻。

天空仍然保留着最后的夕阳余晖。

请制作具有巨大体积感和丰富层次的立体积雨云、低空碎云和远处云墙。

天空靠近地平线的位置呈现柔和的橙色、杏色、粉红色和淡紫色，逐渐过渡到上方深邃的蓝紫色和深蓝色。

部分厚重的雨云仍然覆盖在城市上空，夕阳从云层缝隙中透出，将云层边缘照亮。

请表现暴雨结束后重庆特有的湿润空气、江面水汽、山间薄雾和远距离空气透视效果。

城市之间可以存在局部低空薄雾，沿着江面和山体形成自然的空间层次。

远处的建筑随着距离增加逐渐降低对比度、饱和度和细节清晰度。

请避免用均匀的浓雾掩盖整个城市的细节。

请使用支持 HDR 的全局光照方案，充分表现以下光照效果。

- 蓝紫色天空产生的冷色环境天光。
- 晚霞对建筑立面、玻璃幕墙和云层产生的暖色照明。
- 狭窄小巷中的间接光与多次反弹光。
- 暖黄色老式路灯对潮湿墙面和石阶的照明。
- 小面馆和老居民楼室内散发的温暖灯光。
- 灯光经过雨棚、树叶和铁栏杆后产生的复杂阴影。
- 灯光在湿润地面、水洼和江面上的真实反射。
- 桥梁、道路和远处建筑群产生的大量人工照明。
- 城市灯光在湿润空气中的散射与轻微光晕。
- 物体接触位置的自然接触阴影与环境遮蔽。

可以结合离线路径追踪光照烘焙、辐照度探针、光照贴图、反射探针、实时阴影、屏幕空间反射、平面反射、体积光照和自定义 Shader 等技术。

根据实时性能需要选择合理的混合渲染方案。

请确保光照具有真实的能量关系、色温变化和材质反馈。

尤其要在走出老巷的那一刻，形成冷暖光照、环境亮度、空间尺度和空气通透度之间极富感染力的变化。


【相机与第一人称体验设计】

请让玩家能够以真实的第一人称视角自由行走体验。

目标是营造一个人佩戴运动相机，在夏季暴雨刚刚结束的重庆老城区中独自漫步的感觉。

请实现以下摄影与行走特性。

- 符合真实人体尺度的视线高度，约 1.55–1.70 米。
- 自然的步行速度与加减速过程。
- 上下楼梯时可信的身体重心变化。
- 上下台阶时平滑的摄像机高度过渡。
- 行走时细微的头部上下晃动和左右摆动。
- 停止行走时自然恢复稳定。
- 广角运动相机特有的透视感。
- 轻微的桶形镜头畸变。
- 基于真实 HDR 画面亮度计算的自动曝光。
- 自然的曝光适应过程。
- 轻微的暗角、色差、胶片颗粒与传感器噪声。
- 高亮灯光附近克制、真实的 Bloom 与光学散射。
- 自然的高光压缩和电影感色调映射。

请特别处理从昏暗老巷走向明亮江景时的自动曝光变化。

当玩家走出最后一个转角时，由于摄像机此前适应了相对昏暗的环境，外部的天空和城市灯光可以在最初的一瞬间显得稍微明亮、柔和，随后曝光在约 0.5–1.5 秒内自然调整。

随着曝光恢复，远处的建筑细节、云层纹理、桥梁结构和江面反射逐渐清晰。

这一效果应该类似真实运动相机从较暗空间走向开阔环境时产生的曝光适应过程。

请避免突然大面积过曝、强制白屏、夸张的镜头光晕或明显的特效感。

玩家转身重新走回老巷时，也应当产生方向相反的自然曝光适应。

请尽可能还原真实摄影设备记录下来的、带有少量粗糙感和未经修饰质感的影像。


【动态环境与声音设计】

请让整个场景具有持续存在的生命力。

可以加入以下细微动态。

- 屋檐不断滴落的雨水。
- 水洼中偶尔出现的涟漪。
- 沿台阶缓缓流动的积水。
- 微风吹动的树叶和晾晒衣物。
- 缓慢转动的空调外机风扇。
- 小面馆中不断升起的蒸汽。
- 偶尔亮起或熄灭的居民窗户。
- 远处沿江道路和桥梁上移动的车辆。
- 江面上缓慢驶过的船只。
- 远处建筑顶部缓慢闪烁的航空障碍灯。
- 极其缓慢移动的云层与江面薄雾。

如果条件允许，请进一步实现具有真实空间感的环境音频系统。

在狭窄老巷中，可以听到雨水滴落、排水沟流水、脚踩湿润石阶、空调外机低频运转、远处居民交谈、碗筷碰撞以及隐约的城市环境声。

随着玩家逐渐接近出口，远处的船笛、江风和车流声开始变得更加清晰。

当玩家真正走出老巷的那一刻，空间混响和声音传播特性也发生自然变化。

狭窄巷道中的近距离反射声逐渐减少，开阔江面上的风声、远处汽车行驶声和悠长的船笛声进入听觉空间。

可以在视觉展开后不久，让江面上一艘缓慢驶过的船发出一声低沉而悠长的汽笛声。

请让声音成为空间叙事的一部分。

整体保持安静、克制、自然，优先使用真实环境声音。


【操作与交互设计】

请支持桌面端和移动端浏览器体验。

桌面端支持 WASD 行走、鼠标拖动或指针锁定环视、方向键调整视角、Shift 加速行走。

移动端支持左侧虚拟摇杆移动，右侧触摸拖动环视。

请提供自动漫步模式，让用户无需操作就能完整体验从老巷走向江景的过程。

自动漫步时，摄像机应当以自然的人类步行速度沿着精心设计的路径移动，可以在途中轻微观察附近的建筑、树木和生活细节。

在接近最后一个转角时，可以略微放慢脚步。

当完整的长江与重庆夜景展开时，自动漫步应当自然减速，在观景平台靠近栏杆的位置停下，留出充足的时间欣赏眼前的城市景观。

整个过程中用户可以随时接管视角和移动控制。

请支持返回起点、全屏体验以及隐藏操作提示。

界面保持极简，尽可能减少对场景本身的遮挡。

请实现合理的碰撞检测、楼梯行走、地面高度跟随和边界限制，避免穿墙、悬空、跌落或摄像机卡入建筑内部。


【开发流程与质量标准】

请主动获取所需参考图，并充分利用视觉理解工具进行分析。

重点收集和研究以下真实摄影参考。

- 重庆山城巷、十八梯和渝中区老居民区。
- 重庆依山而建的梯坎、挡土墙和复杂建筑结构。
- 重庆雨后的老街、湿润石阶和居民楼外墙。
- 重庆黄葛树、榕树与山城建筑相互交织的场景。
- 重庆夏季暴雨过后的黄昏天空与云层。
- 从渝中区高处俯瞰长江及南岸区的真实城市摄影。
- 重庆长江大桥、东水门长江大桥等桥梁结构。
- 重庆蓝色时刻的城市夜景。
- 长江江面上的灯光反射、船只和水汽。
- 第一人称城市漫步摄影及运动相机的实际影像。

请分析参考图中的真实物体尺度、建筑比例、空间布局、材质特征、光照方向、曝光范围、色温关系、空气透视、景深层次和生活细节。

不要仅仅依靠对重庆的主观想象来构建场景。

请充分使用子代理，合理分工并并行处理以下任务。

1. 渲染基础、HDR 管线、全局光照、间接光与反弹光。
2. 重庆山地地形、老居民楼建筑群、梯坎、挡土墙和街道空间布局。
3. 近距离生活道具、空调外机、管线、电线、雨棚、小面馆及居民区细节。
4. 黄葛树、榕树、植被、青苔及雨后植物材质。
5. 原创湿润石阶、水泥、红砖、锈蚀金属和风化墙面的纹理、法线及粗糙度贴图生成。
6. 长江水体着色器、动态波浪、船只、尾流与城市灯光反射。
7. 重庆远景城市建筑群、桥梁、道路、车流、万家灯火和远景 LOD。
8. 黄昏天空、体积云、山峦、江面水汽与大气散射。
9. 第一人称步行、楼梯碰撞、自动曝光、运动相机与后期处理。
10. 空间音频、环境动态及整体性能优化。

各个子任务需要遵循统一的世界坐标、真实物理尺度、光照参数、材质标准和整体美术方向。

请确保最终形成一个完整、协调、可信的三维世界。


【浏览器实测与反复外观开发】

请不要只写代码就结束。

请实际在浏览器中启动场景，以真实第一人称视角进行行走、转身、上下楼梯和自由观察，并从多个视角截图，使用视觉理解工具对每一轮结果进行分析。

至少重点检查以下机位。

1. 老巷起点的第一视角。
2. 近距离观察潮湿墙面、树根、管线和居民门口。
3. 从楼梯上方向下俯瞰山城梯坎。
4. 经过小面馆和暖色路灯时的画面。
5. 最后一个转角前约五米的位置。
6. 最后一个转角前约一米的位置。
7. 刚刚踏出老巷、第一部分江景出现的瞬间。
8. 再向前走两三步，城市视野完整展开的瞬间。
9. 站在观景平台上的完整长江与重庆夜景。
10. 靠近栏杆向下俯瞰层层叠叠的老城区。
11. 抬头观察黄昏云层、大桥和城市天际线。
12. 从观景平台回头看刚刚走出的老巷。

尤其请将第 5 至第 9 个机位的截图连续排列在一起，评估整个空间展开过程是否足够自然、具有层次感，并能产生真正令人惊艳的视觉冲击。

请实际录制或连续观察玩家走出老巷的整个过程，检查曝光适应、视线变化、远景加载、几何遮挡、帧率和镜头运动是否自然。

请主动识别并反复修复以下问题。

- 建筑尺度感失真。
- 楼梯坡度、台阶高度和人体行走比例不合理。
- 建筑像简单堆叠的盒子。
- 远景城市过于规则、重复或缺乏真实层次。
- 江面像一块平坦的镜子或塑料平面。
- 城市灯光亮度过高、过于均匀或过于饱和。
- 物体悬空、互相穿模、缺少接触阴影。
- 光照过曝、欠曝、漏光或缺乏间接光。
- 材质过于干净、平整、光滑和缺少岁月感。
- 空气透视不合理，远处建筑像贴在天空上的图片。
- 雾效过浓导致城市细节消失。
- 走出老巷时视野展开不够震撼。
- 远景过早暴露，导致最后的空间反差不足。
- 物体突然出现、LOD 切换闪烁、反射跳动。
- CG 特有的不自然感和明显的程序化生成痕迹。

请将开发结果与真实参考摄影进行反复对比，持续进行外观开发、材质调整、灯光调整和空间构图优化，直到整体画面具有高度可信的真实摄影质感。


【性能与工程要求】

请确保整个场景可以在现代浏览器中实时运行。

充分使用 Three.js、WebGL 2 或适合的现代浏览器图形技术。

合理采用实例化渲染、几何合批、视锥体裁剪、遮挡剔除、LOD、纹理压缩、光照烘焙、反射缓存、自适应分辨率和分层远景渲染等技术。

请重点解决超大规模城市远景与近距离高精度生活细节同时存在时的性能问题。

进入江景区域之前，可以提前准备必要的远景资源，确保玩家走出老巷时不会出现明显的卡顿、加载等待或建筑突然出现。

优先保证桌面端高画质体验，同时提供适合移动设备的性能调整方案。

请尽量使用原创程序化几何、原创材质和可合法用于公开开源项目的资源。

如果使用 Blender 或其他外部工具制作复杂模型，请保留可编辑源文件、生成脚本、制作说明和经过优化的运行时资源。

请提供完整可运行的工程代码、项目结构、启动方式、资源生成说明及必要的技术文档。

如果在已有的 threejs-x-space 工程中开发，请遵循项目现有的 AGENTS.md、设计规范、包结构和 GitHub Pages 部署要求。

可以复用之前 After Rain 日本雨后小巷中已经验证有效的 HDR 渲染、全局光照、材质、反射、第一人称控制、自动曝光及后期处理技术，并根据重庆场景的特点进行针对性的改进。

请将本次体验作为一个独立的新场景保留，避免影响已有体验。

同时在合适的工程文档目录中保存原始创作 Prompt、技术实现说明、关键渲染参数和复现方法。


【最终艺术目标】

请始终记住，这个作品最重要的部分，是玩家亲自经历的那一刻空间变化。

玩家在潮湿、幽暗、狭窄的重庆老巷中独自行走。

脚下是被雨水打湿的石阶。

耳边是屋檐滴水声、自己的脚步声、远处居民生活的声音。

暖黄色的路灯照亮斑驳的墙面。

头顶的电线和树枝将天空切割成零碎的形状。

玩家继续向下走。

穿过最后一段狭窄的通道。

绕过最后一面潮湿的石墙。

突然，整个世界在眼前打开。

脚下是层层叠叠的山城屋顶。

眼前是缓缓流动的长江。

一座巨大的桥梁横跨江面，汽车灯光沿着桥面不断移动。

远处成千上万扇窗户已经亮起。

蓝紫色的天空中还残留着暴雨过后的厚重云层和最后一抹橙红色晚霞。

江面吹来潮湿的晚风。

远处传来一声悠长的船笛。

玩家停下脚步，站在一盏昏黄色的老路灯旁。

安静地望着眼前这座巨大、复杂、温暖而真实的城市。

请让这一刻具有足够强烈的视觉冲击力、摄影真实感和情绪感染力。

让人即使已经走到体验的终点，也愿意继续站在那里，静静地看一会儿。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
Please use Three.js and HDR-capable global illumination (indirect and
bounced light) to build an impressive 3D scene that runs in real time in the
browser. Make it as photorealistic as possible and provide the full code.

Push the visual quality as close as possible to the limits of real-time
browser rendering. Aim for the expressive power of real photography,
cinematic environment art and photorealistic AAA game environments.

Fill the scene with the texture of everyday life, local character, the
marks of passing time and a strong sense of depth. Make the player feel as
though they are really there.

Scene and theme

Set the scene in Chongqing, China, at dusk just after a heavy summer
rainstorm.

Study the actual cityscape of Shancheng Lane, Shibati (the Eighteen
Stairs), Baixiangju, the old residential neighborhoods of Yuzhong District
and the banks of the Yangtze. Design a winding old alley built into the
hillside, with dramatic changes in elevation.

The player starts deep inside a narrow, damp alley in an old residential
neighborhood. They descend a long series of mottled stone steps, passing
staggered apartment blocks, aging retaining walls and lush huangge trees,
and squeezing through narrow gaps between buildings.

At last, as the player emerges from the final narrow passage enclosed by
buildings and walls, the view suddenly opens all the way up.

The broad Yangtze stretches across the view.

In the distance, an immense bridge spans the river. High-rises line the
banks in layers. Thousands of homes glow with light. Mountains appear and
disappear in the mist. The afterglow of sunset and the lights of the city
color the sky together.

At the player's feet, the rooftops of the old city tumble down the hillside
in tiers.

Boats move slowly along the river. The rolling water draws the city lights
into long, broken streaks of color.

Create the breathtaking experience of stepping out of a tight, oppressive
space full of everyday life into a vast, magnificent cityscape with
extraordinary depth.

This is the most important visual climax of the entire scene.

Design the spatial structure, building layout, walking route, lighting,
atmosphere and visual composition of the whole scene around this moment.

Core experience and spatial storytelling

Design the entire scene as one continuous, complete first-person walk that
the player can explore freely.

Aim for a main route about 50–80 meters long with a vertical drop of about
8–15 meters. Adjust these dimensions according to the visual results.

The walk can unfold in the following stages.

Stage one — Deep in the old residential neighborhood

The player starts in a narrow old alley about 1.5–2.5 meters wide.

Tall, aging apartment buildings and retaining walls rise on both sides. The
buildings stand so close together that looking up reveals only a sliver of
the evening sky.

Outdoor air-conditioning units, awnings, clothes poles, wires, tree
branches and balconies overlap overhead.

It has just rained hard. The ground is wet, water seeps through the walls
and rainwater drips continuously from the eaves.

An old street lamp casts a dim yellow glow in the distance. Warm light
spills out of a small noodle shop.

At this point the player cannot see any part of the Yangtze or the distant
skyline.

Use the way buildings block the view, the restricted field of vision and
rich close-up detail to draw the player in and make the space feel
constricted.

Stage two — Down the hillside steps

The alley begins to break into successive flights of stone steps, turns and
landings at different heights.

The path keeps descending along the hillside. It passes down several
staircases of different widths, across a resting place under an old tree,
through open spaces beneath raised apartment buildings and into narrow
passages between buildings.

The player can examine the details of daily life in the neighborhood up
close.

As the player descends, the cool light from the sky grows a little
stronger.

Occasionally they might catch a hazy glimmer of distant lights or a patch
of sky through a gap between buildings, or hear a ship's horn from very far
away.

Use these clues sparingly. Give a hint of the wider world ahead while
keeping the full river view a mystery.

Stage three — The last narrow passage

Give particular attention to the design of this space.

As the player approaches the way out to the river view, they must pass
through an even narrower passage.

On one side is a massive stone retaining wall covered in moss and streaked
with rain. On the other are the outside wall of an old apartment building,
damp concrete columns and rust-stained iron railings.

An awning or an overhanging section of the apartment building presses down
on the view from above.

There is a natural turn at the end of the passage.

Use actual architectural geometry, offset walls and corners to block
sightlines. Keep the full river and skyline out of sight until the player
reaches the last few steps.

Near the corner, blue-violet skylight filters in from outside. Reflections
of city lights grow increasingly visible on the wet ground.

Make the player naturally want to keep walking and see what lies around the
corner.

Stage four — Out of the old alley, with all of Chongqing suddenly in view

This is the most important moment in the work. Put the greatest artistic
and technical effort into refining it.

As the player walks down the last few steps, rounds the last wall blocking
their view and steps out of the narrow passage, the view that the buildings
had completely hidden should open rapidly over just a few paces.

Compose each visual change in this sequence carefully.

First comes a glimpse of the distant sky, tinted blue-violet by the
afterglow of sunset.

Then the bridge across the Yangtze appears, along with the dense lights of
the high-rises on the opposite bank.

One or two steps farther on, everything comes into view at once. The full
expanse of the Yangtze, the buildings along the waterfront, the distant
mountains, the overlapping roofs of the old city below and the entire
three-dimensional nightscape of Chongqing.

In that instant, the player's visual world expands from the walls of an old
alley less than two meters apart to a cityscape stretching for kilometers.

Give this enormous change in scale such visual impact that the player
instinctively stops walking.

The entire sequence must happen in a continuous, real three-dimensional
space as the geometry naturally blocks and reveals the view.

Keep the first-person viewpoint continuous. Avoid blackouts, scene changes,
forced camera movements, sudden teleportation, prerendered video and
scripted camera cuts.

The player should be able to move forward, back up, stop and turn their
head at will, experiencing the gradual opening of the view as many times as
they like.

Pay particular attention to what the player sees when walking sideways,
turning early or standing in different places. Avoid revealing the whole
river view too soon or letting buildings or distant scenery suddenly pop
into view as they load.

Stage five — A neighborhood overlook above the river

After leaving the passage, the player reaches a small public terrace built
into the hillside.

This could be a very ordinary patch of open concrete in an old Chongqing
neighborhood, with worn stone parapets, rusting iron railings, a few
benches, a huge huangge tree and a warmly glowing street lamp.

Leave enough room to move freely. The player should be able to walk to the
railing and look down over the old city, gaze across the river toward the
skyline or turn around and study the narrow alley they just came out of.

Avoid making the overlook feel too modern or commercial.

Make it feel like an everyday gathering place where neighbors come each
evening to cool off, chat and watch the river.

The contrast between this ordinary foreground and the magnificent view
beyond is one of the most important sources of emotion in the work.

Architecture and everyday life in old Chongqing

Study the architecture of Chongqing's old neighborhoods in depth,
particularly the complex, staggered layers of space built into the
mountainside.

Convey the distinctive feel of Chongqing as a mountain city.

The ground floor of one building might be level with the rooftops on
another street. An alley might pass through the middle of an apartment
block. Stairs, landings, roads, roofs and entrances to homes all sit at
completely different elevations.

Avoid simply lining up all the buildings on a single level plane.

Favor older apartment buildings built in the 1980s and 1990s,
brick-and-concrete housing, gray concrete buildings, some red brick
buildings and traditional hillside homes.

Polish each of the following details thoroughly.

- Mottled cement render with cracks and areas where it has fallen away.
- Exposed red brick, patched walls and building materials of different
  ages.
- Massive stone retaining walls thick with moss.
- Dark streaks on exterior walls where rain has run down for years.
- Irregular stone steps, worn stair edges and damaged concrete landings.
- Old green, blue or dark red window security grilles.
- Rusty iron gates, railings and stair handrails.
- Enclosed balconies projecting from the buildings.
- Old aluminum window frames, frosted glass and translucent curtains.
- Outdoor air-conditioning units, support brackets, copper pipes,
  condensate drains and condenser fans.
- Tangled networks of downpipes, gas pipes, electricity meter boxes, water
  meters and cables.
- Power lines, telecommunications wires, service drops across the alley and
  old utility poles.
- Plastic rain shelters, sheet-metal awnings and sunshades installed in
  different eras.
- Clothes poles, drying laundry, bedsheets, towels and hangers.
- Plastic washbasins, ceramic flowerpots, old buckets, bamboo chairs and
  small stools at doorways.
- Bicycles, motorcycles and electric scooters parked on landings.
- Old house number plates, community noticeboards, faded small ads and
  everyday signs on walls.
- Roadside gutters, drain grates, manhole covers, standing water and
  scattered leaves.
- Dim lighting inside stairwells, turns in the stairs and glimpses of
  interiors.
- Furniture, pendant lights and household objects faintly visible through
  apartment windows.

The alley could include a small shop serving Chongqing xiaomian noodles, an
old-fashioned grocery or a little corner store.

Outside the noodle shop are a few folding tables, plastic stools, condiment
jars and insulated containers. Warm light fills the interior and wisps of
white steam rise from a pot.

Give these details realistic dimensions, mounting hardware and a practical
reason to be where they are. Avoid floating objects, repeated arrangements,
intersecting models and obvious signs of procedural duplication.

Give the entire neighborhood the complexity and history that come from
decades of residents living there, repairing things, making alterations and
using the space.

Vegetation and Chongqing's humid climate

Emphasize the wet, rainy subtropical climate and lush vegetation of this
mountain city.

Plant tall, leafy huangge trees, banyans and other evergreen broadleaf
trees between the alley and the apartment buildings.

Take particular care with the huangge trees so characteristic of Chongqing.

Show thick, twisting, intertwined trunks, enormous exposed root systems,
roots emerging from gaps in the stone retaining walls, hanging aerial roots
and huge crowns reaching over the buildings and the alley.

Place moss, ferns, weeds, vines and small shrubs in corners, on stone
steps, in drainage channels, in cracks in retaining walls and in places that
stay in the shade.

Common plants such as pothos, monstera, Chinese evergreens, spider plants
and banana plants can stand outside doorways.

Give the leaves wet highlights after the rain, a natural translucency and a
rich range of light and dark greens.

Some leaves may still hold beads of water. Let rainwater occasionally drip
from the leaves.

Interweave the trees and the buildings so the vegetation feels like an
integral part of the city.

A light breeze could move branches, leaves, hanging laundry and the edges
of awnings in subtle, natural ways.

The Yangtze and Chongqing at night

Make the distant Yangtze and the cityscape of Chongqing one of the main
visual goals of the scene.

Study real photographs of the Yuzhong Peninsula, Nan'an District, Nanbin
Road, the Dongshuimen Yangtze River Bridge, the skylines along both banks of
the Yangtze and the mountain city of Chongqing.

You may combine elements artistically while keeping the geography, building
scale, bridge structures and arrangement of urban space believable.

Build a cityscape with multiple layers and a convincing sense of depth.

Foreground, approximately 0–30 meters

- The old overlook and its railings.
- Rain-soaked concrete.
- Nearby trees and branches.
- Wires and architectural elements reaching in from the edges of the frame.
- Roofs, tiles, water tanks, air-conditioning equipment and solar water
  heaters.
- Warmly lit apartment windows.

Near middle distance, approximately 30–300 meters

- Clusters of old buildings continuing down the hillside.
- Staggered rooftops and tightly packed apartment buildings.
- Roads, stairways and elevated roads weaving among buildings.
- Car lights moving slowly along the roads.
- Dense apartment windows with randomized patterns of illumination.
- Roads along the river partially hidden by trees and buildings.

Middle distance, approximately 300–1,500 meters

- The broad surface of the Yangtze.
- A large bridge spanning the Yangtze with credible piers, towers, steel
  girders, stay cables or trusses.
- A continuous line of street lamps along the bridge deck.
- White headlights and red taillights moving in both directions.
- Slow-moving cargo ships, passenger ferries or small sightseeing boats.
- Wakes and ripples left behind by passing vessels.
- Wharves, waterfront buildings and riverside roads.
- Long, moving reflections of the bridge and city lights on the water.

Distance, approximately 1–5 kilometers

- Dense clusters of high-rise housing.
- A recognizable modern skyline.
- Tall office towers and skyscrapers.
- The last reflections of sunset on glass curtain walls.
- Outline lighting on some buildings and aircraft warning lights.
- Large numbers of windows varying in brightness, color, size and whether
  their lights are on or off.
- City lights tracing the hillsides.
- Increasing atmospheric perspective and humid haze between parts of the
  city.

Far distance, approximately 5–20 kilometers

- Layer after layer of mountain silhouettes.
- Distant buildings fading into the blue-violet air.
- Low clouds and moisture hanging between the mountains.
- A faint diffuse glow from the city lights on low clouds.
- A soft, natural transition in color between mountains and sky.

Avoid relying on a single panoramic city image for the distance.

Wherever possible, use actual layers of 3D geometry, procedural building
clusters, instanced buildings, levels of detail (LOD), distant proxy models
and techniques that show changing parallax in the distance.

The distant city should show credible parallax as the player moves.

Establish a clear sense of which objects are in front of others and how
they occlude each other, from the nearby trees, railings and rooftops
through the buildings, bridge and river to the distant skyline.

Avoid buildings of nearly identical heights, repetitive shapes, overly
regular window patterns or a city that looks like a stack of simple glowing
blocks.

Pay particular attention to the realism of the density and colors of the
city lights.

Chongqing at night should feel magnificent, complex, warm, humid and full
of genuine urban life.

Avoid excessive neon, a cyberpunk look and unrealistically saturated
commercial lighting.

Wet materials and water after the storm

Make wet surfaces after the rain one of the most important visual features
of the scene.

Give the stone steps, concrete paving, bluestone slabs, rendered walls, red
brick, timber, metal railings and roofs of Chongqing's old alleys their own
distinct water absorption, roughness and reflectivity.

Pay particular attention to the following effects.

- Stone steps that have yet to dry completely after the storm.
- Stone slabs worn smooth by years of foot traffic.
- Rounded edges and chips worn into the steps.
- Small puddles forming in depressions in the treads.
- Water trickling along the edges of stairs, into corners and through
  drains.
- Rainwater dripping from eaves, outdoor air-conditioning units and leaves.
- Concentric ripples as drops hit puddles.
- Variations in the color of concrete walls as they absorb water.
- Moss, mildew and water stains from prolonged dampness.
- Rust, peeling paint and wet highlights on metal railings.
- Relatively dry patches of ground sheltered from the rain by the eaves.
- Specular reflections on wet leaves and plastic awnings.

Put particular emphasis on the strong, natural differences in roughness
among wet surfaces, shallow puddles and dry, coarse surfaces.

Use high-quality physically based materials, normal maps, roughness maps,
ambient occlusion, microsurface detail, procedural noise and geometric
subdivision where necessary. Keep the physical texture of each material
convincing even at close range.

Avoid a uniform plastic sheen across the scene or making every surface
underfoot as smooth as a mirror.

Develop a dedicated, high-quality water shader for the Yangtze.

Show waves at multiple scales across the wide river, the direction of its
slow current, the fine ripples caused by wind, wakes from passing boats and
the broken, moving reflections of distant city lights on the undulating
surface.

Retain the deep, slightly turbid color of the Yangtze itself, influenced by
the blue-violet sky, sunset afterglow and artificial lighting along the
banks.

Pay particular attention to the way the lights on the bridge, buildings and
boats form vertically elongated, shimmering, broken highlights on the water.

These reflections should have a strong sense of photographic realism.

Lighting and atmosphere

Set the scene at dusk after a heavy summer rainstorm in Chongqing. It is
the magic hour as golden hour gives way to blue hour and the city lights
gradually come on.

The last glow of the setting sun still lingers in the sky.

Create immense, richly layered volumetric cumulonimbus clouds, low cloud
fragments and distant walls of cloud.

Near the horizon, soft orange, apricot, pink and pale purple gradually give
way to deep blue-violet and dark blue overhead.

Heavy rain clouds still hang over parts of the city. Sunlight breaks
through the gaps and lights the edges of the clouds.

Capture Chongqing's distinctive humid air after a storm, vapor over the
river, mist between mountains and atmospheric perspective over long
distances.

Patches of low-lying haze can settle among the buildings and create natural
layers of depth along the river and mountainsides.

Gradually reduce contrast, saturation and the clarity of detail in
buildings as their distance increases.

Avoid covering the whole city in a uniform blanket of thick fog that hides
the detail.

Use HDR-capable global illumination to bring out all of the following
lighting effects.

- Cool ambient light from the blue-violet sky.
- Warm sunset light on facades, glass curtain walls and clouds.
- Indirect light and multiple bounces in the narrow alley.
- The warm yellow light of old street lamps on damp walls and stone steps.
- Warm light spilling from the noodle shop and the interiors of old
  apartments.
- Complex shadows cast as light passes through awnings, leaves and iron
  railings.
- Realistic reflections on wet ground, puddles and the river.
- Extensive artificial lighting from the bridge, roads and distant
  buildings.
- Scattering and subtle halos around city lights in the humid air.
- Natural contact shadows and ambient occlusion where objects meet.

You can combine offline path-traced light baking, irradiance probes,
lightmaps, reflection probes, real-time shadows, screen-space reflections,
planar reflections, volumetric lighting and custom shaders.

Choose a practical hybrid rendering approach according to the demands of
real-time performance.

Make the balance of light energy, shifts in color temperature and responses
of different materials feel physically convincing.

In particular, make the moment of leaving the old alley emotionally
powerful through changes in the balance of warm and cool light, ambient
brightness, spatial scale and the clarity of the air.

Camera and first-person experience

Let the player walk freely from a realistic first-person point of view.

Aim for the feeling of walking alone through an old Chongqing neighborhood
wearing an action camera just after a summer downpour.

Implement the following camera and walking characteristics.

- A realistic human eye height of about 1.55–1.70 meters.
- Natural walking speed, acceleration and deceleration.
- Credible shifts in the body's center of gravity when climbing or
  descending stairs.
- Smooth changes in camera height on the steps in both directions.
- Subtle vertical head bob and lateral sway while walking.
- A natural return to stillness when the player stops.
- The distinctive perspective of a wide-angle action camera.
- Slight barrel distortion.
- Automatic exposure calculated from the actual luminance of the HDR image.
- Natural exposure adaptation.
- Slight vignetting, chromatic aberration, film grain and sensor noise.
- Subtle, realistic bloom and optical scattering around bright lights.
- Natural highlight compression and cinematic tone mapping.

Take special care with the automatic exposure change as the player walks
from the dim alley into the bright river view.

As the player rounds the last corner, the camera will have adapted to a
relatively dark space. The sky and city lights outside can look a little
bright and soft for a moment before the exposure adjusts naturally over
about 0.5–1.5 seconds.

As the exposure settles, the details of the distant buildings, cloud
textures, bridge structure and reflections on the river should gradually
become clear.

This should resemble the way a real action camera adapts when moving from a
relatively dark space into the open.

Avoid sudden overexposure across large portions of the frame, forced
whiteouts, exaggerated lens flare or conspicuous visual effects.

When the player turns around and walks back into the old alley, exposure
should adapt naturally in the opposite direction.

Reproduce as closely as possible the slightly rough, unretouched quality of
footage from a real camera.

Environmental motion and sound design

Give the entire scene a continuous sense of life.

You could include the following subtle movements.

- Rainwater dripping continuously from the eaves.
- Occasional ripples in puddles.
- Standing water trickling slowly down the steps.
- Leaves and laundry moving in a breeze.
- Slowly turning outdoor air-conditioning fans.
- Steam rising continuously in the noodle shop.
- Apartment lights occasionally switching on or off.
- Vehicles moving along the distant riverside roads and bridge.
- Boats traveling slowly along the river.
- Aircraft warning lights blinking slowly on distant rooftops.
- Clouds and river mist drifting extremely slowly.

If possible, go further and build an ambient audio system with a realistic
sense of space.

In the narrow old alley, the player might hear dripping rainwater, water
running through drains, footsteps on wet stone steps, the low hum of outdoor
air conditioners, distant conversations among residents, bowls and
chopsticks clinking and a faint wash of city noise.

As the player approaches the exit, the distant sounds of ships' horns, wind
off the river and traffic become clearer.

When the player finally steps out of the old alley, let the reverberation
and the way sound travels change naturally too.

Nearby echoes from the narrow alley gradually diminish. Wind over the open
river, distant cars and the long call of a ship's horn enter the soundscape.

Shortly after the view opens up, one of the boats moving slowly along the
river could sound a long, low horn.

Make sound part of the spatial storytelling.

Keep the overall sound quiet, restrained and natural, giving preference to
real environmental recordings.

Controls and interaction

Support both desktop and mobile browsers.

On desktop, use WASD to walk, mouse dragging or pointer lock to look
around, the arrow keys to adjust the view and Shift to walk faster.

On mobile, use a virtual joystick on the left to move and touch dragging on
the right to look around.

Provide an automatic walk so the user can experience the full journey from
the alley to the river without operating the controls.

On the automatic walk, move the camera along a carefully designed route at
a natural human walking speed. It can glance at nearby buildings, trees and
details of everyday life along the way.

Slow down a little on the approach to the final turn if appropriate.

As the full view of the Yangtze and Chongqing at night opens up, the
automatic walk should slow naturally to a stop near the railing on the
terrace. Leave plenty of time to take in the cityscape.

Let the user take over the view and movement at any point.

Support returning to the starting point, going full screen and hiding the
control hints.

Keep the interface minimal so it obscures as little of the scene as
possible.

Implement appropriate collision detection, stair traversal, ground height
following and boundaries. Prevent the player from passing through walls,
floating, falling or getting the camera stuck inside a building.

Development process and quality standards

Gather the reference images you need proactively and make full use of
visual understanding tools to analyze them.

Collect and study real photographic references with particular attention to
the following subjects.

- Shancheng Lane, Shibati and old residential neighborhoods in Chongqing's
  Yuzhong District.
- Hillside steps, retaining walls and complex architectural structures in
  Chongqing.
- Old streets after rain, wet stone steps and apartment facades in
  Chongqing.
- Huangge trees and banyans intertwined with Chongqing's hillside
  architecture.
- The sky and clouds at dusk after a heavy summer rainstorm in Chongqing.
- Real city photographs looking down on the Yangtze and Nan'an District
  from high ground in Yuzhong.
- The structures of the Chongqing Yangtze River Bridge, the Dongshuimen
  Yangtze River Bridge and similar bridges.
- Chongqing's nightscape at blue hour.
- Reflected lights, boats and vapor on the Yangtze.
- First-person urban walking photography and actual action camera footage.

Analyze real object sizes, architectural proportions, spatial layouts,
material properties, light direction, exposure range, color temperature
relationships, atmospheric perspective, layers of focus and details of daily
life in the references.

Avoid relying solely on a subjective impression of Chongqing to build the
scene.

Make full use of subagents. Divide the work sensibly and carry out the
following tasks in parallel.

1. Rendering foundations, the HDR pipeline, global illumination, indirect
   light and bounced light.
2. Chongqing's mountain terrain, old apartment blocks, steps, retaining
   walls and street layout.
3. Close-up everyday props, outdoor air-conditioning units, pipes, wires,
   awnings, the noodle shop and neighborhood details.
4. Huangge trees, banyans, vegetation, moss and rain-wet plant materials.
5. Original texture, normal map and roughness map generation for wet stone
   steps, concrete, red brick, rusted metal and weathered walls.
6. The Yangtze water shader, moving waves, boats, wakes and reflections of
   city lights.
7. Chongqing's distant buildings, bridge, roads, traffic, thousands of lit
   windows and distant LOD.
8. The evening sky, volumetric clouds, mountains, river vapor and
   atmospheric scattering.
9. First-person walking, stair collisions, automatic exposure, action
   camera behavior and post-processing.
10. Spatial audio, environmental motion and overall performance
    optimization.

Use the same world coordinates, real physical scale, lighting parameters,
material standards and overall art direction for every part of the work.

Ensure that the result is a complete, cohesive and believable
three-dimensional world.

Browser testing and iterative look development

Keep working after the code is written.

Actually launch the scene in a browser. Walk, turn, climb and descend the
stairs and look around freely from a true first-person viewpoint. Take
screenshots from multiple angles and use visual understanding tools to
assess the results of every iteration.

At a minimum, pay close attention to these camera positions.

1. The first-person view at the beginning of the alley.
2. A close look at wet walls, tree roots, pipes and wiring, and residential
   doorways.
3. A view down the hillside steps from the top of a staircase.
4. The view while passing the noodle shop and the warm street lamp.
5. About five meters before the last corner.
6. About one meter before the last corner.
7. The instant the player steps out of the alley and the first part of the
   river view appears.
8. The moment two or three steps farther on when the full cityscape opens
   up.
9. The full view of the Yangtze and Chongqing at night from the terrace.
10. Looking down over the layers of the old city from close to the railing.
11. Looking up at the dusk clouds, bridge and skyline.
12. Looking back from the terrace toward the alley the player just left.

In particular, arrange the screenshots from positions 5 through 9 together
in sequence. Judge whether the view opens naturally, reveals enough layers
of depth and has a genuinely breathtaking visual impact.

Record or watch the entire sequence of the player leaving the alley
continuously. Check the exposure adaptation, changing sightlines, loading of
distant scenery, geometric occlusion, frame rate and camera movement for a
natural result.

Actively look for and repeatedly correct the following problems.

- Distorted architectural scale.
- Stair slopes, riser heights or walking proportions that feel wrong for a
  human being.
- Buildings that look like simple stacks of boxes.
- A distant city that is too regular, repetitive or lacking in genuine
  depth.
- A river surface that looks like a flat mirror or a sheet of plastic.
- City lights that are too bright, uniform or saturated.
- Floating or intersecting objects and missing contact shadows.
- Overexposure, underexposure, light leaks or insufficient indirect light.
- Materials that are too clean, even or smooth and show too little age.
- Implausible atmospheric perspective that makes distant buildings look
  pasted onto the sky.
- Fog so thick that it obscures the details of the city.
- Too little impact when the view opens up outside the old alley.
- Distant scenery visible too early, weakening the final contrast in scale.
- Objects popping into view, flickering LOD changes and jumping
  reflections.
- An unnatural computer-generated look and obvious signs of procedural
  generation.

Compare the work repeatedly against real reference photography. Continue
refining the look, materials, lighting and spatial composition until the
entire image has a highly convincing photographic quality.

Performance and engineering requirements

Ensure that the entire scene runs in real time in modern browsers.

Make full use of Three.js, WebGL 2 or other suitable modern browser
graphics technologies.

Apply instanced rendering, geometry batching, frustum culling, occlusion
culling, LOD, texture compression, light baking, reflection caching,
adaptive resolution and layered rendering of distant scenery where
appropriate.

Give particular attention to performance when the enormous distant
cityscape coexists with highly detailed everyday objects close to the
player.

Prepare the necessary distant assets before the player reaches the river
view if helpful. Ensure that leaving the alley brings no visible stalls,
loading waits or buildings popping into view.

Prioritize a high-quality desktop experience and provide suitable
performance adjustments for mobile devices.

Use original procedural geometry, original materials and resources that can
legally be used in a public open-source project wherever possible.

If you use Blender or other external tools to make complex models, keep the
editable source files, generation scripts, construction notes and optimized
runtime assets.

Supply the complete runnable project code, project structure, startup
instructions, asset generation instructions and necessary technical
documentation.

If developing in the existing threejs-x-space project, follow its
AGENTS.md, design guidelines, package structure and GitHub Pages deployment
requirements.

You may reuse the HDR rendering, global illumination, materials,
reflections, first-person controls, automatic exposure and post-processing
techniques that proved effective in After Rain, the earlier Japanese alley
after rain. Refine them to suit the Chongqing setting.

Keep this experience as a separate new scene and avoid affecting the
existing experiences.

Also save the original creative prompt, technical implementation notes, key
rendering parameters and reproduction instructions in an appropriate project
documentation directory.

Final artistic goal

Always remember that the most important part of this work is the moment
when the player experiences the change in space for themselves.

The player walks alone through a damp, dim, narrow old alley in Chongqing.

Underfoot are stone steps wet with rain.

They hear water dripping from the eaves, their own footsteps and the
distant sounds of neighbors going about their lives.

Warm yellow streetlight falls on mottled walls.

Overhead, wires and branches cut the sky into fragments.

The player keeps walking downhill.

Through the last narrow passage.

Around the last damp stone wall.

Suddenly the whole world opens up before them.

Below are the layered rooftops of the mountain city.

Ahead, the Yangtze flows slowly by.

A vast bridge spans the river. Car lights move steadily along its deck.

Thousands upon thousands of windows have lit up in the distance.

Heavy clouds left by the storm still hang in the blue-violet sky, along
with the last streak of orange-red sunset.

A damp evening breeze blows in from the river.

A long ship's horn sounds in the distance.

The player comes to a stop beside the dim yellow glow of an old street
lamp.

Quietly, they look out at this immense, complex, warm and very real city.

Give that moment a powerful visual impact, photographic realism and
emotional resonance.

Even when they reach the end of the experience, make them want to stay
there and watch quietly for a little longer.
```

</details>
