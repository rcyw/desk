---
title: 梅雨清晨的苏州水巷
tags: [Three.js]
description: 清晨六点，沿着湿漉漉的石板路走上石拱桥。听木橹声从脚下穿过，回头看船尾的波纹把水里的白墙黛瓦一点点揉碎。
lang: zh-CN
publishedAt: '2026-12-26'
sources:
  - label: Rain at Six · 中文提示词原稿
  - label: Rain at Six · 原始提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/1b7099942cbc9506bcc86c40c2c8ceacde10f431/packages/experience-suzhou/docs/original-prompt.md
    revision: 1b70999
  - label: Rain at Six · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/1b7099942cbc9506bcc86c40c2c8ceacde10f431/apps/portal/public/suzhou.webp
    revision: 1b70999
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/1b7099942cbc9506bcc86c40c2c8ceacde10f431/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/1b7099942cbc9506bcc86c40c2c8ceacde10f431/apps/portal/public/suzhou.webp" width="1360" height="766" decoding="async" referrerpolicy="no-referrer" alt="苏州水巷的雨晨，戴斗笠的船夫摇着木船驶向石拱桥，桥洞和水中倒影围成一个圆。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/suzhou) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/1b7099942cbc9506bcc86c40c2c8ceacde10f431/packages/experience-suzhou) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/1b7099942cbc9506bcc86c40c2c8ceacde10f431/packages/experience-suzhou/README.md) · [原始提示词英译全文](https://github.com/cofy-x/threejs-x-space/blob/1b7099942cbc9506bcc86c40c2c8ceacde10f431/packages/experience-suzhou/docs/original-prompt.md)

点开扬声器，再按空格键或点「Auto walk」。站在桥顶，看看船篷、斗笠和船尾怎样依次消失在桥栏下。走到对岸的石阶上再回头，桥洞和水里的倒影正好合成一个圆。

想从零复刻，直接把下方整段提示词交给能编写代码、操作浏览器的 Agent。原稿末尾有 18 个验收机位，其中第 10 至 16 个机位适合连起来看，检查船过桥时的遮挡、倒影和尾流。

## 原始提示词

```text
请使用 Three.js，采用支持 HDR 的全局光照（间接光、反弹光），用完整代码在浏览器中实现一个尽可能逼真、令人印象深刻、可实时运行的 3D 场景。

请将视觉质量尽可能推向浏览器实时渲染的极限，追求接近真实摄影、电影级环境美术以及 AAA 级写实游戏场景的表现力。

请特别注重东方美学、真实自然的光照、极其细腻的材质、可信的水体物理表现、丰富的生活细节以及具有情绪感染力的空间叙事。

整个场景应该让人产生一种强烈的身临其境感，仿佛真的在一个下着小雨的清晨，独自漫步于江南水乡。


【场景与主题】

场景设定为中国江苏苏州，一年中梅雨季节的清晨。

时间大约是早上六点。

天空阴沉而明亮，细雨仍然在持续，空气潮湿、清凉，带有薄薄的晨雾。

请参考苏州平江路、平江历史街区、山塘街、同里、周庄以及苏州老城区中尚未被过度商业化的临河居民区，设计一片具有真实生活气息的江南水巷。

整个区域由蜿蜒的狭窄石板小巷、粉墙黛瓦的传统民居、沿河的青石板道路、古老的石拱桥、临水建筑、石砌河岸、伸向水面的树木以及缓缓流动的河道组成。

两岸的老房子紧贴河道而建。

部分建筑直接从水边的石砌基础上生长出来，部分建筑拥有向河面伸出的木质阳台、临水窗户和小型码头。

沿河布置古老的香樟树、柳树、枫杨树和其他江南常见植物，树枝自然地向河面延伸。

白色的墙体因为长期受到雨水和潮湿空气侵蚀，呈现出丰富的灰色、浅褐色、墨绿色和米白色变化。

黑灰色的传统瓦片被雨水打湿，屋檐不断滴落雨水。

河面上倒映着建筑、树木、石桥、窗户、灯笼和阴雨天空。

细小的雨滴持续打破水面的平静，形成密密麻麻、大小不一、相互交叠的圆形涟漪。

远处的河道逐渐消失在清晨的薄雾之中。

请营造极其安静、真实、湿润、具有东方诗意的江南水乡氛围。

整体视觉气质应该清雅、克制、自然，具有真实摄影中那种丰富而微妙的灰度层次。

避免过度饱和的颜色、过于鲜艳的灯光、大量商业招牌、密集游客、刻意摆放的民族风装饰和过度旅游景区化的表现。

请让整个场景像是一个已经存在了几百年，至今仍然有人在这里生活的江南街区。


【核心体验与空间叙事】

请将整个场景设计成一段连续、完整、可以自由探索的第一人称漫步体验。

建议主要行走路线长度约为 80–120 米，包含狭窄的居民小巷、沿河石板路、古老石拱桥、临水平台以及河岸另一侧的居民区。

整个体验应当拥有自然的空间节奏、视觉变化和情绪递进。

请围绕一艘缓缓驶过石拱桥的传统摇橹船，设计整个场景最重要的动态视觉事件。


第一阶段 —— 清晨的白墙小巷

玩家出生在一条宽度约为 1.2–2 米的狭窄江南居民小巷中。

两侧是高大的白色粉墙和青砖墙，墙顶覆盖传统黑灰色瓦片。

湿润的墙面布满雨痕、裂纹、斑驳的修补痕迹以及靠近地面的青苔。

脚下是铺设了很多年的青石板。

石板尺寸不一，表面被长期踩踏磨得略微光滑，部分位置存在细微凹陷和积水。

雨水顺着石板之间的缝隙缓缓流动。

头顶伸出黑色的屋檐、树枝、电线以及居民晾晒衣物的竹竿。

一侧可以看到半开的老式木门，门内是一个昏暗的小院落，院落里摆放着陶瓷花盆、竹椅、水缸和一些生活用品。

屋檐下方相对干燥，靠近巷道中心的位置被雨水淋湿。

玩家此时完全看不到河道。

只能够听到雨滴落在屋瓦、树叶和石板上的声音，以及远处隐约传来的流水声。

请通过狭窄空间、高处落下的天光、潮湿墙面的细节和近距离生活物件建立第一人称沉浸感。


第二阶段 —— 巷子尽头出现河道

玩家继续沿着小巷向前行走。

小巷出现一个轻微的转角，前方逐渐变得明亮。

透过两栋民居之间的建筑间隙，第一次看到河对岸的白墙黛瓦，以及一小部分反射着天空的河面。

随着玩家靠近巷口，视野逐渐打开。

一条安静、蜿蜒、被细雨笼罩的江南河道出现在眼前。

河对岸是连续排列的传统民居，湿润的屋顶、木质窗户和粉墙倒映在水面上。

一棵巨大的老树从河岸向水面倾斜伸出，湿润的树叶垂落在河面的上方。

远处薄雾中隐约可以看到一座古老的石拱桥。

请精心设计玩家第一次看到河道时的构图。

利用左右两侧的墙体、门框、屋檐、树枝形成自然的画框。

请让这一幕具有中国传统园林中借景、框景以及移步换景的美学体验。


第三阶段 —— 沿河漫步

玩家从小巷走出后，沿着临河的青石板道路缓缓前进。

道路宽度自然变化，部分位置只有一米多宽，部分位置形成小型公共平台。

沿河布置石砌驳岸、临水台阶、小型码头、系船石、木桩、石栏杆和可以坐下休息的长条石凳。

部分区域保留没有栏杆的传统临河道路，并通过合理的碰撞设计保证玩家不会意外落水。

玩家可以近距离观察水面、河岸石材、湿润的树根和临水建筑。

沿途经过一间刚刚开始营业的早点铺。

店铺的木板门刚刚打开一部分，室内透出柔和的暖黄色灯光。

门口摆放着蒸笼、竹篮、折叠木桌、塑料凳子和热水壶。

白色的水蒸气从蒸笼缝隙中缓慢升起，融入清晨潮湿的空气。

附近可以停放一辆老式自行车，车座上盖着防雨塑料袋，车架和车轮上残留着雨水。

河对岸有几扇窗户已经亮起灯光，大部分居民楼仍然处于安静的清晨状态。

请让玩家在这一段漫步过程中，逐渐感受到苏州这座城市正在从睡梦中醒来。


第四阶段 —— 走上古老的石拱桥

沿河行走一段距离后，玩家来到一座横跨河道的古老单孔石拱桥前。

请重点打磨这座石桥的建筑结构和视觉表现。

石桥应当由大量真实尺寸、形状略有差异的花岗岩或青石构件组成。

桥面具有自然的拱起弧度，两侧由连续的石阶连接河岸。

桥栏、望柱、抱鼓石、桥面铺装、拱券石和石材接缝需要具有可信的传统建筑结构。

石阶因为长期行走而产生自然的磨损、圆角和轻微变形。

桥栏表面布满细微裂纹、雨水痕迹、苔藓和风化形成的颜色变化。

部分石材上可以保留经过岁月侵蚀、已经模糊的传统雕刻或桥名刻字。

玩家逐级走上石桥。

随着视线高度升高，河道两侧的建筑、屋顶和树木逐渐展开。

站在石桥最高处时，可以沿着河道向两侧远眺。

一边是逐渐消失在晨雾中的江南水巷。

另一边是向远处蜿蜒的河道、层层叠叠的屋檐，以及另一座在雨雾中若隐若现的石桥。

请利用石桥产生的自然视线高度变化，构建整个场景最优美、最具有摄影感的视觉构图。


第五阶段 —— 烟雨中的摇橹船

这是整个作品最重要的动态视觉高潮。

当玩家逐渐接近石桥时，远处开始传来非常轻微、有节奏的木橹划水声。

最初玩家只能听见声音，看不清船只。

随后，一艘具有真实江南水乡特色的木质摇橹船从远处的晨雾中缓缓出现。

请让摇橹船从河道转弯处、建筑遮挡或远处的薄雾中自然出现。

船体逐渐变得清晰。

深褐色的木质船身、被雨水打湿的甲板、竹篾或深色船篷、木质船桨、系船绳以及船尾的船夫进入视野。

船夫穿着符合当地日常生活的朴素衣物，可以佩戴斗笠或穿着深色雨衣。

他站在船尾，身体随着划橹动作产生自然的重心转移。

双手握住木橹，缓慢而有节奏地推动船只前进。

请使用可信的人体骨骼动画、手部约束和木橹支点运动。

保证船夫的脚部稳定地接触船体，双手与船橹保持正确的空间关系，橹叶在水面下产生真实的摆动和推进效果。

请特别注意人物的比例、动作惯性和身体重心。

避免僵硬的站立姿态、机械循环动画、脚底滑动和手部穿模。

摇橹船经过时，船头轻轻划开原本相对平静的水面。

两侧产生逐渐扩散的 V 形船波。

船身与水面交界的位置产生细小的波纹和湿润反光。

船尾木橹每一次拨动水面，都应当产生具有方向性的局部水流、旋涡和逐渐消散的涟漪。

河面上原本清晰的白墙、黛瓦、树木和灯光倒影，被船只和船波逐渐打碎。

玩家站在石桥上，可以看着摇橹船逐渐靠近。

船头进入桥洞。

随后船篷、船夫和船尾依次从玩家视线中消失。

玩家能够听到桥洞下方传来的划水声、水流声以及自然的空间回响。

当玩家转过身时，摇橹船从桥的另一侧缓缓驶出。

船只继续向远处行驶，逐渐变小，最终消失在河道的转弯处和清晨的薄雾中。

它留下的波纹缓慢向两岸扩散，与雨滴形成的涟漪相互叠加。

河面最终重新恢复相对平静。

这一整个过程必须使用真实连续的三维空间、动态船只、动态水体、空间音频和可信的物理运动实现。

请避免预渲染视频、二维船只贴片、突然出现或消失的船只，以及固定视角下才能成立的视觉欺骗。

玩家可以自由控制视角，可以站在桥上观察，也可以走到河岸边近距离观察船只经过。

请确保船只具有合理的尺寸、吃水深度、运动速度和转弯半径。

根据船只、船夫、船橹的实际高度检查桥洞净空。

船只经过桥洞时需要自然收橹、调整姿态或暂时停止划动，避免任何穿模。

请特别打磨这一动态事件的节奏和情绪。

让玩家愿意停下脚步，安静地看着一艘船从远处驶来，再慢慢远去。


第六阶段 —— 桥后的另一片居民区

走下石桥后，玩家可以继续探索另一侧的居民区。

这里可以布置一个更加幽静的临河小院、古老的石井、一棵巨大的香樟树、沿河摆放的盆栽，以及一条通往更深处的狭窄巷道。

也可以布置一个伸向河面的小型石质码头。

玩家能够沿着湿润的石阶走到距离水面非常近的位置，观察雨滴、漂浮的落叶、石壁上的苔藓以及水面倒影。

从这里回头望向刚刚走过的石拱桥，可以看到完整的桥拱、桥洞内阴影、桥体倒影和两侧建筑形成的经典江南水乡构图。

请将这一机位作为整个体验的另一个重要视觉目标。

允许玩家停留、返回、自由漫步以及反复观察环境。


【江南传统民居与建筑细节】

请充分研究苏州传统民居的真实建筑结构、尺度、材料与历史特征。

尤其注意江南建筑中粉墙黛瓦、硬山屋顶、木构架、传统门窗、狭窄天井和临水建筑之间的关系。

请彻底打磨以下细节。

- 具有真实厚度的白色石灰粉墙。
- 多次粉刷、修补、开裂和脱落形成的墙面层次。
- 白墙下方暴露出来的灰色青砖和石材勒脚。
- 墙体长期受潮形成的水渍、霉斑和青苔。
- 黑灰色小青瓦、筒瓦、滴水瓦和屋脊结构。
- 真实排列、相互搭接、具有曲率和厚度的屋瓦。
- 湿润瓦片之间的颜色和粗糙度差异。
- 木质椽子、檩条、梁柱和屋檐底部结构。
- 局部具有自然起翘的传统屋顶轮廓。
- 深褐色、黑色和褪色的木质门窗。
- 传统木格窗、磨砂玻璃及半透明窗纸。
- 不同程度开启的窗扇、木门和门板。
- 老式铜质门环、门锁、插销和铰链。
- 石门框、门槛、门墩和入口台阶。
- 临水建筑的木质支撑结构与石砌基础。
- 墙顶覆盖的传统压顶瓦。
- 局部砖雕、石雕和木雕装饰。
- 老式门牌、街巷标识和褪色的店铺招牌。
- 竹制晾衣杆、衣架、竹帘和雨棚。
- 陶瓷花盆、青花瓷盆、瓦缸和石水槽。
- 竹椅、木凳、竹篮、扫帚、簸箕和生活器具。
- 自行车、小型电动车及防雨罩。
- 老式路灯、墙面灯具、电表箱、排水管和电线。

请注意苏州传统民居自身的地域特征。

避免将所有建筑制作成过度夸张的古代宫殿、寺庙、徽派马头墙或统一翻新的仿古商业街。

保留普通居民在长期生活过程中加入的现代设施与生活痕迹。

传统建筑与现代生活用品之间应当形成真实、自然的年代层次。

请让每一栋房屋都具有不同的结构比例、维护状态、门窗形式、屋顶高度和使用痕迹。

避免明显重复的模块化建筑、完全笔直的屋檐和过于整齐的墙面。


【河道、驳岸与石桥细节】

河道建议宽度约为 6–12 米，并根据建筑布局和河道转折产生自然变化。

请避免将河道制作成完全平行、笔直、宽度恒定的人工水渠。

部分区域可以因为建筑、码头、石阶和树木形成自然收窄。

两岸采用具有年代感的大块石材砌筑驳岸。

请表现以下细节。

- 不规则的花岗岩和青石砌块。
- 自然磨损、缺角和错位的石材。
- 不同年代修补形成的石材颜色差异。
- 石缝中生长的杂草、蕨类植物和青苔。
- 水位长期变化留下的深浅水线。
- 水面附近长期浸泡形成的黑绿色附着物。
- 向水面逐级延伸的临河石阶。
- 部分浸没在水中的石质台阶。
- 系船用的石孔、木桩和磨损的麻绳。
- 靠岸停泊的小木船及其轻微浮动。
- 临水墙体上的排水口和细小水流。
- 石桥拱券的径向砌筑结构。
- 桥洞内部潮湿、阴暗的材质变化。
- 水面反射光在桥洞内壁形成的微弱动态光纹。

请特别注意石桥与河岸、建筑、道路和水面之间的实际连接关系。

所有结构应当具有合理的承重感、真实厚度和物理尺度。


【水体渲染与动态反射】

水体是整个场景最核心、最重要的技术与美术任务之一。

请投入大量精力开发高质量、自定义的实时水体着色器。

目标是尽可能接近真实江南河道在阴雨清晨时的摄影表现。

河水应当呈现略带浑浊的灰绿色、深青色与墨绿色，根据水深、天气、周围建筑、天空和观察角度产生细腻的颜色变化。

具有一定透明度，但不能表现成清澈见底的热带海水。

请实现或合理近似以下物理现象。


一、水面基础运动

- 非常缓慢的河道水流。
- 多尺度、低振幅的自然波纹。
- 风在水面上形成的细微方向性扰动。
- 靠近河岸时水流与波纹的自然变化。
- 不同区域之间具有差异的水面平静程度。
- 水面上随水流缓慢漂浮的落叶、花瓣和细小杂物。


二、实时镜面反射

请优先采用高质量的实时平面反射，并根据材质粗糙度、观察角度和水面法线进行动态扰动。

请确保水面能够正确反射以下内容。

- 河道两岸的传统民居。
- 白墙、黑瓦和深色木质门窗。
- 石桥及其桥洞。
- 向河面伸出的树枝和树叶。
- 阴雨天空与晨雾。
- 临河窗户和店铺灯光。
- 暖色灯笼与路灯。
- 靠岸停泊的船只。
- 正在移动的摇橹船和船夫。

水面反射必须随着玩家的位置、视角、水面波动和动态物体运动实时变化。

请处理正确的 Fresnel 效应，使玩家以不同角度观察水面时，能够看到自然变化的反射强度、透射颜色和水体深度。

避免将水面制作成完全平坦的镜子，也避免过强的法线扰动导致整个倒影变成无法辨认的噪声。

请让水面在安静时能够清晰辨认建筑与树木的倒影，在受到雨滴、船只和水流扰动时产生自然、具有尺度感的破碎变化。


三、雨滴与动态涟漪

请重点制作细雨落入河面时的真实物理表现。

不同雨滴落入水面后，应当在不同位置产生大小、强度、扩散速度和持续时间各不相同的同心圆波纹。

波纹逐渐向外扩散，振幅自然衰减，并与其他雨滴产生的波纹相互叠加。

请根据距离实现合理的细节层级。

近距离可以清晰看到单独的雨滴撞击水面、细小水花和扩散的圆形波纹。

中距离表现为密集但仍可分辨的雨滴涟漪。

远距离逐渐过渡为细腻、连续的水面粗糙度变化。

可以使用 GPU 高度场模拟、波动方程、乒乓渲染目标、动态法线贴图和程序化波纹等技术。

请避免所有雨滴具有相同的大小、时间和波纹扩散规律。

雨量需要保持克制，确保玩家仍然能够欣赏河中的建筑倒影。


四、摇橹船与水面的交互

请为移动的船体建立真实可信的水面交互系统。

- 船头推动水体形成的细小隆起。
- 船体两侧形成的方向性船波。
- 船只驶过后留下的 V 形尾流。
- 木橹进入水面产生的局部扰动。
- 木橹拨动水体时形成的小型旋涡。
- 船只经过后持续存在并逐渐消散的波纹。
- 船波抵达河岸后产生的衰减与局部反射。
- 动态波纹对建筑和船体倒影的实时影响。

请根据船只的真实世界坐标、运动速度、方向和划橹动作生成水体扰动。

尾流应当留在船只经过的空间位置，并逐渐扩散和消散。

避免将固定的波纹贴图简单绑定在船体上移动。


五、水下与岸边细节

- 水深变化产生的颜色吸收。
- 靠近石阶处可隐约看到的水下石材。
- 水面与石材交界处的湿润接触带。
- 岸边物体与水面的深度关系。
- 轻微的折射与水下结构扭曲。
- 桥洞内和建筑阴影下更加深沉的水体颜色。
- 水面反射产生的微弱动态间接光。

请确保从桥上俯视、河岸平视以及临水石阶近距离观察时，水体均具有高度可信的真实感。


【持续降雨与湿润材质】

本次场景设定为正在持续下小雨的清晨。

请实现自然、细密、具有空间深度的江南梅雨。

雨丝应该非常细微，在深色建筑、树木背景和逆光环境中更容易被观察到。

请使用符合真实重力、速度、风向和距离变化的雨滴运动。

可以使用 GPU 粒子、实例化几何、分层粒子系统以及深度遮挡技术。

雨滴需要具有真实的三维空间位置。

请特别注意屋檐、雨棚、桥洞、树冠和建筑对降雨的遮挡。

避免雨滴穿过屋顶、室内空间或实体建筑。

请实现以下雨天细节。

- 雨水从瓦片和屋檐边缘汇集、滴落。
- 屋檐下形成间隔不均匀的连续雨滴。
- 雨水沿着墙体裂缝缓慢流淌。
- 雨水从排水管流出。
- 雨滴撞击地面形成极为细小的水花。
- 石板路凹陷处积水产生涟漪。
- 低洼区域形成具有自然边界的小型水洼。
- 石板缝隙中的水流。
- 树叶表面残留的雨水和叶尖滴水。
- 木质窗框、门板与屋瓦吸水后的颜色变化。
- 河岸潮湿空气形成的细微水汽。
- 屋檐下方与直接淋雨区域之间自然的干湿分界。

请着重表现湿润青石板路的材质。

青石板应当具有真实的石材纹理、矿物颗粒、颜色变化、细小裂纹、表面磨损和长期使用形成的光滑区域。

湿润区域具有明显的镜面反射。

积水区域可以清晰倒映白墙、屋檐、树木和天空。

仍然保留粗糙度的石材区域则表现更加柔和、模糊、具有微表面细节的反射。

请通过高质量 PBR 材质、粗糙度贴图、法线贴图、高度贴图、环境遮蔽、湿润遮罩和程序化材质混合，形成丰富的真实质感。

请避免所有物体统一使用相同的湿润材质参数。

不同材质应当表现不同的吸水性、光泽、颜色变化和微表面结构。


【植物与自然环境】

请表现江南梅雨季节湿润、茂盛、富有生命力的植被。

沿河布置高大的香樟树、垂柳、枫杨、桂花树和其他适合江南气候的植物。

请特别打磨以下植物细节。

- 老树粗壮、扭曲、具有真实树皮纹理的树干。
- 从河岸石缝中伸出的根系。
- 向水面自然倾斜的树干。
- 延伸至河道上方的复杂分枝。
- 随着重力自然垂落的柳条。
- 被雨水打湿后略微下垂的树叶。
- 具有透光感和细微高光的绿色叶片。
- 从白墙上自然攀爬的藤蔓。
- 石墙缝隙中的蕨类植物、杂草和青苔。
- 居民门前的盆栽、兰花、竹子和其他绿植。
- 部分临河位置盛开的淡色绣球花。
- 水面上缓慢漂移的树叶。

请让每棵树具有独立的树形、分枝逻辑和生长方向。

避免使用简单的绿色球体、重复的树冠模型和过于明显的二维植物贴片。

树叶应当具有适当的次表面透光、环境遮蔽、颜色变化和雨后湿润反光。

加入非常轻微、具有不同频率和相位的风场，让树枝、柳条、叶片和竹帘自然摆动。

树木的动态变化也应当正确反映在河面倒影之中。


【光照与大气表现】

时间为江南梅雨季节的清晨。

天空阴沉，太阳被厚重的云层完全遮挡。

整个环境由柔和、偏冷的漫射天空光照亮。

远处天空略带青灰色、淡蓝色和极为微弱的暖灰色晨光。

请参考真实阴雨天气下的自然摄影，建立具有丰富灰度层次、低饱和度、柔和对比和真实光照能量关系的视觉风格。

请使用支持 HDR 的全局光照方案，充分表现以下效果。

- 阴雨天空产生的大范围柔和环境光。
- 白色粉墙之间不断反弹的间接光。
- 狭窄小巷内部自然的明暗变化。
- 屋檐和建筑下方柔和的环境遮蔽。
- 树冠下方透过叶片的细微天光。
- 桥洞内部来自水面的反射光。
- 湿润石材和木材表面的自然高光。
- 未熄灭的暖黄色街灯。
- 居民窗户中透出的微弱暖色灯光。
- 早点铺室内的温暖照明。
- 灯光在河面和湿润石板上的柔和倒影。

请特别注意白墙的光照与材质表现。

白色墙体应当保留丰富的表面纹理、细微阴影、雨水痕迹和颜色变化。

避免将白墙渲染成没有细节的纯白色块。

即使在阴天环境中，也应当通过天空方向性、间接光、建筑遮挡和环境反射产生足够的立体感。

请制作具有真实空间变化的清晨薄雾。

河面附近可以存在略微浓密的低空水汽。

远处的建筑、树木、石桥和船只随着距离增加逐渐降低对比度和饱和度。

近景需要保持足够清晰，中景柔和，远景逐渐融入烟雨之中。

请利用不同高度、空间位置与距离变化形成具有层次感的空气透视。

薄雾应当具有极其缓慢、自然的流动变化。

避免均匀的白色浓雾、夸张的体积光束、过度 Bloom 和明显的游戏滤镜。

整体色彩可以参考中国传统水墨画中墨分五色的层次关系，同时保持真实摄影的材质细节、物理光照和自然颜色。


【传统摇橹船与人物制作】

请将传统江南摇橹船作为本次作品中最重要的独立动态资产。

请主动获取真实船只的多角度参考图片，研究船体结构、木板拼接、船头曲线、船篷、船橹支点以及船夫的实际动作。

建议使用 Blender 或高质量程序化几何建模制作。

请重点表现以下结构。

- 具有真实曲率与厚度的木质船体。
- 自然弯曲的船头与船尾。
- 木板接缝、木纹、钉子和磨损细节。
- 船舷、横梁、船底和甲板结构。
- 被雨水打湿后的深色木材。
- 具有真实结构的竹篾或深色船篷。
- 船内的木质座椅。
- 麻绳、系船桩、水桶和其他船上用品。
- 船尾的长木橹和真实支撑结构。
- 水线位置的磨损、湿润和附着痕迹。

船只需要具备细微的浮动、俯仰和横摇。

运动应当受到水面、摇橹动作、船速和惯性的影响。

请制作一位比例自然、具有真实人体结构的船夫。

人物可以通过适当的服装、斗笠、雨衣以及场景距离保持自然的视觉表现。

重点打磨其整体轮廓、动作、重心和与船橹之间的物理关系。

船夫需要拥有可信的肩膀、肘部、手腕、腰部和膝盖动作。

请让摇橹动作具有自然的发力与回程过程，并与船只推进、水面扰动和划水声音同步。

避免出现僵硬、机械、失重的人体动画。


【相机与第一人称体验设计】

请让玩家能够以真实的第一人称视角行走体验。

目标是营造一个人在梅雨季节的清晨，佩戴运动相机或手持小型广角摄影设备，撑着伞独自漫步于苏州老城区的感觉。

请实现以下摄影与运动特性。

- 符合真实人体尺度的视线高度，约 1.55–1.70 米。
- 自然、略微缓慢的雨天步行速度。
- 平滑且具有惯性的加速、减速与停止。
- 行走时非常细微的头部上下晃动与左右摆动。
- 上下石桥台阶时自然的身体重心变化。
- 可信的楼梯高度跟随与摄像机平滑处理。
- 广角镜头特有的透视感。
- 轻微的桶形镜头畸变。
- 基于真实 HDR 场景亮度的自动曝光。
- 从狭窄小巷走向开阔河岸时自然的曝光适应。
- 细微的胶片颗粒与传感器噪声。
- 极其克制的暗角、色差与光学散射。
- 自然的高光压缩、阴影细节和电影感色调映射。

可以选择性地加入极少量落在镜头边缘的透明雨滴。

雨滴应当具备自然的折射、重力滑动、合并和消失效果。

避免雨滴覆盖主要视野或形成明显的屏幕特效。

如果加入雨伞，可以让伞沿在玩家抬头时自然进入画面的上方边缘，平视时尽量保持开阔视野。

雨伞应该具有真实的几何结构、伞骨、布料曲面和雨水沿边缘滴落的效果。

玩家站在建筑屋檐下、树下、石桥上和开阔河岸时，雨伞受到的雨滴声音与环境声音应产生自然变化。

请保留关闭雨伞和镜头雨滴效果的能力。

请减少容易引发眩晕的镜头晃动、过度运动模糊和强制视角变化。

整个体验应当宁静、缓慢、舒适，适合长时间停留和观察。


【环境音频与沉浸感】

声音是本次作品的核心体验之一，请投入足够精力制作高质量的空间环境音频。

请使用 Web Audio API、Three.js 空间音频系统或其他适合实时浏览器的音频技术，构建具有真实距离、方向、遮挡和空间变化的声音环境。

请尽可能使用真实录制、原创生成或具有合法再分发许可的高质量环境音频。

需要表现以下声音层次。


一、持续的环境底声

- 轻柔、细密、自然变化的梅雨声。
- 远处极其微弱的城市环境声。
- 清晨河道中缓慢流动的水声。
- 偶尔出现的鸟鸣。
- 微风吹过树叶和柳枝的声音。


二、不同材质上的雨声

- 雨滴落在传统瓦片上的清脆声音。
- 雨滴落在树叶上的细碎声音。
- 雨滴敲击雨伞和雨棚的声音。
- 雨水滴落在石板上的声音。
- 屋檐落水击打水洼的声音。
- 大量细雨落入河面的柔和声音。

请根据玩家的位置、建筑遮挡和周围材质动态混合这些声音。

当玩家从露天道路走到屋檐下面时，头顶雨声应当发生明显但自然的变化。


三、居民生活声音

- 远处非常轻微的居民交谈声。
- 木门打开和关闭的声音。
- 早点铺蒸笼中的蒸汽声。
- 碗筷轻微碰撞的声音。
- 水壶烧水的声音。
- 偶尔从远处传来的自行车铃声。

请控制声音密度，保留清晨的安静氛围。


四、第一人称脚步声

- 湿润青石板上的脚步声。
- 踩入浅水洼时细微的溅水声。
- 石桥台阶上略有不同的脚步声。
- 石质、木质和水泥材质之间的声音差异。
- 狭窄墙体之间自然的短混响。


五、摇橹船空间声音

这是整个音频系统最需要重点打磨的部分。

请让玩家在看到摇橹船之前，先从远处听到隐约的木橹划水声。

随着船只靠近，木橹与水面摩擦的声音、船体轻微的木材摩擦声、船头分开河水的声音逐渐清晰。

当船进入桥洞时，声音产生符合石质拱桥空间特性的反射和混响。

船从桥下穿过时，声音的位置应当从玩家前方移动到下方，再逐渐移动到身后。

当玩家转过头，声音方向应当保持正确的世界空间关系。

船只远去后，划水声逐渐减弱，重新融入细雨声之中。

请使用自然的声音变化、多个采样片段和随机间隔，避免能够被明显察觉的短循环音频。

默认不播放背景音乐。

请让雨声、水声、脚步声、木橹声和清晨的生活声音共同构成整个体验的情绪。


【操作与交互设计】

请支持桌面端和移动端浏览器体验。

桌面端支持 WASD 行走、鼠标拖动或指针锁定环视、方向键调整视角以及适当的步行速度控制。

移动端支持左侧虚拟摇杆移动，右侧触摸拖动环视。

请提供自动漫步模式，让玩家无需进行复杂操作即可体验完整的江南水巷漫步过程。

自动漫步时，可以沿着精心设计的路径缓慢行走，并自然地观察小巷、窗户、树木、河面和石桥。

在第一次看见河道时，可以稍微停留。

在走上石拱桥时，逐步减慢速度。

在桥顶合适的位置停下，面向摇橹船驶来的方向。

当船只从桥下经过后，摄像机可以非常缓慢、自然地转向桥的另一侧，跟随船只远去。

玩家可以随时通过手动操作接管控制。

请确保自由探索模式下的玩家也能完整体验这一场景。

可以通过合理的船只航行路线、远距离调度和可重复的环境事件，让玩家即使提前到达、延迟到达或错过第一次船只经过，仍然有机会再次观察。

避免船只在玩家视野中突然生成、消失、倒退或为了等待玩家而明显停止。

请支持以下功能。

- 自由行走。
- 自动漫步。
- 返回起点。
- 暂停和恢复。
- 全屏模式。
- 环境声音开关及音量调节。
- 可选雨伞显示。
- 可选镜头雨滴。
- 隐藏操作界面。
- 减少摄像机晃动的无障碍模式。

请实现合理的建筑碰撞、楼梯行走、地形高度跟随、河岸边界限制和防止摄像机进入物体内部的机制。

界面保持极简、安静、克制。

不要使用大面积操作面板、复杂 HUD、任务提示、地图标记或其他破坏沉浸感的界面元素。


【开发流程与质量标准】

请主动获取所需参考图，并充分利用视觉理解工具进行分析。

请重点收集和研究以下真实摄影及视频参考。

- 苏州平江路清晨的河道与街巷。
- 苏州非商业化老居民区的日常生活。
- 苏州梅雨季节的阴雨天气。
- 平江历史街区的传统粉墙黛瓦建筑。
- 江南民居的木构架、屋瓦、椽子、门窗与临水结构。
- 苏州古代石拱桥、石栏杆和桥洞结构。
- 江南水乡的石砌驳岸与临河码头。
- 湿润青石板路的真实材质与反射。
- 白墙在长期雨水和潮湿环境下的风化痕迹。
- 垂柳、香樟树以及江南庭院植物。
- 细雨落入河面形成的波纹。
- 阴雨天气下河面建筑倒影的真实表现。
- 江南传统摇橹船的船体结构。
- 船夫摇橹时的真实人体动作。
- 木船穿过石拱桥时产生的水面变化。
- 第一人称雨中漫步摄影与环境声音。

请实际分析参考资料中的物体尺度、建筑比例、材质特征、光照方向、颜色关系、空气透视、反射强度、水体动态、人体运动和生活细节。

不要仅仅依靠对江南水乡的主观印象进行建模。

请充分使用子代理，合理分工并并行处理以下任务。

1. 渲染基础、HDR 管线、全局光照、间接光与反弹光。
2. 苏州传统民居、粉墙黛瓦、木质门窗及建筑布局。
3. 河道地形、石砌驳岸、临水台阶和古代石拱桥。
4. 青石板、白墙、青砖、屋瓦、木材和青苔等原创材质与贴图生成。
5. 高质量实时水体着色器、平面反射、折射与水深表现。
6. 雨滴涟漪、GPU 水面波动模拟、船体尾流和水体交互。
7. 传统摇橹船三维模型、船夫人体建模、骨骼动画与划橹动作。
8. 持续降雨、屋檐滴水、水花、地面积水与环境动态。
9. 香樟树、柳树、藤蔓、盆栽及植被风场。
10. 生活道具、早点铺、蒸笼、旧自行车与居民区细节。
11. 晨雾、大气散射、阴雨天空和清晨光照。
12. 第一人称摄像机、行走碰撞、自动漫步与后期处理。
13. 环境声音、雨声、划水声、脚步声及空间音频系统。
14. 性能优化、浏览器验证、视觉评审与整体美术统一。

各个子任务必须遵循统一的世界坐标、真实物理尺度、光照参数、材质标准和美术方向。

请在开发过程中持续整合、运行和检查各个模块，避免最终合并时出现明显不一致的视觉效果。


【浏览器实测与反复外观开发】

请不要只写代码就结束。

请实际在浏览器中启动场景，以真实第一人称视角行走、转身、靠近建筑、上下石桥、观察河面并跟随船只。

请从多个视角进行截图，并利用视觉理解工具对每一轮结果进行分析。

至少重点检查以下机位。

1. 白墙小巷起点的第一人称视角。
2. 近距离观察雨痕、墙面裂纹、石材和青苔。
3. 抬头观察屋瓦、屋檐、滴水和狭窄天空。
4. 小巷尽头第一次看到河道的瞬间。
5. 从巷口走出后完整的沿河建筑构图。
6. 近距离观察湿润青石板与积水倒影。
7. 靠近早点铺，观察暖光、蒸汽与生活细节。
8. 河岸边近距离观察雨滴落入水面。
9. 石桥入口向上观察桥体结构。
10. 站在桥顶，观察远处薄雾中的河道。
11. 摇橹船第一次从晨雾中出现。
12. 船只靠近，水面倒影被逐渐打碎。
13. 船头进入桥洞的瞬间。
14. 俯视船篷与船夫划橹的动作。
15. 转身观察摇橹船从桥的另一侧驶出。
16. 船只远去，水面波纹逐渐消散。
17. 站在对岸码头，回望整座石拱桥及其倒影。
18. 近距离观察临水台阶、水下结构和漂浮的落叶。

尤其请将第 10 至第 16 个机位的截图连续排列在一起。

请实际录制或连续观察摇橹船从远处出现、靠近石桥、穿过桥洞、逐渐远去的完整过程。

检查船只运动、船夫动作、水面反射、尾流、桥洞遮挡、环境声音、雾气和摄像机运动之间是否协调。

请主动识别并反复修复以下问题。

- 建筑比例和人体尺度失真。
- 粉墙过于纯白、平整或缺乏真实纹理。
- 传统屋瓦缺少厚度、细节和真实搭接结构。
- 建筑排列过于规则，像重复复制的模型。
- 石桥结构不合理、台阶高度不真实。
- 河岸石材与水面之间缺少接触关系。
- 石板路像塑料、金属或完全光滑的镜子。
- 雨丝过粗、过密、像屏幕噪声。
- 雨滴穿过屋檐和建筑。
- 水面像玻璃、果冻、塑料或热带海水。
- 水面倒影缺失、抖动、翻转错误或边缘破碎。
- 涟漪尺度过大、重复性过强或缺乏真实衰减。
- 船只像漂浮在水面上方。
- 船只尾流与运动方向不一致。
- 船夫动作僵硬、重心失真、手脚穿模。
- 船体或人物与桥洞发生穿模。
- 植物像重复的二维纸片。
- 光照过曝、欠曝或缺少间接光。
- 雾气过浓、颜色过白或缺少空间层次。
- 环境音频循环明显或声音位置错误。
- CG 特有的不自然感与明显程序化生成痕迹。

请将开发结果与真实江南水乡摄影进行反复对比，持续进行外观开发、材质调整、光照调整、水体优化、动画优化和空间构图打磨。

直到整体画面具有高度可信的真实摄影质感。


【性能与工程要求】

请确保整个场景能够在现代浏览器中实时运行。

充分使用 Three.js、WebGL 2、WebGPU 或适合现代浏览器的实时图形技术。

可以根据实际需求合理使用以下技术。

- HDR 半浮点渲染目标。
- 自定义 GLSL Shader。
- 路径追踪光照烘焙。
- 辐照度探针与光照贴图。
- 实时平面反射。
- 屏幕空间反射与接触阴影。
- GPU 水面高度场模拟。
- GPU 粒子与实例化降雨。
- 程序化材质与多层法线混合。
- 深度感知的水体折射。
- 动态反射分辨率调整。
- 体积雾与高度雾。
- 实例化渲染与几何合批。
- LOD 与视锥体裁剪。
- 遮挡剔除与纹理压缩。
- 自适应渲染分辨率。
- Web Audio API 空间音频。

请重点解决传统屋瓦的大量几何细节、复杂植被、实时水面反射、大量降雨粒子、动态船只和水体模拟同时运行时的性能问题。

优先保证桌面端高质量体验，同时提供适合移动设备的画质调整方案。

请实际记录运行时帧率、绘制调用数量、三角形数量、纹理资源体积、加载时间及主要性能瓶颈。

根据实测结果进行针对性优化。

如果当前开发环境只能使用软件 WebGL，请明确区分软件渲染测试结果与真实硬件性能，避免未经验证的帧率承诺。

请尽可能使用原创程序化几何、原创材质和可合法用于公开开源项目的资源。

如果使用 Blender 或其他外部工具制作复杂资产，请保留可编辑源文件、生成脚本、制作说明和优化后的运行时资源。

请提供完整可运行的工程代码、项目结构、启动方式、资源生成说明及必要的技术文档。

如果在已有的 threejs-x-space 工程中开发，请遵循当前项目的 AGENTS.md、设计规范、资产规范、包结构和 GitHub Pages 部署要求。

请先阅读和研究此前已经完成的 After Rain 日本雨后小巷和重庆山城老巷体验。

复用已经验证有效的 HDR 渲染、全局光照、湿润材质、反射、第一人称控制、自动曝光、后期处理和环境音频技术。

针对苏州水巷重点开发高质量水体、动态涟漪、持续降雨、传统建筑、摇橹船运动以及空间音频等新能力。

请将本次体验作为一个独立的新场景保留，并通过项目现有的 Portal 展示。

避免影响已经完成的其他体验。

请在合适的工程文档目录中保存完整的原始创作 Prompt、技术实现说明、关键渲染参数、资产生成方式和复现方法。

完成后请运行全部项目检查，并实际验证桌面端、移动端、生产构建及浏览器中的交互效果。

请提供多个机位的高清截图以及一段能够完整展示漫步过程和摇橹船经过场景的实时渲染视频预览。


【最终艺术目标】

请始终记住，这个作品所追求的是一种安静、细腻、真实、能够让人长时间停留的东方美学体验。

清晨六点。

苏州还没有完全醒来。

天空是柔和的青灰色。

雨已经下了一整夜，现在依然没有停。

玩家撑着伞，独自行走在一条狭窄的白墙小巷中。

脚下的青石板被雨水洗得发亮。

屋檐上的雨水一滴一滴地落下。

墙角长着厚厚的青苔。

远处传来几声清晨的鸟鸣。

转过巷口。

一条安静的河道出现在眼前。

白墙、黛瓦、木窗、绿树和一盏尚未熄灭的暖黄色灯光，全部倒映在墨绿色的河水中。

细雨不断地在水面上画出一圈又一圈小小的波纹。

玩家沿着河岸慢慢行走。

经过一家刚刚开始营业的早点铺。

白色的蒸汽从竹制蒸笼中缓缓升起。

然后，走上一座已经存在了几百年的石拱桥。

站在桥顶。

远处的河道消失在薄薄的晨雾之中。

四周非常安静。

突然，从远处传来一声木橹拨动河水的声音。

一艘小小的木船从烟雨中慢慢出现。

船夫站在船尾，戴着斗笠，缓缓摇动着手中的木橹。

船头轻轻划开水面。

原本倒映在河中的整条江南老街，随着波纹一点一点地破碎。

木船越来越近。

从玩家脚下的桥洞缓缓穿过。

木橹声在桥洞中产生短暂而自然的回响。

玩家转过身。

看着小船从桥的另一侧驶出，慢慢远去，最终消失在远处的烟雨之中。

船只留下的波纹逐渐平息。

河道重新倒映出两岸的白墙黛瓦。

身边只剩下细雨落在伞面上的声音。

玩家静静地站在桥上。

没有任务。

没有倒计时。

没有需要抵达的目的地。

请让人产生一种想要停在这里，什么也不做，只是听雨、看水、看时间缓慢流逝的感觉。

请让这个虚拟的苏州，成为一个即使已经体验过很多次，仍然愿意在某个安静的晚上重新打开，独自走一走的地方。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
Please use Three.js with HDR-capable global illumination (indirect light and
bounced light) to build an impressive 3D scene that looks as realistic as
possible and runs in real time in a browser. Provide the complete code.

Push visual quality as close as possible to the limits of real-time browser
rendering. Aim for the expressive power of real photography, cinematic
environment art and photorealistic AAA game environments.

Pay particular attention to East Asian aesthetics, realistic natural lighting,
extraordinarily fine material detail, convincing water physics, the richness
of everyday life and the emotions a place can evoke as its story unfolds.

The entire scene should give the player a powerful sense of being there, as if
they were really walking alone through a water town in Jiangnan on a morning
of light rain.


Scene and theme

Set the scene in Suzhou, Jiangsu Province, China, early one morning during the
plum rains.

It is around six in the morning.

The sky is overcast and bright. A fine rain still falls. The air is damp and
cool, with a thin veil of morning mist.

Design a Jiangnan canal lane that feels lived in. Study Pingjiang Road, the
Pingjiang Historic District, Shantang Street, Tongli, Zhouzhuang and the
waterside residential neighborhoods of Suzhou’s old city that have escaped
excessive commercialization.

The area consists of narrow, winding stone-paved lanes, traditional houses
with whitewashed walls and dark tiled roofs, bluestone paths along the canal,
an old stone arch bridge, waterfront buildings, stone embankments, trees
reaching out over the water and a slow-moving canal.

Old houses stand right up against the water on both banks.

Some buildings rise directly from stone foundations at the water’s edge.
Others have wooden balconies projecting over the canal, windows on the water
and little landings.

Place old camphor trees, willows, Chinese wingnuts and other plants common to
Jiangnan along the canal. Let the branches reach naturally out over the water.

Years of rain and damp air have weathered the white walls into a rich range of
greys, light browns, deep greens and off-whites.

The traditional charcoal-grey tiles are wet with rain. Water drips steadily
from the eaves.

The canal reflects buildings, trees, the stone bridge, windows, lanterns and
the rainy sky.

Small drops keep breaking the calm surface of the water, drawing a dense
pattern of overlapping circular ripples of different sizes.

In the distance the canal gradually disappears into the morning mist.

Create an exceptionally quiet, authentic, rain-soaked Jiangnan water town with
a poetic East Asian atmosphere.

The overall visual character should be elegant, restrained and natural, with
the rich, subtle gradations of grey found in real photographs.

Avoid oversaturated colors, overly vivid lights, a profusion of shop signs,
crowds of tourists, deliberately staged folk ornaments and the look of an
overdeveloped tourist attraction.

Make the whole scene feel like a Jiangnan neighborhood that has stood for
centuries and is still home to people today.


Core experience and spatial storytelling

Design the entire scene as one continuous, complete first-person walk that the
player can explore freely.

Aim for a main route about 80–120 meters long. Include a narrow residential
alley, a stone path along the canal, an old stone arch bridge, a platform by
the water and a residential neighborhood on the other bank.

The walk should have a natural spatial rhythm, visual variety and a gradual
emotional progression.

Build the most important moving scene around a traditional sculling boat
passing slowly under the stone arch bridge.


Stage one — A whitewashed alley in the early morning

The player starts in a narrow Jiangnan residential lane about 1.2–2 meters
wide.

High walls of white plaster and grey brick rise on both sides, capped with
traditional charcoal-grey tiles.

Rain streaks, cracks and patchy repairs cover the damp walls, with green moss
near the ground.

Underfoot are bluestone slabs laid many years ago.

The stones vary in size. Long use has worn their surfaces slightly smooth.
Here and there shallow hollows hold standing water.

Rainwater runs slowly through the joints between the stones.

Dark eaves, branches, electric wires and bamboo poles that residents use to
hang laundry extend overhead.

On one side an old wooden door stands ajar. It opens onto a dim little
courtyard with ceramic flowerpots, a bamboo chair, a water jar and household
belongings.

It is relatively dry beneath the eaves. The rain has soaked the middle of the
lane.

The player cannot see the canal at all yet.

All they can hear is rain falling on tiles, leaves and paving stones, with a
faint sound of running water in the distance.

Build a strong first-person sense of presence through the confined space,
daylight filtering down from high above, the detail of the damp walls and
everyday objects close at hand.


Stage two — The canal appears at the end of the lane

The player continues along the alley.

The lane turns slightly and the way ahead gradually grows brighter.

Through a gap between two houses, the player catches a first glimpse of white
walls and dark tiles across the canal, and a sliver of water reflecting the
sky.

As the player approaches the mouth of the lane, the view opens up.

A quiet, winding Jiangnan canal veiled in fine rain comes into view.

Traditional houses stand in a continuous row on the opposite bank. The water
reflects wet roofs, wooden windows and whitewashed walls.

A great old tree leans out from the bank, its wet leaves hanging over the
water.

An ancient stone arch bridge is just visible in the mist far away.

Compose this first view of the canal with particular care.

Let the walls on either side, door frames, eaves and branches form a natural
frame.

Give the scene the qualities of a classical Chinese garden, with borrowed
scenery, framed views and a changing composition at every step.


Stage three — Walking by the canal

On leaving the alley, the player walks slowly along a bluestone path beside
the water.

The width changes naturally. In places the path is barely over a meter wide.
Elsewhere it opens into a small shared platform.

Include stone embankments, steps down to the water, small landings, mooring
stones, wooden piles, stone railings and long stone benches where people can
sit and rest.

Keep parts of the traditional waterfront path open without railings. Use
careful collision design to keep the player from accidentally falling into the
canal.

The player can look closely at the water, the stonework on the bank, wet tree
roots and waterfront buildings.

On the way the player passes a breakfast shop that is just opening for the
day.

The plank doors are partly open. A soft, warm yellow light comes from within.

Outside are bamboo steamers, bamboo baskets, a folding wooden table, plastic
stools and a kettle.

White steam rises slowly through the gaps in the steamers and mingles with the
damp morning air.

An old bicycle might be parked nearby with a plastic bag over the saddle to
keep the rain off. Drops still cling to the frame and wheels.

A few windows on the opposite bank are already lit. Most of the houses are
still quiet in the early morning.

During this part of the walk, let the player gradually sense the city of
Suzhou waking from sleep.


Stage four — Climbing the old stone arch bridge

After walking some distance along the canal, the player reaches an old
single-arch stone bridge spanning the water.

Give particular care to the structure and appearance of this bridge.

Build it from many pieces of granite or bluestone of realistic dimensions,
each slightly different in shape.

Give the deck a natural arch, with continuous flights of stone steps
connecting it to the banks on either side.

The parapets, upright posts, drum-shaped end stones, paving, voussoirs and
stone joints all need to reflect credible traditional construction.

Long use has naturally worn the steps, rounded their edges and slightly
distorted their shapes.

Hairline cracks, rain marks, moss and the changing colors of weathered stone
cover the railings.

Some stones might retain traditional carvings or the engraved name of the
bridge, blurred by years of erosion.

The player climbs the bridge step by step.

As the viewpoint rises, buildings, roofs and trees on both banks gradually
come into view.

From the highest point on the bridge, the player can look into the distance in
either direction along the canal.

One way lies a Jiangnan water lane fading into the morning mist.

The other way the canal winds into the distance between layers of overlapping
eaves, with another stone bridge appearing and disappearing in the rain and
mist.

Use the natural change in eye height on the bridge to compose the most
beautiful and photographic views of the experience.


Stage five — A sculling boat in the misty rain

This is the most important visual climax in motion.

As the player approaches the bridge, they begin to hear the faint, rhythmic
sound of a wooden sculling oar moving through the water in the distance.

At first they can hear the sound but cannot make out the boat.

Then a wooden sculling boat, true to the water towns of Jiangnan, slowly
emerges from the distant morning mist.

Let the boat come naturally into view around a bend, from behind a building or
out of the distant haze.

The shape of the boat gradually becomes clearer.

The dark brown wooden hull, rain-soaked deck, canopy of woven bamboo or dark
material, wooden oar, mooring rope and boatman at the stern come into view.

The boatman wears the plain everyday clothes of the area. He might have a
conical bamboo hat or a dark raincoat.

He stands in the stern, shifting his weight naturally as he sculls.

He grips the wooden oar in both hands, propelling the boat forward with slow,
rhythmic strokes.

Use convincing human skeletal animation, hand constraints and movement around
the pivot of the sculling oar.

Keep the boatman’s feet firmly planted on the boat, his hands in the right
positions relative to the oar and the blade sweeping and producing thrust
realistically below the surface.

Pay particular attention to human proportions, momentum and the body’s center
of gravity.

Avoid a rigid stance, mechanical animation loops, sliding feet and hands
clipping through objects.

As the boat passes, the bow gently parts the relatively calm surface.

A V-shaped wave spreads out on both sides.

Tiny ripples and wet glints appear where the hull meets the water.

Every sweep of the stern oar should produce a local current in the direction
of the stroke, small eddies and ripples that gradually die away.

The boat and its waves gradually break up the once-clear reflections of white
walls, dark tiles, trees and lights.

From the bridge, the player can watch the boat draw closer.

The bow enters the arch.

Then the canopy, boatman and stern disappear from view in turn.

The player can hear the oar moving through the water, the flow of the canal
and the natural reverberation of the space below the arch.

When the player turns around, the boat slowly comes out on the other side of
the bridge.

It continues into the distance, growing smaller until it disappears around the
bend and into the morning mist.

The waves it leaves behind spread slowly towards both banks, overlapping with
the rain rings.

At last the water returns to relative calm.

Implement this entire sequence in genuine, continuous three-dimensional space
with a moving boat, dynamic water, spatial audio and credible physical motion.

Avoid prerendered video, flat boat sprites, boats that appear or disappear
suddenly and visual tricks that work only from a fixed viewpoint.

The player can look around freely, watch from the bridge or walk down to the
bank and see the boat pass up close.

Give the boat plausible dimensions, draft, speed and turning radius.

Check the clearance under the bridge against the actual heights of the boat,
boatman and oar.

As the boat passes under the arch, the boatman should naturally draw in the
oar, adjust his posture or briefly stop sculling to avoid any clipping.

Pay special attention to the timing and emotional quality of this event.

Make the player want to pause and quietly watch a boat approach from afar and
slowly recede again.


Stage six — Another neighborhood beyond the bridge

After descending the bridge, the player can keep exploring the residential
area on the other side.

Here there might be a quieter courtyard by the water, an old stone well, a
huge camphor tree, potted plants along the bank and a narrow lane leading
deeper into the neighborhood.

There might also be a small stone landing extending into the canal.

The player can walk down wet stone steps to a spot close to the water and
examine raindrops, floating leaves, moss on the stone wall and reflections on
the surface.

Looking back from here at the bridge they just crossed, the player sees the
entire arch, the shadows inside it, its reflection and the houses on both
sides. Together they form a classic view of a Jiangnan water town.

Treat this viewpoint as another important visual goal of the experience.

Allow the player to linger, retrace their steps, wander freely and study their
surroundings as often as they wish.


Traditional Jiangnan houses and architectural details

Thoroughly research the actual construction, scale, materials and historical
character of traditional Suzhou houses.

Pay particular attention to the relationships between whitewashed walls, dark
tiles, flush-gable roofs, timber framing, traditional doors and windows,
narrow skywells and waterside buildings in Jiangnan architecture.

Refine all of the following details carefully.

- White lime-plastered walls with realistic thickness.
- Layers of repeated whitewashing, repairs, cracking and flaking.
- Exposed grey bricks and stone plinths at the foot of white walls.
- Water stains, mildew and moss from prolonged dampness.
- Small charcoal-grey clay tiles, barrel tiles, drip tiles and roof ridges.
- Realistic courses of overlapping tiles with curvature and thickness.
- Variations in color and roughness between wet tiles.
- Timber rafters, purlins, beams, columns and the underside of the eaves.
- Traditional roof profiles with a natural upward sweep in some places.
- Dark brown, black and faded wooden doors and windows.
- Traditional wooden lattice windows, frosted glass and translucent window
  paper.
- Casements, wooden doors and door panels open to varying degrees.
- Old brass door rings, locks, bolts and hinges.
- Stone door frames, thresholds, jamb stones and entrance steps.
- Wooden supports and masonry foundations for waterfront buildings.
- Traditional coping tiles on top of walls.
- Occasional decorative carvings in brick, stone and wood.
- Old house numbers, street and alley signs and faded shop signs.
- Bamboo clothes poles, hangers, bamboo blinds and awnings.
- Ceramic flowerpots, blue-and-white porcelain planters, earthenware jars and
  stone troughs.
- Bamboo chairs, wooden stools, bamboo baskets, brooms, dustpans and household
  utensils.
- Bicycles, small electric scooters and rain covers.
- Old street lamps, wall lights, electricity meter boxes, drainpipes and
  wires.

Respect the regional character of traditional Suzhou houses.

Avoid turning every building into an exaggerated ancient palace or temple,
giving everything Huizhou-style horse-head gables or making it look like a
uniformly renovated shopping street in imitation period style.

Preserve the modern utilities and traces of daily life that ordinary residents
have added over the years.

Traditional buildings and modern everyday objects should create a natural,
convincing sense of different eras coexisting.

Give each house different proportions, a different state of repair, different
door and window designs, roof heights and signs of use.

Avoid obviously repeated modular buildings, perfectly straight eaves and
overly regular walls.


The canal, embankments and stone bridge

Aim for a canal about 6–12 meters wide. Vary the width naturally with the
arrangement of buildings and the bends of the waterway.

Avoid the look of a straight artificial channel with perfectly parallel banks
and a constant width.

Buildings, landings, stone steps and trees can narrow the canal naturally in
places.

Build the retaining walls on both banks from large blocks of stone that show
their age.

Include the following details.

- Irregular granite and bluestone blocks.
- Naturally worn stones with chipped corners and shifts in alignment.
- Differences in stone color from repairs made in different eras.
- Weeds, ferns and moss in the joints.
- Light and dark waterlines left by long-term changes in water level.
- Dark green growth near the surface from prolonged immersion.
- Flights of stone steps descending towards the canal.
- Stone treads partly submerged in the water.
- Mooring holes in stone, wooden posts and worn hemp ropes.
- A small wooden boat moored at the bank, moving gently on the water.
- Drain outlets and thin streams of water on the canal walls.
- Radial masonry in the ring of the stone arch.
- Variations in dark, damp materials under the bridge.
- Faint moving patterns of light reflected from the water onto the inside of
  the arch.

Pay particular attention to the physical connections between the bridge, the
banks, buildings, paths and the water.

All structures should convey a believable sense of load bearing and have
realistic thickness and physical scale.


Water rendering and dynamic reflections

The water is one of the most important technical and artistic tasks in the
entire scene.

Devote considerable effort to developing a high-quality custom real-time water
shader.

Aim to come as close as possible to a photograph of an actual Jiangnan canal
on an overcast, rainy morning.

The water should show slightly turbid shades of grey-green, deep teal and inky
green. Vary the colors subtly with depth, weather, nearby buildings, the sky
and the angle of view.

Give it some transparency. Avoid the crystal-clear look of shallow tropical
seas.

Implement the following physical phenomena or provide reasonable
approximations.


1. Basic surface motion

- A very slow current along the canal.
- Natural low-amplitude ripples at several scales.
- Fine directional disturbances from the wind.
- Natural changes in current and ripples near the banks.
- Differences in calmness from one part of the water to another.
- Fallen leaves, petals and tiny pieces of debris drifting slowly with the
  current.


2. Real-time specular reflections

Prioritize high-quality real-time planar reflections. Perturb them dynamically
according to material roughness, viewing angle and surface normals.

Make sure the water correctly reflects all of the following.

- Traditional houses on both banks.
- White walls, black tiles and dark wooden doors and windows.
- The stone bridge and the opening beneath it.
- Branches and leaves extending over the water.
- The rainy sky and morning mist.
- Waterside windows and shop lights.
- Warm lanterns and street lamps.
- Boats moored along the bank.
- The moving sculling boat and the boatman.

Reflections must change in real time with the player’s position and viewing
direction, surface waves and the movement of dynamic objects.

Handle the Fresnel effect correctly so that the strength of reflections, the
color of transmitted light and the apparent depth of the water change
naturally with the viewing angle.

Avoid a perfectly flat mirror. Also avoid disturbing the normals so much that
the entire reflection dissolves into unrecognizable noise.

Keep reflections of buildings and trees legible when the water is calm.
Raindrops, boats and currents should break them up naturally and at a
convincing scale.


3. Raindrops and dynamic ripples

Give special attention to the physics of fine rain falling into the canal.

Individual drops should produce concentric rings at different positions with
varying sizes, strengths, propagation speeds and lifetimes.

The rings spread outward, their amplitude decaying naturally as they overlap
with waves from other drops.

Use an appropriate level of detail for each viewing distance.

Up close the player should see individual drops hitting the water, tiny
splashes and expanding circular waves.

At middle distances the rain rings should be dense but still distinguishable.

Farther away they should gradually blend into fine, continuous variations in
surface roughness.

Possible techniques include GPU height fields, the wave equation, ping-pong
render targets, dynamic normal maps and procedural ripples.

Avoid giving every drop the same size, timing and pattern of propagation.

Keep the rain light enough for the player to enjoy the reflections of the
buildings.


4. Interaction between the sculling boat and the water

Build a convincing water interaction system for the moving hull.

- The slight rise of water pushed up by the bow.
- Directional waves on both sides of the hull.
- A V-shaped wake left behind the boat.
- Local disturbances as the wooden oar enters the water.
- Small vortices as the oar sweeps through the water.
- Ripples that persist and slowly dissipate after the boat passes.
- Damping and partial reflection of boat waves when they reach the banks.
- The real-time effect of dynamic ripples on reflections of buildings and the
  hull.

Generate disturbances from the boat’s actual world coordinates, speed,
direction of travel and sculling action.

The wake should remain in the places the boat has passed through, spreading
out and fading over time.

Avoid simply attaching a fixed ripple texture to the moving hull.


5. Underwater details and the water’s edge

- Color absorption that varies with depth.
- Faintly visible submerged stonework near the steps.
- A damp contact band where the water meets the stone.
- Correct depth relationships between shoreline objects and the water.
- Slight refraction and distortion of underwater structures.
- Deeper water colors under the arch and in the shadows of buildings.
- Subtle moving indirect light reflected off the water.

Make the water highly convincing from the bridge looking down, from the bank
looking across and at close range from the steps by the water.


Continuous rain and wet materials

The scene takes place on a morning of steady light rain.

Create the fine, natural plum rains of Jiangnan with a real sense of depth.

The rain streaks should be very fine, easier to see against dark buildings,
against trees and in backlight.

Give the drops motion that accounts for real gravity, speed, wind direction
and changes with distance.

You can use GPU particles, instanced geometry, layered particle systems and
depth occlusion.

Each raindrop needs a real position in three-dimensional space.

Pay particular attention to how eaves, awnings, the bridge arch, tree canopies
and buildings shelter areas from the rain.

Keep raindrops from passing through roofs, interiors and solid buildings.

Include the following rainy-day details.

- Water collecting on tiles and dripping from the edges of the eaves.
- A succession of drops at uneven intervals beneath the eaves.
- Rainwater running slowly along cracks in walls.
- Water flowing from drainpipes.
- Extremely small splashes where drops hit the ground.
- Ripples in the water collected in hollows in the paving.
- Small puddles with natural boundaries in low spots.
- Water flowing along joints between paving stones.
- Rain clinging to the surfaces of leaves and dripping from their tips.
- Color changes in wooden window frames, door panels and roof tiles as they
  absorb water.
- A faint haze of moisture in the damp air by the canal.
- Natural boundaries between the drier ground under the eaves and areas
  directly exposed to rain.

Give particular attention to the material of the wet bluestone path.

The paving stones should have realistic stone textures, mineral grains,
changes in color, hairline cracks, surface wear and smooth areas polished by
long use.

Wet areas should have distinct specular reflections.

Standing water should clearly reflect white walls, eaves, trees and sky.

Parts of the stone that retain their roughness should show softer, blurrier
reflections with fine surface detail.

Build up a rich, realistic texture with high-quality PBR materials, roughness
maps, normal maps, height maps, ambient occlusion, wetness masks and
procedural material blending.

Avoid applying the same wet material settings to every object.

Different materials should vary in water absorption, gloss, color change and
microscopic surface structure.


Plants and the natural environment

Show the damp, lush, vigorous vegetation of Jiangnan during the plum rains.

Place tall camphor trees, weeping willows, Chinese wingnuts, sweet osmanthus
and other plants suited to Jiangnan’s climate along the water.

Give special care to the following details.

- Thick, twisted trunks of old trees with realistic bark textures.
- Roots growing out of joints in the stone embankments.
- Trunks leaning naturally over the water.
- Complex branching structures stretching out above the canal.
- Willow shoots hanging naturally under gravity.
- Leaves drooping slightly under the weight of the rain.
- Green leaves with a sense of transmitted light and delicate highlights.
- Vines climbing naturally up the white walls.
- Ferns, weeds and moss in the joints of stone walls.
- Potted plants, orchids, bamboo and other greenery outside people’s doors.
- Pale hydrangeas blooming here and there by the canal.
- Leaves drifting slowly on the water.

Give each tree its own shape, pattern of branching and direction of growth.

Avoid simple green spheres, repeated canopy models and conspicuous flat plant
cutouts.

Give leaves appropriate subsurface light transmission, ambient occlusion,
color variation and wet reflections after rain.

Add a very gentle wind field with different frequencies and phases so
branches, willow shoots, leaves and bamboo blinds sway naturally.

The movement of trees should also appear correctly in the canal reflections.


Lighting and atmosphere

It is early morning during the plum rains in Jiangnan.

The sky is overcast and thick cloud completely hides the sun.

Soft, slightly cool, diffuse skylight illuminates the entire scene.

The distant sky has hints of blue-grey, pale blue and an exceedingly faint
warm grey dawn light.

Study photographs of nature in rainy, overcast weather. Develop a visual style
with rich tonal gradations, low saturation, soft contrast and realistic
relationships between the energies of different light sources.

Use HDR-capable global illumination to bring out all these effects.

- Broad, soft ambient light from the rainy sky.
- Indirect light bouncing repeatedly between whitewashed walls.
- Natural shifts between light and shade inside a narrow lane.
- Soft ambient occlusion beneath eaves and buildings.
- Faint daylight filtering through leaves beneath the canopy.
- Light reflected from the water into the arch.
- Natural highlights on wet stone and timber.
- Warm yellow street lamps still burning.
- Faint warm light coming through the windows of homes.
- Warm lighting inside the breakfast shop.
- Soft reflections of the lights in the canal and on wet paving stones.

Pay particular attention to the lighting and materials of the white walls.

Preserve their rich surface texture, subtle shadows, rain marks and color
variations.

Avoid rendering the walls as featureless patches of pure white.

Even under overcast skies, directionality in the skylight, indirect light,
occlusion by buildings and reflections from the surroundings should give
objects a strong sense of volume.

Create a thin morning mist with realistic variation across space.

Slightly denser low-lying moisture can gather close to the water.

Distant buildings, trees, bridges and boats gradually lose contrast and
saturation with distance.

Keep the foreground clear enough, soften the middle ground and let the
distance gradually dissolve into misty rain.

Use differences in height, position and distance to give the atmospheric
perspective a sense of layers.

The mist should move and change very slowly and naturally.

Avoid uniform, dense white fog, exaggerated volumetric light shafts, excessive
bloom and obvious game filters.

The palette can draw on the traditional Chinese ink-painting principle of
distinguishing five tones of ink while preserving the material detail,
physical lighting and natural colors of real photography.


The traditional sculling boat and its boatman

Treat the traditional Jiangnan sculling boat as the most important individual
moving asset in this work.

Actively seek out reference photographs of real boats from several angles.
Study the structure of the hull, plank joints, bow curves, canopy, pivot of
the sculling oar and the actual movements of the boatman.

I recommend Blender or high-quality procedural geometry for the modeling.

Give particular attention to the following structures.

- A wooden hull with real curvature and thickness.
- A naturally curved bow and stern.
- Plank joints, wood grain, nails and signs of wear.
- Gunwales, crossbeams, the bottom of the hull and the deck structure.
- Dark timber wet with rain.
- A properly constructed canopy of woven bamboo or dark material.
- Wooden seats inside the boat.
- Hemp ropes, mooring posts, buckets and other equipment on board.
- A long wooden sculling oar at the stern with a realistic support.
- Signs of wear, dampness and surface growth at the waterline.

Give the boat a little heave, pitch and roll.

The water surface, sculling action, speed and inertia should influence its
motion.

Create a boatman with natural proportions and realistic anatomy.

Appropriate clothing, a conical bamboo hat, a raincoat and the viewing
distance can help the figure look natural.

Refine his overall silhouette, movement, balance and physical relationship
with the oar.

The boatman’s shoulders, elbows, wrists, waist and knees should move
convincingly.

Give the sculling action a natural power stroke and recovery. Synchronize it
with the boat’s propulsion, the disturbance in the water and the sound of each
stroke.

Avoid stiff, mechanical or weightless human animation.


Camera and first-person experience

Let the player walk through the scene from a genuine first-person viewpoint.

The goal is to evoke walking alone under an umbrella through Suzhou’s old city
early one morning during the plum rains, wearing an action camera or holding a
small wide-angle camera.

Implement the following photographic and motion characteristics.

- Realistic human eye height, about 1.55–1.70 meters.
- A natural, slightly slow walking pace for a rainy day.
- Smooth acceleration, deceleration and stopping with a sense of inertia.
- Very subtle vertical head movement and lateral sway while walking.
- Natural shifts of body weight while climbing or descending the stone bridge.
- Credible tracking of stair height and smooth camera motion.
- The perspective of a wide-angle lens.
- Slight barrel distortion.
- Automatic exposure based on actual HDR scene luminance.
- Natural exposure adaptation from the narrow lane to the open bank.
- Fine film grain and sensor noise.
- Extremely restrained vignetting, chromatic aberration and optical
  scattering.
- Natural highlight compression, shadow detail and cinematic tone mapping.

Optionally add a very small number of transparent raindrops around the edges
of the lens.

They should refract light, slide under gravity, merge and disappear naturally.

Avoid obscuring the main view with drops or turning them into a conspicuous
screen effect.

If you add an umbrella, let its rim enter the top of the frame naturally when
the player looks up. Keep the view as open as possible when looking straight
ahead.

The umbrella should have real geometry, ribs, a curved fabric surface and rain
dripping from the edge.

The sound of drops on the umbrella and the surrounding ambience should change
naturally as the player stands beneath the eaves, under a tree, on the stone
bridge or beside the open canal.

Keep the option to turn off the umbrella and the lens drops.

Minimize camera shake that might induce dizziness, excessive motion blur and
forced changes of viewpoint.

The entire experience should be peaceful, slow and comfortable enough for
extended visits and observation.


Environmental audio and immersion

Sound is one of the core experiences in this work. Give high-quality spatial
environmental audio the attention it deserves.

Use the Web Audio API, Three.js spatial audio or another technology suitable
for real-time browser audio to create a sound environment with realistic
distance, direction, occlusion and variation across space.

Wherever possible, use high-quality field recordings, original generated
sounds or audio licensed for lawful redistribution.

Include the following layers of sound.


1. Continuous background ambience

- The gentle, fine, naturally varying sound of the plum rains.
- An extremely faint hum of the city in the distance.
- Slow water flowing through the canal in the early morning.
- Occasional birdsong.
- A breeze moving through leaves and willow branches.


2. Rain on different materials

- The crisp sound of rain falling on traditional roof tiles.
- The fine patter of drops on leaves.
- Drops tapping on umbrellas and awnings.
- Rain dripping onto stone slabs.
- Runoff from the eaves striking puddles.
- The soft sound of countless fine drops falling into the canal.

Mix these sounds dynamically according to the player’s position, occlusion by
buildings and the materials around them.

When the player steps off an open path and under the eaves, the sound of rain
overhead should change perceptibly and naturally.


3. The sounds of daily life

- Very faint conversation between residents in the distance.
- A wooden door opening and closing.
- Steam escaping from the steamers at the breakfast shop.
- A light clink of bowls and chopsticks.
- Water boiling in a kettle.
- An occasional bicycle bell in the distance.

Keep these sounds sparse enough to preserve the quiet of early morning.


4. First-person footsteps

- Footsteps on wet bluestone.
- A small splash when stepping into a shallow puddle.
- A slightly different footfall on the stone bridge steps.
- Differences between walking on stone, wood and cement.
- A short, natural reverberation between close walls.


5. Spatial sound of the sculling boat

This is the part of the audio system that needs the most refinement.

Let the player hear the faint sound of a wooden oar moving through the water
in the distance before seeing the boat.

As the boat approaches, the player can make out the friction of the oar
against the water, the slight creak of timber in the hull and the bow parting
the water.

As the boat enters the arch, give the sound reflections and reverberation
appropriate to the space under a stone bridge.

As the boat passes beneath the bridge, the sound should move from in front of
the player to below them and then gradually behind them.

When the player turns their head, the sound should retain its correct
direction in world space.

As the boat recedes, the sculling sound gradually fades back into the fine
rain.

Use natural variation, multiple audio samples and random intervals to avoid
obvious short loops.

Play no background music by default.

Let the rain, water, footsteps, wooden oar and sounds of early morning life
come together to set the mood of the whole experience.


Controls and interaction design

Support desktop and mobile browsers.

On desktop, support WASD for walking, mouse dragging or pointer lock for
looking around, arrow keys to adjust the view and suitable walking speed
controls.

On mobile, offer a virtual joystick on the left for movement and touch
dragging on the right to look around.

Include an automatic walk so the player can experience the entire Jiangnan
canal walk without complex controls.

The automatic walk can proceed slowly along a carefully designed path, taking
in the lane, windows, trees, canal and stone bridge naturally.

Pause briefly if appropriate on first seeing the canal.

Gradually slow the pace while climbing the stone arch bridge.

Stop in a suitable place on the crest, facing the direction from which the
sculling boat approaches.

Once the boat passes beneath the bridge, the camera can turn very slowly and
naturally to the other side, following the boat into the distance.

The player can take over manually at any point.

Make sure players exploring freely can also experience the entire scene.

Use sensible boat routes, scheduling in the distance and repeatable events in
the environment so that players who arrive early, arrive late or miss the
first passage still have another chance to watch it.

Avoid spawning, removing or reversing boats in plain sight, or obviously
stopping a boat to wait for the player.

Support the following features.

- Free walking.
- Automatic walking.
- Return to the starting point.
- Pause and resume.
- Fullscreen mode.
- Environmental sound on and off, with volume control.
- Optional umbrella display.
- Optional lens drops.
- Hide the controls.
- An accessibility mode with less camera movement.

Implement reasonable building collisions, stair movement, ground height
tracking, limits at the banks and safeguards to prevent the camera entering
objects.

Keep the interface minimal, quiet and restrained.

Avoid large control panels, complicated heads-up displays, mission prompts,
map markers and other interface elements that would break immersion.


Development process and quality standards

Actively obtain the necessary reference images and make full use of visual
understanding tools to analyze them.

Focus on collecting and studying real photographs and videos of the following.

- The canals and alleys of Pingjiang Road in Suzhou early in the morning.
- Daily life in the old, noncommercial residential neighborhoods of Suzhou.
- Rainy, overcast weather during Suzhou’s plum rain season.
- Traditional whitewashed walls and dark tiled roofs in the Pingjiang Historic
  District.
- Timber frames, roof tiles, rafters, doors, windows and waterside structures
  of Jiangnan houses.
- Suzhou’s ancient stone arch bridges, stone railings and construction beneath
  the arches.
- Stone embankments and waterside landings in Jiangnan water towns.
- Actual materials and reflections of wet bluestone paths.
- Weathering of white walls after long exposure to rain and damp air.
- Weeping willows, camphor trees and plants in Jiangnan courtyards.
- Ripples from fine rain falling into the canal.
- Actual reflections of buildings in canal water on rainy, overcast days.
- Hull construction of traditional Jiangnan sculling boats.
- The real movements of a boatman working a sculling oar.
- Changes in the water as a wooden boat passes beneath a stone arch bridge.
- First-person photography and environmental sound on walks in the rain.

Actually analyze the scale of objects, architectural proportions, material
characteristics, direction of light, color relationships, atmospheric
perspective, reflection strength, water dynamics, human movement and details
of daily life in the references.

Avoid modeling solely from a subjective impression of Jiangnan water towns.

Make full use of subagents. Divide the work sensibly and carry out the
following tasks in parallel.

1. Rendering foundations, the HDR pipeline, global illumination, indirect
   light and bounce light.
2. Traditional Suzhou houses, whitewashed walls and dark tiles, wooden windows
   and doors, and building layout.
3. Canal terrain, stone embankments, waterfront steps and an ancient stone
   arch bridge.
4. Original materials and texture generation for bluestone slabs, white walls,
   grey brick, roof tiles, timber and moss.
5. A high-quality real-time water shader, planar reflections, refraction and
   water depth.
6. Rain rings, GPU water wave simulation, hull wakes and water interactions.
7. A 3D traditional sculling boat, modeling the boatman, skeletal animation
   and sculling motion.
8. Continuous rain, drips from the eaves, splashes, standing water and
   movement in the environment.
9. Camphor trees, willows, vines, potted plants and a wind field for
   vegetation.
10. Everyday props, the breakfast shop, steamers, an old bicycle and
    residential details.
11. Morning mist, atmospheric scattering, the rainy sky and early morning
    lighting.
12. The first-person camera, walking collisions, the automatic walk and
    post-processing.
13. Ambient sounds, rain, oar strokes, footsteps and a spatial audio system.
14. Performance optimization, browser verification, visual review and
    consistency of the art direction.

All subtasks must share world coordinates, real physical scale, lighting
parameters, material standards and art direction.

Integrate, run and check modules throughout development to avoid obvious
visual inconsistencies when merging everything at the end.


Browser testing and iterative look development

Please go beyond writing the code.

Actually launch the scene in a browser. Walk, turn, approach buildings, climb
and descend the stone bridge, look at the water and follow the boat from a
true first-person viewpoint.

Take screenshots from multiple angles and use visual understanding tools to
analyze each round of results.

At a minimum, examine these views closely.

1. First-person view from the start of the whitewashed lane.
2. Rain streaks, wall cracks, stone and moss up close.
3. Looking up at tiles, eaves, dripping water and the narrow strip of sky.
4. The moment the canal first appears at the end of the alley.
5. The full composition of waterfront buildings upon leaving the lane.
6. Wet bluestone and puddle reflections at close range.
7. Warm light, steam and everyday details close to the breakfast shop.
8. Raindrops striking the water seen closely from the bank.
9. Looking up at the structure from the foot of the stone bridge.
10. The canal fading into the mist as seen from the crest.
11. The sculling boat first emerging from the morning mist.
12. The boat approaching as reflections gradually break up.
13. The instant the bow enters the arch.
14. Looking down on the canopy and the boatman’s sculling action.
15. Turning to watch the boat come out on the far side of the bridge.
16. The boat receding and its waves gradually dissipating.
17. Looking back from the opposite landing at the entire bridge and its
    reflection.
18. Waterside steps, underwater structures and floating leaves up close.

In particular, arrange screenshots 10 through 16 together in sequence.

Actually record or continuously observe the entire passage of the boat as it
appears in the distance, approaches the bridge, passes under the arch and
gradually recedes.

Check that boat movement, the boatman’s action, surface reflections, the wake,
occlusion by the arch, environmental sound, mist and camera movement work
together.

Actively identify and repeatedly correct the following problems.

- Distorted architectural proportions and human scale.
- Plaster walls that are too white, too flat or lacking in genuine texture.
- Traditional tiles without thickness, detail or realistic overlap.
- Overly regular building arrangements that look like duplicated models.
- Implausible bridge construction or unrealistic step heights.
- Failure to show where the stone banks meet the water.
- Paving that looks like plastic, metal or a perfectly smooth mirror.
- Rain streaks that are too thick, too dense or look like screen noise.
- Rain passing through eaves and buildings.
- Water resembling glass, jelly, plastic or a tropical sea.
- Missing, jittering or incorrectly flipped reflections, or broken edges.
- Oversized, repetitive ripples or a lack of realistic dissipation.
- Boats that seem to hover above the water.
- Wakes that do not match the boat’s direction of travel.
- Stiff sculling, an implausible center of gravity or clipping hands and feet.
- The hull or boatman clipping through the arch.
- Vegetation that looks like repeated paper cutouts.
- Overexposure, underexposure or missing indirect light.
- Fog that is too dense, too white or lacking in spatial depth.
- Obvious loops or incorrect positioning of environmental sounds.
- The unnatural look of computer graphics and obvious traces of procedural
  generation.

Compare the work repeatedly against real photographs of Jiangnan water towns.
Keep developing the look, adjusting materials and lighting, improving the
water and animation and refining the spatial composition.

Continue until the image as a whole has a highly convincing photographic
quality.


Performance and engineering requirements

Make sure the entire scene runs in real time in modern browsers.

Make full use of Three.js, WebGL 2, WebGPU or real-time graphics technologies
suitable for modern browsers.

Use any of the following techniques where they fit the actual needs of the
project.

- Half-float HDR render targets.
- Custom GLSL shaders.
- Path-traced light baking.
- Irradiance probes and lightmaps.
- Real-time planar reflections.
- Screen-space reflections and contact shadows.
- GPU height-field water simulation.
- GPU particles and instanced rain.
- Procedural materials and multilayer normal blending.
- Depth-aware water refraction.
- Dynamic adjustment of reflection resolution.
- Volumetric fog and height fog.
- Instanced rendering and geometry batching.
- Levels of detail and frustum culling.
- Occlusion culling and texture compression.
- Adaptive rendering resolution.
- Spatial audio using the Web Audio API.

Focus on the performance challenges of running highly detailed traditional
tile geometry, complex vegetation, real-time water reflections, large numbers
of rain particles, moving boats and water simulation together.

Prioritize a high-quality desktop experience while providing suitable quality
adjustments for mobile devices.

Actually record runtime frame rate, draw calls, triangle counts, texture asset
sizes, loading time and the main performance bottlenecks.

Target optimizations based on the measurements.

If the development environment only supports software WebGL, clearly
distinguish software rendering results from real hardware performance. Avoid
unverified frame rate promises.

Use original procedural geometry, original materials and resources that can
lawfully be distributed in a public open-source project wherever possible.

If using Blender or other external tools for complex assets, retain editable
source files, generation scripts, construction notes and optimized runtime
assets.

Provide complete runnable project code, the project structure, startup
instructions, asset generation instructions and the necessary technical
documentation.

If developing inside the existing threejs-x-space project, follow its current
AGENTS.md, design guidance, asset guidance, package structure and GitHub Pages
deployment requirements.

First read and study the completed experiences After Rain, set in a Japanese
alley after rain, and the old lanes of the mountain city of Chongqing.

Reuse the proven techniques for HDR rendering, global illumination, wet
materials, reflections, first-person controls, automatic exposure,
post-processing and environmental audio.

For the Suzhou canal, focus new development on high-quality water, dynamic
ripples, continuous rain, traditional architecture, sculling boat motion and
spatial audio.

Keep this experience as a separate new scene and showcase it through the
project’s existing Portal.

Avoid affecting the other completed experiences.

Save the entire original creative prompt, technical implementation notes, key
rendering parameters, asset generation procedures and reproduction
instructions in an appropriate project documentation directory.

When finished, run all project checks and actually verify desktop, mobile, the
production build and browser interaction.

Provide high-definition screenshots from several viewpoints and a real-time
rendered video preview showing the full walk and the passage of the sculling
boat.


Final artistic goal

Always remember that the aim is a quiet, subtle, lifelike East Asian aesthetic
experience where people will want to stay a long time.

Six in the morning.

Suzhou is still half asleep.

The sky is a soft blue-grey.

It has rained all night. It is still raining.

The player walks alone under an umbrella along a narrow lane between white
walls.

The rain has washed the bluestone underfoot to a shine.

Water falls from the eaves, drop by drop.

Thick moss grows in the corners of the walls.

A few morning birds call in the distance.

Turn the corner at the end of the lane.

A quiet canal comes into view.

White walls, dark tiles, wooden windows, green trees and a single warm yellow
light still burning are all reflected in the inky green water.

The fine rain draws one little ring after another on the surface.

The player walks slowly along the bank.

They pass a breakfast shop that has just opened for the day.

White steam rises slowly from bamboo steamers.

Then they climb a stone arch bridge that has stood for centuries.

At the crest of the bridge, they stand still.

In the distance the canal disappears into a thin morning mist.

All around is quiet.

Suddenly, far away, the sound of a wooden oar stirring the water.

A little wooden boat slowly emerges from the misty rain.

The boatman stands at the stern in a conical hat, slowly working the oar in
his hands.

The bow gently parts the surface.

The entire old Jiangnan street reflected in the canal breaks apart, little by
little, with the ripples.

The wooden boat draws closer and closer.

It passes slowly under the arch beneath the player’s feet.

The sound of the oar echoes briefly and naturally under the bridge.

The player turns around.

They watch the little boat emerge on the other side, drift slowly away and
finally disappear into the distant rain and mist.

The ripples left behind by the boat gradually subside.

The canal once again reflects the white walls and dark tiles of both banks.

All that remains is the sound of fine rain falling on the umbrella.

The player stands quietly on the bridge.

No tasks.

No countdown.

No destination to reach.

Make people want to stop here and do nothing, simply listen to the rain, watch
the water and feel time pass slowly.

Make this virtual Suzhou a place they will still want to open again on some
quiet evening and walk through alone, even after many visits.
```

</details>
