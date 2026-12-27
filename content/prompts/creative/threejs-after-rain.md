---
title: 雨后的日本住宅小巷
tags: [Three.js]
description: 在 After Rain 里沿巷漫步，看 HDR 全局光照和实时反射如何呈现暮色与灯影。
lang: zh-CN
publishedAt: '2026-12-14'
sources:
  - label: After Rain · 中文提示词原稿
  - label: After Rain · 提示词英译
    url: https://github.com/cofy-x/threejs-x-space/blob/ad10097e4c57d1436b3a050d997d6f88af2ca338/packages/experience-after-rain/docs/original-prompt.md
    revision: ad10097
  - label: After Rain · 浏览器渲染截图
    url: https://github.com/cofy-x/threejs-x-space/blob/ad10097e4c57d1436b3a050d997d6f88af2ca338/apps/portal/public/after-rain.webp
    revision: ad10097
  - label: © 2026 cofy-x contributors · MIT License
    url: https://github.com/cofy-x/threejs-x-space/blob/ad10097e4c57d1436b3a050d997d6f88af2ca338/LICENSE
---

<img src="https://raw.githubusercontent.com/cofy-x/threejs-x-space/ad10097e4c57d1436b3a050d997d6f88af2ca338/apps/portal/public/after-rain.webp" width="1152" height="648" decoding="async" referrerpolicy="no-referrer" alt="After Rain 浏览器截图，暮色中的小巷两侧亮起暖黄色的灯，远处汽车的两束前灯在积水上拉出长长的倒影。" />

