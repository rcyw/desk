---
title: Three.js · 1996 年上海弄堂的夏天
description: 在 The Long Summer 里走进石库门弄堂。风掀起床单，车铃响了，父亲和自行车的影子先落在白棉布上。
lang: zh-CN
publishedAt: '2026-12-26'
sources:
  - label: The Long Summer · 原始提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/8c7be74148c0a610e834f5b55ec810c5935e9720/packages/experience-shanghai/docs/original-prompt.md
    revision: 8c7be74
  - label: The Long Summer · 布料、风场与透光
    url: https://github.com/cofy-x/threejs-x-space/blob/8c7be74148c0a610e834f5b55ec810c5935e9720/packages/experience-shanghai/docs/wind.md
    revision: 8c7be74
  - label: The Long Summer · 推车动作与投影
    url: https://github.com/cofy-x/threejs-x-space/blob/8c7be74148c0a610e834f5b55ec810c5935e9720/packages/experience-shanghai/docs/life.md
    revision: 8c7be74
  - label: The Long Summer · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/8c7be74148c0a610e834f5b55ec810c5935e9720/apps/portal/public/shanghai.webp
    revision: 8c7be74
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/8c7be74148c0a610e834f5b55ec810c5935e9720/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/8c7be74148c0a610e834f5b55ec810c5935e9720/apps/portal/public/shanghai.webp" width="1440" height="810" decoding="async" referrerpolicy="no-referrer" alt="上海石库门弄堂，两侧是砖墙和木门，白床单横跨巷子，斜阳照亮了竹椅和湿水泥地。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/shanghai) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/8c7be74148c0a610e834f5b55ec810c5935e9720/packages/experience-shanghai) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/8c7be74148c0a610e834f5b55ec810c5935e9720/packages/experience-shanghai/README.md) · [原始提示词英译全文](https://github.com/cofy-x/threejs-x-space/blob/8c7be74148c0a610e834f5b55ec810c5935e9720/packages/experience-shanghai/docs/original-prompt.md)

点开扬声器，再按空格键或点「Auto walk」。走到梧桐树下时，先留意床单下沿露出的那片阳光。等车铃响过，看看前轮的影子从哪里出现。第二遍可以从竹竿右侧绕到床单背后，看推车的人离棉布有多近。

## 从零复刻上海石库门弄堂

下面的中英文提示词由原稿和已上线版本的制作笔记整理而成。把人物投影安排在第一轮验证，方便在搭建整条弄堂之前，先确定太阳、床单和车轮的位置。

```text
请从空项目开始，用 Three.js、TypeScript 和 WebGL 2 制作可在浏览器自由行走的《漫长的夏天》。交付完整源码、可运行的构建和实机录制的漫步视频。让人记住一个很短的瞬间：玩家先在白床单上看见人和自行车的影子，几秒后才看见下班回家的父亲。

【先在浏览器里搭出这一幕】
以米为单位，Y 向上，沿 −Z 走进弄堂。先做水泥地、竹竿、白棉布、树枝、一个人和一辆自行车。把相机放在 (−0.38, 1.62, −50.23)，朝向 Z = −54 的床单。竹竿高 2.65 米。太阳位于床单背后，从表面指向太阳的方向取 (0.112, 0.36, −1) 并归一化。

父亲沿 +X 推车，车轮在 Z = −54.64，人走在 Z = −55.04。轮半径 0.355 米，轴距 1.10 米。先用平整布面检查投影。遮挡物距离布面沿 Z 方向为 d 米时，影子向左移 0.112d 米，向下移 0.36d 米。车轴的影子应离地约 12.5 厘米。若车轮看不见，先检查车与布的间距、下摆高度和树荫。

通过同一盏方向光的动态阴影贴图，让真实的人和车把影子投到变形后的网格上。背光面按光线入射角、布料厚度和光源可见度计算漫透射。保留夹子下的褶皱、双层折边、缝线和逆光中的织纹。禁止剪影贴图、视频替身和屏幕遮罩。绕到侧面和背面确认遮挡关系。

【让风先到，车铃随后】
三张床单从左到右的宽和垂长分别为 1.68 × 2.36、1.79 × 2.50、2.23 × 2.58 米。左侧背风，右侧最干。固定上沿，留出横向余量。用 Verlet 积分和位置约束，每秒 60 步，每步迭代四次，处理重力、拉伸、剪切、弯曲、阻尼和相邻布边碰撞。按当前法线施加风压，让较湿的布反应更慢。约束下摆，避免穿过地面、桌子和推车通道。

玩家靠近时启动一次可旁观的事件。第 1.65 秒左右阵风最强，两幅床单先后鼓起，阳光从下摆扫过湿地，再随布料回落收窄。同一阵风带动树叶、树影和沙沙声。第 5 秒响车铃，约第 8 至 12 秒车轮和人影掠过布面，父亲才从右侧走出来。

他穿浅色短袖衬衫、深色长裤，后架绑着旧公文包。楼上的窗户推开，孩子喊一声“阿爸！”。他抬头应一声，停好车、踩下脚撑、取包进门。用把手位置约束双手，以走过的距离除以轮半径计算转角，支撑脚落地期间保持位置稳定。优先打磨推车和停车，允许从已经下车开始。镜头不锁定，离开街区再回来能重看。

【把这一幕放回 1996 年上海的夏天下午五点半】
查阅当年的生活摄影、里弄平面和老物件照片，记录参考出处。在约 95 米的步行线上安排阴凉的过街楼、四五米宽的主弄、不到两米宽的支弄、天井厨房、梧桐树下的晒衣场和弄堂深处的竹椅。让人转过弯才看见下一个空间。

两三层住宅保留新旧修补的差异。做出红砖灰缝、石门框、黑木门、铜环、钢窗、外接水管和屋顶天线。天井里有搓衣板、搪瓷盆和蒸汽，屋内露出显像管电视和挂历。竹椅旁放一台摇头的浅绿落地扇、一台收音机和切开的西瓜。避免现代设备、商业街装饰和整幅泛黄的滤镜。

使用线性半浮点 HDR、自动曝光和柔和的高光压缩。固定西斜的太阳，为静态建筑烘焙两次漫反射，用辐照度探针给移动物体补光。让红砖暖反光和阴影中的冷天光同时可见。动态遮挡物排除在静态烘焙之外。让水泥从干燥、潮湿到浅水洼逐渐变光滑，用镜像相机反射树冠、天空和晾衣。

【漫步与验收】
支持 WASD、Shift 快走、拖动或方向键环视、手机左摇杆和右侧滑动。自动漫步在天井处侧望，在床单前停留，最后坐下回望，视线从 1.62 米降到 1.11 米。随时允许接管、重置和减少动态效果。声音由用户开启，按位置混合蝉鸣、切菜、脚步、车链和风扇声，不加配乐。

在桌面和手机浏览器实走。连续录下阵风、车影、人物现身、抬头和停车。逐帧检查白布过曝、轮影消失、脚滑和手脱把，修正后从另一侧复测。提供多机位截图、启动命令、素材许可、生成脚本和性能记录。注明设备、分辨率、帧时间、绘制调用和三角形数，区分实时测量与逐帧导出。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
Start with an empty project. Build The Long Summer, a freely walkable browser scene using Three.js, TypeScript and WebGL 2. Deliver complete source, a runnable build and a video captured from the working scene. Make one brief moment memorable. Let visitors see a man and his bicycle in shadow on a white sheet seconds before the father himself comes into view.

Block out that moment in the browser first

Use meters, Y up and −Z down the lane. Begin with concrete, a bamboo pole, cotton sheets, branches, a man and a bicycle. Place the camera at (−0.38, 1.62, −50.23) facing the sheets at Z = −54. Hang them from a pole 2.65 m high. Put the sun behind them. Normalize (0.112, 0.36, −1) as the direction from a surface toward the sun.

The father pushes the bike along +X. The wheels travel at Z = −54.64 and he walks at Z = −55.04. Use a 0.355 m wheel radius and 1.10 m wheelbase. Check the projection on flat cloth first. For a blocker d meters behind the sheet along Z, the shadow shifts 0.112d m left and 0.36d m down. The axle shadow should sit about 12.5 cm above the ground. If the wheel disappears, inspect the clearance, hem height and canopy shade.

Use the same directional shadow map to project the actual man and bicycle onto the deformed mesh. On the reverse face, compute diffuse transmission from incidence, thickness and light visibility. Preserve creases under pegs, doubled hems, stitching and weave in backlight. No silhouette textures, video stand-ins or screen masks. Walk around to check occlusion from the side and behind.

Let the wind arrive before the bell

From left to right, use widths and drops of 1.68 × 2.36, 1.79 × 2.50 and 2.23 × 2.58 m. Shelter the left panel and make the right one driest. Pin gathered top edges with horizontal slack. Use Verlet integration at 60 steps per second with four position constraint iterations per step. Handle gravity, stretch, shear, bending, damping and neighboring edge contact. Apply wind pressure along the current normals. Let damp fabric respond more slowly. Keep hems clear of the ground, table and bicycle path.

Trigger the event on approach. Peak the gust around 1.65 seconds. Two panels billow in succession. Sunlight sweeps across wet concrete, then narrows as the hems settle. Drive leaves, moving shadows and rustling with the same gust. Ring the bell at 5 seconds. Around seconds 8–12, the wheel and human shadows cross the cloth before the father emerges on the right.

Give him a pale short-sleeved shirt, dark trousers and a worn briefcase strapped to the rear rack. An upstairs window swings open. A child calls “阿爸！” He looks up, answers briefly, lowers the kickstand, collects his case and goes inside. Constrain hands to grips, rotate the wheels by distance traveled divided by radius and plant each supporting foot. Prioritize pushing and parking. He may start on foot. Keep the camera free and let visitors replay the moment by leaving the block and returning.

Surround the scene with Shanghai at 5:30 on a summer afternoon in 1996

Study period street photography, lane plans and household objects. Record sources. Along roughly 95 m, lead the visitor through a shaded gateway, a 4–5 m main lane, a side passage under 2 m wide, a courtyard kitchen, a drying area under a plane tree and a bamboo chair farther in. Let each turn reveal a new space.

Vary repairs across two- and three-story homes. Model brick joints, stone portals, black timber doors, brass rings, steel windows, exposed pipes and rooftop antennas. Place a washboard, enamel basin and steam in the courtyard. Reveal a CRT television and paper calendar inside. Put an oscillating pale green pedestal fan, radio and sliced watermelon beside the chair. Avoid modern devices, tourist street decoration and a global yellow cast.

Use linear half-float HDR, adaptive exposure and gentle highlight roll-off. Fix the low western sun, bake two diffuse bounces for static architecture and light moving objects with irradiance probes. Balance warm brick bounce against cool skylight in shade. Exclude moving blockers from the bake. Vary concrete roughness across dry, damp and pooled water. Reflect the canopy, sky and laundry with a mirrored camera.

Walk and review

Support WASD, Shift for brisk walking, drag or arrow keys to look, and a left stick with right-side swipes on mobile. Let an automatic walk glance into the kitchen, pause at the sheets and finish seated looking back, lowering the eye from 1.62 to 1.11 m. Allow immediate takeover, reset and reduced motion. Offer opt-in spatial sound for cicadas, chopping, footsteps, chain and fan. Omit music.

Walk the route in desktop and mobile browsers. Record the gust, shadow, reveal, glance and parking in one sequence. Inspect frames for clipped whites, missing wheel shadows, sliding feet and hands leaving grips. Fix issues and retest from the opposite side. Supply multiple viewpoints, launch commands, asset licenses, generation scripts and measurements. Report device, resolution, frame time, draw calls and triangle count. Distinguish real-time performance from frame-by-frame export.
```

</details>
