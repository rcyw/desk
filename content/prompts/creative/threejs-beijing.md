---
title: 1992 年北京胡同的初雪
tags: [Three.js]
description: 《北平·初雪》里，骑车人擦身而过，车铃声渐渐远了。绕过影壁，橘猫从石阶上跳下来，在雪地里踩出一串小梅花。
lang: zh-CN
publishedAt: '2026-12-27'
sources:
  - label: Beiping — First Snow · 中文提示词原稿
  - label: Beiping — First Snow · 项目手录存档
    url: https://github.com/cofy-x/threejs-x-space/blob/31983c3bf76efacaaa3edb9c8c5673c9fe99b0eb/packages/experience-beijing/docs/original-prompt.txt
    revision: 31983c3
  - label: threejs-x-space · 加入北京场景前的工程
    url: https://github.com/cofy-x/threejs-x-space/tree/d687a87ad79496f7da34c230a99b317730a04aa3
    revision: d687a87
  - label: Beiping — First Snow · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/31983c3bf76efacaaa3edb9c8c5673c9fe99b0eb/apps/portal/public/beijing.webp
    revision: 31983c3
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/31983c3bf76efacaaa3edb9c8c5673c9fe99b0eb/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/31983c3bf76efacaaa3edb9c8c5673c9fe99b0eb/apps/portal/public/beijing.webp" width="1440" height="810" decoding="async" referrerpolicy="no-referrer" alt="北京胡同里正下着雪。老槐树旁的路灯照亮了脚印和车辙，一辆带车篮的自行车靠在右侧灰砖墙边。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/beijing) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/31983c3bf76efacaaa3edb9c8c5673c9fe99b0eb/packages/experience-beijing) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/31983c3bf76efacaaa3edb9c8c5673c9fe99b0eb/packages/experience-beijing/README.md) · [English](#english)

点开扬声器，按空格键或点「Auto walk」回家。走进正房，等视线停在窗前，用鼠标或手指在雾气上擦出一个圈。退后一步，透过这个圈找找院里的柿子树。

想从零复刻，可以从[加入北京场景前的工程](https://github.com/cofy-x/threejs-x-space/tree/d687a87ad79496f7da34c230a99b317730a04aa3)开始。这个版本保留了原稿提到的五个街巷案例。把下方整段提示词交给能写代码、操作浏览器的 Agent。验收时，把第 11 至 21 个机位的截图排在一起，看看推门后第一眼能看见什么，又是在哪一步才看清整个院子。

## 原始提示词

```text
请使用 Three.js，采用支持 HDR 的全局光照（间接光、反弹光），用完整代码在浏览器中实现一个尽可能逼真、令人印象深刻、可实时运行的 3D 场景。

请将视觉质量尽可能推向浏览器实时渲染的极限，追求接近真实摄影、电影级环境美术以及 AAA 级写实游戏场景的表现力。

请特别注重真实的冬季自然光照、持续降雪、动态积雪、雪地交互、传统中式建筑、室内外冷暖光照变化、年代生活细节、体积烟雾以及具有情绪感染力的空间叙事。

整个场景应该让人产生一种强烈的时间穿越感。

仿佛真的回到了20世纪90年代初的北京，在一个下着初雪的冬日傍晚，独自穿过老胡同，推开一扇熟悉的院门，回到一座温暖的四合院中。

【场景与主题】

场景设定为1992年初冬，中国北京。

时间大约是下午四点半。

北京正在下一场入冬以来的第一场雪。

天空覆盖着厚厚的灰蓝色云层。

白天最后一点自然光正在逐渐消失，远处的天空仍然保留着极其微弱的暖灰色余晖。

空气寒冷、清澈、安静。

雪已经下了一段时间，胡同地面、传统建筑屋顶、院墙顶部、树枝、自行车、石墩和居民门口的生活物件上都积累了一层薄薄的白雪。

雪花仍然在缓慢飘落。

请参考北京东城区、西城区、什刹海、鼓楼附近、东四、北锣鼓巷及其他尚未被大规模商业化改造的北京传统胡同与居民四合院。

同时主动参考20世纪80年代末至90年代初真实的北京冬季生活摄影、家庭录像、街道纪录影像和四合院建筑资料。

设计一片具有真实历史年代感、浓厚北京地域特色和普通居民生活气息的老城区。

整个场景由几条宽窄不一的胡同、灰砖院墙、传统院门、低矮瓦房、居民院落、小型副食店、临街早点铺以及一座可以真正进入和探索的传统四合院组成。

胡同两侧是连续延伸的灰色砖墙和传统民居。

黑灰色的屋瓦上覆盖着白雪。

朱红色、暗绿色和深褐色的木门分布在院墙之间。

部分院门前停放着老式自行车，门口摆放着蜂窝煤、木柴、旧木箱、搪瓷盆和冬储大白菜。

高大的老槐树、老枣树和白杨树从院墙后方伸出，已经落光叶子的枝条上附着细微积雪。

头顶架设着老式水泥电线杆、路灯、广播喇叭和交错的电线。

远处的居民屋顶上升起缓慢飘散的炊烟。

一盏盏暖黄色的老式路灯刚刚亮起。

透过结着水雾的玻璃窗，可以隐约看到居民正在准备晚饭。

请营造一种寒冷、安静、真实、朴素、充满人情味，同时具有强烈冬日记忆的北京老城氛围。

整个场景需要拥有自然丰富的灰、白、蓝、褐色层次，以及少量极具视觉感染力的朱红色、柿子橙色和室内暖黄色。

请避免过度商业化的古街、整齐翻新的仿古建筑、旅游景区式装饰和大量节庆元素。

这是普通北京居民生活中的一个冬日傍晚。

【历史年代与美术方向】

场景严格设定在1992年前后的北京老城区。

作品标题中的“北平”作为文学性的名称使用，场景中的实际地名、门牌、报纸与生活文字应当符合当时北京的真实历史背景。

请主动研究这一时期北京普通居民的居住环境、穿着方式、交通工具、生活习惯、取暖方式、家庭用品和建筑维护状态。

请表现20世纪90年代初北京老城中传统建筑与现代生活设施共同存在的历史特征。

一些四合院经过了几十年的使用和改造。

院内可能存在居民自行搭建的小厨房、简易棚屋、木质储物间和临时雨棚。

部分传统木窗已经安装玻璃。

部分房屋使用老式钢窗与木窗混合的结构。

建筑墙面经过多次修补，呈现不同年代的砖块、砂浆与涂料。

居民仍然大量使用自行车、蜂窝煤炉、搪瓷器皿、木质家具、老式电视机和热水瓶。

请避免出现智能手机、液晶电视、现代共享单车、二维码、现代快递柜、现代商业连锁品牌、LED 广告屏和明显属于21世纪的物品。

请避免将整个场景制作成清代影视城。

保留传统建筑在现代生活中被不断使用、修缮与改造后形成的复杂性。

请让场景中的每一件物品都具有可信的年代、使用逻辑和空间关系。

整体色彩可以参考1990年代真实生活摄影与胶片影像。

保留冬季自然环境中的冷色调、白色积雪的丰富层次、灰砖墙体的微妙颜色差异和室内灯光的温暖。

避免使用统一的褐色怀旧滤镜、过度褪色以及刻意营造年代感的厚重后期处理。

【核心体验与空间叙事】

请将整个场景设计成一段连续、完整、可以自由探索的第一人称归家体验。

建议主要步行路线长度约为100–150米。

场景中至少包含一条具有纵深感的北京主胡同、一条更加狭窄的支胡同、一个生活气息浓厚的小型街角、一座完整的四合院以及可以真正进入的室内空间。

请重点表现从室外寒冷环境进入温暖家庭空间的完整过程。

整个体验应当具有自然的光照变化、声音变化、空间变化与情绪递进。

第一阶段 —— 初雪中的北京老胡同

玩家出生在一条宽度约为3–5米的北京老胡同入口处。

视野前方是一条被薄雪覆盖、向远处缓慢延伸的街道。

两侧是高大的灰砖院墙、传统屋顶和深色木门。

一侧有一棵巨大的老槐树，粗壮的树干从墙角向上延伸，落光叶子的树枝覆盖着薄薄的积雪。

天空处于傍晚清冷的灰蓝色状态。

雪花从空中缓慢落下。

近距离可以看到较大的雪花。

远处雪花与逐渐增强的空气透视共同形成柔和的冬日纵深感。

地面上已经存在一些自行车轮胎印、行人脚印和被清扫过的区域。

部分背阴区域仍然覆盖着完整、松软、没有被踩踏过的积雪。

一盏暖黄色的老式路灯在前方亮起。

灯光照亮从上方落下的雪花，在地面形成柔和的暖色光斑。

一辆老式自行车靠在灰砖墙边，车座、横梁、后座和车篮上都覆盖着不同厚度的雪。

远处可以听到自行车铃声、微弱的风声和居民生活的声音。

请将这一机位设计为具有强烈冬日摄影感的开场画面。

让玩家在进入场景的第一秒就能够感受到北京老胡同的寒冷、宁静和真实空间尺度。

第二阶段 —— 沿着雪中的胡同行走

玩家开始沿胡同向前行走。

脚下的积雪随着每一次脚步产生压实、凹陷和新的脚印。

脚步声根据踩到的新雪、压实的积雪、裸露水泥地面和薄冰区域发生变化。

玩家经过一扇扇不同状态的老院门。

有的门紧闭着。

有的门微微敞开，可以透过门缝看到院内的自行车、花盆、雪地与屋顶。

一些院门旁边贴着已经褪色的旧春联和残留的红纸。

部分居民刚刚将门口的积雪扫到墙边，露出湿润的水泥地面和扫帚留下的弧形痕迹。

沿途可以看到居民储存的冬季蔬菜、整齐码放的蜂窝煤、盖着帆布的杂物、废旧木箱和煤球夹。

一位穿着深色棉大衣、戴着冬季帽子和手套的居民，骑着一辆老式二八自行车从远处缓缓驶来。

自行车轮胎压过薄雪，在地面留下连续、具有真实宽度和方向的轮胎痕迹。

他靠近玩家时轻轻按响自行车铃。

经过之后，车轮碾压积雪的声音逐渐远去。

请重点打磨自行车轮胎与雪面的接触关系、人物的冬季服装、呼吸白雾、自然骑行动作和车轮留下的动态痕迹。

第三阶段 —— 胡同口的冬日生活

玩家来到一个相对开阔的胡同交叉口。

这里有一家老式国营副食店、一间规模很小的街边早点铺，以及一个正在营业的烤红薯摊。

副食店门口悬挂着具有年代感的手写招牌。

玻璃橱窗上有一层水雾。

透过局部透明区域可以看到店内的木质货架、玻璃柜台、糖果罐、暖水瓶、纸质包装和老式机械秤。

一辆装满冬储蔬菜的老式三轮车停在旁边。

请重点制作烤红薯摊。

一只使用旧铁桶改造的烤炉摆放在街角。

炉体表面具有反复高温使用留下的氧化、锈迹、煤灰和烟熏痕迹。

上方摆放着几块烤好的红薯。

摊主戴着棉帽、穿着厚厚的棉袄，偶尔打开炉门检查红薯。

打开炉门时可以看到内部微弱的橙红色炭火。

暖色光短暂照亮附近的手套、铁桶和地面积雪。

烤炉周围升起缓慢飘散的白色蒸汽。

热空气与寒冷空气相遇，在周围形成自然的水汽变化。

远处偶尔传来一声具有老北京生活特色的叫卖声。

请让这个区域成为整个寒冷胡同中第一个明显具有温度的生活空间。

可以允许玩家靠近烤炉，观察红薯表面的焦糖化纹理、蒸汽和炉火。

第四阶段 —— 进入熟悉的支胡同

离开街角后，玩家转入一条更加狭窄、更加安静的支胡同。

两侧建筑距离更近，部分位置宽度只有1.5–2.5米。

这里的风声逐渐减弱。

远处的街道声音被建筑遮挡。

头顶是错综复杂的电线、伸出的屋檐和覆盖着薄雪的树枝。

一侧的墙面可以看到淡淡的室内暖光。

雪地上出现了一串小型动物留下的脚印。

这些脚印沿着墙边延伸，经过几个花盆和堆放木柴的角落，最终通向一扇朱红色院门附近。

远处烟囱升起的炊烟从院墙上方飘过。

空气逐渐变暗。

灰蓝色天空环境光与暖黄色路灯之间的色温对比变得更加明显。

请设计一个稍微曲折的空间布局。

在玩家靠近目标院门以前，无法直接看到完整的四合院内部。

只能够通过屋檐、树枝、烟囱、门缝和窗户灯光感受到有人在家中等待。

第五阶段 —— 推开朱红色院门

这是整个作品第一个最重要的空间转折。

玩家来到一扇具有真实北京四合院特色的朱红色木门前。

请投入大量精力打磨这扇院门。

门楼具有真实的灰瓦屋顶、木质梁架、砖砌墙体和石质门框。

门前有一对经过长期使用、表面磨损的门墩。

门槛略高，石阶边缘已经变得圆润。

门扇由厚重木板构成，朱红色油漆经过几十年的使用，局部已经褪色、开裂和脱落。

金属门环与门钉表面具有暗沉的铜色和磨损痕迹。

门牌上可以看到符合当时北京旧城区风格的胡同名称与门牌号码。

门楼顶部覆盖着薄薄的白雪。

门轴、门框、门墩和石阶之间形成自然的积雪与遮挡关系。

门缝中隐约透出微弱的光线。

当玩家靠近时，提供非常简洁的开门交互。

玩家可以亲自推开院门。

请为门扇制作真实的旋转支点、质量感、转动惯性和阻尼。

门环可以随着木门运动产生微小摆动与金属碰撞声。

沉重的木门缓慢向内打开。

门轴发出具有年代感的木质摩擦与轻微吱呀声。

门框或门扇边缘附着的少量积雪因为振动自然脱落。

冷空气中的雪花从门口缓缓飘入。

门后首先出现的是一面具有传统砖雕装饰的影壁。

请保留真实北京四合院入口的空间结构。

影壁遮挡了直接看向院落深处的视线。

玩家需要跨过门槛，进入门道，再绕过影壁。

在这个过程中，远处胡同中的风声与街道噪声逐渐被墙体阻隔。

来自院落内部的生活声音逐渐变得清晰。

第六阶段 —— 初雪覆盖的四合院

这是整个作品最重要的视觉高潮。

当玩家绕过最后一段影壁，走出狭窄的门道时，一座完整的、被初雪覆盖的北京四合院突然出现在眼前。

请为这一刻精心设计建筑布局、视线高度、空间遮挡、色彩关系、光照与构图。

院落中央是一片被薄雪覆盖的平坦地面。

正房、东西厢房、倒座房、院墙与游廊围合出具有真实尺度的传统院落空间。

深灰色屋顶上覆盖着洁白的积雪。

屋檐下方露出深褐色的木质椽子和梁架。

朱红色或暗绿色的木柱、门窗与灰色砖墙形成具有年代感的色彩关系。

院子中央偏一侧有一棵生长了几十年的老柿子树。

树叶已经完全落尽。

粗壮、略微扭曲的树干向上伸展，复杂的枝条在灰蓝色冬季天空前形成优美的剪影。

树枝顶部附着着细微积雪。

枝头仍然零星挂着几颗成熟的红橙色柿子。

部分柿子顶部落着一小层白雪。

红色柿子应当成为整个灰白色冬日院落中非常具有感染力的细小色彩焦点。

正房的几扇窗户中透出暖黄色灯光。

玻璃窗上有水汽和少量结霜。

窗内可以看到正在活动的人物轮廓。

屋顶烟囱中缓缓升起白色炊烟。

厨房附近有蒸汽从窗户缝隙中飘出。

屋檐下挂着几串干辣椒、几头大蒜和少量晾晒的玉米。

墙边停着一辆自行车，摆放着几只旧陶瓷花盆、水缸、扫帚、竹篮、木凳和冬季生活用品。

雪花仍然在安静地飘落。

院子里有些位置已经被扫过。

正房与厨房之间存在几行反复走过的脚印。

树下的积雪仍然保留着非常完整、柔软的表面。

请让玩家站在这个位置时，能够同时看到寒冷的冬季天空、被白雪覆盖的屋顶、鲜红的柿子、温暖的室内灯光和缓慢飘动的炊烟。

请特别强调这个院落的宁静、温度、生活气息和归属感。

请将这一机位打磨到可以直接作为一张高质量电影剧照或摄影作品的程度。

第七阶段 —— 雪地上的橘猫

当玩家进入院落后，一只生活在这里的中华田园橘猫从屋檐下探出头来。

它最初停留在相对干燥的石阶上，观察刚刚进入院落的玩家。

耳朵轻微转动，尾巴缓慢摆动。

随后，它跳下台阶，踩进柔软的积雪中。

请制作具有真实解剖比例、自然毛发表现和可信骨骼动画的猫。

重点表现以下行为。
- 自然的站立、坐下和抬头观察。
- 耳朵对附近声音产生轻微反应。
- 尾巴具有自然的惯性与弯曲。
- 行走时肩胛骨、脊柱和四肢的协调运动。
- 前爪与后爪交替接触地面。
- 踩进松软积雪时轻微抬高脚部。
- 停下来甩动脚掌上的雪。
- 靠近玩家后偶尔发出轻微叫声。
- 从院落中央跑向温暖的房门。
- 最终回到屋檐下、门槛旁或室内暖和的位置。
当橘猫经过积雪区域时，应当留下与真实脚掌大小、朝向和步态一致的猫爪印。

请确保脚印来自实际足部接触位置。

部分后爪可以踩入前爪已经形成的印记中。

玩家可以蹲下或者低头近距离观察这些猫爪印。

持续降雪会逐渐覆盖比较早留下的痕迹。

请避免猫像滑动的玩具模型、机械循环动画或没有重量的装饰物。

如果使用 Blender 等工具制作猫的模型、骨骼和动画，请保留完整可编辑源文件、动画与导出流程。

第八阶段 —— 屋里有人在等你

这是整个作品最重要的情感高潮。

当玩家慢慢走向四合院正房时，屋内逐渐传来更加清晰的生活声音。

可以听到锅中水沸腾的声音、碗筷碰撞声、老式电视机中模糊的人声，以及有人在屋里走动的声音。

透过水雾覆盖的窗户，可以看到模糊的人物轮廓正在靠近房门。

随后，房门从里面打开。

厚厚的棉门帘被轻轻掀起。

温暖的室内灯光沿着门口向外照射，在原本冷蓝色的积雪上形成一块逐渐展开的暖黄色光斑。

室内暖空气与外部寒冷空气相遇，产生轻微、短暂的水汽。

一位穿着普通冬季居家服装的家庭成员出现在门口。

可以是一位年长的母亲或祖母。

她自然地看向玩家。

用温暖、朴素、带有北京口音的普通话说一句。

“回来啦？快进屋，饺子刚出锅儿！”

随后，她转身回到屋内，让出进门的位置。

请让整个过程自然、克制、具有真实生活感。

避免夸张的表情、戏剧化的运镜、动画式表演与刻意煽情的背景音乐。

人物只需要具有少量但足够自然的动作。

请重点打磨人物在门框中的轮廓、掀起门帘的手部动作、衣物褶皱、身体重心、嘴部与声音的基本同步，以及室内灯光对人物边缘和积雪的影响。

如果实时人物面部表现难以达到理想质量，可以通过自然的门帘遮挡、逆光轮廓与合适的观看距离控制人物可见程度。

优先保证整个生活瞬间自然可信。

玩家可以自主决定是否进入房间。

请不要通过强制镜头切换、黑屏、传送或预渲染视频完成这一过程。

第九阶段 —— 进入温暖的家

玩家跨过门槛，进入真正可以自由探索的室内空间。

请重点表现从寒冷雪地进入温暖房间时的光照、曝光、声音和空间感变化。

当玩家进入室内后，外面的风声和雪地环境声受到明显衰减。

室内的炉火、电视机、沸水、碗筷与居民交谈声变得更加清晰。

室内采用具有20世纪90年代北京普通家庭特征的陈设。

房间的墙壁可以是白色石灰墙，上部具有少量烟熏痕迹，下半部分刷有浅绿色或浅蓝色墙裙。

天花板悬挂一盏带有简单灯罩的暖黄色白炽灯。

靠近墙边摆放着一台老式显像管电视机。

电视机上方铺有针织防尘布。

旁边是一座深褐色木质组合柜。

玻璃柜门内部可以看到整齐摆放的茶杯、酒杯、搪瓷器皿、奖状和一些家庭纪念物。

墙上挂着符合1992年年代背景的纸质挂历、全家福相框和老式挂钟。

房间中央摆放着一张木质饭桌。

桌上有几盘刚刚出锅的饺子、一碟醋、一小碗蒜泥、几双筷子、搪瓷盘和热气腾腾的饭菜。

饺子和热水杯上方升起细微、不断变化的蒸汽。

房间一侧有正在工作的老式取暖炉及其排烟管道，或者符合该家庭实际情况的暖气片。

炉子上放着一只老式铝制水壶。

旁边摆放着竹壳热水瓶、搪瓷茶缸、煤夹、火钩和其他冬季生活用品。

靠墙处有一张铺着厚棉被的木床或沙发。

椅背上挂着一件刚刚脱下的棉大衣。

墙角放着一双旧棉鞋。

窗户外仍然能够看到被雪覆盖的院子、柿子树和对面厢房的灯光。

请将室内打造成一个真实、温暖、有人居住的家庭空间。

保持自然的尺度与空间层次。

请让每一件物品都拥有能够被近距离观察的材质细节。

第十阶段 —— 擦开玻璃窗上的水雾

这是整个作品最重要的可交互视觉细节之一。

玩家可以走到室内的一扇老式木框玻璃窗前。

由于室内外温差，玻璃内侧形成了明显的凝结水雾。

部分边缘区域存在细小的水珠、流动水痕和轻微冰花。

窗外的院落、柿子树、屋檐、雪花和路灯通过水雾呈现柔和、模糊、具有折射变化的视觉效果。

玩家可以使用鼠标拖动或者触摸屏手指，在玻璃上擦去水雾。

请实现真实的局部擦拭交互。

擦拭经过的位置变得透明。

边缘形成自然的不规则水汽与小水珠聚集。

不同的擦拭速度、路径与重复次数产生不同的清晰程度。

玩家可以在玻璃上画一个圆、写一个字或者随意擦出一小片透明区域。

透过这片区域，可以清晰看到窗外仍然在下雪的四合院。

一只橘猫可能正在窗外的石阶上休息。

柿子树枝头仍然挂着几颗红色的柿子。

院子里还保留着玩家刚刚走过的脚印。

随着时间流逝，被擦开的区域逐渐重新凝结水雾。

请通过玻璃局部 UV 坐标、动态遮罩、Render Target、扩散模拟、法线扰动与屏幕空间折射等技术实现。

必须保证水雾与擦拭痕迹真实附着在窗户表面。

当玩家改变位置、转动视角、后退或重新靠近玻璃时，擦拭痕迹保持正确的三维空间关系。

请避免使用一张固定在摄像机前方的二维模糊遮罩。

请让这一交互拥有足够自然的触感、视觉反馈与情绪感染力。

玩家可以站在温暖的房间中，通过自己亲手擦开的玻璃，看着外面的雪继续落下。

【北京四合院与传统建筑细节】

请认真研究北京传统四合院的真实建筑结构、空间尺度、材料与历史形制。

请根据普通居民实际使用的院落规模进行合理设计。

核心四合院可以采用经过居民生活改造的小型或中型传统院落。

请尽可能表现以下建筑元素。
- 传统北京灰砖院墙。
- 具有真实厚度与排列规律的灰色小青瓦屋顶。
- 硬山式或符合建筑参考的传统屋顶结构。
- 屋脊、瓦当、滴水瓦和檐口。
- 木质椽子、梁架、檩条和承重柱。
- 具有真实连接关系的传统木构件。
- 砖雕、影壁和局部装饰性砖砌构件。
- 具有真实体积的朱红色院门。
- 石质门槛、门墩、门框与台阶。
- 铜制或铁制门环。
- 传统木质插销、门锁与门轴。
- 院落中的正房、厢房、倒座房和辅助建筑。
- 具有自然磨损的木质游廊。
- 传统木格窗和后期安装的玻璃。
- 多次粉刷后产生的漆面开裂与脱落。
- 窗台、窗框、窗扇的真实厚度。
- 厨房烟囱与排烟管道。
- 居民后期搭建的简易储物间和棚屋。
- 院内的石板、方砖、水泥与不同年代的修补区域。
- 外墙上的电线、电表、水管和照明设施。
- 屋顶旧式电视天线。
请注意北京传统建筑与江南传统建筑在屋顶形式、砖瓦颜色、建筑尺度、墙体结构和空间布局上的区别。

请避免将四合院建成宫殿、王府、旅游景区或过于华丽的古代建筑。

这是一座普通家庭长期生活的住宅。

请让每个建筑构件具有合理的受力关系、尺度、接缝、厚度和使用痕迹。

积雪需要与真实的建筑结构相互作用。

屋檐、瓦片、墙顶、窗台、门框和院门顶部应该形成不同形态与厚度的积雪。

【持续降雪系统】

降雪与积雪是本次作品最核心的技术与美术任务之一。

请投入大量精力开发具有真实物理特征的三维降雪系统。

本次场景表现冬季初雪，雪花较为轻柔，部分雪花因为湿度而形成较大的雪团。

请避免使用简单的白色圆点、固定平面雪花图片或覆盖在屏幕上的二维降雪视频。

请根据观察距离建立分层降雪系统。

一、近距离雪花
- 具有不同尺寸和形状的自然雪花。
- 部分雪花具有能够被近距离辨认的冰晶轮廓。
- 雪花在空气中产生自然的旋转与翻滚。
- 不同大小的雪花具有不同的下降速度。
- 不规则的横向漂移和空气阻力。
- 靠近摄像机时产生自然的景深与运动变化。
- 雪花被老式路灯和室内暖光局部照亮。
- 经过暗色背景时具有清晰的轮廓。

二、中距离降雪
- 具有真实三维深度的密集雪花。
- 受到空间风场影响的局部飘动。
- 建筑墙角附近形成轻微的回旋与风向变化。
- 雪花经过树枝、建筑和人行区域时具有正确遮挡。
- 路灯下方形成层次丰富、方向自然的降雪光柱。
三、远距离降雪
- 更加细微且密集的降雪表现。
- 随着距离逐渐降低对比度。
- 与冬季空气透视和环境雾自然融合。
- 避免远处雪花产生明显像素闪烁。
请采用 GPU 粒子、实例化技术、空间分区、深度遮挡、风场采样及适当的碰撞检测。

降雪区域需要覆盖整个能够自由探索的场景。

请确保雪花不会大规模穿过建筑屋顶、屋檐、门洞、室内天花板和实体物体。

当玩家进入室内后，室内不应该继续出现室外雪花。

当玩家从窗户向外观察时，仍然能够看到真实连续的降雪。

【积雪模拟与雪地交互】

请重点开发真正具有空间关系和交互能力的积雪系统。

请避免简单地将整个地面、屋顶和物体表面统一替换成白色材质。

请根据以下因素计算或近似积雪分布。
- 表面法线与朝向。
- 建筑和其他物体的遮挡关系。
- 屋檐保护区域。
- 物体表面的坡度。
- 风向与局部风力。
- 地面凹陷和物体边缘。
- 长期背阴区域。
- 热源与室内外温度差异。
- 居民已经清扫过的区域。
- 行人、动物与车辆经过的痕迹。
请表现初雪环境中的丰富表面差异。

积雪厚度可以主要控制在约1–4厘米，并在背风墙角、屋顶沟槽和堆积区域出现更厚的局部积雪。

需要保留真实厚度、空气感和柔软的积雪轮廓。

一、屋顶与物体积雪
- 屋瓦顶部形成连续但略微起伏的白雪。
- 瓦片沟槽中形成更加厚实的积雪。
- 屋檐边缘具有自然、略微不规则的雪层边界。
- 墙顶积雪具有真实的厚度与圆润边缘。
- 树枝上方形成方向正确的附着雪层。
- 自行车坐垫、横梁和车篮上形成局部积雪。
- 石墩、花盆、木柴、水缸和窗台表面形成自然积雪。
- 竹竿、电线和较细物体上形成合理的薄雪。
- 垂直墙面只在合理的凹槽、凸起和风吹附着位置保留少量雪。
请针对近距离重要物体使用真实几何积雪、局部网格生成、位移贴图或其他具有厚度感的方案。

避免所有物体仅通过表面法线方向简单染白。

二、动态脚印系统

请让玩家的每一步都能够改变雪地。

脚印根据玩家的真实世界位置、移动方向、速度和左右脚交替产生。

请表现以下现象。
- 新雪被鞋底压实。
- 雪地形成具有真实深度的鞋印。
- 鞋底花纹留下细微痕迹。
- 脚印边缘出现轻微隆起。
- 压实区域露出更暗、更湿润的雪层。
- 同一位置被反复踩踏后发生进一步压实。
- 连续脚印具有自然的步幅与左右偏移。
- 玩家转身时脚印方向正确变化。
- 停止行走时不再生成新的脚印。
- 玩家后退、侧移和转向时保留合理的脚步逻辑。
可以使用世界空间高度场、动态 Render Target、接触遮罩、GPU 位移和动态法线重建等技术。

脚印应当真正影响地面法线、粗糙度、颜色、接触阴影及局部几何高度。

请避免将半透明黑色脚印图片简单贴在白色平面上。

当玩家走过一整条胡同之后回头看，应当能够清晰看到自己一路留下的脚印。

请确保脚印不会因为摄像机转动或者离开当前画面而立即消失。

三、自行车与动物痕迹
- 自行车轮胎经过后产生连续的窄型压雪痕迹。
- 轮胎轨迹需要与真实车轮位置和转向一致。
- 橘猫经过雪地后留下具有真实大小和方向的爪印。
- 居民经过院落时留下符合其动画步态的脚印。
- 原有脚印与新产生的痕迹可以相互叠加。
- 被清扫过的雪地保留自然的扫帚痕迹与残雪。

四、持续积雪与痕迹覆盖

在完整体验过程中，可以缓慢累积新的降雪。

已经产生的脚印与轮胎印会逐渐变浅。

长时间没有被踩踏的区域会重新覆盖薄雪。

请根据真实物理尺度和体验时长调整变化速度。

可以提供加速演示模式用于观察积雪系统，但正常体验中保持自然、缓慢的时间变化。

五、积雪材质

请单独开发具有真实物理特征的雪地着色器。

重点表现以下特征。
- 雪层内部的次表面散射与柔和透光。
- 细小冰晶产生的方向性高光。
- 新雪表面的柔软颗粒感。
- 自然形成的微小起伏。
- 蓝色天空在积雪阴影区域产生的冷色影响。
- 暖黄色路灯和室内灯光对雪地的局部染色。
- 压实雪地与新雪之间不同的反射特性。
- 融化区域更深的颜色和更高的湿润反射。
- 薄冰区域与松软雪层之间的粗糙度差异。
请避免雪地看起来像白色塑料、纯白泡沫、奶油、沙地或者完全平坦的白色地毯。

请在低角度、近距离、逆光与暖色灯光照明下反复检查积雪材质。

【冬季树木与自然环境】

请制作符合北京初冬季节的落叶树木与植物。

重点制作一棵位于核心四合院内的老柿子树。

这棵树应该成为整个院落的主要视觉识别元素。

请主动获取真实冬季柿子树的摄影参考。

重点表现以下结构。
- 生长多年的粗壮、不规则树干。
- 树皮纵向开裂和自然风化纹理。
- 从树根向上延伸的可信分枝结构。
- 不同粗细与生长方向的枝条。
- 冬季已经完全落叶的细密枝梢。
- 树枝顶部自然附着的积雪。
- 少量成熟的红橙色柿子。
- 柿子表面轻微的凹陷、斑点与自然颜色差异。
- 果实顶部的枯萼。
- 部分果实上方覆盖的小片白雪。
请根据重力方向和果实重量控制细枝的自然弯曲。

少量树枝受到冬季微风影响轻微摆动。

偶尔可以有一小团积雪从树枝上自然脱落，击中下方积雪后形成细小雪粉。

此外，请在胡同中布置老槐树、白杨树、枣树、少量常绿松柏及冬季干枯的藤蔓。

请保留墙根处枯黄的小草、没有完全清理的落叶和居民花盆中的休眠植物。

冬季树木需要具有足够高的分枝复杂度。

避免使用简单树杈、重复的低多边形树干或缺乏真实结构的树木。

【冬日生活道具与年代细节】

请充分打磨符合20世纪90年代初北京居民生活的冬季用品。

请重点制作以下道具。

一、胡同与院落用品
- 老式黑色二八自行车。
- 老式三轮车与木质货斗。
- 自行车前篮、后座、车锁和挡泥板。
- 竹扫帚、铁锹、簸箕和木柄工具。
- 蜂窝煤及堆放煤块的木箱。
- 蜂窝煤夹与旧式煤桶。
- 木柴和捆扎的树枝。
- 冬储大白菜、萝卜与土豆。
- 盖着旧棉被或帆布的蔬菜储存区域。
- 大型陶瓷水缸及其木质盖板。
- 木凳、竹椅和折叠桌。
- 居民晾晒的棉被、毛巾和厚重冬衣。
- 旧式暖水瓶、搪瓷盆和铁皮水桶。
- 老式电表、信箱、门牌和广播喇叭。
- 公共水龙头与简易洗衣区域。
- 旧报纸和褪色的社区公告。
二、冬季街边生活
- 使用旧铁桶制作的烤红薯炉。
- 带有焦糖色外皮的烤红薯。
- 手工制作的纸袋与报纸包装。
- 老式机械秤。
- 摆放冬季蔬菜的小摊。
- 具有真实年代特征的副食店玻璃柜台。
- 纸质价格牌。
- 传统食品包装。
- 少量符合季节的冰糖葫芦。
- 结着水雾的店铺玻璃。
- 店内暖色白炽灯与老式荧光灯。
三、家庭室内用品
- 老式显像管电视机。
- 深褐色木质组合柜。
- 玻璃柜门和小型陈列品。
- 老式机械挂钟。
- 1992年的纸质挂历。
- 原创家庭照片与木质相框。
- 竹壳保温瓶。
- 红色或白色搪瓷茶缸。
- 老式铝制水壶。
- 厚重的棉门帘。
- 木质饭桌、板凳与传统椅子。
- 老式沙发和针织防尘布。
- 热水袋、棉被、围巾、手套和棉鞋。
- 取暖设备与符合真实结构的排烟管道。
- 厨房锅具、砧板、擀面杖和面粉袋。
四、晚饭与家庭食物

请重点制作一桌刚刚准备好的家常饺子。
- 具有真实面皮褶皱与自然形状差异的饺子。
- 白色或具有传统花纹的瓷盘。
- 饺子表面微弱的湿润高光。
- 小碟中的醋与蒜泥。
- 不同位置的木筷。
- 冒着热气的杯子。
- 铁锅和正在沸腾的水。
- 厨房中尚未收拾的案板与面粉。
- 室内暖光照亮的细微蒸汽。
请避免食物看起来像完全相同的复制模型。

不同饺子的形状、褶皱、朝向和相互接触关系应当有所差异。

近距离的重要物体需要具有足够真实的轮廓、材质、接触阴影与使用痕迹。

【HDR 全局光照与冬季大气】

光照是本次作品最重要的核心技术之一。

请充分表现初冬傍晚冷色天空环境光与温暖室内人工光之间的色温差异。

整个场景应当拥有真实的高动态范围。

由于天空覆盖着降雪云层，室外主要由柔和的漫射天空光照亮。

请重点制作以下光照效果。

一、室外冬季天光
- 清冷的灰蓝色天空漫射光。
- 阴天环境下几乎没有明显硬边的柔和阴影。
- 建筑与院墙之间自然的环境遮蔽。
- 远处天空微弱的冬季夕阳余晖。
- 枯树枝与屋顶的深色剪影。
- 狭窄胡同中逐渐衰减的天光。
- 不同朝向建筑表面的亮度差异。
- 飘落雪花在明暗背景下不同的可见程度。

二、积雪产生的反弹光

这是本次作品非常重要的真实感来源。

新雪具有较高的漫反射率。

请通过真实的全局光照计算或可信的近似方案表现积雪对整个环境产生的补光。

重点表现以下现象。
- 雪地将冷色天空光反射至建筑下方。
- 屋顶积雪对附近墙体产生的柔和补光。
- 人物面部与衣物下方受到雪地反弹光影响。
- 灰砖院墙在积雪环境中表现出更加柔和的阴影。
- 积雪将暖黄色路灯反射到附近的门框和树干。
- 室内灯光经过门口积雪二次反射，照亮门槛与人物轮廓。
请避免仅仅提高环境光强度来模拟雪地反射。

三、室内暖色照明
- 老式白炽灯产生的温暖照明。
- 室内灯光经过木质家具、浅色墙面和桌面产生的多次反弹光。
- 厨房灯光对蒸汽产生的散射。
- 取暖炉内部的微弱橙红色光照。
- 电视屏幕产生的轻微动态冷色照明。
- 暖色室内灯光透过玻璃和窗框照向庭院。
- 门帘掀起时动态变化的室内光照范围。
- 窗户内部和外部不同亮度空间之间自然的曝光关系。
请重点打磨从室外观察亮灯窗户时的视觉表现。

窗户应该具有真实的玻璃反射、透射、室内空间深度和遮挡关系。

避免将所有窗户简单制作成完全一致的黄色发光矩形。

四、冷暖空间交界

请特别处理以下场景。
- 暖黄色路灯下方飘落的雪花。
- 烤红薯炉附近被暖光照亮的雪地。
- 院门打开时，从门缝中逐渐扩大的光照。
- 正房门帘掀起时，室内暖光照射在冷色积雪上。
- 透过结霜玻璃观察室内灯光。
- 从温暖房间透过窗户观察外部蓝色雪景。
- 玩家从室外进入室内时的自动曝光变化。
可以结合离线路径追踪、多次漫反射烘焙、HDR 辐照度探针、光照贴图、实时阴影、动态局部光源、反射探针及体积散射技术。

请合理处理静态烘焙光照与动态门窗状态之间的关系。

如果门扇打开后会显著改变光照，可以采用多状态光照数据、局部动态光源和遮挡计算共同实现。

请让场景中的照明具有真实的能量关系与材质反馈。

【冬季烟雾、炊烟与呼吸白雾】

请开发高质量、具有真实空间关系的冬季烟雾与水汽系统。

需要区分以下不同类型的体积效果。

一、居民屋顶的炊烟
- 从烟囱出口缓慢升起。
- 初始阶段具有一定上升速度。
- 随着高度增加逐渐扩散。
- 受到冬季风向影响向一侧偏移。
- 不同烟囱产生的烟雾具有自然差异。
- 烟雾随着距离逐渐融入天空。
二、厨房与热食蒸汽
- 沸水上方产生的细微水汽。
- 刚刚出锅的饺子上方持续升起的蒸汽。
- 热茶表面的缓慢水汽。
- 烤红薯摊附近的白色蒸汽。
- 室内暖光照射下可以观察到的蒸汽层次。
三、人物呼吸白雾
- 室外居民呼气时产生短暂白雾。
- 呼吸节奏与人物状态相关。
- 骑车和行走时呼吸频率略有变化。
- 白雾在冷空气中扩散并迅速消散。
- 风向影响白雾的移动方向。
- 玩家第一人称视角可以偶尔观察到极轻微的呼吸白雾。
四、室内外温差产生的水汽
- 正房开门时产生的短暂暖空气流动。
- 厨房开窗时向外逸散的水汽。
- 室内玻璃表面的凝结水珠与薄霜。
- 靠近热源时玻璃水雾分布的细微变化。
请使用软粒子、深度衰减、噪声场、局部体积渲染或其他适合实时运行的方案。

避免所有烟雾呈现完全相同的透明白色贴片。

烟雾需要具备柔软边缘、自然的深度关系、光照响应、空气扩散与不同的生命周期。

【动态门窗与真实环境交互】

请为核心建筑制作具有真实机械结构的可交互门窗系统。

需要支持以下交互。
- 推开和关闭朱红色院门。
- 观察门环随门扇运动产生的摆动。
- 跨过石质门槛。
- 打开和关闭正房木门。
- 掀开具有重量感的冬季棉门帘。
- 在室内擦拭玻璃窗上的水雾。
- 蹲下观察雪地脚印和猫爪印。
- 靠近取暖设备感受光照与环境声音变化。
- 坐在室内木椅或沙发上观察窗外。
- 打开或关闭老式收音机。
- 与橘猫进行简单、自然的互动。
棉门帘应该具有比夏季薄布更加明显的重量与阻尼。

可以复用之前上海石库门场景中已经验证的布料模拟技术，并根据棉门帘的实际厚度、固定方式与碰撞需求进行调整。

请为门帘、门扇、窗扇和相关物体制作合理的碰撞关系。

如果玩家反复进出房间，门窗状态、灯光、声音和积雪交互仍然应该保持一致。

请尽量让所有交互都属于这个世界本身的一部分。

操作提示保持极简，只有在接近可交互物体时才自然出现。

【第一人称相机与摄影体验】

请让玩家能够以真实的第一人称视角自由行走体验。

目标是营造一个人佩戴广角摄影设备，在初雪中的北京老胡同缓慢漫步，最终回到家中的感觉。

请实现以下摄影特性。
- 符合真实人体尺度的视线高度，约1.55–1.70米。
- 自然的冬季步行速度。
- 相对谨慎的起步、转向和停止动作。
- 踩在不同厚度积雪上产生的细微步态变化。
- 行走时轻微的头部上下晃动。
- 自然的左右重心变化。
- 上下石阶与跨越门槛时平滑的摄像机运动。
- 蹲下与起身时自然的视线高度变化。
- 广角镜头具有的透视感。
- 轻微桶形镜头畸变。
- 基于真实 HDR 场景亮度的自动曝光。
- 柔和的高光压缩。
- 保留积雪细节的色调映射。
- 细微的胶片颗粒与传感器噪声。
- 克制的暗角与边缘色差。
- 暖色灯光附近自然的光学散射。
请特别注意雪地场景中的自动曝光。

大面积白色积雪容易导致摄像机整体欠曝。

请通过合理的亮度计量、曝光补偿与色调映射，让积雪保持自然明亮，同时保留灰度变化、微观纹理与阴影层次。

请重点处理玩家从室外进入室内时的视觉适应。

进入房间的最初一刻，室内可能显得稍微昏暗。

随后视觉逐渐适应，木质家具、屋内生活细节、热食和人物轮廓变得清晰。

从室内转身看向窗外时，白色雪景可以呈现较高亮度，同时仍然保留建筑、树枝和雪花的有效细节。

请避免自动曝光频繁跳变、过度锐化、雪地高光剪切和过于强烈的滤镜效果。

可以选择性地模拟从室外进入温暖房间后，摄影镜头产生的短暂轻微结雾。

该效果必须非常克制并能够关闭，避免影响玩家正常观察。

【环境音频与冬季空间声学】

声音是整个作品表达寒冷、宁静和归家温暖感的重要组成部分。

请使用 Web Audio API、Three.js 空间音频系统或其他高质量实时音频技术，构建具有真实空间定位、距离衰减、建筑遮挡与室内外声学差异的声音环境。

请尽可能使用原创生成、真实录制或具有合法公开再分发许可的音频资源。

一、冬季室外环境声
- 微弱、寒冷的冬季风声。
- 风吹过落叶树枝产生的细微声音。
- 电线和建筑缝隙处的轻微空气流动声。
- 少量积雪从树枝上脱落的声音。
- 远处偶尔传来的鸟鸣。
- 胡同另一端居民生活的声音。
- 被建筑和积雪环境柔化的远处城市交通声。
请注意真实降雪环境通常具有十分安静的听觉感受。

不要让降雪产生类似暴雨的持续高频噪声。

请使用积雪对部分高频环境声音的吸收效果，营造冬季街道柔和、沉静的声学特征。

二、雪地脚步声

请为不同地面设计独立的脚步声音。
- 新鲜松软积雪被压实时的声音。
- 反复踩踏过的压实雪地声音。
- 薄雪覆盖在石板上的声音。
- 湿润水泥路面的声音。
- 石质门槛与台阶的声音。
- 木质室内地面与水泥地面的声音。
脚步声需要与真实步态、左右脚位置、脚印生成和移动速度保持同步。

请使用多组采样与轻微随机变化，避免明显的机械循环。

三、胡同生活声音
- 清脆的老式自行车铃声。
- 自行车轮胎压雪的声音。
- 链条、车架与脚撑的声音。
- 居民扫雪、铲雪和开关院门的声音。
- 远处具有老北京生活特色的叫卖声。
- 居民之间简短而自然的北京口音交谈。
- 烤红薯炉附近的轻微炉火声。
- 胡同深处偶尔传来的狗叫。
- 橘猫的轻微叫声和靠近时的呼噜声。

四、家庭室内声音
- 木门打开与关闭时的摩擦声。
- 门环与插销的金属碰撞声。
- 棉门帘掀起时厚重的布料声音。
- 炉火与取暖设备的轻微声音。
- 铝制水壶加热的声音。
- 铁锅内水沸腾的声音。
- 饺子下锅与捞出的声音。
- 碗筷、瓷盘和搪瓷器皿之间的碰撞。
- 老式挂钟的滴答声。
- 音量很低的原创电视与广播内容。
- 家庭成员之间自然的北京口音交谈。
请特别重点制作那一句迎接玩家回家的声音。

“回来啦？快进屋，饺子刚出锅儿！”

声音应该自然、朴素，带有生活感和真实的空间位置。

避免广告播音腔、过度戏剧化的表演和明显机械化的合成语调。

五、室内外声音变化

当玩家从胡同进入院落时，外部街道声音受到院墙和院门遮挡。

当玩家推开正房门时，室内声音逐渐清晰。

打开门帘时，风声与室内生活声音产生短暂混合。

当房门关闭后，外面的风声明显减弱。

此时玩家能够听见室内挂钟、沸水、炉火和家人说话的声音。

当玩家靠近玻璃窗时，可以重新听见微弱的外部风声。

请让玩家仅仅通过声音就能够判断自己位于胡同、门道、四合院还是室内。

默认不播放背景音乐。

请让脚步声、风声、木门声、炉火声以及那一句普通的家常问候，共同构成完整的情绪体验。

【时间变化与夜幕降临】

如果性能与工程条件允许，请实现从下午四点半到傍晚的缓慢光照变化。

随着玩家在场景中停留，天空逐渐从明亮的灰蓝色变成深蓝色。

居民窗户中的暖光逐渐变得明显。

胡同中的老式路灯陆续点亮。

四合院内的室外灯光亮起。

积雪在不同人工光源下表现出冷暖交替的颜色变化。

天空仍然持续降雪。

屋顶和院子中的积雪缓慢增加。

早期留下的脚印逐渐被新雪覆盖。

请合理控制整个时间变化过程，避免在短时间内发生明显、不符合物理规律的昼夜跳变。

如果使用静态全局光照烘焙，请考虑采用多个时间点的光照探针、光照贴图与天空环境插值。

如果无法在保持画面品质的情况下实现完整时间变化，请优先保证初冬傍晚固定时间点的视觉质量。

可以提供独立的白天、傍晚与夜间观赏预设。

【操作与交互设计】

请支持桌面端与移动端浏览器体验。

桌面端支持 WASD 行走、鼠标拖动或指针锁定环视、方向键调整视角、适当的步行速度控制和蹲下操作。

移动端支持左侧虚拟摇杆移动、右侧触摸拖动环视以及简洁的环境交互按钮。

请提供自动漫步模式。

自动漫步过程中，玩家可以从初雪中的北京胡同出发，经过自行车与冬日街角，观察烤红薯摊，进入支胡同，推开院门，绕过影壁，看到完整的四合院，观察橘猫，最后进入温暖的房间。

请在关键视觉位置适当调整行走速度。

在绕过影壁、完整四合院出现时自然地停留。

在正房门帘掀开、家人迎接玩家时逐渐减速。

最后可以走到玻璃窗前，或者坐在屋内的椅子上安静观察窗外的雪景。

用户可以随时接管视角与移动控制。

请支持以下功能。
- 自由行走。
- 自动漫步。
- 推门与关门。
- 掀开棉门帘。
- 蹲下观察。
- 擦拭玻璃水雾。
- 坐下与起身。
- 简单的动物互动。
- 返回胡同起点。
- 直接进入四合院观赏模式。
- 室内听雪模式。
- 环境音量调节。
- 全屏体验。
- 隐藏全部界面。
- 降低摄像机晃动的无障碍选项。
请实现合理的碰撞检测、门槛跨越、台阶行走、地面高度跟随和移动边界限制。

动态门扇打开后应当改变碰撞区域，保证玩家能够真实通过。

界面保持极简，只有在靠近可交互物体时才显示小型操作提示。

请避免任务列表、地图导航、成就系统和破坏沉浸感的游戏化标记。

【开发流程与质量标准】

请主动获取所需参考图和视频，并充分利用视觉理解工具进行分析。

请重点收集和研究以下真实摄影与影像参考。
- 20世纪80年代末至90年代初的北京胡同。
- 北京老城区冬季居民生活摄影。
- 什刹海、东四、鼓楼周边的传统住宅。
- 真实北京四合院的建筑结构与平面布局。
- 北京传统砖雕影壁与朱红色院门。
- 雪后的北京胡同、灰砖院墙与灰瓦屋顶。
- 北京冬季树木、落叶槐树、枣树和柿子树。
- 冬季枝头残留的红色柿子。
- 初雪覆盖自行车与普通生活物件的摄影。
- 新雪、压实雪地、脚印、轮胎印和融雪材质。
- 降雪在暖黄色路灯下的真实影像。
- 老式烤红薯摊、蜂窝煤与冬储大白菜。
- 20世纪90年代北京居民家庭室内陈设。
- 冬季老式玻璃窗的结霜、水雾与擦拭痕迹。
- 真实猫咪在雪地中行走与玩耍的视频。
- 冬季人物呼吸白雾、炊烟与厨房蒸汽。
- 冬季傍晚从室外进入室内的真实摄影曝光变化。
请根据真实参考资料分析建筑比例、历史细节、雪层厚度、物体尺度、雪地反射、风向、颜色、室内照明、生活用品、人物动作和动物运动。

请充分使用子代理，合理分工并并行处理以下任务。
1. 渲染基础、HDR 管线、冬季天空光和多次全局光照。
2. 北京老胡同、灰砖建筑、传统院门及复杂街区布局。
3. 传统四合院建筑、影壁、正房、厢房与游廊。
4. 灰砖、屋瓦、木材、旧油漆、石材及风化表面的原创纹理生成。
5. 冬季降雪粒子、三维风场、积雪遮挡和雪花运动。
6. 物体表面积雪、屋顶雪层、积雪材质与冰晶高光。
7. 雪地高度场、动态脚印、自行车轮胎痕迹和猫爪印。
8. 老槐树、柿子树、冬季分枝与树枝积雪。
9. 自行车、冬季街边生活、烤红薯摊及1990年代生活用品。
10. 四合院室内空间、家具、餐桌、家庭食品与取暖设备。
11. 老式玻璃窗、水雾、冰花、真实折射与手指擦拭系统。
12. 橘猫三维模型、毛发材质、骨骼动画和雪地交互。
13. 冬季人物、骑车动作、家人迎接与生活事件。
14. 炊烟、蒸汽、呼吸白雾与冬季大气效果。
15. 开门、棉门帘、室内外交互和第一人称摄影机。
16. 雪地脚步声、环境音频、空间声学及北京口音生活对白。
17. 性能优化、浏览器实测、视觉评审和整体美术统一。
各个子任务需要遵循统一的世界坐标、真实物理尺度、年代背景、天气参数、材质标准、光照系统与艺术方向。

请在开发过程中持续进行整合、运行与检查。

尤其需要保证所有建筑、道具、动物、人物、门窗、积雪、灯光和声音之间具有可信的空间与时间关系。

【浏览器实测与反复外观开发】

请不要只写代码就结束。

请实际在浏览器中启动场景，完成第一人称行走、转身、靠近建筑、观察积雪、生成脚印、推开院门、进入院落、观察橘猫、进入室内和擦拭玻璃等完整操作。

请从多个视角截图，并使用视觉理解工具对每一轮结果进行分析。

至少重点检查以下机位。
1. 初雪中的北京胡同入口。
2. 靠近灰砖墙、老式木门和屋顶观察积雪。
3. 路灯下方正在飘落的雪花。
4. 近距离观察自行车上的积雪。
5. 低头观察刚刚产生的脚印。
6. 行走一段距离后回头观察连续脚印。
7. 自行车经过时产生的动态轮胎印。
8. 胡同街角的烤红薯摊与炭火。
9. 烟囱、屋顶和冬季树木形成的空间构图。
10. 狭窄支胡同中的冷暖光照变化。
11. 朱红色四合院院门前的第一视角。
12. 推开院门时门环与门轴的动态。
13. 进入门道后观察传统影壁。
14. 绕过影壁、四合院第一次完整出现。
15. 老柿子树、白雪、灰瓦与暖色窗户的完整构图。
16. 橘猫从石阶跳到雪地上的瞬间。
17. 近距离观察猫爪印与动物运动。
18. 正房窗户内部的暖光与结霜玻璃。
19. 门帘掀开、暖光照射在雪地上的瞬间。
20. 家人从门口迎接玩家的画面。
21. 从寒冷院落进入温暖房间的曝光变化。
22. 室内家具、电视机、炉火和桌上的晚饭。
23. 近距离观察刚刚出锅的饺子与蒸汽。
24. 擦拭玻璃水雾前后的画面对比。
25. 从室内透过擦开的玻璃观察完整雪景。
26. 在房间中坐下后安静观察窗外。
27. 重新走到院子里回望室内暖光。
28. 从院落深处回头观察院门与整段归家路线。
请尤其将第11至第21个机位连续排列，评估整个推门、绕过影壁、看到雪景、家人迎接、进入温暖家庭空间的完整过程。

请实际录制或连续观察落雪、动态脚印、猫咪运动、院门开启、门帘掀起、灯光变化和玻璃擦拭的效果。

请主动识别并反复修复以下问题。
- 四合院建筑比例、结构或历史年代不正确。
- 建筑像统一翻新的商业旅游街区。
- 所有屋顶和物体积雪厚度完全相同。
- 积雪附着在不合理的垂直面和遮挡区域。
- 雪地像白色塑料、奶油或纯白平面。
- 雪花像二维屏幕粒子、白色圆点或重复贴图。
- 雪花穿过屋顶、室内、门洞和实体建筑。
- 脚印像黑色贴纸，缺少真实凹陷与压实效果。
- 人物和自行车经过雪地却没有留下痕迹。
- 猫咪动作机械、骨骼比例错误或脚掌悬空。
- 门扇旋转支点错误、门帘穿模和交互不自然。
- 推门进入院落时空间展开缺少感染力。
- 室内窗户像统一的发光矩形。
- 室内外光照缺少自然过渡。
- 大面积积雪导致自动曝光失控。
- 高光过曝导致雪地和屋瓦失去细节。
- 烟雾与蒸汽像完全相同的二维贴片。
- 室内道具过于干净或缺少真实使用痕迹。
- 玻璃结雾效果像固定屏幕模糊。
- 擦拭痕迹没有正确附着在玻璃表面。
- 人物表情、动作和对白出现明显违和感。
- 环境声音过于密集，破坏冬日宁静感。
- CG 特有的不自然感与明显程序化重复痕迹。
请持续将开发结果与真实北京雪景摄影、历史生活照片、传统建筑资料及冬季家庭影像进行对比。

反复进行外观开发、材质调整、物理模拟修正、光照优化、动画优化、音频调整和空间构图打磨。

直到整个场景具有高度可信的真实摄影质感与1990年代北京冬季生活的时代氛围。

【性能与工程要求】

请确保整个场景能够在现代浏览器中实时运行。

充分使用 Three.js、WebGL 2、WebGPU 或其他适合现代浏览器的实时图形技术。

请合理采用以下技术。
- HDR 半浮点渲染目标。
- 线性颜色空间与物理光照。
- 离线路径追踪光照烘焙。
- 多次漫反射与辐照度探针。
- 光照贴图与局部反射探针。
- 实时动态阴影与接触阴影。
- 自定义 GLSL 或 WGSL Shader。
- GPU 粒子降雪。
- 统一的三维风场。
- 基于遮挡关系的积雪分布。
- 动态雪地高度场。
- GPU 位移与法线重建。
- 雪层次表面散射近似。
- 动态脚印与积雪覆盖系统。
- 体积烟雾与深度感知的软粒子。
- 玻璃结雾、折射与动态擦拭遮罩。
- 布料物理与骨骼动画。
- 几何合批与实例化渲染。
- LOD、视锥体裁剪与室内外遮挡管理。
- 自适应渲染分辨率。
- 高质量抗锯齿与时间稳定性处理。
- Web Audio API 空间音频。
请重点解决持续降雪、大面积积雪、复杂冬季树木、动态脚印、真实室内外空间、高密度生活道具以及动物动画同时运行时的性能问题。

可以对近距离雪地使用高分辨率动态模拟。

对于较远的积雪表面可以使用静态几何积雪和材质近似。

请保留玩家经过区域的脚印状态，并合理管理动态纹理的空间覆盖范围与显存占用。

根据玩家当前位于胡同、院落或室内的状态动态控制不可见区域的渲染成本。

请实际记录不同区域的帧率、帧时间、绘制调用数量、三角形数量、纹理体积、加载时间和主要性能瓶颈。

如果当前开发环境只能使用软件 WebGL，请明确区分软件渲染验证与真实硬件性能，避免未经验证的帧率承诺。

请优先使用原创程序化几何、原创材质、原创动画、原创声音和可合法用于公开开源项目的资源。

如果使用 Blender 或其他工具制作建筑、动物、人物、家具与复杂资产，请保留可编辑源文件、生成脚本、制作说明和经过优化的运行时资源。

请提供完整可运行的工程代码、项目结构、启动方式、资源生成说明和必要的技术文档。

如果在已有的 threejs-x-space 工程中开发，请遵循当前项目的 AGENTS.md、设计规范、资产规范、包结构和 GitHub Pages 部署要求。

请先阅读并研究此前已经完成的日本雨后小巷、重庆山城老巷、苏州江南水巷、上海石库门弄堂和香港霓虹雨夜体验。

复用已经验证有效的 HDR 渲染、全局光照、动态材质、粒子系统、布料模拟、玻璃折射、骨骼动画、第一人称控制、自动曝光、环境交互与空间音频技术。

本次重点突破真实降雪、积雪厚度、动态雪地变形、足迹保留、室内外连续空间、玻璃结雾、动物运动和具有情绪感染力的生活事件。

请将本次体验作为一个独立的新场景保留，并通过项目现有的 Portal 展示。

避免影响已经完成的其他体验。

请在合适的工程文档目录中保存完整的原始创作 Prompt、技术实现说明、关键渲染参数、资产生成方式、物理模拟参数与复现方法。

完成后请运行全部项目检查，并实际验证桌面端、移动端、生产构建及浏览器中的交互效果。

请提供多个机位的高清截图，以及一段能够完整展示雪中胡同漫步、推开院门、四合院雪景、橘猫活动、家人迎接、进入室内和擦拭玻璃观察雪景的实际渲染视频预览。

【最终艺术目标】

请始终记住，这个作品最重要的部分，是关于冬天、北京、童年、家庭和回家的记忆。

1992年。

北京。

入冬以来的第一场雪。

下午四点半。

天已经快黑了。

玩家独自走在一条安静的老胡同里。

雪花缓缓地从天空落下来。

灰色的院墙。

黑色的屋瓦。

落光叶子的老槐树。

一盏刚刚亮起的昏黄色路灯。

远处，一个戴着棉帽的人骑着自行车缓缓经过。

清脆的车铃声在胡同里回荡了一会儿。

然后又重新安静下来。

脚下的雪发出轻轻的嘎吱声。

身后留下了一串长长的脚印。

在胡同口的拐角处，有一个卖烤红薯的老人。

炉子里透出微弱的红光。

白色的蒸汽在寒冷的空气中缓缓散开。

玩家继续向前走。

转过一个熟悉的弯。

走过一面灰砖墙。

终于来到一扇已经有些褪色的朱红色木门前。

伸手推开院门。

吱呀。

门轴发出熟悉的声音。

几小块积雪从门框上落了下来。

跨过门槛。

绕过影壁。

眼前是一座安静的四合院。

屋顶上已经积了一层白雪。

院子里的老柿子树只剩下几颗红彤彤的柿子。

一只橘猫从屋檐下跑出来。

在雪地里留下一串小小的梅花脚印。

正房的窗户亮着暖黄色的灯。

烟囱里升起袅袅炊烟。

屋里的电视机正在播放着什么。

厨房里传来锅碗瓢盆的声音。

突然，房门打开了。

厚厚的棉门帘被掀了起来。

一道温暖的灯光落在白色的雪地上。

里面传来一句再普通不过的话。

“回来啦？快进屋，饺子刚出锅儿！”

玩家走了进去。

关上门。

外面的风声变小了。

屋子里很暖和。

桌子上摆着一盘刚刚煮好的饺子。

水壶正在炉子上冒着热气。

墙上的老式挂钟还在滴答滴答地走着。

玩家走到窗户前。

玻璃上蒙着一层厚厚的水雾。

伸出手，轻轻擦开一小块。

透过玻璃。

可以看见外面的雪还在下。

院子里的柿子树。

屋檐下的橘猫。

以及自己刚刚走过的那一串脚印。

请让人产生一种非常真实而又微妙的感受。

小时候的冬天好像特别冷。

雪好像也特别大。

回家的路好像特别长。

但是无论外面有多冷。

只要推开那扇门。

屋里永远有一盏灯亮着。

永远有人在等你回来。
```

<details class="prompt-language" lang="en" id="english">
<summary>English</summary>

```text
Use Three.js with HDR-capable global illumination, including indirect and bounced light, to build a striking, photorealistic 3D scene that runs in real time in a browser. Provide the complete code.

Push browser rendering as far as you can. Aim for the quality of photography, cinematic environment art and realistic AAA games.

Pay particular attention to natural winter light, continuous snowfall, accumulating snow, interaction with snow, traditional Chinese buildings, shifts between cool outdoor light and warm interiors, period details, volumetric smoke and the way the spaces themselves tell an emotional story.

I want a vivid sense of travelling back in time.

Imagine being in Beijing in the early 1990s, walking alone through an old hutong at dusk in the first snow of winter, pushing open a familiar gate and coming home to a warm siheyuan, a traditional courtyard house.

[Setting and theme]

Beijing, early winter, 1992.

It is about 4:30 in the afternoon.

The first snow of the season is falling.

Thick blue-grey clouds cover the sky. The last daylight is fading. A faint trace of warm grey lingers on the horizon.

The air is cold, clear and still.

It has been snowing for a while. A thin layer of snow covers the alley, the roofs of traditional houses, the tops of courtyard walls, branches, bicycles, stone gate blocks and the things people keep by their doors.

Flakes are still drifting down.

Study the old residential lanes and courtyards of Dongcheng, Xicheng, Shichahai, the Drum Tower area, Dongsi, Beiluoguxiang and other parts of Beijing before widespread commercial redevelopment.

Seek out photographs of winter life in Beijing in the late 1980s and early 1990s, home movies, street documentaries and architectural records of courtyard houses.

Design a neighbourhood that feels unmistakably like Beijing in this period, full of evidence of ordinary people living there.

Include several hutongs of different widths, grey brick walls, traditional gates, low tiled houses, residential courtyards, a small grocery, a street breakfast shop and a courtyard house that the player can enter and explore.

Continuous stretches of grey brick and traditional homes line both sides of the lanes.

Snow rests on charcoal-grey tiles. Vermilion, dark green and deep brown wooden doors punctuate the walls.

Old bicycles stand outside some gates. By the doors are honeycomb coal briquettes, firewood, old crates, enamel basins and Chinese cabbages put away for winter.

Tall Chinese scholar trees, old jujubes and poplars reach over the walls. A fine line of snow clings to their bare branches.

Overhead are old concrete utility poles, streetlights, public-address horns and crossing wires.

Wisps of cooking smoke drift up from distant roofs.

Old yellow streetlights have just come on, one by one. Through misted windows you can just make out neighbours preparing dinner.

Make the old city feel cold, quiet, unpretentious and lived in, with the human warmth of a remembered winter evening.

Build a rich range of greys, whites, blues and browns. Use vermilion, persimmon orange and warm yellow window light sparingly for impact.

Avoid commercial heritage streets, uniformly restored façades, tourist decorations and an abundance of festive ornaments.

This is an ordinary winter evening for the people who live here.

[Period and art direction]

Keep the setting firmly in Beijing around 1992. “Beiping” is a literary choice for the title. The place names, address plaques, newspapers and everyday writing in the scene should reflect Beijing at the time.

Research how ordinary people lived, dressed, got around and heated their homes. Look at their household goods and the state of repair of the buildings.

Show how traditional buildings and modern conveniences coexisted in the old city in the early 1990s.

Some courtyards have seen decades of use and alterations. Residents may have added small kitchens, makeshift sheds, timber storerooms and temporary awnings.

Some traditional timber windows have been glazed. Other buildings mix older steel and wooden frames.

Patches of brickwork, mortar and paint date from different repairs.

Bicycles, honeycomb coal stoves, enamelware, wooden furniture, old televisions and vacuum flasks are still common.

Exclude smartphones, flat-panel televisions, modern shared bicycles, QR codes, parcel lockers, modern chain stores, LED signs and other conspicuously 21st-century objects.

Avoid the look of a Qing dynasty film set. Preserve the complexity that comes from people using, repairing and adapting old buildings to modern life.

Give every object a credible date, use and place in relation to its surroundings.

Take colour cues from everyday photography and film of the 1990s. Keep the cool natural light, tonal detail in the snow, subtle differences between grey bricks and warmth of interior lamps.

Avoid blanket sepia, excessive fading and heavy nostalgic post-processing.

[The walk home]

Make this one continuous, freely explorable first-person journey home.

Aim for a main route of 100–150 metres. Include at least one long Beijing hutong with a deep view, a narrower side lane, a busy neighbourhood corner, a complete courtyard house and a real walkable interior.

Give particular attention to the entire passage from the cold outdoors into a warm family home. Let light, sound, space and emotion change naturally along the way.

Stage 1 — First snow in an old Beijing hutong

Start at the mouth of a lane about 3–5 metres wide. A lightly snow-covered road stretches into the distance. High grey brick walls, traditional roofs and dark wooden doors flank it.

On one side a huge old scholar tree rises from the corner of a wall. A dusting of snow catches on its bare branches.

The evening sky is a chilly grey-blue. Larger flakes pass nearby. In the distance, falling snow and increasing atmospheric perspective give the scene soft depth.

Bicycle tracks, footprints and swept patches already mark the ground. In some shaded places the snow is still soft and untouched.

A warm yellow streetlamp glows ahead. It catches the flakes falling from above and casts a soft pool of light on the ground.

An old bicycle leans against the grey brick. Different depths of snow cover the saddle, crossbar, rear rack and basket.

In the distance you can hear a bicycle bell, a light wind and the sounds of neighbours going about their evening.

Compose the opening like a winter photograph. The first second should convey the cold, quiet and true scale of an old Beijing lane.

Stage 2 — Walking along the snowy lane

Every step presses and dents the snow, leaving a fresh print. Footfalls sound different on fresh snow, packed snow, exposed concrete and thin ice.

Pass a succession of courtyard gates in different states of repair. Some are closed. Through others, left just ajar, you can glimpse a bicycle, flowerpots, snow and roofs.

Some doorways still bear faded Spring Festival couplets and fragments of red paper.

Someone has just swept the snow to the edge of a wall, exposing wet concrete and curved broom marks.

Along the route, show vegetables stored for winter, neatly stacked briquettes, belongings under canvas, discarded wooden crates and coal tongs.

A resident in a dark padded overcoat, winter hat and gloves rides slowly towards you from a distance on an old 28-inch roadster.

The tyres compress the thin snow into continuous tracks of the right width and direction. As the rider approaches, the bell rings softly. The sound of tyres rolling over snow recedes after the bicycle passes.

Refine the tyre contact, winter clothing, visible breath, natural pedalling and tracks forming behind the wheels.

Stage 3 — Winter life at the junction

The lane opens onto a wider intersection. There is an old state-run grocery, a tiny breakfast shop and a vendor selling roasted sweet potatoes.

A hand-painted period sign hangs outside the grocery. Through clearer patches of the misted display window you can see wooden shelves, a glass counter, jars of sweets, vacuum flasks, paper packages and a mechanical scale.

An old cargo tricycle loaded with winter vegetables stands nearby.

Give special attention to the sweet potato stall.

An old metal drum has been converted into a roasting stove. Its surface bears the oxidation, rust, ash and soot of repeated heating. Several roasted sweet potatoes lie on top.

The vendor wears a padded cap and a thick quilted jacket and occasionally opens the stove to check the potatoes.

Dull orange-red coals glow inside. For a moment the light reaches the gloves, the drum and the snow around it.

White steam rises slowly. Show the changing vapour where hot air meets the cold.

Once in a while, a distant street cry brings back the sound of old Beijing.

This corner should be the first place on the cold walk where you can really feel warmth. Let the player approach the stove to see the caramelised skins, steam and fire.

Stage 4 — Turning into a familiar side lane

Beyond the corner, turn into a narrower, quieter alley. The buildings close in. In places the lane is only 1.5–2.5 metres wide.

The wind eases and the buildings muffle the street. Wires, projecting eaves and snowy branches interlace overhead.

A faint wash of warm light from a room falls on one wall.

Small animal tracks follow the wall past several pots and a pile of firewood. They lead towards a vermilion gate.

Cooking smoke from a distant chimney drifts over a courtyard wall. The air grows darker and the contrast between the grey-blue sky and yellow streetlights becomes more pronounced.

Bend the lane slightly. Keep the full courtyard hidden as you approach the gate. Let roof edges, branches, chimneys, a crack between the doors and light in the windows suggest that someone is waiting at home.

Stage 5 — Pushing open the vermilion gate

This is the first great change of space. Spend time on the gate itself.

Give it the distinctive construction of a Beijing courtyard entrance. Build a grey tile roof, timber beams, brickwork and a stone surround.

A pair of worn stone gate blocks flank the entrance. The sill is raised a little and the edges of the stone steps have rounded with use.

Heavy planks form the leaves. Decades of wear have faded, cracked and stripped the vermilion paint in places.

Metal rings and studs have the dull colour of worn bronze. The address plaque carries a hutong name and number in the style of old Beijing at the time.

A thin layer of snow covers the gatehouse. Let pivots, jambs, stone blocks and steps shelter each other and collect snow accordingly. A little light escapes through the gap.

Offer a simple interaction within reach. Let the player push the gate open.

Model the actual pivots, mass, rotational inertia and damping. The rings should swing slightly and knock against the timber.

The heavy leaves open slowly inwards. Old wooden pivots rub and creak softly. The vibration shakes small pieces of snow loose from the frame or the edges of the doors. Flakes drift in with the cold air.

The first thing visible beyond the gate is a screen wall with traditional carved brick ornament.

Preserve the real sequence of a Beijing courtyard entrance. The screen blocks the view into the heart of the house. The player must cross the threshold, walk into the passage and go around the wall.

As the walls cut off the wind and the distant street, the sounds of life inside the yard become clearer.

Stage 6 — The courtyard in the first snow

This is the visual high point.

When you clear the end of the screen and emerge from the narrow passage, the whole snowy courtyard suddenly comes into view. Compose this moment through the plan, eye height, occlusion and colour relationships.

A flat expanse of thin snow lies in the middle. The principal north rooms, east and west wings, south range facing back into the court, walls and covered walkways enclose it at a believable domestic scale.

White snow lies on dark grey roofs. Deep brown rafters and beams show under the eaves. Vermilion or deep green posts, doors and window frames contrast with the aged brick.

A decades-old persimmon tree grows a little off centre.

Its leaves are gone. A thick, slightly twisted trunk rises into a fine, complex silhouette against the grey-blue sky. A dusting of snow rests along the tops of the branches.

A few ripe red-orange persimmons still hang there. Small white caps sit on some of them. Let these points of red draw the eye in an otherwise grey and white courtyard.

Several windows of the main house glow warm yellow. Moisture and a little frost cling to the glass. A figure moves behind it.

Pale cooking smoke curls from a chimney. Steam escapes through a crack in a kitchen window.

Strings of dried chillies, heads of garlic and a few ears of corn hang under the eaves.

A bicycle rests against the wall among old ceramic pots, a water jar, broom, bamboo basket, wooden stool and other things the household uses in winter.

Snow continues to fall quietly. Part of the yard has been swept. Several lines of overlapping footprints run between the main rooms and the kitchen. Under the tree the snow is still soft and undisturbed.

From this position the player should see the cold sky, white roofs, vivid persimmons, warm windows and drifting smoke together.

Bring out the stillness, warmth, signs of everyday life and feeling of belonging. Refine this view until it could stand on its own as a film still or a photograph.

Stage 7 — An orange tabby in the snow

As the player enters the courtyard, a local orange tabby peeks out from under the eaves.

At first it stays on a relatively dry stone step, watching the newcomer. Its ears turn a little and its tail moves slowly. Then it jumps down into the soft snow.

Give the cat true anatomical proportions, natural fur and convincing skeletal animation.

Pay close attention to these behaviours.

- Standing, sitting down and looking up naturally.
- Subtle ear movements in response to nearby sounds.
- Natural bend and inertia in the tail.
- Coordinated movement of the shoulder blades, spine and limbs when walking.
- Alternating front and rear paw contacts.
- Lifting the feet a little higher in soft snow.
- Stopping to shake snow off a paw.
- An occasional quiet meow near the player.
- Running from the middle of the courtyard towards the warm doorway.
- Settling under the eaves, beside the sill or in a warm spot indoors.

The size, orientation and spacing of the paw prints should match the feet and gait. Generate each print at the actual point of contact. A hind paw may land in an existing forepaw print.

Let the player crouch or look down to examine the marks at close range. Falling snow gradually fills in older prints.

Avoid sliding toy-like movement, mechanical animation loops and a weightless appearance.

If you use Blender or another tool for the model, rig and motion, retain the fully editable source, animations and export procedure.

Stage 8 — Someone is waiting inside

This is the emotional high point of the piece.

As you walk slowly towards the principal rooms, the sounds of home grow clearer. Water boils in a pot. Bowls and chopsticks clink. You hear muffled voices on an old television and someone walking across the room.

Through a misted window you can see a blurred figure approaching the door.

The door opens from inside. Someone gently lifts the thick quilted cotton curtain.

Warm light spreads through the doorway. A widening patch of yellow falls on the blue snow. A brief wisp of vapour forms where warm indoor air meets the cold.

Someone from the family appears in ordinary winter clothes worn around the house. She might be an older mother or grandmother.

She looks naturally towards the player and says this one line in plain, warm Mandarin with a Beijing accent.

“回来啦？快进屋，饺子刚出锅儿！”

Then she turns back into the room and leaves a clear way in.

Keep it quiet, natural and true to everyday life. Avoid exaggerated expressions, dramatic camera moves, cartoon acting and sentimental music.

A few convincing movements are enough. Concentrate on her silhouette in the door frame, the hand lifting the curtain, folds of clothing, shifts in weight, basic lip sync and the way interior light catches her outline and the snow.

If a real-time face is difficult to render convincingly, use the natural cover of the curtain, backlighting and a suitable viewing distance. Above all, make the moment believable.

The player chooses whether to enter. Keep the transition continuous, without forced cuts, a black screen, teleportation or a pre-rendered movie.

Stage 9 — Inside a warm home

Step over the sill into a real interior that can be freely explored.

Pay special attention to light, exposure, sound and the sense of space as you come in from the snow.

The outdoor wind and winter ambience recede noticeably. The stove, television, boiling water, dishes and people talking become clearer.

Furnish the room like an ordinary Beijing home in the 1990s.

The walls might be white lime plaster, slightly smoke-stained near the ceiling and painted pale green or blue on the lower half.

A warm incandescent bulb hangs under a simple shade.

An old CRT television stands against a wall with a knitted dust cover on top. Beside it is a dark brown modular wooden cabinet. Behind the glass doors are neat rows of teacups, drinking glasses, enamelware, certificates and family mementos.

Hang a paper calendar from 1992, a framed family portrait and an old wall clock.

In the middle of the room is a wooden dining table. On it are several plates of freshly boiled dumplings, a saucer of vinegar, a small bowl of crushed garlic, a few pairs of chopsticks, enamel plates and steaming food.

Delicate, constantly changing wisps of steam rise from the dumplings and cups of hot water.

To one side, show a working heating stove and its flue, or radiators appropriate to this household. An old aluminium kettle sits on the stove. Nearby are a bamboo-covered vacuum flask, enamel mug, coal tongs, poker and other winter necessities.

Against the wall is a wooden bed or sofa with a thick cotton quilt. A padded coat someone just took off hangs over the back of a chair. A pair of old padded shoes sits in a corner.

You can still see the snowy courtyard, persimmon tree and lights in the opposite wing through the window.

Make this a real, warm, inhabited family room. Keep the scale and depth natural. Give every object material detail that holds up to close inspection.

Stage 10 — Clearing a patch of mist from the window

This is one of the most important visual interactions in the entire piece.

Walk up to an old wooden-framed window from inside. The temperature difference has left a thick mist on the inner face of the glass. Near the edges are tiny droplets, rivulets and delicate frost crystals.

The courtyard, branches, eaves, falling snow and streetlights outside look soft, blurred and unevenly refracted through the moisture.

Let the player wipe the glass by dragging a mouse or tracing with a finger on a touchscreen.

Clear only the part of the pane that the stroke touches. Leave irregular damp edges where little beads collect. Speed, path and repeated passes should affect clarity.

Let the player draw a circle, write a character or simply rub a small patch clear.

Through that opening, see the courtyard clearly as the snow keeps falling. The tabby might be resting on the step. A few red persimmons still hang on the tree. Your own recent footprints are still visible in the yard.

The patch gradually mists over again.

Use pane-local UV coordinates, a dynamic mask, render targets, diffusion, perturbed normals and screen-space refraction as appropriate.

Keep the mist and wipe marks attached to the actual pane as the viewer moves, turns, steps back or returns to it. Avoid a fixed two-dimensional blur mask in front of the camera.

Refine the tactile response, visual feedback and emotional quality of this interaction.

Let the player stand in a warm room, looking through a patch they have cleared by hand, watching it continue to snow outside.

[Beijing courtyard houses and traditional construction]

Study the actual structure, scale, materials and historical forms of Beijing siheyuan.

Choose the scale of ordinary households. A small or medium courtyard that residents have adapted over time will work well.

Include as many of the following features as possible.

- Traditional grey brick courtyard walls.
- Small grey clay roof tiles with real thickness and a credible laying pattern.
- A hard-gable roof with flush gable walls, or another form supported by local references.
- Ridges, decorative tile ends, drip tiles and eaves.
- Wooden rafters, beams, purlins and load-bearing columns.
- Timber members joined as they would be in real construction.
- Carved brickwork, a screen wall and restrained local brick ornament.
- Substantial vermilion gates.
- Stone sills, gate blocks, jambs and steps.
- Bronze or iron ring knockers.
- Timber bolts, locks and pivots.
- Principal rooms, east and west wings, the south range and outbuildings.
- Worn timber galleries.
- Traditional lattice windows retrofitted with glass.
- Paint cracking and peeling after many coats.
- Real depth to sills, frames and sashes.
- Kitchen chimneys and flue pipes.
- Storage sheds and lean-tos built later by residents.
- Flagstones, square paving bricks, cement and patches from different years.
- External cables, electricity meters, water pipes and light fittings.
- Old television aerials on the roofs.

Study the differences between Beijing and Jiangnan buildings in roof form, tile colour, building scale, walls and plan.

Avoid the grandeur of a palace, princely mansion, tourist attraction or ornate period set. This house has been home to an ordinary family for a long time.

Give every member a credible load path, scale, joint, thickness and signs of use.

Let snow respond to construction. Accumulation on eaves, tiles, wall caps, sills, frames and the top of a gate should differ in shape and depth.

[Continuous snowfall]

Snowfall and snow cover are central technical and artistic tasks. Invest in a three-dimensional system with convincing physical behaviour.

This is a gentle first snow. Moisture has made some flakes clump together.

Avoid simple white dots, fixed flat snowflake images and screen overlays of snowfall footage. Organise snowfall by distance.

1. Near flakes

- Vary size and shape naturally.
- Give some flakes discernible ice crystal silhouettes at close range.
- Let them rotate and tumble in the air.
- Vary fall speed with size.
- Include irregular lateral drift and air resistance.
- Suggest changing focus and motion as flakes pass close to the lens.
- Pick up local warm light from streetlamps and rooms.
- Keep crisp silhouettes against dark backgrounds.

2. Middle distance

- Give dense flakes true spatial depth.
- Let them move with local variations in the wind field.
- Introduce small eddies and changes of direction at building corners.
- Respect depth and occlusion around branches, buildings and people.
- Show layers of naturally directed falling snow in the beam below a lamp.

3. Distant snowfall

- Make distant flakes smaller and more numerous.
- Reduce contrast with distance.
- Blend them into the winter haze and atmospheric perspective.
- Avoid conspicuous pixel shimmer.

Use GPU particles, instancing, spatial partitioning, depth occlusion, wind sampling and appropriate collision checks.

Cover every explorable area. Prevent snow from passing in quantity through roofs, eaves, sheltered entrances, indoor ceilings and solid objects.

Keep outdoor snowfall out of the room. When looking through the window from inside, the same continuous snowfall should still be visible.

[Snow accumulation and interaction]

Develop a snow layer that occupies real space and responds to contact. Avoid replacing the entire ground, roof and object surfaces with a uniform white material.

Calculate or approximate the distribution of snow using these factors.

- Surface normals and orientation.
- Shelter from buildings and other objects.
- Protection under eaves.
- Slope.
- Wind direction and local wind strength.
- Depressions and object edges.
- Persistent shade.
- Heat sources and temperature differences between indoors and out.
- Areas already swept by residents.
- Traces of people, animals and vehicles.

Capture the range of surfaces seen after a first snow. Aim for a typical depth of 1–4 cm, with deeper pockets in sheltered corners, tile channels and drifts. Give the layer real thickness, airiness and soft outlines.

1. Roofs and objects

- Form a continuous, slightly undulating blanket above the tiles.
- Fill the channels between tiles more deeply.
- Break up the edge of the snow along the eaves.
- Round the edges of the layer on top of walls and give it thickness.
- Let snow cling to the upper side of branches in the correct direction.
- Build local patches on bicycle saddles, crossbars and baskets.
- Match the shape of the stone gate blocks, pots, firewood, water jars and window ledges.
- Add a thin dusting on bamboo poles, wires and narrow objects.
- On vertical walls limit snow to credible recesses, ledges and windblown deposits.

For important close objects use snow geometry, locally generated meshes, displacement maps or other methods that convey thickness. Avoid relying on normal-based tinting alone.

2. Dynamic footprints

Every step should change the snow. Use actual world position, direction of movement, speed and alternating feet.

- Compress new snow under the sole.
- Leave a print with real depth.
- Retain the fine tread pattern.
- Raise a small rim at the edge.
- Expose a darker, wetter layer where the snow is packed.
- Increase compaction with repeated steps.
- Vary stride and left-right offset naturally.
- Change the orientation of each print correctly on turns.
- Stop making prints when the walker stops.
- Keep believable foot placement when backing up, sidestepping or pivoting.

Consider a world-space height field, dynamic render targets, contact masks, GPU displacement and dynamic normal reconstruction.

A footprint should alter surface normals, roughness, colour, contact shading and local geometry. Avoid translucent black footprint decals on white ground.

After walking the length of a hutong and turning back, you should still see your trail. Turning the camera or leaving the current view must not immediately erase it.

3. Bicycles and animals

- Leave a continuous, narrow line of compressed snow under each rolling tyre.
- Keep tracks aligned with the real wheel positions and steering.
- Match paw prints to the size and heading of the cat's feet.
- Match the prints of residents crossing the courtyard to their animated gait.
- Allow existing and fresh tracks to overlap.
- Preserve broom marks and stray snow on swept ground.

4. Fresh accumulation and filling in old tracks

Let new snow accumulate slowly throughout the experience.

Footprints and tyre tracks fade gradually. A thin covering returns where nobody has stepped for a long time.

Set rates according to real-world scale and the duration of the walk. An accelerated demonstration mode is optional. Keep normal changes slow and natural.

5. Snow material

Develop a dedicated, physically convincing snow shader.

- Suggest subsurface scattering and soft transmission within the layer.
- Give fine ice crystals directional glints.
- Show soft grain in fresh snow.
- Add small, natural height variations.
- Bring the blue sky into shaded snow.
- Tint local areas with warm light from lamps and rooms.
- Give packed and fresh snow different reflective properties.
- Darken thawing areas and make them look wetter and more reflective.
- Differentiate the roughness of thin ice and loose snow.

Avoid the appearance of white plastic, foam, cream, sand or a perfectly flat white carpet.

Inspect the material repeatedly from low angles, close up and against the light.

[Winter trees and the natural setting]

Build the deciduous trees and plants of early winter in Beijing.

Give special attention to the old persimmon tree. It should be the defining feature of the courtyard. Find photographs of real persimmon trees in winter.

Study these details.

- A thick, irregular trunk shaped by years of growth.
- Longitudinal cracks and naturally weathered bark.
- A credible branching structure all the way up from the roots.
- Limbs of varying thickness and growth direction.
- Fine, dense twigs completely stripped of leaves for winter.
- Snow resting naturally on the tops of branches.
- A few ripe red-orange persimmons.
- Shallow dents, speckles and subtle colour variations in each fruit.
- Dry calyxes at the tops.
- A patch of white snow on some fruit.

Bend the finer twigs under gravity and the weight of the fruit. Let a few branches sway slightly in the winter breeze.

An occasional clump of snow might drop from a branch and kick up fine powder when it lands.

In the lanes, add old scholar trees, white poplars, jujubes, a few evergreen pines and cypresses, and winter-dry vines.

Keep yellowed grass at the foot of the walls, leaves left behind after sweeping and dormant plants in residents' pots.

Give the winter trees enough branching complexity. Avoid simple forks, repeated low-poly trunks and arbitrary tree shapes.

[Winter belongings and period details]

Refine the everyday things Beijing households used in the early 1990s, especially the following.

1. Lanes and courtyards

- Black 28-inch roadster bicycles.
- Old cargo tricycles with wooden beds.
- Bicycle baskets, rear racks, locks and mudguards.
- Bamboo brooms, iron shovels, dustpans and wooden-handled tools.
- Honeycomb coal briquettes stacked in wooden crates.
- Briquette tongs and old coal buckets.
- Firewood and bundles of twigs.
- Winter stores of Chinese cabbage, radishes and potatoes.
- Vegetables protected by old quilts or canvas.
- Large glazed earthenware water jars with wooden covers.
- Wooden stools, bamboo chairs and folding tables.
- Quilts, towels and heavy winter clothes hung out to air.
- Old vacuum flasks, enamel basins and sheet-metal buckets.
- Electricity meters, letterboxes, address plates and public-address horns.
- A shared tap and a simple outdoor washing area.
- Old newspapers and faded neighbourhood notices.

2. Winter street trade

- A sweet potato roaster made from an old steel drum.
- Roasted sweet potatoes with caramel-coloured skins.
- Handmade paper bags and newspaper wrappers.
- An old mechanical scale.
- A small winter vegetable stand.
- A period glass counter in the grocery.
- Paper price cards.
- Traditional food packaging.
- A few skewers of candied hawthorn in season.
- Condensation on the shop windows.
- Warm incandescent bulbs and old fluorescent tubes indoors.

3. Household furnishings

- A CRT television.
- A dark brown wooden wall unit.
- Glass cabinet doors and small display pieces.
- A mechanical wall clock.
- A paper calendar for 1992.
- Original family photographs in wooden frames.
- A bamboo-clad vacuum flask.
- Red or white enamel mugs.
- An aluminium kettle.
- A thick quilted door curtain.
- A wooden dining table, benches and traditional chairs.
- An old sofa and knitted dust covers.
- A hot-water bottle, quilts, scarves, gloves and padded shoes.
- Heating equipment with a correctly constructed flue.
- Pots, knives and other kitchen utensils, a chopping board, rolling pin and flour sack.

4. Dinner and home cooking

Give special attention to a table of freshly cooked homemade dumplings.

- Realistic pleats in the wrappers and natural differences in shape.
- White porcelain plates or plates with traditional patterns.
- A faint moist sheen on the dumplings.
- Vinegar and crushed garlic in small dishes.
- Wooden chopsticks set down in different positions.
- Steaming cups.
- Water boiling in an iron pot.
- A kitchen board still dusted with flour after preparing dinner.
- Fine steam lit by warm indoor light.

Avoid identical copies of the food. Vary the shape, folds, orientation and contact between individual dumplings.

Give important objects accurate silhouettes, materials, contact shadows and signs of use at close range.

[HDR global illumination and winter atmosphere]

Lighting is one of the central technical challenges. Show the colour temperature difference between cool sky light and warm artificial light on an early winter evening.

Preserve genuine high dynamic range throughout the scene. Snow clouds cover the sky, so most outdoor light is soft and diffuse.

1. Winter sky light outdoors

- Cool grey-blue diffuse light from the sky.
- Very soft shadows with almost no hard edges under cloud cover.
- Natural ambient occlusion between houses and courtyard walls.
- A trace of winter sunset on the far horizon.
- Dark silhouettes of bare branches and rooflines.
- A gradual loss of sky light in the narrow lanes.
- Differences in brightness according to the orientation of building surfaces.
- Changes in the visibility of falling snow against light and dark backgrounds.

2. Light bouncing off the snow

This is a particularly important source of realism. Fresh snow has high diffuse reflectance.

Use a global illumination calculation or a convincing approximation to show how snow fills in the surrounding shadows.

- Ground snow reflects cool sky light onto the lower parts of buildings.
- Snowy roofs provide soft fill on nearby walls.
- Reflected light reaches faces and the undersides of clothing.
- Shadows on grey brick soften when snow covers the ground.
- Yellow streetlight bounces off snow onto door frames and tree trunks.
- Light from inside bounces off the snow by the entrance, picking out the threshold and the edge of the figure.

Avoid simulating this simply by raising global ambient intensity.

3. Warm indoor lighting

- Warm incandescent illumination.
- Multiple bounces off wooden furniture, pale walls and the tabletop.
- Kitchen light scattered in steam.
- A faint orange-red glow inside the heating stove.
- A subtle, shifting cool light from the television.
- Warm light passing through glass and window frames into the courtyard.
- A changing pool of light as the curtain is lifted.
- A natural exposure relationship between the different brightness levels on either side of a window.

Spend time looking at the lit windows from outside. Render glass reflection, transmission, depth into the room and occlusion. Avoid uniform glowing yellow rectangles.

4. Where cold and warm spaces meet

Refine these situations.

- Snow falling below a yellow streetlamp.
- Snow warmed by light from the sweet potato roaster.
- A sliver of light widening as the gate opens.
- Indoor light spreading over blue snow as the curtain rises.
- A lit room seen through frosted glass.
- Looking out of a warm room at a blue, snowy courtyard.
- Automatic exposure changes on entering the house.

Combine offline path tracing, baked multi-bounce diffuse light, HDR irradiance probes, lightmaps, real-time shadows, local dynamic lights, reflection probes and volumetric scattering as appropriate.

Account for moving doors and windows when using baked lighting. If opening a door substantially changes the light, combine data for multiple lighting states with dynamic local sources and occlusion.

Preserve believable relationships between light energy and the response of each material.

[Winter smoke, steam and visible breath]

Build a convincing spatial system for winter vapour and smoke. Distinguish the following volumetric effects.

1. Cooking smoke above the roofs

- Rise slowly from each chimney opening.
- Give the plume some initial upward velocity.
- Spread gradually with height.
- Drift to one side in the winter wind.
- Vary emissions between chimneys.
- Merge into the sky with distance.

2. Steam in the kitchen and above hot food

- Fine vapour over boiling water.
- A steady rise of steam from freshly cooked dumplings.
- Slow wisps over hot tea.
- White steam around the sweet potato stall.
- Visible layers of vapour in warm indoor light.

3. Visible breath

- A short cloud as a person exhales outdoors.
- A rhythm tied to the person's activity.
- Small changes in breathing rate while cycling or walking.
- Rapid diffusion and dissipation in cold air.
- Drift in the direction of the wind.
- An occasional, very faint glimpse of the player's own breath in first person.

4. Vapour caused by the temperature difference across the threshold

- A brief flow of warm air when the door opens.
- Vapour escaping from an open kitchen window.
- Droplets and a light frost on the glass.
- Subtle changes to the distribution of mist near heat sources.

Use soft particles, depth fading, noise fields, local volume rendering or other real-time methods. Avoid identical white transparent cards for every kind of smoke.

Give the plumes soft edges, credible depth, a response to light, diffusion in the moving air and distinct lifetimes.

[Moving doors, windows and interactions]

Build the main doors and windows as interactive objects with plausible mechanical construction.

Support the following actions.

- Push the vermilion gate open and close it.
- Watch the knockers swing with the leaves.
- Step over a stone sill.
- Open and close the wooden door to the main rooms.
- Lift a heavy winter curtain.
- Wipe condensation off the glass from inside.
- Crouch to inspect footprints and paw prints.
- Approach the heater to experience changes in light and sound.
- Sit on a wooden chair or sofa and look outside.
- Switch an old radio on and off.
- Interact gently with the tabby.

Give the quilted curtain noticeably more weight and damping than thin summer fabric. You can reuse the cloth simulation from the Shanghai shikumen scene, adapted for the thickness, attachments and collision behaviour of the winter curtain.

Handle collisions between curtain, door leaves, window sashes and nearby objects.

Maintain consistent states for doors and windows, light, sound and snow through repeated trips in and out.

Make the interactions feel like part of the world. Show only a small prompt when the player comes close enough to act.

[First-person camera and photography]

Let the player walk freely with a natural first-person view. Aim for the feeling of wearing a wide-angle camera on a slow walk home through the first snow in an old Beijing neighbourhood.

Implement these camera characteristics.

- Eye height at a realistic 1.55–1.70 metres.
- A natural winter walking speed.
- Cautious starts, turns and stops.
- Small changes in gait with snow depth.
- Slight vertical head movement while walking.
- A natural shift of weight from side to side.
- Smooth movement up and down steps and over sills.
- Natural eye-height changes when crouching or standing up.
- Wide-angle perspective.
- Slight barrel distortion.
- Automatic exposure based on actual HDR scene luminance.
- Gentle highlight compression.
- Tone mapping that retains detail in the snow.
- Fine film grain and sensor noise.
- Restrained vignetting and chromatic aberration at the edges.
- Natural light scatter around warm lamps.

Pay close attention to metering in the snow. Large white areas can leave the image underexposed. Use appropriate luminance metering, exposure compensation and tone mapping to keep snow naturally bright while retaining tonal variation, fine texture and detail in shadows.

Work on the eye's adaptation from outdoors to indoors.

The room may look a little dim at first. As vision adjusts, the furniture, household details, hot food and figures become clear.

Turn around and look out. The snow can appear bright, but you should still see detail in buildings, branches and falling flakes.

Avoid hunting exposure, excessive sharpening, clipped snow highlights and heavy filters.

Optionally add a momentary trace of condensation on the lens on entering the warmth. Keep it very subtle and provide a way to disable it so it does not get in the way of looking around.

[Environmental audio and winter acoustics]

Sound is essential to the cold, the quiet and the warmth of coming home.

Use the Web Audio API, Three.js positional audio or another high-quality real-time audio system. Model localisation, distance attenuation, walls blocking sound and the different acoustics indoors and out.

Prioritise original generated sounds, original recordings and material licensed for public redistribution.

1. Winter ambience outdoors

- A faint cold wind.
- A light rustle as wind passes through bare branches.
- Air moving around wires and through gaps in buildings.
- A little snow dropping from a branch.
- Occasional distant birds.
- The sounds of people at the far end of the lane.
- Distant traffic softened by buildings and snow.

Snowfall is usually very quiet. Avoid a constant high-frequency hiss like heavy rain. Let the snow absorb some high frequencies to give the winter streets their soft, hushed quality.

2. Footsteps in snow

Design separate sounds for different surfaces.

- Loose new snow compressing underfoot.
- Snow packed down by repeated footsteps.
- A thin layer of snow over stone slabs.
- Wet concrete.
- Stone thresholds and steps.
- Wooden and cement floors indoors.

Synchronise the sound with gait, left and right foot positions, the creation of prints and walking speed. Use multiple samples and slight random variation to prevent obvious loops.

3. Life in the hutong

- The clear ring of an old bicycle bell.
- Tyres compressing snow.
- A chain, frame and kickstand.
- Neighbours sweeping, shovelling snow and opening or closing gates.
- A vendor's call in the distance, characteristic of old Beijing.
- A short, casual exchange between neighbours with Beijing accents.
- A low fire at the sweet potato stall.
- An occasional dog barking deep in the lanes.
- A soft meow from the cat and purring at close range.

4. Inside the home

- A wooden door rubbing and creaking as it moves.
- Metal rings and a bolt knocking.
- The sound of thick cloth being lifted.
- The quiet sound of the stove and heater.
- An aluminium kettle heating up.
- Water boiling in an iron pot.
- Dumplings being put into the water and lifted out.
- Chopsticks, bowls, porcelain and enamelware touching.
- The tick of the wall clock.
- Original television and radio programmes at low volume.
- Family members speaking naturally with Beijing accents.

Take particular care with the line welcoming the player home.

“回来啦？快进屋，饺子刚出锅儿！”

Make it unassuming and familiar, coming from a real place in the room. Avoid a commercial announcer's voice, theatrical delivery and conspicuously synthetic intonation.

5. Changes in sound as you move indoors

The courtyard walls and gate muffle the street as the player steps inside the compound.

Pushing open the front door brings indoor sounds into focus. When the curtain lifts, the wind and household sounds mix briefly.

Close the door and the wind drops away. Now you hear the clock, boiling water, the fire and the family talking. Move up to a window and you can just hear the wind again.

The player should be able to tell by ear alone whether they are in the lane, the entrance passage, the courtyard or the room.

Leave music off by default. Let footsteps, wind, wood, fire and a simple greeting carry the emotional experience.

[Time passing and the onset of night]

If performance and engineering constraints permit, let the light change slowly from 4:30 in the afternoon towards nightfall.

As the player lingers, the sky gradually deepens from luminous grey-blue to dark blue. Warm light becomes more visible in residents' windows. Old streetlights come on one by one. The outside lights in the courtyard come on too.

Alternate cool and warm colours on the snow under different artificial lights. Flakes continue to fall. Snow slowly builds up on roofs and in the yard. Fresh snow covers older prints.

Keep the timing plausible. Avoid sudden day-to-night changes in a short span.

For baked global illumination, consider interpolating probes, lightmaps and sky environments from multiple times of day.

If a full transition would compromise visual quality, prioritise a single, carefully lit early winter evening. Separate daylight, dusk and night viewing presets are optional.

[Controls and interaction design]

Support desktop and mobile browsers.

On desktop, use WASD to walk, mouse drag or pointer lock to look around, arrow keys to adjust the view, and controls for walking speed and crouching.

On mobile, provide a virtual stick on the left, touch dragging on the right to look around and simple buttons for interacting with nearby objects.

Include an automatic walk.

The walk should start in the snow, pass the bicycle and the winter street corner, take in the sweet potato stall, turn down the smaller lane, push open the gate, go around the screen, reveal the whole courtyard, watch the cat and finally enter the warm room.

Vary the pace at important views. Pause naturally after rounding the screen, when the courtyard opens up. Slow down as the family member lifts the curtain to greet you.

End by the window, or sit quietly in a chair watching the snow. The user can take over the view and movement at any time.

Support all of the following.

- Walk freely.
- Take an automatic walk.
- Push doors open and close them.
- Lift the quilted door curtain.
- Crouch to look closely.
- Wipe mist off the glass.
- Sit down and stand up.
- Interact simply with the cat.
- Return to the start of the hutong.
- Go directly to a courtyard viewing mode.
- Listen to the snow from inside.
- Adjust ambience volume.
- Enter fullscreen.
- Hide the entire interface.
- Reduce camera movement for accessibility.

Implement credible collisions, threshold crossing, steps, ground height following and movement boundaries.

Move the collision area with the door leaves so the player can walk through the opening.

Keep the interface minimal. Show small prompts only when close to an interactive object. Omit quest lists, navigation maps, achievements and game markers that break immersion.

[Development process and quality]

Find the necessary photographs and videos and use visual analysis tools to study them.

Give priority to the following photographic and film references.

- Beijing hutongs from the late 1980s to the early 1990s.
- Winter life in the old neighbourhoods of Beijing.
- Traditional homes around Shichahai, Dongsi and the Drum Tower.
- Construction and plans of real Beijing courtyard houses.
- Carved brick screen walls and vermilion gates in Beijing.
- Snow on hutongs, grey brick walls and grey tiled roofs.
- Winter trees in Beijing, including bare scholar trees, jujubes and persimmons.
- Red persimmons left on the branches in winter.
- The first snow on bicycles and ordinary household objects.
- Fresh and packed snow, footprints, tyre marks and melting snow.
- Actual footage of falling snow under a warm yellow streetlight.
- Old sweet potato stalls, honeycomb briquettes and cabbages stored for winter.
- Interiors of ordinary Beijing homes in the 1990s.
- Frost, condensation and wipe marks on old window glass in winter.
- Real cats walking and playing in snow.
- Breath in cold air, chimney smoke and kitchen steam.
- Exposure changes when walking indoors at dusk in winter.

Use the evidence to study architectural proportions, historical detail, snow depth, object scale, light reflected off snow, wind direction, colour, interior lighting, household goods and the movement of people and animals.

Make full use of subagents. Divide these tasks sensibly and work on them in parallel.

1. Rendering foundations, HDR pipeline, winter sky light and multi-bounce global illumination.
2. Old hutongs, grey brick buildings, traditional gates and a complex neighbourhood plan.
3. Courtyard architecture, the screen wall, principal rooms, wings and covered walkways.
4. Original texture generation for grey brick, tiles, wood, old paint, stone and weathered surfaces.
5. Snow particles, three-dimensional wind, shelter and flake motion.
6. Snow on objects and roofs, snow materials and ice crystal highlights.
7. Snow height fields, dynamic footprints, bicycle tracks and paw prints.
8. Old scholar trees, persimmons, winter branching and snow on branches.
9. Bicycles, winter street life, the sweet potato stall and everyday objects of the 1990s.
10. Domestic interiors, furniture, the dining table, food and heating.
11. Old windows, mist, frost crystals, realistic refraction and finger wiping.
12. The tabby's 3D model, fur, skeletal animation and contact with snow.
13. Winter clothing and characters, cycling, the family greeting and everyday events.
14. Cooking smoke, steam, visible breath and winter atmosphere.
15. Opening doors, the quilted curtain, interactions indoors and out and the first-person camera.
16. Footsteps on snow, ambient sound, spatial acoustics and everyday dialogue with a Beijing accent.
17. Performance tuning, real browser tests, visual review and consistent art direction.

Use the same world coordinates, real-world scale, historical period, weather parameters, material standards, lighting system and art direction across tasks.

Integrate, run and inspect the work continuously. Pay particular attention to spatial and temporal relationships between buildings, props, animals, people, doors and windows, snow, light and sound.

[Browser testing and iterative visual development]

Go beyond writing the code.

Run the scene in an actual browser. Walk in first person, turn, approach buildings, inspect the snow, make footprints, push the gate open, enter the courtyard, watch the cat, go indoors and wipe the window.

Take screenshots from multiple angles and use visual analysis tools to examine each iteration.

Check at least these views.

1. The mouth of the Beijing hutong in the first snow.
2. Snow up close on a grey brick wall, an old wooden gate and a roof.
3. Flakes falling under a streetlamp.
4. A close look at snow on a bicycle.
5. Looking down at the footprints just made.
6. Looking back at a trail of footprints after walking some distance.
7. Tyre tracks forming as the bicycle passes.
8. The sweet potato stall and glowing coals at the corner.
9. A composition of chimneys, roofs and winter trees.
10. Changing warm and cool light in the narrow side lane.
11. A first-person view in front of the vermilion gate.
12. The knockers and pivots moving as the gate opens.
13. The traditional screen wall seen from inside the entrance passage.
14. The first full view of the courtyard after rounding the wall.
15. The old persimmon tree, white snow, grey tiles and warm windows in one composition.
16. The moment the tabby jumps off the stone step into the snow.
17. The paw prints and the cat's movement up close.
18. Interior light and frost on the main room windows.
19. The instant the curtain lifts and warm light falls on the snow.
20. The family member greeting you at the door.
21. The exposure transition from the cold yard into the warm home.
22. The furniture, television, stove and dinner on the table.
23. Freshly cooked dumplings and rising steam at close range.
24. The same patch of glass before and after wiping.
25. The full snowy view from inside through the clear patch.
26. Sitting quietly in the room looking outside.
27. Stepping back into the yard and looking towards the warm room.
28. Looking back from deep in the courtyard towards the gate and the way home.

Put views 11 through 21 side by side in sequence. Evaluate the entire passage from opening the gate, around the screen to the snow, through the greeting and into the warmth of the house.

Record or watch continuous sequences of snowfall, footprints forming, the cat moving, the gate opening, the curtain lifting, lighting changes and the glass being wiped.

Actively look for these problems and iterate until they are fixed.

- Wrong courtyard proportions, construction or period.
- Buildings that look uniformly refurbished for tourism.
- Identical snow depth on all roofs and objects.
- Snow on implausible vertical or sheltered surfaces.
- Snow that looks like white plastic, cream or a flat white plane.
- Flakes that read as screen particles, white dots or repeated textures.
- Snow passing through roofs, rooms, sheltered gateways or solid buildings.
- Footprints that look like black stickers without depth or compaction.
- People and bicycles leaving no marks as they cross the snow.
- Mechanical cat movement, incorrect anatomy or floating paws.
- Incorrect pivots, clipping curtains and awkward interactions.
- A weak reveal on entering the courtyard.
- Windows that all look like the same glowing rectangle.
- Abrupt changes of light between inside and outside.
- Auto exposure failing in a large field of snow.
- Blown highlights that erase detail in snow and tiles.
- Smoke and steam that look like identical flat cards.
- Indoor props that look too clean or lack signs of use.
- Condensation that looks like a fixed screen blur.
- Wipe marks that slip off the surface of the glass.
- Distracting expressions, movement or dialogue.
- Sound so busy that the winter quiet disappears.
- Artificial-looking computer graphics and obvious procedural repetition.

Keep comparing the work with photographs of Beijing in snow, historical photographs of daily life, records of traditional architecture and winter home movies.

Iterate on the look, materials, physical behaviour, light, animation, sound and spatial composition until the scene has the photographic credibility of a winter evening in Beijing in the 1990s.

[Performance and engineering]

Make the entire scene run in real time in modern browsers.

Use Three.js, WebGL 2, WebGPU or other suitable real-time graphics technology.

Apply the following techniques where appropriate.

- Half-float HDR render targets.
- Linear colour space and physically based lighting.
- Offline path-traced light baking.
- Multiple diffuse bounces and irradiance probes.
- Lightmaps and local reflection probes.
- Real-time dynamic and contact shadows.
- Custom GLSL or WGSL shaders.
- GPU snow particles.
- A shared three-dimensional wind field.
- Shelter-aware snow distribution.
- A dynamic snow height field.
- GPU displacement and normal reconstruction.
- An approximation of subsurface scattering in snow.
- Dynamic footprints and fresh snowfall filling them in.
- Volumetric smoke and depth-aware soft particles.
- Condensation, refraction and dynamic wipe masks on glass.
- Cloth physics and skeletal animation.
- Geometry batching and instanced rendering.
- Levels of detail, frustum culling and occlusion management indoors and out.
- Adaptive rendering resolution.
- High-quality antialiasing and temporal stability.
- Spatial audio using the Web Audio API.

Solve for the combined cost of continuous snowfall, wide areas of snow cover, complex winter trees, dynamic prints, full interior and exterior spaces, densely placed domestic objects and animal animation running together.

High-resolution dynamic simulation can be local to nearby snow. Use static geometry and material approximations for distant snow where suitable.

Preserve print state in areas already visited. Manage the area covered by dynamic textures and their GPU memory use.

Adjust the cost of unseen areas depending on whether the player is in the street, courtyard or room.

Measure frame rate, frame time, draw calls, triangle count, texture memory, load time and principal bottlenecks in different areas.

If development is limited to software WebGL, clearly distinguish software rendering checks from hardware performance. Avoid unverified frame rate claims.

Prioritise original procedural geometry, materials, animation, sound and assets that can legally be redistributed in a public open-source project.

If you use Blender or other tools for buildings, animals, people, furniture or complex assets, retain editable sources, generation scripts, construction notes and optimised runtime exports.

Deliver a complete working project with the code, directory structure, startup instructions, asset generation steps and necessary technical documentation.

If working in the existing threejs-x-space project, follow its current AGENTS.md, design and asset guidance, package structure and GitHub Pages deployment requirements.

First read and study the existing experiences of a Japanese alley after rain, an old hillside lane in Chongqing, a canal lane in Suzhou, a Shanghai shikumen neighbourhood and a neon-lit rainy night in Hong Kong.

Reuse proven approaches to HDR rendering, global illumination, dynamic materials, particles, cloth simulation, glass refraction, skeletal animation, first-person controls, automatic exposure, interactions and spatial audio.

Focus new work on convincing snowfall, snow depth and deformation, persistent tracks, continuous passage between outdoors and indoors, glass condensation, animal movement and emotionally resonant everyday events.

Keep this experience as its own new scene in the existing Portal. Preserve the other experiences.

Save the complete original creative prompt in the appropriate project documentation directory, along with implementation notes, key rendering parameters, asset generation methods, physics settings and reproduction instructions.

Run all project checks. Test desktop, mobile, the production build and actual browser interactions.

Deliver high-resolution screenshots from several viewpoints and a video preview of the real render. Show the snowy walk, the gate opening, the courtyard in snow, the cat, the family greeting, going inside and wiping the glass to look out.

[The final artistic goal]

Remember what matters most in this piece. Winter, Beijing, childhood, family and the memory of coming home.

1992.

Beijing.

The first snow of winter.

Half past four in the afternoon.

It is almost dark.

You are walking alone down a quiet old hutong.

Snowflakes drift slowly out of the sky.

Grey courtyard walls.

Black roof tiles.

An old scholar tree stripped of its leaves.

The dim yellow of a streetlamp just coming on.

In the distance, someone in a padded cap rides slowly past.

The clear note of the bicycle bell echoes down the lane for a moment.

Then it is quiet again.

The snow creaks softly underfoot.

A long trail of footprints stretches out behind you.

At the corner, an old man is selling roasted sweet potatoes.

There is a faint red glow inside the stove.

White steam unfurls slowly in the cold air.

You walk on.

Take a familiar turn.

Pass a grey brick wall.

At last you come to a wooden gate, its vermilion paint a little faded.

You reach out and push.

A creak.

That familiar sound of the hinge.

A few small clumps of snow fall from the door frame.

Step over the sill.

Go around the screen wall.

A quiet courtyard opens up before you.

A layer of snow has settled on the roofs.

Just a few bright red persimmons are left on the old tree.

An orange tabby comes running out from under the eaves.

It leaves a little trail of plum blossoms in the snow, one paw print at a time.

The windows of the main house glow warm yellow.

Cooking smoke curls up from the chimney.

Something is playing on the television inside.

You can hear pots and bowls in the kitchen.

Suddenly the door opens.

The thick cotton curtain lifts.

A shaft of warm light falls on the white snow.

From inside comes the most ordinary thing in the world.

“回来啦？快进屋，饺子刚出锅儿！”

You step inside.

Close the door.

The wind outside grows quieter.

It is warm in here.

There is a plate of freshly boiled dumplings on the table.

The kettle is steaming on the stove.

The old clock on the wall keeps ticking.

You walk over to the window.

The glass is covered in a thick mist.

You reach out and gently rub a little patch clear.

Through the glass,

you can see that it is still snowing.

The persimmon tree in the yard.

The orange cat under the eaves.

And the line of footprints you just made.

Leave the player with a feeling that is very real and hard to put into words.

Winters seemed especially cold when we were children.

The snow seemed deeper, too.

The walk home seemed so long.

But however cold it was outside,

as soon as you pushed that door open,

there was always a light on inside.

There was always someone waiting for you to come home.
```

</details>