[在线体验](https://cofy-x.github.io/threejs-x-space/experiences/after-rain) · [完整源码](https://github.com/cofy-x/threejs-x-space/tree/ad10097e4c57d1436b3a050d997d6f88af2ca338/packages/experience-after-rain) · [项目说明](https://github.com/cofy-x/threejs-x-space/blob/ad10097e4c57d1436b3a050d997d6f88af2ca338/packages/experience-after-rain/README.md)

按空格键或点「Auto walk」开始漫步。拖动画面，抬头看横跨小巷的电线，再低头找它们在水洼里的倒影。

## 原始提示词

```text
请使用 Three.js，采用支持 HDR 的全局光照（间接光、反弹光），用完整代码在浏览器中实现一个尽可能逼真、令人印象深刻、可实时运行的 3D 场景。

【场景与主题】
场景设定为雨后的日本住宅区狭窄小巷（生活道路）。两侧密集排列着瓦屋顶、砂浆墙面、木板外墙的老旧日式两层住宅，请彻底打磨挡土墙、木栅栏、门柱与门牌、门前的花盆和绿植、空调外机、雨水管、排水沟（U 形沟）等细节，营造浓厚的日常生活氛围。
头顶架设混凝土电线杆，以及纵横交错的电线和入户线，并在房屋之间布置高大的庭院树木（松树和阔叶树），让枝叶伸向小巷。小巷缓缓弯曲，尽头可见一辆亮着前灯的汽车。
空间不要做得过于均匀，请表现沥青路面的裂缝与磨损、外墙的雨水痕迹和污渍、围墙的青苔与风化等真实的使用痕迹。尤其要强调雨后湿润沥青路面和各处水洼产生的强烈镜面反射，与尚未完全干燥的路面、砂浆、木材等哑光质感之间的粗糙度差异所形成的对比，让画面具有接近实拍的说服力。

【光照与大气表现】
时间设定为雨后的黄昏（从黄金时刻过渡到蓝色时刻的魔法时刻）。天空中布置被夕阳照亮、从橙、粉、紫渐变到深蓝的立体积云（入道云），让高大庭院树木、电线和屋顶的剪影更加突出。
请营造寒冷清澈的黄昏天空环境光（环境天光）与小巷沿线的复古路灯、民居窗户和门厅透出的暖色室内光、远处汽车前灯等人工照明之间鲜明的色温对比。请表现天空色彩、路灯和窗户灯光在湿润路面与水洼中拉出长长倒影的美丽反射，以及反弹光。

【相机与体验设计】
请让玩家能够以真实的第一人称视角行走体验。目标是营造佩戴运动相机、在雨后小巷中四处走动的感觉，实现适当的视线高度、行走时的细微晃动（头部上下晃动）、广角镜头特有的透视感、自动曝光（Auto Exposure）、轻微镜头畸变和胶片颗粒等，让相机运镜和后期处理贴近真实影像，并带有粗糙、未经修饰的质感。

【开发流程与质量标准】
- 请主动获取所需参考图，并利用视觉理解工具。
- 不要只写代码就结束，请实际在浏览器中启动场景并行走，从多个视角截图，进行视觉评估。请识别尺度感失真、光照过曝或欠曝、物体悬空、CG 特有的不自然感等问题，并反复改进（外观开发），直到接近参考图。
- 请充分使用子代理，合理分工并并行处理“渲染基础、HDR/GI、天空与云层着色器”“住宅区建筑外壳、路面与排水沟”“电线杆、电线、路灯、空调外机、花盆、车辆等细节道具”“湿润沥青和风化墙面的原创纹理、粗糙度贴图生成”等任务，实现极高的信息密度。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
Use Three.js and HDR-capable global illumination (indirect and bounced light)
to create an impressive, real-time 3D scene in the browser. Make it as
photorealistic as possible and provide the complete code.

Scene and setting

Set the scene in a narrow residential lane in Japan just after rain. Line
both sides with closely spaced, older two-story Japanese houses with tiled
roofs, mortar-rendered walls and wooden siding. Pay close attention to the
retaining walls, wooden fences, gateposts and nameplates, potted plants and
greenery at the entrances, outdoor air-conditioning units, downpipes and
U-shaped drainage channels. Make the neighborhood feel lived in.

Put up concrete utility poles with power lines crisscrossing overhead and
service lines running to the houses. Plant tall garden trees between the
houses, both pines and broadleaf trees, with branches reaching out over the
lane. Let the lane curve gently, with a car visible at the far end, its
headlights on.

Avoid an overly uniform streetscape. Show real signs of use and age in the
cracks and wear on the asphalt, rain streaks and stains on the facades, and
moss and weathering on the boundary walls. Give particular emphasis to the
contrast in surface roughness. Strong specular reflections on rain-soaked
asphalt and scattered puddles should stand out against the more matte
patches of partially dried road, mortar and wood. Aim for the visual
credibility of live-action footage.

Lighting and atmosphere

Set the scene at dusk after rain, in the magic hour as golden hour gives
way to blue hour. Fill the sky with towering volumetric cumulus clouds
(nyūdōgumo) lit by the setting sun. Let the colors grade from orange through
pink and purple to deep blue, bringing out the silhouettes of tall garden
trees, overhead wires and rooftops.

Create a strong color-temperature contrast between the cool, clear ambient
light of the evening sky and the warm artificial light from vintage street
lamps, home windows and entryways, and the distant headlights. Show the
colors of the sky, street lamps and windows stretching into long, beautiful
reflections across the wet road and puddles. Show how the light bounces
onto nearby surfaces.

Camera and experience design

Let the player walk through the scene from a realistic first-person
perspective. Aim for the feeling of wearing an action camera while walking
around the lane after rain. Use a natural eye height, subtle movement with
each step (including vertical head bob), the distinctive perspective of a
wide-angle lens, auto exposure, slight lens distortion and film grain.
Give the camera movement and post-processing the raw, unpolished quality
of real footage.

Development process and quality standards

- Proactively gather the reference images you need and use visual
  understanding tools to study them.
- Go beyond writing the code. Launch the scene in a browser, walk through
  it, take screenshots from multiple viewpoints and assess them visually.
  Look for distorted scale, overexposure or underexposure, floating objects
  and unnatural signs of computer graphics. Keep refining the look until
  it comes close to the reference images.
- Make extensive use of subagents. Divide tasks like the following among
  them and work in parallel to achieve an exceptionally high density of
  visual detail.
  - Rendering foundations, HDR/GI, and sky and cloud shaders
  - Residential building exteriors, road surfaces and drainage channels
  - Detailed props such as utility poles, wires, street lamps, outdoor
    air-conditioning units, flowerpots and vehicles
  - Original texture and roughness map generation for wet asphalt and
    weathered walls
```

</details>
