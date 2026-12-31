---
title: PixelFX 源码解析：从像素绘制、粒子模拟到角色动画与图集导出
description: 用水波、火球和角色动作追踪一帧像素的生成过程，比较按时间求值与逐步模拟的差异，判断何时实时绘制、何时导出 PNG 图集。
lang: zh-CN
publishedAt: '2026-11-28'
updatedAt: '2026-12-31'
topics:
  - desktop-graphics
sources:
  - label: patch-gg/pixelfx · 像素效果定义、双缓冲绘制与精灵图集导出
    url: https://github.com/patch-gg/pixelfx/tree/5294518ce7c72e48b6100a744596e0acf57f2826
    revision: 5294518ce7c72e48b6100a744596e0acf57f2826
---

PixelFX 是一套用 JavaScript 定义的像素动效库。每个效果都有自己的尺寸、原点、时长和绘制逻辑，可以在网页中按需要的色板创建实例、绘制时调整位置或朝向，也可以逐帧导出透明 PNG 图集和描述帧位置的 JSON。仓库还提供可交互的画廊、效果创作指南和辅助 Agent 反复渲染、观察、修改的技能。它适合既要保留可编辑动效，又要兼顾不同渲染环境的游戏和界面团队。[项目与画廊说明](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/README.md) · [效果创作约定](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/docs/AUTHORING.md)

作者把每个效果写成一小份可修改的程序，再以渲染结果判断它值不值得保留。这样一朵火焰可以更换色阶，一次反馈也可以只换朝向，而无需手工重画整张图集。输入是某份效果定义、参数、时间步和宿主画布；输出可以是本帧 RGBA 像素，也可以是完全脱离 JavaScript 的制品。以成就徽章为例，游戏决定什么练习算完成、是否已经发奖，库只负责奖章出现、亮光扫过和文字滑出的表现。[作者的创作方法与产品入口](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/README.md#L7-L25) · [徽章的输入参数与元数据](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/ui/achievement.js#L4-L22)

## 从效果文件，到人实际看到的像素

```mermaid
flowchart TB
    accTitle: PixelFX 的创作、索引、两类播放入口和输出
    accDescr: 作者根据真实渲染与检测反馈修改效果模块。索引生成器从模块提取目录和注册表供画廊发现，游戏也能直接导入一个效果。浏览器和离线工具共用实例与合成内核，分别交付现场画面、审阅用预览或透明图集。
    author["美术、开发者或创作 Agent"]
    mod["效果模块<br/>元数据、选项与绘制逻辑"]
    ix["索引工具<br/>生成注册表和目录"]
    web["画廊或游戏宿主"]
    node["Node 采样与检查工具"]
    core["效果实例与像素合成"]
    live["宿主画布"]
    proofs["预览拼图、动图与检查报告"]
    pack["图集打包器"]
    sheets["PNG 与逐帧 JSON"]
    engine["其他引擎"]
    author -->|编辑并迭代| mod
    mod -->|扫描并提取元数据| ix
    ix -->|画廊按类别与 ID 发现| web
    mod -->|游戏可单独导入| web
    mod -->|按 ID 选择效果| node
    web <-->|选项、时间步与合成帧| core
    web -->|实时显示| live
    web -. 仅画廊可现场生成 .-> browserPng["图集预览 PNG"]
    node <-->|固定节奏采样与图像结果| core
    node -->|生成可审阅的结果| proofs
    proofs -->|观察边界、节奏和瑕疵| author
    node -->|透明帧与元数据| pack
    pack -->|写出纹理和帧描述| sheets
    sheets -->|按帧矩形与锚点播放| engine
```

项目在构建时扫描按类别组织的效果文件，生成 JavaScript 注册表和人可读的目录，静态画廊用该注册表列出效果、调整选项并演示播放。游戏可以只导入需要的模块，运行时无需为浏览目录或导出视频付出同样成本。创作工具则给同一模块渲染拼图或动图，检查元数据、画布越界、循环接缝与尾帧等问题。程序可以指出有像素出了边界，作者仍要看它的视觉重心和播放节奏；下一轮修改落在效果文件。[目录和注册表的生成](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/index.mjs#L1-L55) · [画廊如何使用实例](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/gallery/app.js#L2-L98) · [检查器的职责](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/check.mjs#L1-L26) · [作者工作方法](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/docs/AUTHORING.md#the-method)

## 颜色与光照是一种分层，角色前后是另一种

```mermaid
flowchart TB
    accTitle: 从效果时间线到最终 RGBA 的两种分层
    accDescr: 可选编排将角色姿势或子效果时间线与普通效果实例配合。Painter 把局部坐标变换到同一帧；先画背层、再由宿主或编排器插入角色、最后画前层。每次写入区分色值与加法光，合成器按目标背景生成 RGBA。
    dt["宿主时钟与实例选项"]
    perf["createAct 表演器"]
    cues["chain：按 cue 组合的<br/>普通效果实现"]
    child["各自推进的子效果"]
    inst["createFx 实例"]
    actor["宿主角色或预览演员"]
    painter["Painter：放置、翻转、<br/>按背层和前层绘制"]
    dual[("一帧的 color 与 light 数组")]
    bg["目标背景或透明"]
    compose["composite 输出 RGBA"]
    dt -->|推进时间、选择当前状态| inst
    dt -. 需要表演时 .-> perf
    perf -->|包住效果并协调时间| inst
    inst -. 若模块使用组合实现 .-> cues
    cues -->|按开始与结束时刻调度| child
    child -->|各子效果按层绘制| painter
    perf -. 可提供动作与停顿 .-> actor
    inst -->|先背层、后前层| painter
    actor -->|画在两层之间| painter
    painter -->|色值或加法光量| dual
    dual -->|读取同一像素的两路值| compose
    bg -->|确定光的合成方法| compose
```

作者用局部坐标画图，把原点放在效果需要对齐的位置。宿主改变实例的位置或朝向时，由 Painter 统一映射。效果可以按给定时间直接绘制，也可以在实例里保存粒子等状态，逐步更新。需要与角色相互遮挡时，宿主可分两次画出效果的前后层，在中间绘制自己的角色；上游还可以给有表演要求的效果编排姿势和停顿。`createAct` 把可选的角色动作时间线与效果推进放在一起；`chain` 则按开始与截止时刻驱动多项子效果，对外仍暴露普通效果接口，原有播放器和图集工具即可复用。前后层控制遮挡次序，颜色和光照缓冲控制每个像素如何合成，两组划分各有用途。[实例与分层接口](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/fx.js) · [绘制器](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/painter.js) · [子效果组合契约](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/chain.js#L1-L42) · [动作编排](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/act.js)

徽章是有状态的例子。创建实例时，会合并默认配置，把选定的色板与文字字形保存在徽章实例中，使用种子生成部分闪光和粒子。下门课程可以按新主题直接创建下一枚徽章；已经开始播放的这枚如果也要改文字或色板，宿主需要重建实例，若要延续进度还需用自己记录的时间步重新推进。当宿主推进 `dt`，核心会把这一次推进拆成时长不超过约 1/120 秒的小步交给模拟逻辑。要重复得到相同的像素，应固定效果版本、选项、种子和每次推进的节奏；仅记录“都跑了一秒”无法保证不同宿主逐像素一致。[时间推进](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/fx.js) · [奖章的粒子与时间线](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/ui/achievement.js)

## 给只认图集的客户端交付一次徽章动画

```mermaid
sequenceDiagram
    accTitle: 将 ui/achievement 离线采样为另一个引擎可读的图集
    accDescr: Node 工具创建一个效果实例；首帧不推进时间，后续按帧率推进。每个采样点分别绘制带背景预览和不含演员的透明效果，打包器只取透明帧并写出锚点和时长。
    participant M as 开发者
    participant T as render.mjs 和渲染工具库
    participant I as 徽章效果实例
    participant F as 帧缓冲与合成器
    participant S as 图集打包器
    participant G as 游戏客户端
    M->>T: 选择 ui/achievement 并要求导出图集
    T->>I: 读元数据与选项，创建实例
    loop 按帧率采样
        T->>I: 首帧取初始状态，后续帧推进时间
        T->>F: 清空预览帧与纯效果帧
        T->>I: 在两帧分别绘制本采样点
        I->>F: 写入颜色和光照像素
        T->>F: 分别指定预览背景和空背景合成
        F-->>T: 返回预览像素与透明效果像素
    end
    T->>S: 传入采样结果和效果元数据
    S-->>T: 返回 PNG 与含矩形、帧时长和锚点的 JSON
    T-->>M: 写出预览拼图和导出文件
    M->>G: 导入图集，按约定锚点与时间播放
    G-->>M: 在真实场景显示采样后的动画
```

离线工具为预览和透明效果分别绘制，图集中取的是效果本身；预览背景和用于演示的替身演员不会作为额外层被打包进去。组合效果仍可直接导出；若模块含动作编排，普通图集的 JSON 可另带编排时序，但 PNG 仍取纯效果帧。要把完整表演连同角色画面一起烘焙，可使用独立的表演渲染路径。徽章只有自身的像素和时间线，无需演员。光照则发生了实质变化：现场绘制可以把光值加到已有背景，图集要把透明处的亮光折算成带 alpha 的颜色。如果目标引擎只对整张图做普通透明叠加，在明亮背景上可能与原始合成效果不同。因此美术验收要使用真正的游戏背景。[采样和图集生成](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/lib/fxlib.mjs) · [完整表演的采样与显示](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/lib/fxlib.mjs#L85-L115) · [颜色与光照合成](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/fx.js)

由该提交的徽章元数据和采样公式可推出默认导出的 JSON 记录帧尺寸 220 × 72、锚点 (110, 36)、30 FPS、单次播放和 73 帧。2.4 秒乘 30 得到 72 个采样间隔，非循环效果还包括起始帧，单帧时长在导出文件中取整为 33 毫秒。接入时应读取帧矩形和时长，并确认引擎如何解释 `meta.pixelfx.pivot`；只把 PNG 当普通图片加载，不会自动产生正确的播放节奏和对齐。[导出入口](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/render.mjs) · [帧数、时长和锚点写入](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/lib/fxlib.mjs)

## 哪一端值得承担动效成本

每次发奖时需要按用户主题选择文字、光照或色板时，实时模式省去预制每种组合的工作，但要在目标设备上测绘制预算。播放内容固定、客户端已有图集播放器时，离线模式省去 JavaScript 模拟，代价是存储每一帧及其变体。只需显示“已完成”的低频设置页，一张静态徽章和可读文字就能完成反馈。如果复用整个仓库，还要区别代码和素材的权利范围，画廊的 Patch Pixel 字体有单独的声明。[创作与集成约定](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/docs/AUTHORING.md) · [素材声明](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/NOTICE.md)

把徽章迁移到另一个界面框架时，先固定主题和种子导出，再在目标引擎把锚点钉在同一像素标记上。逐帧检查奖章出现时是否漂移、尾帧是否残留，再在一深一浅两种背景上对照实时输出的光晕。若只有亮底上有明显偏差，就可以决定采用宿主的独立光照层，或接受图集表现；若两种背景都发生位置偏移，则先修正帧矩形、缩放和锚点。

---

## 一、PixelFX 的 244 个特效如何分类？

![pixelfx 动态特效](https://raw.githubusercontent.com/patch-gg/pixelfx/5294518ce7c72e48b6100a744596e0acf57f2826/docs/readme/montage.gif)

看到这些效果时，我们首先应该思考几个问题。

- 火焰是如何不断变化形状的？
- 水波是如何向外扩散的？
- 爆炸中的碎片为什么可以落地、反弹？
- 闪电为什么能够随机分叉？
- 像素图案为什么可以发光？
- 角色为什么能够转身、挥剑、施法？
- 为什么这些效果可以无限循环？
- 如何把程序生成的动画变成游戏素材？

这些问题基本就覆盖了 pixelfx 的核心设计。

以下统计对应本文所读的 `5294518` 版本。

| 项目                           | 数量 |
| ------------------------------ | ---: |
| 特效总数                       |  244 |
| 特效分类                       |   21 |
| 直接通过时间计算画面的特效     |  112 |
| 通过 `create()` 创建实例的特效 |  132 |
| 循环播放的特效                 |  108 |
| 包含角色表演的特效             |   73 |
| 需要跟随身体变形的特效         |   37 |
| Core 核心源码文件              |   15 |

其中一个很值得关注的现象是，**当前全部 108 个循环特效都采用了直接根据时间计算画面的方式。**

这与它的动画生成原理有很大关系，后面会详细展开。

---

## 二、整体源码架构

### 2.1 项目目录

项目地址：[patch-gg/pixelfx](https://github.com/patch-gg/pixelfx)

源码版本：[5294518](https://github.com/patch-gg/pixelfx/tree/5294518ce7c72e48b6100a744596e0acf57f2826)

```text
pixelfx/
├── src/
│   ├── core/                  核心引擎
│   │   ├── index.js           对外 API
│   │   ├── fx.js              特效实例与帧管理
│   │   ├── painter.js         像素渲染器
│   │   ├── color.js           颜色与调色板
│   │   ├── math.js            数学、随机数、噪声
│   │   ├── shapes.js          几何图形生成
│   │   ├── particles.js       解析式粒子运动
│   │   ├── sim.js             有状态物理模拟
│   │   ├── actor.js           基础像素角色
│   │   ├── rig.js             3D 骨骼与光栅化
│   │   ├── poses.js           姿势定义
│   │   ├── act.js             角色动作系统
│   │   ├── chain.js           特效组合
│   │   ├── scene.js           背景生成
│   │   └── font.js            像素字体
│   │
│   └── fx/                    特效实现
│       ├── fire/
│       ├── water/
│       ├── explosions/
│       ├── lightning/
│       ├── moves/
│       ├── status/
│       ├── ...
│       ├── categories.js
│       └── index.js
│
├── gallery/                   浏览器预览应用
├── tools/                     渲染、导出、检查工具
├── skills/                    AI 辅助创作指南
├── docs/
└── package.json
```

整个项目使用 JavaScript ES Modules 编写。

查看 [package.json](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/package.json)，可以发现它的运行时没有第三方依赖，开发依赖只有 `esbuild`。

核心的像素渲染、粒子模拟、骨骼计算、光照合成都由项目自己实现。

### 2.2 完整架构图

```mermaid
flowchart TB

    subgraph App["应用层"]
        Gallery["Gallery 浏览器画廊"]
        Game["外部游戏"]
        CLI["Node CLI 工具"]
    end

    subgraph Runtime["播放与编排层"]
        Act["createAct<br/>角色动作"]
        Chain["chain<br/>组合特效"]
        Fx["createFx<br/>特效实例"]
    end

    subgraph Effects["特效内容层"]
        Fire["Fire"]
        Water["Water"]
        Explosion["Explosions"]
        Lightning["Lightning"]
        Status["Status"]
        Other["其他特效"]
    end

    subgraph Algorithm["算法与模拟层"]
        Math["Math<br/>随机数与噪声"]
        Shapes["Shapes<br/>几何图形"]
        Particles["Particles<br/>解析式运动"]
        Sim["Sim<br/>物理模拟"]
        Rig["Rig<br/>骨骼与姿势"]
    end

    subgraph Render["像素渲染层"]
        Painter["Painter"]
        Color["Color"]
        Font["Font"]
        Actor["Actor"]
        Scene["Scene"]
    end

    subgraph Buffer["帧数据层"]
        C["Color Buffer"]
        L["Light Buffer"]
        Composite["Composite"]
        RGBA["RGBA 像素数据"]
    end

    Gallery --> Act
    Gallery --> Fx
    Game --> Act
    Game --> Fx
    CLI --> Act
    CLI --> Fx

    Act --> Fx
    Act --> Rig
    Fx --> Chain
    Chain --> Fx

    Fx --> Fire
    Fx --> Water
    Fx --> Explosion
    Fx --> Lightning
    Fx --> Status
    Fx --> Other

    Fire --> Math
    Fire --> Particles
    Water --> Math
    Explosion --> Sim
    Lightning --> Shapes
    Status --> Actor

    Effects --> Painter
    Sim --> Painter
    Painter --> Color
    Painter --> Font

    Painter --> C
    Painter --> L
    Rig --> C
    Actor --> Painter

    C --> Composite
    L --> Composite
    Scene --> Composite

    Composite --> RGBA
```

这是一张按职责归纳的架构图，实际源码中并没有这么多独立的目录层级。

整个项目可以分成三条主要的学习路线。

```mermaid
flowchart LR
    A["基础渲染"] --> B["动态特效"]
    B --> C["复杂动画"]

    A --> A1["Frame"]
    A --> A2["Painter"]
    A --> A3["Color"]

    B --> B1["时间函数"]
    B --> B2["Noise"]
    B --> B3["粒子模拟"]

    C --> C1["骨骼动画"]
    C --> C2["动作时间轴"]
    C --> C3["特效组合"]
```

我们按照这个顺序往下学习。

---

## 三、计算机如何画出一个像素？

理解 pixelfx 最重要的第一步，是先忘掉火球、闪电、角色这些复杂效果。

从一个像素开始。

核心源码：

- [fx.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/fx.js)
- [color.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/color.js)
- [painter.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/painter.js)

### 3.1 Frame 的数据结构

`fx.js` 中有这样一个函数。

```javascript
export function createFrame(w, h, ox = 0, oy = 0) {
  return {
    w,
    h,
    ox,
    oy,
    color: new Uint32Array(w * h),
    light: new Uint32Array(w * h),
  };
}
```

假设我们创建一张 5 × 4 的图片。

```javascript
const frame = createFrame(5, 4);
```

在计算机中，它可以理解成这样的像素矩阵。

```text
       x
       0   1   2   3   4
     ┌───┬───┬───┬───┬───┐
y  0 │ 0 │ 1 │ 2 │ 3 │ 4 │
     ├───┼───┼───┼───┼───┤
   1 │ 5 │ 6 │ 7 │ 8 │ 9 │
     ├───┼───┼───┼───┼───┤
   2 │10 │11 │12 │13 │14 │
     ├───┼───┼───┼───┼───┤
   3 │15 │16 │17 │18 │19 │
     └───┴───┴───┴───┴───┘
```

底层实际存储为一维数组。

```javascript
[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
```

二维坐标转换成数组索引非常简单。

```javascript
index = y * width + x;
```

例如坐标 `(2, 2)`。

```javascript
index = 2 * 5 + 2;
// 12
```

因此，给这个位置画一个红色像素，本质上就是执行一次数组赋值。

```javascript
frame.color[12] = red;
```

这就是整个 pixelfx 渲染系统的起点。

### 3.2 为什么使用 Uint32Array？

一个像素需要四个颜色通道。

| 通道 | 含义   | 位数 |
| ---- | ------ | ---: |
| R    | 红色   |    8 |
| G    | 绿色   |    8 |
| B    | 蓝色   |    8 |
| A    | 透明度 |    8 |
| 总计 |        |   32 |

所以一个 32 位整数刚好可以保存一个 RGBA 像素。

```mermaid
flowchart TB
    Pixel["一个 Uint32 像素"]

    Pixel --> A["A<br/>31 - 24 bit"]
    Pixel --> B["B<br/>23 - 16 bit"]
    Pixel --> G["G<br/>15 - 8 bit"]
    Pixel --> R["R<br/>7 - 0 bit"]

    A --> A1["透明度"]
    B --> B1["蓝色"]
    G --> G1["绿色"]
    R --> R1["红色"]
```

`color.js` 中的实现如下。

```javascript
export const rgb = (r, g, b) =>
  (255 << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
```

例如纯红色。

```javascript
rgb(255, 0, 0);
```

按无符号整数看，结果是：

```text
0xFF0000FF
```

按位拆开。

```text
11111111 00000000 00000000 11111111
   A        B        G        R
```

取出各通道也很简单。

```javascript
const red = c & 255;
const green = (c >>> 8) & 255;
const blue = (c >>> 16) & 255;
const alpha = c >>> 24;
```

这样可以避免每个像素都分配一个 JavaScript 对象。

假设创建一张 256 × 256 的画面。

```text
256 × 256 × 4 bytes = 256 KiB
```

两个缓冲区共需要 512 KiB。

内存连续、结构简单，非常适合大量逐像素操作。

---

## 四、为什么需要两个像素缓冲区？

这是 pixelfx 最核心的设计之一。

再看一次 Frame。

```javascript
{
  color: new Uint32Array(w * h),
  light: new Uint32Array(w * h)
}
```

它把颜色和光照分开保存。

### 4.1 普通像素与发光像素有什么区别？

假设要画一颗火球。

```text
普通颜色层

⬛⬛⬛⬛⬛⬛⬛
⬛⬛🟥🟥🟥⬛⬛
⬛🟥🟧🟨🟧🟥⬛
⬛🟥🟨⬜🟨🟥⬛
⬛🟥🟧🟨🟧🟥⬛
⬛⬛🟥🟥🟥⬛⬛
⬛⬛⬛⬛⬛⬛⬛
```

这里已经画出了火球本身，但还没有周围的光晕。

光照层可以理解为一个亮度分布。

```text
 0   5  10  15  10   5   0
 5  15  30  45  30  15   5
10  30  60 100  60  30  10
15  45 100 180 100  45  15
10  30  60 100  60  30  10
 5  15  30  45  30  15   5
 0   5  10  15  10   5   0
```

实际的 `light` 每个像素也分别保存 RGB，这里为了方便理解只展示一个亮度值。

最终合成时：

```mermaid
flowchart LR
    A["背景颜色"] --> D["Alpha 混合"]
    B["Color Buffer<br/>火球本体"] --> D
    D --> E["RGB 加法混合"]
    C["Light Buffer<br/>火球光晕"] --> E
    E --> F["最终画面"]
```

普通颜色会覆盖背景，光照会增加背景的亮度。

这就是火焰看起来能够发光的原因。

### 4.2 光照如何写入？

`Painter.add()` 的核心逻辑可以简化为：

```javascript
const r = Math.min(255, oldR + newR * k);
const g = Math.min(255, oldG + newG * k);
const b = Math.min(255, oldB + newB * k);
```

其中 `k` 是光照强度。

例如：

```text
原有光照    RGB(50, 30, 10)
新增光照    RGB(200, 100, 40)
光照强度    0.5
```

结果为：

```text
RGB(
  50 + 200 × 0.5,
  30 + 100 × 0.5,
  10 +  40 × 0.5
)

= RGB(150, 80, 30)
```

如果多个火球的光照相互重叠，就不断累加，直到某个通道达到 255。

这种方式属于 **Additive Blending，加法混合**。

### 4.3 一个光晕具体如何生成？

源码中的 `Painter.glow()` 很有代表性。

它的数学原理是计算每一个像素与发光中心的距离。

```javascript
const dx = (sx + 0.5 - cx) / r;
const dy = (sy + 0.5 - cy) / r;

const d = dx * dx + dy * dy;

if (d >= 1) continue;

const f = 1 - Math.sqrt(d);

this.add(sx, sy, c, f * f * k);
```

用数学公式表达：

`d = √((x − c_x)² + (y − c_y)²) / r`

`I(d) = k(1 − d)²，0 ≤ d < 1`

其中：

- `c_x,c_y` 为发光中心。
- `r` 为光照半径。
- `k` 为最大光照强度。
- `d` 为归一化距离。

假设光照半径为 10，强度为 1。

| 距离中心 | 光照强度 |
| -------: | -------: |
|        0 |     100% |
|        2 |      64% |
|        4 |      36% |
|        5 |      25% |
|        6 |      16% |
|        8 |       4% |
|       10 |       0% |

```mermaid
xychart-beta
    title "光照强度随距离衰减"
    x-axis "距离中心的像素数" [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    y-axis "光照强度百分比" 0 --> 100
    line [100, 81, 64, 49, 36, 25, 16, 9, 4, 1, 0]
```

这样便形成了中心明亮、边缘柔和的光晕。

同样的思想还被用于：

| 方法         | 距离计算方式       | 适合的效果     |
| ------------ | ------------------ | -------------- |
| `glow()`     | 到圆心的距离       | 火球、星星     |
| `glowLine()` | 到线段最近点的距离 | 激光、闪电     |
| `glowRing()` | 到圆环的距离       | 冲击波、魔法阵 |

### 4.4 composite 如何合成最终画面？

[fx.js 中的 composite()](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/fx.js#L94) 负责把两个缓冲区变成 RGBA 字节。

```mermaid
flowchart TD
    Start["读取一个像素"] --> A{"颜色完全不透明？"}

    A -->|是| B["直接读取 RGB"]
    A -->|否| C{"有背景？"}

    C -->|是| D["颜色与背景做 Alpha 混合"]
    C -->|否| E["保留颜色与透明度"]

    B --> F{"存在光照？"}
    D --> F
    E --> F

    F -->|否| H["写入 RGBA"]
    F -->|是| G{"输出像素完全不透明？"}

    G -->|是| I["直接叠加 RGB"]
    G -->|否| J["预乘颜色、叠加光照<br/>重新计算 Alpha"]

    I --> H
    J --> H
```

有普通背景时，计算比较容易理解。

`C_out = C_src × α + C_bg × (1 − α) + L`

但如果需要导出透明 PNG，就没有背景可以参与计算。

此时 pixelfx 会根据光照最亮的通道重新计算透明度，再转换回普通 RGBA。

我直接运行源码进行了一个单像素验证。

输入条件：

```javascript
p.blend(0, 0, rgb(100, 60, 20), 0.5);
p.light(0, 0, rgb(40, 20, 0), 1);
```

实际输出：

| 背景          | 最终 RGBA          |
| ------------- | ------------------ |
| RGB(20,20,20) | `[100,60,20,255]`  |
| 透明背景      | `[180,100,20,127]` |

可以看到透明背景下，颜色值被提高了。

这样当导出的图像被叠加到暗色游戏背景上时，仍然能够保留一定的发光感。

这里存在一个设计取舍。普通透明 PNG 无法完整表达独立的加法光照，因此在不同亮度的背景上，最终视觉效果可能有所差异。

---

## 五、Painter 如何绘制各种图案？

源码：[painter.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/painter.js)

这是一个约 350 行的 CPU 像素渲染器，也是我认为最值得独立学习的模块之一。

### 5.1 Painter 的功能划分

```mermaid
flowchart TB

    Painter["Painter"]

    Painter --> Transform["坐标变换"]
    Painter --> Pixel["基础像素"]
    Painter --> Shape["几何绘制"]
    Painter --> Light["光照绘制"]
    Painter --> Asset["精灵与文字"]
    Painter --> Shader["逐像素计算"]

    Transform --> T1["place"]
    Transform --> T2["toX / toY"]
    Transform --> T3["fromX / fromY"]

    Pixel --> P1["px / dot"]
    Pixel --> P2["blend"]
    Pixel --> P3["light"]

    Shape --> S1["line / beam"]
    Shape --> S2["circle / ellipse"]
    Shape --> S3["ring / arc"]
    Shape --> S4["poly / tri / rect"]

    Light --> L1["glow"]
    Light --> L2["glowLine"]
    Light --> L3["glowRing"]

    Asset --> A1["sprite"]
    Asset --> A2["text"]
    Asset --> A3["mask / outline"]

    Shader --> H1["each"]
    Shader --> H2["shade"]
```

你可以把 Painter 理解成针对像素艺术设计的微型 Canvas API。

它最终直接操作 `Frame` 中的数组。

### 5.2 局部坐标与世界坐标

假设我们设计一颗火球，火球中心设为 `(0, 0)`。

```javascript
p.circle(0, 0, 5, RED);
p.glow(0, 0, 12, ORANGE);
```

如果想让它出现在游戏画面的 `(100, 50)`，只需要：

```javascript
p.place(100, 50);
```

内部通过以下公式变换坐标。

```javascript
toX(x, y) {
  return this.tx
    + x * this.fx * this.cs
    - y * this.sn;
}

toY(x, y) {
  return this.ty
    + x * this.fx * this.sn
    + y * this.cs;
}
```

其中：

```javascript
this.fx = flip ? -1 : 1;
this.cs = Math.cos(angle);
this.sn = Math.sin(angle);
```

这就是标准的二维镜像、旋转和平移。

```mermaid
flowchart LR
    A["局部坐标<br/>x, y"] --> B["水平镜像<br/>x × flip"]
    B --> C["旋转<br/>sin / cos"]
    C --> D["平移<br/>tx, ty"]
    D --> E["世界坐标"]
    E --> F["减去 Frame 原点<br/>ox, oy"]
    F --> G["数组索引"]
```

这个设计非常重要。

特效作者只需要考虑效果本身应该长什么样。

游戏逻辑负责它出现在哪里、面向哪个方向。

同一颗默认朝右的火球，可以通过以下方式复用。

```javascript
createFx(fireball, {
  x: 100,
  y: 50,
  flip: true,
});
```

无需重新编写一套朝左飞行的特效。

### 5.3 为什么像素中心要加 0.5？

源码中大量存在这样的写法。

```javascript
sx + 0.5;
sy + 0.5;
```

这是因为一个像素实际上占据一块面积。

```text
(0,0)              (1,0)
  ┌──────────────────┐
  │                  │
  │      (0.5,0.5)   │
  │          ●       │
  │                  │
  └──────────────────┘
(0,1)              (1,1)
```

如果使用左上角作为采样位置，镜像和旋转时容易出现偏移。

以水平镜像为例，局部像素 `x=0` 所占据的范围为 `[0,1)`，镜像后应落到 `[-1,0)`。

通过像素中心进行变换：

```javascript
Math.floor(-(0 + 0.5));
// -1
```

这就正确地映射到了左侧相邻像素。

### 5.4 each() 是整个几何绘制系统的基础

这是一个非常值得关注的设计。

假设绘制一个旋转的矩形，有两种常见思路：

1. 遍历原始矩形，把每个像素旋转到目标位置。
2. 遍历目标区域，反向计算其对应的原始坐标。

第一种方式在取整后可能出现像素重叠和空洞。

pixelfx 对大部分填充图形使用第二种思路。

```mermaid
flowchart TD
    A["输入局部包围盒"] --> B["变换四个角"]
    B --> C["计算屏幕包围盒"]
    C --> D["裁剪到 Frame 范围"]
    D --> E["遍历目标像素中心"]
    E --> F["逆变换到局部坐标"]
    F --> G{"满足图形内部条件？"}
    G -->|是| H["写入颜色或光照"]
    G -->|否| I["跳过"]
    H --> J["下一个像素"]
    I --> J
```

核心逻辑可以简化为：

```javascript
for (let sy = sy0; sy <= sy1; sy++) {
  for (let sx = sx0; sx <= sx1; sx++) {
    const x = this.fromX(sx + 0.5, sy + 0.5);
    const y = this.fromY(sx + 0.5, sy + 0.5);

    fn(x, y, sx, sy);
  }
}
```

这是一种非常典型的逆向映射思路。

Painter 负责坐标变换，具体图形负责决定某个点是否属于自己。

### 5.5 一个圆是如何画出来的？

圆的定义非常简单。

`(x − c_x)² + (y − c_y)² ≤ r²`

因此可以编写：

```javascript
p.each(cx - r, cy - r, cx + r, cy + r, (x, y, sx, sy) => {
  const dx = x - cx;
  const dy = y - cy;

  if (dx * dx + dy * dy <= r * r) {
    p.put(sx, sy, color);
  }
});
```

对于椭圆，分别除以横向和纵向半径。

`((x − c_x) / r_x)² + ((y − c_y) / r_y)² ≤ 1`

对于圆环，同时判断内外半径。

`(r − w)² ≤ d² ≤ r²`

因此大量看起来完全不同的特效，最终都能归结为不同的数学区域判断。

| 图形        | 实现算法                     |
| ----------- | ---------------------------- |
| `line()`    | Bresenham 风格的整数误差累积 |
| `beam()`    | 点到线段的投影距离           |
| `circle()`  | 平方距离判断                 |
| `ellipse()` | 归一化椭圆方程               |
| `ring()`    | 内外半径判断                 |
| `arc()`     | 半径与角度判断               |
| `poly()`    | 射线交点奇偶判断             |
| `tri()`     | 复用多边形绘制               |

### 5.6 shade() 相当于一个 CPU 像素着色器

这是整个项目最强大的绘制接口之一。

```javascript
p.shade(x0, y0, x1, y1, (x, y, out) => {
  // 根据坐标计算颜色
});
```

其内部会调用 `each()`，为每一个像素执行回调。

回调可以控制：

```javascript
out.c; // 颜色
out.a; // 透明度
out.l; // 光照颜色
out.k; // 光照强度
```

例如自己实现一个发光能量球。

```javascript
p.shade(-20, -20, 20, 20, (x, y, out) => {
  const d = Math.hypot(x, y);

  if (d > 20) return;

  if (d < 5) {
    out.c = WHITE;
  } else if (d < 12) {
    out.c = YELLOW;
  } else {
    out.c = RED;
  }

  out.l = ORANGE;
  out.k = 1 - d / 20;
});
```

只要再加入时间变量，图案就能够动起来。

```javascript
const radius = 15 + Math.sin(t * 5) * 5;
```

这一点与 GLSL Fragment Shader 的编程思想非常接近。

区别在于这里通过 JavaScript 在 CPU 上逐个计算像素。

---

## 六、如何保持像素艺术风格？

如果所有图形都使用平滑渐变，很容易失去像素艺术的视觉特点。

pixelfx 使用了几种相互配合的技术。

### 6.1 调色板

源码：[color.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/color.js)

例如一组火焰颜色。

```text
#4a1712  深棕红
#8a1f17  暗红
#c9281f  红色
#f2561d  橙红
#ff8a2a  橙色
#ffc23d  黄色
#ffe26b  亮黄
#fff3a6  浅黄
#ffffff  白色
```

当一个火焰像素的温度发生变化时，程序可以直接选择调色板中的某一级。

```javascript
const index = Math.floor(heat * palette.length);
const color = palette[index];
```

源码中的 `at()` 会额外限制索引范围。

```mermaid
flowchart LR
    A["温度 0 到 1"] --> B["映射到调色板索引"]
    B --> C["选择离散颜色"]
    C --> D["输出像素"]

    B --> E["低温<br/>暗红"]
    B --> F["中温<br/>橙黄"]
    B --> G["高温<br/>白色"]
```

这使得火焰具备清晰的色块边界。

### 6.2 fit() 如何实现任意换色？

一个特效可能在代码中直接使用：

```javascript
C[0];
C[2];
C[5];
C[7];
```

但用户传进来的调色板可能只有三种颜色。

```javascript
['#0000ff', '#00ffff', '#ffffff'];
```

此时就需要将三阶调色板重新采样为八阶。

源码的核心公式为：

```javascript
r[Math.round((i * (r.length - 1)) / Math.max(1, n - 1))];
```

最终映射为：

```text
原始索引    0  1  2

目标索引    0  1  2  3  4  5  6  7
来源索引    0  0  1  1  1  1  2  2
```

因此特效逻辑可以保持原来的索引结构。

这个方法采用最近色阶采样，能够保留原有的颜色集合。

另外，`blend()` 提供连续插值，适合柔和的光照。

### 6.3 Dithering 抖动

源码中定义了一个 Bayer 4 × 4 阈值矩阵。

```javascript
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (v) => (v + 0.5) / 16,
);
```

`put()` 中的核心判断如下。

```javascript
if (a < 1 && a <= BAYER[((sy & 3) << 2) | (sx & 3)]) {
  return;
}
```

假设我们想画一个逐渐消失的像素图案。

100% 强度：

```text
████
████
████
████
```

75% 强度：

```text
████
·█·█
████
·█·█
```

50% 强度：

```text
█·█·
·█·█
█·█·
·█·█
```

25% 强度：

```text
█·█·
····
█·█·
····
```

它通过减少被绘制的像素数量来产生视觉上的透明感。

单个被保留的像素仍然拥有清晰的边界。

### 6.4 为什么同时提供 blend()？

因为烟雾、蒸汽、水面这些效果需要真正的半透明。

```mermaid
flowchart TD
    A["需要绘制一个像素"] --> B{"期望什么视觉效果？"}

    B --> C["清晰实体"]
    B --> D["像素化渐隐"]
    B --> E["柔和半透明"]
    B --> F["发光"]

    C --> G["px"]
    D --> H["dot + Bayer"]
    E --> I["blend / disc"]
    F --> J["light / glow"]

    G --> K["Color Buffer"]
    H --> K
    I --> K
    J --> L["Light Buffer"]
```

`blendPx()` 使用了标准的带透明度颜色合成。

`α_o = α_s + α_d × (1 − α_s)`

`C_o = (C_s × α_s + C_d × α_d × (1 − α_s)) / α_o`

因此可以正确处理多层半透明烟雾之间的叠加。

---

## 七、静态图案如何产生连续动画？

现在我们已经能够画圆、线、发光图案。

接下来引入整个动画系统最重要的变量。

**时间 `t`。**

### 7.1 动画的本质

假设我们绘制一个圆。

```javascript
p.circle(0, 0, 10, RED);
```

每一帧调用它，得到的画面都是一样的。

加入时间变量：

```javascript
const x = t * 30;

p.circle(x, 0, 10, RED);
```

就得到一个匀速运动的圆。

|   时间 | 圆心位置 |
| -----: | -------: |
|   0 秒 |        0 |
| 0.5 秒 |       15 |
|   1 秒 |       30 |
| 1.5 秒 |       45 |
|   2 秒 |       60 |

继续修改：

```javascript
const x = Math.cos(t) * 20;
const y = Math.sin(t) * 20;
```

得到圆周运动。

```javascript
const r = 10 + Math.sin(t * 5) * 3;
```

得到呼吸效果。

```javascript
const y = v * t + 0.5 * g * t * t;
```

得到抛物线运动。

从数学角度讲：

`Frame(t) = f(t, options)`

只要给定时间和参数，就可以得到对应画面。

这就是 112 个直接绘制型特效的主要设计思路。

---

### 7.2 createFx 如何统一管理时间？

源码：[fx.js 第 49 行附近](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/fx.js#L49)

简化后的结构：

```javascript
function createFx(mod, options) {
  const opts = resolveOptions(mod.meta, options);

  const impl = mod.create ? mod.create(opts) : mod;

  let t = 0;

  return {
    update(dt) {
      t += dt;
    },

    draw(frame) {
      const p = painterFor(frame);
      impl.draw(p, t, opts);
    },

    stop() {
      // 开始结束特效
    },

    done() {
      // 判断是否结束
    },
  };
}
```

这个函数包装了两种不同的特效实现。

```mermaid
flowchart TD
    A["导入特效模块"] --> B["createFx"]

    B --> C["resolveOptions"]
    C --> D{"是否提供 create？"}

    D -->|否| E["直接使用模块"]
    D -->|是| F["调用 create 创建状态"]

    E --> G["统一实例接口"]
    F --> G

    G --> H["update"]
    G --> I["draw"]
    G --> J["stop"]
    G --> K["done"]
```

外部游戏完全可以使用相同的代码播放火球和爆炸。

```javascript
const effect = createFx(module, options);

effect.update(dt);
effect.draw(frame);
```

至于内部是否需要物理模拟，由特效自己决定。

### 7.3 循环动画如何实现？

源码中的关键语句：

```javascript
const tt = meta.loop ? t % D : Math.min(t, D);
```

假设动画周期为两秒。

```text
真实时间     0   1   2   3   4   5   6
绘制时间     0   1   0   1   0   1   0
```

`t_local = t mod D`

这只能保证时间循环。

要实现视觉上无缝的动画，还需要满足：

`f(0) = f(D)`

并尽量让周期连接处的运动方向和变化速度保持连续。

否则即使时间正确循环，画面仍然会突然跳动。

这就是后面周期噪声和循环粒子需要解决的问题。

### 7.4 stop() 如何结束一个无限循环的效果？

源码里维护了：

```javascript
let stopAt = Infinity;

const FADE = 0.3;
```

调用 `stop()` 时：

```javascript
stopAt = t;
```

后续绘制时：

```javascript
p.fade = clamp(1 - (t - stopAt) / FADE);
```

因此特效会在 0.3 秒内逐渐消失。

```mermaid
stateDiagram-v2
    [*] --> Playing
    Playing --> Playing: 循环播放
    Playing --> Fading: 调用 stop
    Playing --> Done: 单次动画到达 duration
    Fading --> Done: 经过 0.3 秒
    Done --> [*]
```

这个淡出系数由 Painter 应用到颜色和光照写入过程，所以特效作者通常无需为每个图形单独处理停止逻辑。

---

## 八、随机数、噪声和自然运动

源码：[math.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/math.js)

如果只有简单的 `sin()`、`cos()`，所有动画都会显得非常规律。

自然界中的火焰、云雾、水面、闪电都存在一定程度的随机变化。

但动画中的随机变化必须具有连续性和可重复性。

### 8.1 为什么不能直接使用 Math.random()？

假设每一帧都执行：

```javascript
const x = Math.random() * 100;

p.px(x, 0, WHITE);
```

那么结果可能是：

```text
第 1 帧   x = 12
第 2 帧   x = 85
第 3 帧   x = 31
第 4 帧   x = 93
第 5 帧   x = 7
```

像素会无规律地闪烁。

而且重新播放相同动画时，结果也会发生改变。

因此 pixelfx 实现了自己的伪随机数系统。

### 8.2 三种随机数使用方式

```mermaid
flowchart TD
    Seed["Seed 随机种子"]

    Seed --> A["rand"]
    Seed --> B["Rng"]
    Seed --> C["rng"]

    A --> D["给定整数参数<br/>直接得到确定数值"]
    B --> E["维护内部状态<br/>连续生成随机序列"]
    C --> F["为不同粒子<br/>创建独立随机序列"]

    D --> G["星空、纹理"]
    E --> H["物理模拟"]
    F --> I["循环粒子"]
```

#### rand()

```javascript
rand(seed, index);
```

相同参数会得到相同的值。

适合生成星空中每个固定位置的亮度。

```javascript
const brightness = rand(x, y, 77);
```

#### Rng

```javascript
const r = new Rng(123);

r.next();
r.range(10, 20);
r.chance(0.3);
r.pick(colors);
```

它内部使用 Mulberry32 生成伪随机序列。

只要种子相同、调用顺序相同，就可以重现相同的随机过程。

#### rng()

```javascript
const r = rng(seed, particleIndex);
```

该函数先将多个整数参数映射为一个种子，再创建独立的 `Rng` 实例。

对于第 7 个粒子：

```javascript
rng(123, 7);
```

每一帧都能够重新计算出一致的出生位置、速度、大小等信息。

这使得许多粒子效果无需长期维护粒子对象。

---

### 8.3 Noise 如何产生连续的随机变化？

假设我们生成三个随机值。

```text
x = 0    0.2
x = 1    0.9
x = 2    0.3
```

我们希望中间位置能够平滑变化。

`noise()` 先确定两个相邻的整数格点。

```javascript
const i = Math.floor(x);
const f = x - i;
```

然后使用平滑函数。

```javascript
const u = f * f * (3 - 2 * f);
```

最后插值。

```javascript
return lerp(rand(i, seed), rand(i + 1, seed), u) * 2 - 1;
```

其过程如下。

```mermaid
flowchart LR
    A["输入连续坐标 x"] --> B["确定左右格点"]
    B --> C["分别计算随机值"]
    B --> D["计算格点内的小数位置"]
    D --> E["smoothstep"]
    C --> F["线性插值"]
    E --> F
    F --> G["连续噪声"]
```

这里的关键是：

`u = f²(3 − 2f)`

它在两端的导数为零，能够减少格点连接时的突兀变化。

使用它控制火焰的高度：

```javascript
const height = 20 + noise(t * 4, seed) * 5;
```

火焰就会在 15 到 25 像素之间自然起伏。

### 8.4 二维噪声

`noise2()` 将这一思想扩展到二维。

```text
A ───────────── B
│               │
│       P       │
│               │
C ───────────── D
```

先计算四个格点的随机值。

然后分别做两次横向插值和一次纵向插值。

```javascript
const top = lerp(a, b, ux);
const bottom = lerp(c, d, ux);

return lerp(top, bottom, uy);
```

这样可以生成整片连续变化的纹理。

典型用途包括：

- 云层
- 烟雾
- 火焰内部明暗
- 水面扰动
- 能量场
- 不规则轮廓

### 8.5 FBM 如何增加细节？

单层噪声往往比较平滑。

真实火焰既有大范围的运动，也有细小的边缘变化。

`fbm()` 将多层不同频率的噪声累加。

```mermaid
flowchart LR
    A["低频噪声<br/>大轮廓"] --> D["加权叠加"]
    B["中频噪声<br/>局部起伏"] --> D
    C["高频噪声<br/>细节纹理"] --> D
    D --> E["复杂自然纹理"]
```

源码中每一层大致进行：

```javascript
x *= 2.03;
y *= 2.03;

amplitude *= 0.5;
```

因此：

`F(x, y) = (Σᵢ aᵢ N(fᵢ x, fᵢ y)) / Σᵢ aᵢ`

随着层级增加，细节更加丰富，但对整体形状的影响逐渐减小。

### 8.6 如何让随机噪声无缝循环？

这是一个很有意思的数学技巧。

如果直接使用：

```javascript
noise(t, seed);
```

那么：

```javascript
noise(0, seed);
noise(2, seed);
```

通常不会相等。

pixelfx 提供了 `loopNoise()`。

```javascript
export function loopNoise(phase, radius = 1, seed = 0) {
  const a = phase * TAU;

  return noise2(Math.cos(a) * radius + 50, Math.sin(a) * radius + 50, seed);
}
```

它让采样点沿二维噪声场中的圆周运动。

```mermaid
flowchart LR
    A["phase = 0<br/>圆周起点"] --> B["phase = 0.25"]
    B --> C["phase = 0.5"]
    C --> D["phase = 0.75"]
    D --> E["phase = 1<br/>回到起点"]
    E --> A
```

因为：

`cos(0) = cos(2π)`

`sin(0) = sin(2π)`

所以起点和终点采样的是同一个位置。

这就得到了既具有随机性、又能够连续循环的噪声。

项目还实现了 `tileNoise()`、`tileFbm()`，用于需要沿一个方向持续滚动的周期纹理。

---

## 九、深入分析水波 Ripples

现在我们已经掌握了像素、颜色、光照、时间和噪声。

可以完整阅读一个真实特效了。

源码：

- [water/ripples.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/water/ripples.js)
- [water/_lib.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/water/_lib.js)

这个效果非常适合学习程序化动画。

### 9.1 一个特效模块由什么组成？

```javascript
export const meta = {
  name: 'Ripples',
  size: [136, 52],
  origin: [68, 30],
  duration: 2,
  loop: true,
  fps: 30,
  bg: 'ground',
  options: {
    palette: WATER,
    seed: 2,
  },
};
```

这些参数分别有不同的职责。

| 参数       | 含义                         |
| ---------- | ---------------------------- |
| `size`     | 特效建议画布大小             |
| `origin`   | 在该画布中放置局部原点的位置 |
| `duration` | 一个周期持续时间             |
| `loop`     | 是否重复播放                 |
| `fps`      | 画廊和导出的默认采样帧率     |
| `bg`       | 建议的预览背景               |
| `palette`  | 默认调色板                   |
| `seed`     | 随机种子                     |

然后提供两个绘制函数。

```javascript
export function drawBack(p, t, o) {
  // 水面与远处波纹
}

export function draw(p, t, o) {
  // 近处波纹、水滴和高光
}
```

### 9.2 完整算法结构

```mermaid
flowchart TB
    T["输入当前时间 t"]

    T --> Alive["alive<br/>计算所有存活波纹"]

    Alive --> Radius["radius<br/>计算半径"]
    Alive --> Power["power<br/>计算强度"]

    Radius --> Surface["surface<br/>水面坡度与明暗"]
    Power --> Surface

    Radius --> Rings["rings<br/>波峰轮廓"]
    Power --> Rings

    Rings --> Back["远处半圈"]
    Rings --> Front["近处半圈"]

    T --> Drop["水滴抛物线"]
    T --> Glint["循环闪光粒子"]
    T --> Glow["水面环境光"]

    Surface --> Layer1["drawBack"]
    Back --> Layer1

    Front --> Layer2["draw"]
    Drop --> Layer2
    Glint --> Layer2
    Glow --> Layer2
```

整个特效由多个相对独立的计算过程共同构成。

### 9.3 alive() 如何计算存在的波纹？

首先定义：

```javascript
const D = 2;
const EVERY = 0.5;
const LIFE = 2;
const RMAX = 60;
```

含义是：

- 每 0.5 秒产生一圈波纹。
- 每圈波纹持续 2 秒。
- 最大半径 60 像素。
- 整体周期 2 秒。

核心代码：

```javascript
for (let k = 0; k * EVERY < LIFE; k++) {
  const a = (((t - k * EVERY) % D) + D) % D;

  if (a < LIFE) {
    // 保存年龄与编号
  }
}
```

这里的 `a` 表示一圈波纹已经存在了多久。

假设当前时间为 0.75 秒。

| 出生时间 | 当前年龄 | 来源       |
| -------: | -------: | ---------- |
|        0 |     0.75 | 当前周期   |
|      0.5 |     0.25 | 当前周期   |
|      1.0 |     1.75 | 上一个周期 |
|      1.5 |     1.25 | 上一个周期 |

为什么出生时间 1 秒的波纹已经存在 1.75 秒？

因为它实际来自上一轮的 `-1` 秒。

```text
上一周期                 当前周期

-1.5  -1.0  -0.5   0    0.5   0.75
        ↑     ↑    ↑     ↑      ↑
        波    波   波    波     当前时刻
```

这意味着程序刚开始播放时，水面上就已经有多圈波纹。

当时间循环回到 0 时，之前的波纹仍然能够继续扩散。

整个过程中无需维护波纹对象列表，也无需判断什么时候删除旧对象。

### 9.4 半径如何变化？

源码：

```javascript
const radius = (a) => 2 + (RMAX - 2) * ease.outCubic(a / LIFE);
```

其中：

`easeOutCubic(u) = 1 − (1 − u)³`

代入：

`R(a) = 2 + 58 × [1 − (1 − a/2)³]`

得到：

| 年龄 |  半径 |
| ---: | ----: |
|    0 |  2.00 |
| 0.25 | 21.14 |
|  0.5 | 35.53 |
| 0.75 | 45.84 |
|    1 | 52.75 |
|  1.5 | 59.09 |
|    2 | 60.00 |

```mermaid
xychart-beta
    title "水波半径变化"
    x-axis "时间" ["0", "0.25", "0.5", "0.75", "1", "1.25", "1.5", "1.75", "2"]
    y-axis "半径" 0 --> 60
    line [2, 21.14, 35.53, 45.84, 52.75, 56.94, 59.09, 59.89, 60]
```

刚开始扩散很快，后面逐渐减速。

这是通过缓动函数模拟的视觉效果。

### 9.5 波纹如何逐渐消失？

源码：

```javascript
const power = (a) => Math.pow(1 - a / LIFE, 1.5) * Math.min(1, a / 0.08);
```

它由两个部分组成。

```text
快速出现 × 缓慢消失
```

前 0.08 秒，波纹快速增强。

此后随着年龄增加，强度逐渐衰减。

`P(a) = (1 − a/2)^1.5 × min(1, a/0.08)`

不同函数分别控制半径和强度，这使波纹可以同时做到向外扩散和逐渐变淡。

### 9.6 如何把圆变成有透视感的水波？

源码定义了：

```javascript
const SY = 0.26;
```

普通圆的参数方程为：

```javascript
x = Math.cos(angle) * radius;
y = Math.sin(angle) * radius;
```

水波使用：

```javascript
x = Math.cos(angle) * radius;
y = Math.sin(angle) * radius * 0.26;
```

相当于压缩了纵向尺寸。

例如半径为 50 时：

```text
横向半径    50
纵向半径    13
```

因此看起来就像从斜上方观察水平面。

### 9.7 水面的明暗为什么具有立体感？

这是 `ripples.js` 中最有意思的一段。

单纯绘制几个椭圆只能得到圆环。

真正的水波还会存在迎光面、背光面、波峰和波谷。

`surface()` 会遍历水面中的像素。

```javascript
const x = X + 0.5;
const y = Y + 0.5;

const z = y / SY;

const r = Math.hypot(x, z);
```

特效先把压缩后的纵向坐标还原，计算它在水面上的真实径向距离。

然后对每一圈波纹计算：

```javascript
const d = r - R;
```

- `d = 0` 表示像素位于当前波峰附近。
- `d < 0` 表示像素位于波峰内侧。
- `d > 0` 表示像素位于波峰外侧。

接着累加一个近似坡度函数：

```javascript
slope += k * Math.exp(-((d / w) ** 2)) * -Math.sin(d * 1.15) * 1.15;
```

拆开理解：

| 表达式          | 作用               |
| --------------- | ------------------ |
| `k`             | 控制波浪的整体强度 |
| `exp(-(d/w)²)`  | 限制影响范围       |
| `sin(d * 1.15)` | 产生交替变化的坡度 |
| `w`             | 控制波纹宽度       |

最后根据左上方的光照方向计算明暗。

```mermaid
flowchart LR
    A["当前水面像素"] --> B["还原纵向坐标"]
    B --> C["计算到水滴中心的距离"]
    C --> D["计算到每个波峰的距离"]
    D --> E["累加各圈波纹的坡度"]
    E --> F["结合光照方向"]
    F --> G{"迎光还是背光？"}
    G --> H["增加亮色"]
    G --> I["叠加暗色"]
```

它没有建立完整三维水面网格，也没有求解流体方程。

通过二维像素的距离函数和近似坡度，已经能够表现相当丰富的立体水波。

### 9.8 波纹为什么会断断续续？

`water/_lib.js` 中的 `ring()` 会根据角度遍历圆环。

```javascript
const m = Math.max(6, Math.ceil(rr * TAU * 1.3));
```

半径越大，采样点越多。

每个采样点再根据两层噪声判断是否保留。

```javascript
noise(...) * 0.65 +
noise(...) * 0.35
```

随着波纹强度降低，绘制阈值逐渐提高。

所以它会经历：

```text
完整圆环
    ↓
局部缺口
    ↓
断续波峰
    ↓
少量闪光
    ↓
消失
```

这个设计让波纹看起来更加自然。

### 9.9 水滴如何弹起来？

直接使用抛物线公式。

```javascript
const b = a - 0.04;

const h = 90 * b - 0.5 * 700 * b * b;
```

即：

`h(t) = v₀t − gt²/2`

初速度为 90 像素每秒，重力加速度为 700 像素每平方秒。

可以计算出：

`t_max = 90/700 ≈ 0.129 s`

`h_max = 90²/(2 × 700) ≈ 5.79 px`

一个看起来很小的水滴弹跳动作，同样有明确的运动学基础。

---

## 十、粒子系统的两种实现

粒子系统是 pixelfx 中非常重要的组成部分。

源码：

- [particles.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/particles.js)
- [sim.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/sim.js)

它提供两条不同的粒子实现路径。

```mermaid
flowchart TD
    A["粒子系统"]

    A --> B["解析式粒子<br/>particles.js"]
    A --> C["有状态粒子<br/>sim.js"]

    B --> D["根据出生参数和年龄<br/>直接计算当前位置"]
    C --> E["保存上一时刻状态<br/>逐步更新速度和位置"]

    D --> F["循环火焰"]
    D --> G["雨雪"]
    D --> H["循环闪光"]

    E --> I["爆炸"]
    E --> J["碰撞反弹"]
    E --> K["连锁生成新粒子"]
```

### 10.1 解析式粒子

考虑一个从原点抛出的粒子。

已知：

```text
初始位置    x₀, y₀
初始速度    vx, vy
重力        g
年龄        t
```

那么任意时间的位置都可以直接算出来：

`x = x₀ + v_x × t`

`y = y₀ + v_y × t + gt²/2`

源码中的 `fly()`：

```javascript
if (drag <= 0) {
  return [x + vx * t, y + vy * t + 0.5 * g * t * t];
}
```

因此如果我们想查看第 10 秒的画面，直接传入 `t=10` 即可。

无需从第 0 秒开始模拟。

#### 加入空气阻力

源码还支持线性阻力。

```javascript
const f = (1 - Math.exp(-drag * t)) / drag;

const vt = g / drag;

return [x + vx * f, y + vt * t + (vy - vt) * f];
```

这是线性阻力运动方程的解析解。

其中：

`v_t = g / drag`

表示终端速度。

这使得粒子可以自然减速，同时仍然支持任意时间采样。

### 10.2 burst、cycle、stream 分别解决什么问题？

| 方法       | 发射方式           | 典型效果         |
| ---------- | ------------------ | ---------------- |
| `burst()`  | 一次性生成指定数量 | 爆发、碎屑       |
| `cycle()`  | 周期性生成         | 雨、雪、火星     |
| `stream()` | 指定时间内持续生成 | 喷泉、喷火、射流 |

#### cycle() 的核心算法

```javascript
for (let i = 0; i < count; i++) {
  const g = rng(seed, i, 911);

  const born = g.next() * period;

  const age = wrap(t - born, period);

  // 根据 age 绘制存活的粒子
}
```

每个粒子都有固定的出生相位。

假设一个周期为 4 秒。

```text
时间      0    1    2    3    4
粒子 A    ├──────┤
粒子 B         ├──────┤
粒子 C              ├────────┤
粒子 D    ──┤             ├───
```

对于生命周期大于周期的粒子，源码会继续执行：

```javascript
for (; age < life; age += period) {
  drawParticle(age);
}
```

从而允许同一粒子的多个周期副本同时存在。

这也是无缝循环产生的关键。

---

## 十一、深入分析火球 Fireball

源码：

- [fire/fireball.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/fire/fireball.js)
- [fire/_lib.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/fire/_lib.js)

火球的实现非常适合研究如何使用多个简单算法组合出复杂视觉效果。

### 11.1 火球的组成结构

```mermaid
flowchart TB
    Fireball["Fireball"]

    Fireball --> A["Head<br/>高温核心"]
    Fireball --> B["Body<br/>主体火舌"]
    Fireball --> C["Corona<br/>外围火焰"]
    Fireball --> D["Fire Puffs<br/>尾部火团"]
    Fireball --> E["Smoke<br/>烟雾"]
    Fireball --> F["Sparks<br/>火星"]
    Fireball --> G["Embers<br/>余烬"]
    Fireball --> H["Glow<br/>整体光照"]

    A --> Noise["周期噪声"]
    B --> Noise
    C --> Noise

    D --> Loop["循环粒子"]
    E --> Loop
    F --> Loop
    G --> Loop

    H --> Light["Light Buffer"]
```

它的视觉复杂度主要来自多个简单组件的叠加。

### 11.2 火球头部如何实现不规则轮廓？

源码中的 `head()` 使用 `p.shade()`。

先将当前像素转换为极坐标。

```javascript
const d = Math.hypot(x, y);

const th = Math.atan2(y, x);
```

普通圆的判断是：

```javascript
if (d > radius) return;
```

但火球的轮廓不断抖动，所以它会计算：

```javascript
const bump =
  0.55 * pnoise(...) +
  0.35 * pnoise(...);

const rim =
  R0 * (1 + 0.55 * back * back) +
  bump;
```

其中：

- `R0` 是基础半径。
- `back` 表示当前像素方向朝向火球后方的程度。
- `bump` 是两层周期噪声产生的扰动。
- `rim` 是当前方向上的实际边界。

可以把它理解成：

`R(θ, t) = R₀ + Noise(θ, t)`

再加上一个后方拉长的变形项。

于是一个标准圆就变成了不断变化的火球轮廓。

### 11.3 内部为什么会出现翻滚感？

火球内部还存在另一个噪声。

```javascript
const swirl = pnoise(a * 5 - ph * 10 + d * 0.45, 5, S + 2);
```

这个公式同时依赖：

- 当前像素角度。
- 当前动画相位。
- 到中心的距离。

因此内部的明暗变化既与角度有关，也与半径有关。

随着时间推进，亮部会呈现旋转、翻滚的视觉效果。

随后计算近似热量。

```javascript
const h = 1 - d / rim + 0.26 * swirl + 0.1 * (1 - back);
```

再通过多个阈值选择火焰颜色。

```text
中心高温       白色
次高温         浅黄色
中温           黄色、橙色
低温           红色
边缘           暗红
```

这一整套计算都在 `shade()` 的像素回调中完成。

### 11.4 火焰尾巴为什么像是在高速飞行？

火球的默认参数包含：

```javascript
speed: 120;
```

程序通过 `looped()` 生成 130 个候选尾焰粒子。

每个粒子拥有独立的属性：

```javascript
{
  (x, y, v, vy, fl, sm, sl, s, life);
}
```

其中：

| 属性   | 含义             |
| ------ | ---------------- |
| `fl`   | 火焰阶段持续时间 |
| `sm`   | 是否转化为烟雾   |
| `sl`   | 烟雾阶段持续时间 |
| `s`    | 粒子尺寸         |
| `life` | 总生命周期       |

一个重要的坐标计算如下。

```javascript
const x = q.x + wx - V * ta;
```

这里 `V` 是火球速度，`ta` 是粒子已经存在的时间。

假设：

```text
V = 120 px/s
ta = 0.3 s
```

那么粒子相对火球头部已经向后移动了：

```text
120 × 0.3 = 36 px
```

这本质上是一个相对运动问题。

```mermaid
flowchart LR
    A["新出生火焰<br/>靠近头部"] --> B["逐渐向后漂移"]
    B --> C["温度下降"]
    C --> D["体积变化"]
    D --> E{"是否产生烟雾？"}
    E -->|是| F["继续漂移并变淡"]
    E -->|否| G["消失"]
    F --> G
```

值得注意的是，火球模块主要让火焰相对自身原点运动。

整颗火球在游戏场景中的移动，由更外层的位置控制完成。

### 11.5 火焰为什么可以无缝循环？

`fire/_lib.js` 中提供了专门的周期噪声。

```javascript
const P = Math.max(1, Math.round(rate * D));

return pnoise((tt / D) * P + off, P, seed);
```

假设：

```text
周期 D = 1.2 秒
期望变化频率 rate = 4
```

那么：

```text
P = round(4 × 1.2) = 5
```

一个周期内恰好经过五个完整的噪声格点。

时间回到起点时，噪声也回到相同位置。

这是通过轻微调整实际变化频率，换取循环边界连续性。

---

## 十二、有状态的物理模拟系统

源码：[sim.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/sim.js)

上面的火球、波纹都可以通过时间直接计算。

但是，如果我们希望实现：

- 火星碰到地面后反弹。
- 石块翻滚后停止。
- 燃烧碎片落地后产生新火焰。
- 火焰消失后产生烟雾。
- 石块落地后扬起尘土。

就需要保存更多历史状态。

### 12.1 Sim 模块架构

```mermaid
flowchart TB
    Sim["sim.js"]

    Sim --> Particles["Particles<br/>粒子系统"]
    Sim --> Bits["Bits<br/>刚性碎片"]
    Sim --> Lights["Lights<br/>动态光源"]
    Sim --> Blazes["Blazes<br/>持续燃烧点"]

    Particles --> Fire["FIRE"]
    Particles --> Smoke["SMOKE"]
    Particles --> Spark["SPARK"]
    Particles --> Brand["BRAND"]
    Particles --> Ember["EMBER"]
    Particles --> Dust["DUST"]

    Bits --> Shard["SHARD"]
    Bits --> Chunk["CHUNK"]
    Bits --> Drip["DRIP"]

    Brand -->|落地| Blazes
    Blazes -->|持续生成| Fire
    Fire -->|生命周期结束| Smoke

    Particles --> Painter["Painter"]
    Bits --> Painter
    Lights --> Painter
    Blazes --> Painter
```

另外还有一处容易看错的源码细节。

`particles.js` 和 `sim.js` 都定义了名为 `Particles` 的类。

[core/index.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/index.js) 显式导出的是 `sim.js` 中功能更完整的 `Particles`。

因此从公共入口导入：

```javascript
import { Particles } from '../../core/index.js';
```

实际得到的是 `sim.js` 的粒子系统。

### 12.2 每个粒子保存什么？

`Particles.spawn()` 创建一个粒子对象。

```javascript
{
  (k, x, y, vx, vy, life, max, col, size, seed, delay, flag);
}
```

| 字段     | 用途         |
| -------- | ------------ |
| `k`      | 粒子类型     |
| `x, y`   | 当前坐标     |
| `vx, vy` | 当前速度     |
| `life`   | 剩余寿命     |
| `max`    | 初始寿命     |
| `col`    | 颜色         |
| `size`   | 尺寸         |
| `seed`   | 个体随机参数 |
| `delay`  | 延迟出现时间 |
| `flag`   | 行为标记     |

每次更新时都会遍历粒子列表。

```mermaid
flowchart TD
    A["update dt"] --> B["倒序遍历粒子"]
    B --> C{"仍在延迟阶段？"}

    C -->|是| D["减少 delay"]
    C -->|否| E["减少 life"]

    E --> F{"生命周期结束？"}

    F -->|是| G{"需要生成烟雾？"}
    G -->|是| H["生成 SMOKE"]
    G -->|否| I["删除粒子"]
    H --> I

    F -->|否| J["按粒子类型更新速度"]
    J --> K["位置积分"]
    K --> L["必要时处理地面碰撞"]

    D --> M["继续遍历"]
    I --> M
    L --> M
```

之所以倒序遍历，是为了方便 `splice()` 删除当前粒子，同时减少对尚未访问索引的影响。

### 12.3 为什么模拟采用 120 Hz？

`createFx.update()` 中有一段非常关键的源码。

```javascript
const n = Math.max(1, Math.ceil(dt * 120 - 1e-9));

for (let i = 0; i < n; i++) {
  impl.update(dt / n, opts);
}
```

这段代码把较大的时间间隔拆成更小的模拟步骤。

| 外部帧率 | 每帧时间 | 模拟次数 | 单次模拟时间 |
| -------: | -------: | -------: | -----------: |
|   30 fps | 33.33 ms |        4 |      8.33 ms |
|   60 fps | 16.67 ms |        2 |      8.33 ms |
|  120 fps |  8.33 ms |        1 |      8.33 ms |
|  144 fps |  6.94 ms |        1 |      6.94 ms |

```mermaid
sequenceDiagram
    participant Game as 游戏主循环
    participant Fx as createFx
    participant Sim as 粒子系统
    participant Painter as Painter

    Game->>Fx: update 1/30 秒
    Fx->>Sim: update 1/120 秒
    Fx->>Sim: update 1/120 秒
    Fx->>Sim: update 1/120 秒
    Fx->>Sim: update 1/120 秒

    Game->>Fx: draw
    Fx->>Sim: draw
    Sim->>Painter: 绘制当前粒子状态
```

为什么需要这样做？

假设一颗火星速度是 600 像素每秒。

在 30 fps 下：

```text
600 / 30 = 20 px
```

每帧移动 20 个像素，可能越过非常多的细节。

拆成 120 Hz：

```text
600 / 120 = 5 px
```

碰撞检测、速度衰减、生命周期变化都会更加稳定。

不过这里需要准确理解源码。

**它实现的是最大模拟步长约束，并没有实现严格固定步长的全局累积器。**

这一点会影响不同帧率下的确定性，后面有实际验证。

### 12.4 火星如何反弹？

源码中的 `P.SPARK` 分支：

```javascript
p.vy += GRAVITY * 0.45 * dt;

p.vx -= p.vx * 2.2 * dt;
p.vy -= p.vy * 2.2 * dt;
```

先施加重力和阻力。

接着预测新的纵坐标。

```javascript
const g = this.ground(p.x);
const ny = p.y + p.vy * dt;
```

检测是否穿过地面。

```javascript
if (p.vy > 0 && p.y <= g && ny >= g) {
  p.vy = -p.vy * 0.45;
  p.vx *= 0.7;
  p.y = g - 0.25;
}
```

碰撞后：

- 纵向速度反向，并保留 45%。
- 水平速度保留 70%。
- 坐标移动到地面上方 0.25 像素。

例如：

```text
碰撞前    vx = 100    vy = 200
碰撞后    vx = 70     vy = -90
```

重复碰撞后，运动能量迅速下降。

这是一个简化的碰撞响应模型。

### 12.5 为什么火星高速移动时会变成长条？

`Particles.draw()` 会计算速度大小。

```javascript
const sp = Math.hypot(q.vx, q.vy);

const ux = q.vx / sp;
const uy = q.vy / sp;
```

得到单位方向后，根据速度决定拖尾长度。

```javascript
const len = Math.min(9, 1 + sp * 0.022);
```

例如：

| 速度 | 拖尾长度 |
| ---: | -------: |
|    0 |        1 |
|   50 |      2.1 |
|  100 |      3.2 |
|  200 |      5.4 |
|  400 |        9 |

然后沿速度反方向画线。

```javascript
p.line(x - ux * len, y - uy * len, x, y, color);
```

这就模拟了运动模糊的视觉效果。

无需保存火星过去若干帧的位置。

### 12.6 不同粒子使用不同物理规则

`sim.js` 共定义了 12 种粒子类型。

| 类型     | 运动逻辑             | 绘制效果   |
| -------- | -------------------- | ---------- |
| `SPARK`  | 重力、阻力、反弹     | 高速火星   |
| `MOTE`   | 速度衰减             | 发光微粒   |
| `STREAK` | 持续加速             | 放射状亮线 |
| `FLAKE`  | 下落、横向正弦摆动   | 雪花、薄片 |
| `VAPOUR` | 阻力、缓慢上浮       | 蒸汽       |
| `DUST`   | 扩散、阻力           | 尘土       |
| `STAR`   | 基础运动和周期闪烁   | 星形亮点   |
| `EMBER`  | 上浮、摆动、阻力     | 余烬       |
| `SMOKE`  | 浮力、横向漂移       | 烟雾       |
| `FIRE`   | 强上升、扰动         | 火焰团     |
| `BRAND`  | 抛射、燃烧、落地     | 燃烧碎块   |
| `GRIT`   | 重力、落地与概率反弹 | 砂石       |

这些粒子共享生命周期与存储结构，同时拥有独立的运动和绘制规则。

---

## 十三、一次完整的爆炸如何生成？

源码：[explosions/small-explosion.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/explosions/small-explosion.js)

这是整个项目中非常适合学习复杂粒子系统的例子。

### 13.1 爆炸内部包含多个子系统

```mermaid
flowchart TB
    Explosion["Small Explosion"]

    Explosion --> Flash["Flash<br/>瞬间强光"]
    Explosion --> Rings["Rings<br/>冲击波"]
    Explosion --> PS["Particles"]
    Explosion --> Rocks["Bits<br/>飞石"]
    Explosion --> Blaze["Blazes<br/>地面燃烧"]
    Explosion --> Light["Lights"]
    Explosion --> Scorch["Scorch<br/>地面焦痕"]

    PS --> Fire["火团"]
    PS --> Spark["火星"]
    PS --> Smoke["烟雾"]
    PS --> Ember["余烬"]
    PS --> Brand["燃烧碎块"]
    PS --> Grit["砂石"]

    Brand -->|落地| Blaze
    Blaze -->|生成| Fire
    Fire -->|冷却| Smoke
    Rocks -->|停止| Dust["扬尘"]
```

### 13.2 初始化阶段

对于默认的 `size = 1`，源码会初始化大致如下的内容。

| 内容           | 数量或持续时间 |
| -------------- | -------------- |
| 中心闪光       | 0.06 秒        |
| 冲击环         | 2 个           |
| 初始动态光源   | 2 个           |
| 核心短寿命火团 | 5 个           |
| 径向扩散火团   | 28 个          |
| 高速火星       | 80 个          |
| 余烬           | 40 个          |
| 飞石           | 26 个          |
| 砂石           | 约 115 个      |
| 燃烧碎块       | 随机生成       |
| 初始烟雾与尘土 | 多批次生成     |

爆炸的视觉丰富度，来自这些不同生命周期对象的同时存在。

### 13.3 爆炸也有时间结构

```mermaid
gantt
    title 爆炸各组成部分的时间关系
    dateFormat X
    axisFormat %S

    section 瞬间效果
    中心闪光 :0, 60
    白色强光 :0, 80
    第一冲击环 :0, 340
    第二冲击环 :0, 220

    section 火焰与光照
    暖色环境光 :0, 700
    火团 :0, 1150
    火星 :0, 600

    section 后续效果
    余烬 :0, 2600
    飞石 :0, 2600
    烟雾 :120, 2920
    地面焦痕 :0, 5200
```

上图的数值以毫秒为相对时间单位，表示源码中的典型持续区间，随机粒子的实际寿命会有差异。

可以看出爆炸经过几个阶段。

1. 瞬间白光吸引注意力。
2. 冲击波向外扩散。
3. 火团和火星快速喷射。
4. 烟雾、余烬和碎块逐渐落下。
5. 地面残火继续燃烧。
6. 焦痕逐渐消失。

这也是为什么一个仅仅持续几秒钟的特效，需要不同的动画系统共同工作。

### 13.4 燃烧碎片如何产生连锁反应？

初始化阶段创建粒子系统。

```javascript
const ps = new Particles({
  rng: R,

  ground: floor,

  onLand: (x, y) => {
    blazes.add(x, y - 0.25, R.range(0.9, 1.5), R.range(0.55, 0.85));
  },
});
```

这里传入一个 `onLand` 回调。

当 `BRAND` 撞到地面时：

```javascript
this.onLand?.(p.x, g);
```

于是产生新的燃烧点。

```mermaid
sequenceDiagram
    participant Exp as Explosion
    participant PS as Particles
    participant Blaze as Blazes

    Exp->>PS: spawn BRAND

    loop 每个模拟子步
        PS->>PS: 更新速度和位置
        PS->>PS: 沿途生成 FIRE
    end

    PS->>Exp: onLand(x,y)
    Exp->>Blaze: add 燃烧点

    loop 燃烧点存活期间
        Blaze->>PS: spawn FIRE
        Blaze->>PS: 偶尔 spawn EMBER
    end

    PS->>PS: FIRE 死亡
    PS->>PS: 根据标记生成 SMOKE
```

这里采用的是事件驱动式组合。

粒子系统负责检测落地，爆炸特效决定落地意味着什么。

因此同一套粒子系统还可以用于其他特效。

### 13.5 Blazes 如何保持持续燃烧？

每个燃烧点保存一个累积值。

```javascript
b.acc += dt * (6 + 16 * intensity);
```

当累积值超过 1 时，就生成一个火焰粒子。

```javascript
while (b.acc > 1) {
  b.acc--;

  ps.spawn(P.FIRE, ...);
}
```

例如强度为 1：

```text
每秒发射量 = 6 + 16 × 1 = 22
```

在 60 fps 的情况下：

```text
每次累积 22 / 60 ≈ 0.367
```

大约每三帧生成一个粒子。

这种方式可以让发射速率主要由经过的时间决定。

### 13.6 烟雾如何画出体积感？

源代码中的烟雾使用三个半透明圆盘。

```mermaid
flowchart LR
    A["主体烟雾<br/>较大半透明圆盘"] --> D["烟雾团"]
    B["下方核心<br/>较小、更浓"] --> D
    C["左上亮部<br/>年轻时出现"] --> D
```

随着年龄增长：

- 半径增大。
- 透明度下降。
- 颜色沿烟雾调色板变化。
- 初期亮部消失。

因此烟雾能够表现出膨胀、冷却和消散的过程。

---

## 十四、闪电如何生成？

源码：

- [shapes.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/shapes.js)
- [lightning/_lib.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/lightning/_lib.js)

闪电主要涉及程序化几何生成。

### 14.1 Midpoint Displacement

从一条直线开始。

```text
A────────────────────B
```

计算中点：

```text
A─────────M──────────B
```

让中点沿垂直方向随机偏移。

```text
          M
         ╱ ╲
        ╱   ╲
A──────╯     ╰───────B
```

然后继续对每一段进行相同操作。

```text
           ╱╲
      ╱╲  ╱  ╲
A────╯  ╲╱    ╲╱╲────B
```

源码中的核心算法：

```javascript
const dx = bx - ax;
const dy = by - ay;

const L = Math.hypot(dx, dy);

const off = (r.next() * 2 - 1) * jag * L;

const mx = (ax + bx) / 2 - (dy / L) * off;

const my = (ay + by) / 2 + (dx / L) * off;
```

其中：

`(−dy/L, dx/L)`

是当前线段的单位法向量。

随机偏移沿这个方向进行，因此能够产生锯齿状路径。

### 14.2 递归细分

```mermaid
flowchart TD
    A["起点 A 和终点 B"] --> B["计算中点"]
    B --> C["沿法向量进行随机偏移"]
    C --> D["得到两条新线段"]
    D --> E{"继续细分？"}
    E -->|是| B
    E -->|否| F["输出闪电路径"]
    F --> G["生成分叉"]
    G --> H["绘制外层光晕"]
    H --> I["绘制闪电主体"]
    I --> J["绘制白色核心"]
```

对于通用的 `bolt()`，如果深度为 5：

`2⁵ = 32`

最终将得到 32 条线段和 33 个路径点。

专门的 `lightning/_lib.js` 又在这个基础思想上扩展了 `zigzag()`，根据长度控制细分程度，并生成逐渐变细的分叉。

因此闪电效果可以拆成两个独立问题。

1. 如何计算路径。
2. 如何对路径进行多层着色。

---

## 十五、像素角色如何实现？

现在进入 pixelfx 中最复杂的部分。

![pixelfx 角色动作](https://raw.githubusercontent.com/patch-gg/pixelfx/5294518ce7c72e48b6100a744596e0acf57f2826/docs/readme/acts.gif)

相关源码：

- [actor.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/actor.js)
- [poses.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/poses.js)
- [rig.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/rig.js)
- [act.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/act.js)

这个项目有一个很值得研究的设计。

**最终呈现的是 2D 像素角色，但其内部实现包含真正的三维骨骼、逆向运动学、深度测试和软件光栅化。**

### 15.1 角色系统整体架构

```mermaid
flowchart TB
    Pose["Pose 姿势参数"]

    Pose --> Solve["solve<br/>计算身体姿势"]

    Solve --> Spine["骨盆、脊柱、胸部"]
    Solve --> IK["逆向运动学"]
    Solve --> Weapon["武器姿势"]

    Spine --> Skeleton["3D Skeleton"]
    IK --> Skeleton
    Weapon --> Skeleton

    Skeleton --> Body["drawBody"]
    Skeleton --> Arms["绘制手臂"]
    Skeleton --> Legs["绘制腿部"]
    Skeleton --> Weapons["绘制武器"]

    Body --> Z["Depth Buffer"]
    Arms --> Z
    Legs --> Z
    Weapons --> Z

    Z --> Finish["finish"]
    Finish --> Shade["色阶量化"]
    Finish --> Outline["像素描边"]
    Finish --> Mapping["站立姿势映射"]

    Shade --> Sprite["最终 2D 像素角色"]
    Outline --> Sprite
    Mapping --> Sprite
```

### 15.2 actor.js 的基础角色

基础角色采用字符矩阵表示。

为了说明结构，下面是一个简化示意。

```javascript
const HERO = [
  '...KKK...',
  '..KAAAK..',
  '..KABAK..',
  '...KKK...',
  '..KCCCK..',
  '.KCCCCCK.',
  '..K...K..',
  '..K...K..',
];
```

为字符配置颜色。

```javascript
const palette = {
  K: '#111111',
  A: '#eeeeee',
  B: '#777777',
  C: '#3366ff',
};
```

然后调用：

```javascript
p.sprite(HERO, palette, x, y);
```

Painter 会遍历字符矩阵，把每个字符转换成颜色。

项目提供两种基础尺寸。

| 角色    | 尺寸    |
| ------- | ------- |
| `HERO`  | 12 × 19 |
| `HERO2` | 24 × 38 |

### 15.3 为什么还需要 Mask？

假设我们想给角色附加中毒效果。

需要知道哪些像素属于身体，哪些像素是背景。

因此 `actor.js` 会把字符矩阵转换成二值遮罩。

```text
原始角色              Mask

...KKK...             000111000
..KAAAK..             001111100
..KABAK..             001111100
...KKK...             000111000
..KCCCK..             001111100
```

`stockActor()` 最终返回：

```javascript
{
  (mask, pixels, x, y, w, h, k, head, chest, eyes);
}
```

其中 `eyes` 在较大角色中提供。

这个数据结构使得状态特效可以查询身体形状、头部、胸部以及原始颜色。

---

## 十六、3D 骨骼如何生成 2D 像素动画？

源码：[rig.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/rig.js)

这是整个项目最长的核心文件，约 516 行。

### 16.1 三维坐标系

内部骨骼使用：

```text
X    向右
Y    向上
Z    朝向观察者
```

而屏幕中的像素坐标使用：

```text
X    向右
Y    向下
```

因此在骨骼计算和屏幕绘制之间，需要转换 Y 轴方向。

### 16.2 骨骼的层级结构

```mermaid
flowchart TB
    Pelvis["Pelvis 骨盆"]

    Pelvis --> Waist["Waist 腰部"]
    Waist --> Chest["Chest 胸部"]
    Chest --> Neck["Neck 颈部"]
    Neck --> Head["Head 头部"]

    Chest --> SN["近侧肩膀"]
    SN --> EN["近侧肘部"]
    EN --> HN["近侧手部"]
    HN --> Weapon["主武器"]

    Chest --> SF["远侧肩膀"]
    SF --> EF["远侧肘部"]
    EF --> HF["远侧手部"]

    Pelvis --> HipN["近侧髋关节"]
    HipN --> KneeN["近侧膝盖"]
    KneeN --> FootN["近侧脚"]

    Pelvis --> HipF["远侧髋关节"]
    HipF --> KneeF["远侧膝盖"]
    KneeF --> FootF["远侧脚"]
```

身体的不同部位通过骨骼关系连接。

角色弯腰时，肩膀、头部和手臂都会受到胸部位置变化的影响。

### 16.3 一个姿势如何描述？

`poses.js` 中定义了一个基础战斗姿势。

```javascript
export const READY = {
  crouch: 3,
  fx: 11,
  fy: -21,
  bx: 9,
  by: -21,
  ffx: 7,
  fbx: -7,
};
```

常用姿势参数：

| 参数         | 含义               |
| ------------ | ------------------ |
| `x, y`       | 整体位置           |
| `crouch`     | 下蹲程度           |
| `lean`       | 身体前倾           |
| `turn`       | 胸部旋转           |
| `yaw`        | 整体水平转身       |
| `fx, fy, fz` | 近侧手的位置       |
| `bx, by, bz` | 远侧手的位置       |
| `ffx, ffy`   | 近侧脚的位置       |
| `fbx, fby`   | 远侧脚的位置       |
| `weapon`     | 武器类型           |
| `sa`         | 武器在画面中的角度 |
| `ghost`      | 是否产生残影       |

设计姿势时，作者主要指定手脚希望到达的位置。

肘部和膝盖的位置可以通过骨骼约束解出来。

### 16.4 IK 逆向运动学

假设：

```text
肩膀 A
肘部 B
手掌 C
```

已知：

- 肩膀的位置。
- 手掌的目标位置。
- 上臂长度 `L_1`。
- 前臂长度 `L_2`。

需要求肘部的位置。

```text
            B
           / \
       L1 /   \ L2
         /     \
        A───────C
            d
```

这是一个三角形求解问题。

源码中的 `ik()` 先计算距离：

```javascript
let to = sub(target, a);
let d = len(to);
```

如果手掌目标太远，就将其限制在最大伸展范围内。

```javascript
const reach = L1 + L2 - 0.02;
```

然后根据余弦定理计算肘部沿 AC 方向的投影距离：

`along = (L₁² − L₂² + d²) / (2d)`

再计算垂直偏移：

`h = √(L₁² − along²)`

最后：

```javascript
joint = A + u * along + v * h;
```

其中：

- `u` 是朝目标方向的单位向量。
- `v` 是由 `pole` 确定的弯曲方向。

```mermaid
flowchart TD
    A["输入肩膀和手掌目标"] --> B["计算目标距离"]
    B --> C["限制最大伸展距离"]
    C --> D["计算三角形投影长度"]
    D --> E["计算肘部偏移高度"]
    E --> F["根据 pole 确定弯曲方向"]
    F --> G["输出肘部和手掌坐标"]
```

这个方法让角色的手臂在挥剑、投掷、蓄力时保持基本固定的骨骼长度。

腿部也采用相同的求解思路。

### 16.5 骨骼如何变成有体积的身体？

有了骨骼以后，仍然只有一些空间坐标和线段。

`rig.js` 提供了几种基础几何体。

| 函数          | 作用                           |
| ------------- | ------------------------------ |
| `sphere()`    | 球体                           |
| `ellipsoid()` | 椭球体                         |
| `sweep()`     | 沿骨骼生成有粗细变化的身体部分 |
| `along()`     | 建立武器绘制坐标系             |

通过这些几何体可以组合出：

```text
头部      椭球体
胸部      椭球体
腰部      扫掠体
上臂      扫掠体
肘部      球体
前臂      扫掠体
腿部      扫掠体
```

这些几何体随后被投影到二维像素网格。

### 16.6 Z Buffer 如何决定遮挡关系？

假设角色的手臂与胸部投影到同一个像素。

该像素应该显示哪一个？

`rig.js` 内部维护了一张 300 × 240 的临时网格。

```javascript
const Zb = new Float32Array(BW * BH);
const Tone = new Float32Array(BW * BH);
const Part = new Int8Array(BW * BH);
const Mat = new Int8Array(BW * BH);
const Col = new Uint32Array(BW * BH);
```

其中：

| 数组   | 存储内容       |
| ------ | -------------- |
| `Zb`   | 像素深度       |
| `Tone` | 光照明暗       |
| `Part` | 身体部位编号   |
| `Mat`  | 材质类型       |
| `Col`  | 最终颜色       |
| `Fr`   | 所属骨骼坐标系 |

`plot()` 的关键逻辑为：

```javascript
if (Part[i] === 0) {
  touched.push(i);
} else if (z <= Zb[i]) {
  return;
}

Zb[i] = z;
Part[i] = part;
```

由于 Z 轴正方向朝向观察者，深度更大的像素会被保留。

```mermaid
flowchart TD
    A["某个身体部件投影到像素"] --> B{"像素已有内容？"}

    B -->|否| C["写入深度和部位"]
    B -->|是| D{"新部件更靠近观察者？"}

    D -->|是| C
    D -->|否| E["丢弃当前像素"]

    C --> F["继续绘制其他部件"]
    E --> F
```

所以角色转身时，手臂与身体的前后关系能够自然变化。

这与传统 3D 渲染器中的深度测试原理一致。

### 16.7 为什么最后仍然像像素画？

`finish()` 会做几步额外处理。

#### 第一步：明暗量化

连续的亮度被映射为四个色阶。

```javascript
let t = v > 0.8 ? 0 : v > 0.42 ? 1 : v > 0.08 ? 2 : 3;
```

这样身体表面形成清晰的色块。

#### 第二步：清理孤立像素

如果一个像素与周围同一身体部件的像素色阶都不同，程序会根据邻居投票调整颜色。

这有助于减少低分辨率渲染产生的杂点。

#### 第三步：处理部位接缝

根据相邻像素的身体部位和深度差，确定应该使用柔和的接缝还是明显的深色分界线。

#### 第四步：生成外轮廓

遍历每个有效像素的上下左右邻居。

如果邻居为空，就在那里生成一像素宽的描边。

#### 第五步：压缩结果

最终只保留有效的角色像素。

```javascript
{
  (n, xs, ys, color, src, ink, x0, y0, x1, y1);
}
```

无需把整张 300 × 240 的临时网格都复制到最终 Frame 中。

### 16.8 姿势缓存

`posed()` 会缓存已经渲染过的姿势。

```javascript
const CACHE = new Map();
```

缓存键由姿势参数生成，并对部分数值进行量化。

整体平移 `x`、`y` 不直接进入普通姿势缓存键，是否离地则单独区分。

因此相同姿势在不同位置出现时，可以复用已经生成的角色像素。

缓存超过 6000 个条目后会整体清理。

这是一种以少量精度和内存换取重复绘制性能的设计。

---

## 十七、角色动画和关键帧如何实现？

源码：[act.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/act.js)

角色的运动由一组带时间的 Pose 控制。

例如：

```javascript
const poses = [
  [0, { crouch: 0 }],
  [0.3, { crouch: 6 }],
  [0.6, { crouch: 0 }],
];
```

表示：

```text
站立 → 下蹲 → 恢复站立
```

### 17.1 poseAt() 如何计算当前姿势？

```mermaid
flowchart TD
    A["当前时间 t"] --> B["寻找相邻关键帧"]
    B --> C["得到 t0、t1"]
    C --> D{"插值方式为 snap？"}

    D -->|是| E["保持上一姿势"]
    D -->|否| F["计算时间进度"]

    F --> G["选择缓动函数"]
    G --> H["插值身体参数"]
    G --> I["插值整体位置"]

    H --> J["当前 Pose"]
    I --> J
```

最基本的插值：

`u = (t − t₀) / (t₁ − t₀)`

`P = P₀ + (P₁ − P₀)u`

项目支持多种过渡方式。

| 模式   | 运动效果                           |
| ------ | ---------------------------------- |
| `line` | 匀速变化                           |
| `in`   | 慢起步、逐渐加速                   |
| `out`  | 快起步、逐渐减速                   |
| `snap` | 保持上一姿势，到达关键帧时突然切换 |
| 默认   | Smoothstep 平滑过渡                |

### 17.2 为什么角色使用 12 fps？

源码中非常有意思的一段：

```javascript
const stepped = t0 + Math.floor((t - t0) * 12 + 1e-6) / 12;
```

假设渲染帧率为 60 fps。

```text
显示帧      1 2 3 4 5 6 7 8 9 10
角色姿势    A A A A A B B B B B
粒子状态    1 2 3 4 5 6 7 8 9 10
```

角色动作被保持一段时间，产生类似手绘逐帧动画的节奏。

同时，整体位置 `x,y` 在普通插值段中仍然使用连续时间计算。

因此角色可以平滑移动，而四肢展示具有像素动画特征的姿势切换。

这是一个非常值得借鉴的动画设计。

### 17.3 命中停顿 Hit Stop

游戏中的攻击如果始终保持匀速，经常会缺少打击感。

`act.js` 允许在命中事件中定义：

```javascript
{
  t: 1.41,
  stop: 0.18,
  shake: 0.38,
  amp: 3,
  push: 3.4
}
```

表示：

- 1.41 秒时命中。
- 动作停顿 0.18 秒。
- 震屏持续 0.38 秒。
- 最大震屏幅度为 3 像素。
- 对目标施加冲击。

源码的更新顺序：

```javascript
if (shakeT > 0) {
  shakeT -= dt;
}

if (stop > 0) {
  stop -= dt;
  return;
}
```

注意，震屏计时发生在停顿判断之前。

因此命中期间，角色和特效可以停止，但画面仍然能够震动。

```mermaid
sequenceDiagram
    participant Game as 游戏循环
    participant Act as createAct
    participant Fx as 特效
    participant Target as 目标
    participant Camera as 画面偏移

    Game->>Act: 推进时间
    Act->>Fx: 更新粒子
    Act->>Target: 触发命中
    Act->>Act: 设置 stop
    Act->>Camera: 设置 shake

    loop 命中停顿期间
        Game->>Act: update
        Act->>Camera: 更新震屏
        Act->>Act: 减少 stop
    end

    Act->>Fx: 恢复播放
```

我实际运行了 `fireball-throw`，以 30 fps 更新。

| 更新次数 | 动作时间 | 冻结 | 画面偏移  |
| -------: | -------: | ---- | --------- |
|       54 |   1.3800 | 否   | `[0,0]`   |
|       55 |   1.4133 | 是   | `[2,2]`   |
|       56 |   1.4133 | 是   | `[-2,0]`  |
|       57 |   1.4133 | 是   | `[-2,-1]` |
|       58 |   1.4133 | 是   | `[2,0]`   |
|       59 |   1.4133 | 是   | `[-1,1]`  |
|       60 |   1.4133 | 是   | `[-1,1]`  |
|       61 |   1.4133 | 否   | `[-1,1]`  |
|       62 |   1.4467 | 否   | `[0,-1]`  |

可以看到动作时间确实停住了，震屏仍然在变化。

同时也能看出，实际触发与恢复受更新间隔影响，会出现帧级别的时间量化。

### 17.4 目标如何表现受击？

`Target` 内部维护：

```javascript
theta;
omega;
```

分别表示倾斜角和角速度。

更新时：

```javascript
this.omega += (-60 * this.theta - 3.4 * this.omega) * dt;

this.theta += this.omega * dt;
```

对应的数学模型是阻尼弹簧。

`θ″ = −60θ − 3.4θ′`

目标被击中后产生角速度，随后在恢复力和阻尼作用下摆动，最终回到平衡位置。

此外还有：

- 短暂白色闪烁。
- 烧焦等皮肤状态。
- 抖动。
- 飞散的稻草。
- 命中后的回弹。

这些细节共同构成角色攻击的反馈系统。

---

## 十八、中毒、冰冻等效果如何跟随身体？

这是项目中技术含量非常高的一个部分。

相关源码：

- [act.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/act.js#L369)
- [rig.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/rig.js#L405)
- [status/_lib.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/status/_lib.js)
- [status/poisoned.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/status/poisoned.js)

假设一个中毒效果直接绘制在站立角色的身体上。

当角色弯腰、转身、抬手后，原来的中毒纹理如何跟着身体移动？

### 18.1 问题的关键

普通的坐标平移只能让整个效果一起移动。

但角色动作涉及局部变形。

```text
头部向前移动
手臂旋转
胸部扭转
腿部弯曲
```

每个身体部分的变换都不同。

因此 pixelfx 在骨骼渲染时，为角色像素建立了一个特殊的来源索引。

```javascript
r.src[i];
```

它表示当前姿势的这个像素，对应站立角色的哪个像素。

### 18.2 像素来源映射如何建立？

```mermaid
flowchart TD
    A["当前姿势的可见像素"] --> B["根据深度恢复三维点"]
    B --> C["确定所属骨骼"]
    C --> D["逆变换到骨骼局部空间"]
    D --> E["应用站立姿势的骨骼变换"]
    E --> F["得到站立姿势坐标"]
    F --> G["映射到 24 × 38 参考角色"]
    G --> H["保存 src 像素索引"]
```

源码中的关键逻辑：

```javascript
const lp = tv(A.R, sub(P, A.t));

const rp = add(R0.t, mv(R0.R, lp));
```

可以表达为：

`P_local = R_currentᵀ (P − T_current)`

`P_rest = T_rest + R_rest P_local`

先把当前像素还原到骨骼自己的坐标系，再通过站立姿势的骨骼变换得到参考位置。

这个思想和骨骼动画中的绑定姿势映射有相似之处。

### 18.3 为什么需要两个临时 Frame？

对于 `act.onBody` 为真的特效，`createAct.draw()` 会额外创建 A、B 两张临时 Frame。

```mermaid
flowchart TB
    Back["绘制背后特效"] --> A["临时 Frame A"]

    A --> Copy["复制颜色和光照"]
    Copy --> B["临时 Frame B"]

    Actor["站立角色"] --> B
    Front["绘制前景和身体特效"] --> B

    Pose["当前动作姿势"] --> Mapping["src 像素映射"]

    B --> Mapping

    Mapping --> Carry["迁移特效颜色<br/>保留当前姿势明暗"]

    A --> Final["最终 Frame"]
    Carry --> Final
    B --> Other["身体外部特效和光照"]
    Other --> Final
```

Frame A 保存角色背后的效果。

Frame B 保存参考角色及其完整的身体特效。

最终绘制角色时，逐个查询当前姿势对应的站立像素。

如果某个参考像素没有被特效改变，就采用当前姿势自身的颜色。

如果发生改变，则把变化后的颜色迁移到当前姿势上。

### 18.4 carry() 如何保留身体原有明暗？

源码大致为：

```javascript
const k = lum(own) / Math.max(0.08, lum(rest));
```

其中：

- `own` 是当前姿势的原始颜色。
- `rest` 是站立角色的原始颜色。
- `v` 是被特效修改后的颜色。

然后：

```javascript
newColor = effectColor * k;
```

实际源码还会将比例限制在 0.45 到 1.5 之间，对高亮或半透明像素进行特殊处理。

这使得中毒或冰冻后的颜色仍能体现角色当前姿势的明暗关系。

### 18.5 Poisoned 的实现

`poisoned.js` 首先分析角色的 Mask。

`shape()` 会提取：

| 数据      | 用途                   |
| --------- | ---------------------- |
| `body`    | 身体所有有效像素       |
| `up`      | 上方没有其他像素的位置 |
| `side`    | 左右暴露的边缘         |
| `outline` | 外轮廓                 |
| `top`     | 每一列第一个身体像素   |
| `rows`    | 每一行的左右边界       |

然后利用这些数据生成：

- 前臂上的伤口。
- 沿身体扩展的毒素纹路。
- 皮肤上的斑点。
- 汗滴位置。
- 身体摇晃。

毒素纹路甚至会通过随机游走产生分叉。

```javascript
ang += R.range(-0.5, 0.5);

x += Math.cos(ang);
y += Math.sin(ang);
```

如果走出身体 Mask 就停止。

如果满足随机条件，则从当前路径继续生成分支。

因此它可以针对身体形状自动生成内部纹理。

这一套形状分析结果还使用 `WeakMap` 按 Mask 缓存，避免每一帧重新计算。

---

## 十九、多个特效如何组成一个完整技能？

源码：

- [chain.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/core/chain.js)
- [moves/fireball-throw.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/src/fx/moves/fireball-throw.js)

前面我们已经分别理解了：

- 火球。
- 爆炸。
- 角色姿势。
- 命中停顿。
- 目标受击。

现在看看它们如何组合成一个可以播放的完整动作。

### 19.1 Fireball throw 的源码

```javascript
import * as charge from '../arcane/spell-charge.js';

import * as fireball from '../fire/fireball.js';

import * as blast from '../explosions/small-explosion.js';
```

随后定义时间参数。

```javascript
const THROW = 0.95;
const FLY = 0.46;

const HIT = THROW + FLY;

const SPEED = 340;
const TX = 190;
```

组合逻辑：

```javascript
export const create = chain([
  {
    fx: charge,
    t: 0.08,
    until: THROW,
    palette: PAL.fire,
  },
  {
    fx: fireball,
    t: THROW,
    until: HIT,
    x: (t) => 28 + (t - THROW) * SPEED,
    y: -22,
  },
  {
    fx: blast,
    t: HIT,
    x: TX,
  },
]);
```

完整攻击只需要复用三个已有的特效模块。

```mermaid
flowchart LR
    A["Spell Charge<br/>蓄力"] --> B["Fireball<br/>投射物"]
    B --> C["Small Explosion<br/>爆炸"]

    A --> D["chain"]
    B --> D
    C --> D

    D --> E["Fireball Throw"]
    E --> F["createAct"]
    F --> G["完整攻击动画"]
```

### 19.2 时间轴

```mermaid
sequenceDiagram
    participant Hero as 角色
    participant Charge as 蓄力
    participant Ball as 火球
    participant Blast as 爆炸
    participant Target as 目标

    Note over Hero: -0.42 秒 准备姿势

    Note over Hero: 0 秒 特效开始

    Hero->>Charge: 0.08 秒开始蓄力

    Note over Hero,Charge: 身体后仰，手中聚集能量

    Charge->>Ball: 0.95 秒投出火球

    Note over Ball: 持续飞行 0.46 秒

    Ball->>Blast: 1.41 秒命中
    Blast->>Target: 爆炸与受击

    Note over Hero,Target: 停顿 0.18 秒并震屏

    Note over Blast: 烟雾、碎块和余烬继续演化

    Note over Hero: 收招并恢复站立
```

火球的位置完全由一个函数决定。

`x(t) = 28 + (t − 0.95) × 340`

| 时间 | 火球局部横坐标 |
| ---: | -------------: |
| 0.95 |             28 |
| 1.05 |             62 |
| 1.15 |             96 |
| 1.25 |            130 |
| 1.35 |            164 |
| 1.41 |          184.4 |

目标中心位于 `190`，在命中时间点切换到爆炸。

这里的命中是作者预先编排的时间事件，没有要求运行中的火球与目标执行物理碰撞检测。

### 19.3 chain 内部如何工作？

每个子特效被包装成：

```javascript
{
  fx,
  t,
  until,
  x,
  y,
  flip,
  opts,
  inst: null,
  over: false
}
```

每次更新：

```mermaid
flowchart TD
    A["chain.update"] --> B["累计组合时间"]
    B --> C["遍历子特效"]
    C --> D{"已经结束或尚未开始？"}

    D -->|是| E["跳过"]
    D -->|否| F{"实例已创建？"}

    F -->|否| G["createFx 创建子实例"]
    F -->|是| H["更新子实例"]

    G --> I["检查结束条件"]
    H --> I

    I --> J{"超过 until 或播放完成？"}
    J -->|是| K["标记 over"]
    J -->|否| L["保持活跃"]
```

绘制时会重新计算每个子特效的位置。

```javascript
c.inst.options.x = tx + sign * at(c.x);
c.inst.options.y = ty + at(c.y);
```

`at()` 支持常量和函数。

```javascript
const at = (v) => (typeof v === 'function' ? v(t) : v);
```

因此位置可以是：

```javascript
x: 50;
```

也可以是：

```javascript
x: (t) => t * 100;
```

甚至可以设计抛物线：

```javascript
x: t => 100 * t,

y: t => -150 * t + 200 * t * t
```

`chain()` 返回的对象依然符合普通特效的实例契约。

这意味着组合特效仍然可以作为另一个组合中的子特效继续复用。

需要留意，它目前对子效果的位置主要处理平移和水平镜像，组合层并没有完整地把父级任意旋转变换传递给所有子效果。

---

## 二十、浏览器 Gallery 如何播放 244 个特效？

源码：[gallery/app.js](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/gallery/app.js)

### 20.1 Gallery 架构

```mermaid
flowchart TB
    Registry["src/fx/index.js<br/>特效注册表"]

    Registry --> Gallery["Gallery"]
    Gallery --> Search["搜索与分类"]
    Gallery --> Tiles["特效卡片"]
    Gallery --> Detail["详情预览"]

    Tiles --> Observer["IntersectionObserver"]
    Observer --> Player["Player"]
    Detail --> Player

    Player --> Fx["createFx"]
    Player --> Act["createAct"]

    Fx --> Frame["Frame"]
    Act --> Frame

    Frame --> Composite["composite"]
    Composite --> Image["ImageData"]
    Image --> Canvas["Canvas 2D"]
```

### 20.2 为什么没有同时渲染所有特效？

如果每个特效都需要数万个像素计算，同时播放 244 个特效会消耗大量 CPU。

Gallery 使用 `IntersectionObserver` 判断哪些卡片进入视口。

主循环中的核心逻辑：

```javascript
if (detail) {
  detail.tick(dt);
} else {
  for (const t of tiles) {
    if (t.visible && t.player && !t.fig.hidden && (!reduced || t.hover)) {
      t.player.tick(dt);
    }
  }
}
```

因此：

- 详情页打开时，主要更新详情播放器。
- 列表页面只更新可见卡片。
- 被筛选隐藏的特效停止更新。
- 系统启用减少动态效果时，会进一步降低动画播放。

### 20.3 Player 如何控制帧率？

实际浏览器可能以 60 Hz、120 Hz 或其他频率刷新。

但每个特效可以设置独立的 `meta.fps`。

```javascript
const step = 1 / m.fps;

this.acc = Math.min(this.acc + dt * this.speed, 0.25);
```

当累积时间足够时：

```javascript
while (this.acc >= step) {
  this.acc -= step;
  this.inst.update(step);
}
```

这里是一个时间累积器。

```mermaid
flowchart TD
    A["requestAnimationFrame"] --> B["得到真实 dt"]
    B --> C["乘以播放速度"]
    C --> D["累积到 acc"]
    D --> E{"acc 大于等于 step？"}

    E -->|是| F["推进一次动画"]
    F --> G["acc 减去 step"]
    G --> E

    E -->|否| H{"画面发生变化？"}
    H -->|是| I["render"]
    H -->|否| J["等待下一帧"]
    I --> J
```

举例：

```text
浏览器刷新率    60 Hz
特效帧率        30 fps
```

那么通常每两个浏览器刷新周期，特效更新一次。

如果特效内部又包含模拟，它还会继续拆分为更小的物理子步。

因此实际存在三个不同层次的时间控制。

```mermaid
flowchart LR
    A["浏览器刷新<br/>60 Hz"] --> B["Gallery 动画采样<br/>30 fps"]
    B --> C["模拟更新<br/>120 Hz 或更细"]
    B --> D["角色姿势<br/>12 fps"]
    C --> E["最终绘制"]
    D --> E
```

### 20.4 最终如何显示？

Gallery 预先创建：

```javascript
this.frame = createFrame(W, H);

this.img = this.ctx.createImageData(W, H);
```

绘制时：

```javascript
clearFrame(this.frame);

this.inst.draw(this.frame);

composite(this.frame, this.img.data, this.bgBuf);

this.ctx.putImageData(this.img, 0, 0);
```

因此 Canvas 在这里主要承担最终像素显示。

所有圆形、光照、烟雾、骨骼等效果已经在 JavaScript 的像素数组中计算完成。

---

## 二十一、离线渲染和 Sprite Sheet 导出

源码：

- [tools/lib/fxlib.mjs](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/lib/fxlib.mjs)
- [tools/lib/png.mjs](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/lib/png.mjs)
- [tools/sheets.mjs](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/sheets.mjs)

pixelfx 的核心引擎没有依赖浏览器 DOM，因此它可以直接在 Node.js 中渲染动画。

### 21.1 工具链整体架构

```mermaid
flowchart TB
    Files["src/fx 下的特效文件"]

    Files --> Discover["allIds"]
    Discover --> Load["loadEffect"]

    Load --> Render["renderFrames"]
    Load --> Act["renderAct"]
    Load --> Check["check.mjs"]

    Render --> Frames["逐帧 RGBA 数据"]
    Act --> Frames

    Frames --> Contact["Contact Sheet"]
    Frames --> Sheet["Sprite Sheet"]
    Frames --> Video["GIF / MP4"]
    Frames --> Compare["多版本对比"]

    Sheet --> PNG["PNG 图集"]
    Sheet --> JSON["JSON 元数据"]
```

### 21.2 如何发现所有特效？

`allIds()` 会扫描 `src/fx` 下的各分类目录。

```javascript
for (const cat of readdirSync(dir)) {
  for (const file of readdirSync(categoryDir)) {
    if (file.endsWith('.js') && !file.startsWith('_')) {
      // 注册为特效
    }
  }
}
```

因此：

```text
fire/fireball.js     特效
fire/campfire.js     特效
fire/_lib.js         公共辅助模块
```

以 `_` 开头的文件会被排除。

`tools/index.mjs` 还会根据这些模块重新生成：

```text
src/fx/index.js
docs/CATALOG.md
```

这样浏览器画廊和特效目录可以共享同一份源码信息。

### 21.3 如何计算总帧数？

源码：

```javascript
const n = Math.max(1, Math.round(meta.duration * fps) + (meta.loop ? 0 : 1));
```

例如 Ripples：

```text
duration = 2
fps = 30
loop = true
```

得到：

```text
60 帧
```

采样时刻为：

```text
0
1/30
2/30
...
59/30
```

第 2 秒已经回到循环起点，因此无需保存重复帧。

而对于单次特效，会额外保留一个末端采样帧。

### 21.4 为什么 renderFrames 使用两张 Frame？

```javascript
const shown = createFrame(...);
const bare = createFrame(...);
```

用途分别是：

```mermaid
flowchart LR
    Fx["同一个特效实例"]

    Fx --> A["bare"]
    Fx --> B["shown"]

    A --> C["透明特效"]
    B --> D["加入参考角色和背景"]

    C --> E["游戏 Sprite Sheet"]
    D --> F["人工预览图"]
```

每个输出帧还包含：

```javascript
{
  (t, color, clear, raw, light);
}
```

| 字段    | 含义              |
| ------- | ----------------- |
| `t`     | 采样时间          |
| `color` | 带预览背景的 RGBA |
| `clear` | 透明背景的 RGBA   |
| `raw`   | 原始颜色缓冲区    |
| `light` | 原始光照缓冲区    |

保存原始缓冲区也方便后续分析和处理。

### 21.5 Sprite Sheet 如何排版？

源码根据宽高和帧数估算合适的列数。

```javascript
const cols = Math.ceil(Math.sqrt((n * h) / w));

const rows = Math.ceil(n / cols);
```

它希望最终图集的宽高尽量接近。

以我实际调用源码得到的 Ripples 为例：

| 参数     |      结果 |
| -------- | --------: |
| 单帧宽度 |       136 |
| 单帧高度 |        52 |
| 总帧数   |        60 |
| 列数     |         5 |
| 行数     |        12 |
| 图集宽度 |       680 |
| 图集高度 |       624 |
| 原点     | `[68,30]` |

每一帧的放置位置由以下公式计算。

```javascript
const x = (i % cols) * w;

const y = Math.floor(i / cols) * h;
```

图集的逻辑布局：

```text
┌────┬────┬────┬────┬────┐
│ 00 │ 01 │ 02 │ 03 │ 04 │
├────┼────┼────┼────┼────┤
│ 05 │ 06 │ 07 │ 08 │ 09 │
├────┼────┼────┼────┼────┤
│ 10 │ 11 │ 12 │ 13 │ 14 │
├────┼────┼────┼────┼────┤
│          ...           │
├────┼────┼────┼────┼────┤
│ 55 │ 56 │ 57 │ 58 │ 59 │
└────┴────┴────┴────┴────┘
```

游戏只需要根据时间索引截取对应区域，即可播放动画。

### 21.6 PNG 也是自己编码的

项目甚至没有依赖第三方 PNG 编码库。

`png.mjs` 自己构造 PNG 数据块。

```mermaid
flowchart LR
    A["RGBA 字节"] --> B["逐行 Sub Filter"]
    B --> C["zlib Deflate"]
    C --> D["IDAT"]

    E["图片宽高"] --> F["IHDR"]

    F --> G["PNG 文件"]
    D --> G
    H["IEND"] --> G
```

其中每一行像素使用 PNG Sub Filter。

```javascript
currentByte - leftPixelByte;
```

对于像素图来说，相邻位置经常具有相同的颜色。

例如：

```text
原始数据    120 120 120 120 120
差值数据    120   0   0   0   0
```

大量连续的零值有利于后续压缩。

最终通过 Node.js 内置的 `deflateSync()` 完成压缩。

---

## 二十二、工具链如何检查动画质量？

源码：[tools/check.mjs](https://github.com/patch-gg/pixelfx/blob/5294518ce7c72e48b6100a744596e0acf57f2826/tools/check.mjs)

这一部分对于研究如何让 AI 自动生成像素动画尤其有价值。

因为生成一段可以运行的特效代码，与生成视觉质量可靠的特效资产，是两个难度不同的问题。

### 22.1 项目提供的工具

| 文件                | 功能                  |
| ------------------- | --------------------- |
| `new.mjs`           | 创建新特效模板        |
| `list.mjs`          | 列出特效              |
| `index.mjs`         | 生成注册表和目录      |
| `render.mjs`        | 渲染单个或多个特效    |
| `act.mjs`           | 渲染角色完整动作      |
| `sheets.mjs`        | 批量导出 Sprite Sheet |
| `compare.mjs`       | 对比多个版本          |
| `montage.mjs`       | 生成多特效组合预览    |
| `check.mjs`         | 自动化质量检查        |
| `serve.mjs`         | 本地画廊服务          |
| `build-gallery.mjs` | 构建静态画廊          |

### 22.2 自动化检查流程

```mermaid
flowchart TD
    A["特效源码"] --> B["检查 meta 和导出接口"]

    B --> C["使用扩大边界的 Frame 渲染"]
    C --> D["检查越界像素"]

    D --> E{"循环特效？"}

    E -->|是| F["计算循环接缝"]
    E -->|否| G["检查末尾残留"]

    F --> H["检查随机确定性"]
    G --> H

    H --> I["检查调色板兼容性"]
    I --> J["检查绘制耗时"]
    J --> K["检查角色动作和骨骼约束"]

    K --> L["输出错误与警告"]
```

具体检查项目会随特效类型和是否具有 `act` 而不同。

#### 越界检查

它会在推荐画布外围增加 24 像素的检测区域。

```text
┌─────────────────────────┐
│       检测边界          │
│    ┌───────────────┐    │
│    │               │    │
│    │  正常画布区域  │    │
│    │               │    │
│    └───────────────┘    │
│                         │
└─────────────────────────┘
```

这样能发现原本已经被裁剪掉的颜色像素和光照。

#### 循环接缝检查

比较最后一帧与第一帧之间的像素变化，再与普通相邻帧之间的典型变化比较。

如果接缝变化明显过大，就产生警告。

判断阈值中使用了：

```javascript
Math.max(typical * 2, 12);
```

#### 随机确定性检查

对于直接绘制型特效，重复绘制相同时间。

对于有状态特效，使用相同种子进行两轮模拟。

然后比较结果。

#### 性能检查

统计绘制耗时的中位数，如果超过约 4 ms，就给出性能警告。

#### 角色动作检查

包括：

- 关键帧顺序是否正确。
- 是否存在未知的姿势字段。
- 手掌目标是否明显超出骨骼可达范围。
- 动作是否出现不合理的位置跳变。

我实际检查了前面深入分析的四个特效，结果如下。

```text
ok    water/ripples
ok    fire/fireball
ok    explosions/small-explosion
ok    moves/fireball-throw

4 effects: 4 pass, 0 fail, 0 with warnings
```

这组检查覆盖四个代表性效果，尚未对全部 244 个效果执行完整质量检查。

---

## 二十三、通过实际运行源码发现的两个细节

这一部分非常重要，因为它说明了项目的设计目标与实际数值行为之间的区别。

### 23.1 不同帧率下的模拟是否完全一致？

用 `explosions/small-explosion` 的默认参数（种子为 7）创建实例，将绘制位置设为 `meta.origin`。每组从头开始，调用 N 次 `update(0.75 / N)`，最后在与 `meta.size` 等大的空帧上绘制一次。

然后逐个比较颜色缓冲区。

| 推进方式           |           实际时间 | 与一次推进相比不同的颜色像素 |
| ------------------ | -----------------: | ---------------------------: |
| 一次推进 0.75 秒   |               0.75 |                            0 |
| 45 次推进，60 Hz   | 0.7500000000000007 |                            0 |
| 54 次推进，72 Hz   | 0.7499999999999992 |                         2175 |
| 90 次推进，120 Hz  | 0.7499999999999998 |                            0 |
| 108 次推进，144 Hz | 0.7499999999999983 |                         2175 |

这里只比较颜色缓冲区，不计独立的光照缓冲区。

原因可以从 `createFx.update()` 理解。

```javascript
const n = Math.ceil(dt * 120 - 1e-9);

impl.update(dt / n);
```

对于 60 Hz：

```text
1/60 拆成 2 次 1/120
```

对于 72 Hz：

```text
1/72 拆成 2 次 1/144
```

因此：

```mermaid
flowchart TD
    A["相同的 0.75 秒"]

    A --> B["60 Hz 外部更新"]
    A --> C["72 Hz 外部更新"]

    B --> D["90 次模拟子步"]
    C --> E["108 次模拟子步"]

    D --> F["不同的积分过程"]
    E --> F

    F --> G["碰撞与随机事件可能变化"]
    G --> H["最终像素存在差异"]
```

由于更新过程包含速度积分、随机生成粒子和碰撞事件，步长不同可能改变最终结果。

如果需要严格的跨帧率确定性，可以考虑在宿主侧维护固定的模拟步长累积器。

```javascript
const STEP = 1 / 120;

let accumulator = 0;

function update(dt) {
  accumulator += dt;

  while (accumulator >= STEP) {
    effect.update(STEP);
    accumulator -= STEP;
  }
}
```

这是可供扩展的设计建议，当前项目没有统一采用这一写法。

### 23.2 纯时间函数也可能受到浮点误差影响

对 `water/ripples` 使用默认参数（种子为 2），按相同方法比较。

| 推进方式 | 与直接绘制 0.75 秒不同的颜色像素 |
| -------- | -------------------------------: |
| 一次推进 |                                0 |
| 45 步    |                              149 |
| 54 步    |                                0 |
| 90 步    |                              149 |
| 108 步   |                                0 |

为什么一个没有历史模拟状态的水波动画也存在差异？

继续追踪 `alive()` 可以发现，波纹编号通过出生时间反推。

```javascript
Math.round(((((t - a) % D) + D) % D) / EVERY);
```

实际计算结果如下。

| 时间                 |           第一圈年龄 | 反推出的波纹编号 |
| -------------------- | -------------------: | ---------------: |
| `0.75`               |               `0.75` |                0 |
| `0.7500000000000007` | `0.7500000000000009` |                4 |

一个极小的浮点误差，让本应为零的周期位置落到了接近周期终点的位置。

随后波纹编号被用于噪声种子，最终改变了部分波峰断裂的位置。

我直接使用这两个时间值执行 `drawBack()` 和 `draw()`，再次得到了 149 个颜色像素的差异。

这说明两个问题。

1. 纯时间函数在完全相同输入下能够复现画面。
2. 多次累加产生的浮点时间，并不总是与理论时间完全相同，尤其需要留意取模后再离散取整的过程。

这种细节对于程序化动画、可复现渲染以及精确循环设计都有学习价值。

---

## 二十四、如果从头实现一个类似的引擎，应该怎样分层？

经过前面的源码分析，我们可以将 pixelfx 的设计进一步抽象为下面这张架构图。

```mermaid
flowchart TB

    subgraph L1["第一层：数据表示"]
        Frame["Frame"]
        Color["Color"]
        Palette["Palette"]
    end

    subgraph L2["第二层：基础渲染"]
        Transform["Transform"]
        Raster["Rasterization"]
        Dither["Dithering"]
        Light["Lighting"]
        Composite["Composite"]
    end

    subgraph L3["第三层：数学与运动"]
        Ease["Easing"]
        Noise["Noise"]
        Random["Seeded Random"]
        Curve["几何曲线"]
    end

    subgraph L4["第四层：动态生成"]
        Pure["时间函数"]
        Particle["粒子系统"]
        Physics["碰撞与物理"]
    end

    subgraph L5["第五层：角色系统"]
        Mask["Mask"]
        Skeleton["Skeleton"]
        IK["IK"]
        Pose["Pose"]
    end

    subgraph L6["第六层：动画编排"]
        Timeline["Timeline"]
        Chain["Chain"]
        Hit["Hit Events"]
        Act["Act"]
    end

    subgraph L7["第七层：应用与工具"]
        Gallery["Gallery"]
        Export["Export"]
        Check["Check"]
        Game["Game"]
    end

    L1 --> L2
    L2 --> L3
    L3 --> L4
    L2 --> L5
    L4 --> L6
    L5 --> L6
    L6 --> L7
```

如果目标是系统学习这套技术，我建议按照下面的顺序掌握。

| 学习阶段 | 需要掌握的内容            | 能够实现的效果       |
| -------- | ------------------------- | -------------------- |
| 1        | Frame、颜色编码、像素索引 | 单个像素图案         |
| 2        | 几何绘制、坐标变换        | 圆、线、星形、多边形 |
| 3        | 双缓冲区、光照合成        | 发光球、激光         |
| 4        | 时间函数、缓动函数        | 呼吸、旋转、扩散     |
| 5        | 随机数、Noise、FBM        | 火焰、云雾           |
| 6        | 周期噪声、循环粒子        | 雨雪、流水、持续燃烧 |
| 7        | 物理积分、碰撞            | 爆炸、反弹、碎片     |
| 8        | Mask、身体像素分析        | 冰冻、中毒、燃烧状态 |
| 9        | 三维骨骼、IK、深度缓冲    | 角色转身、挥剑       |
| 10       | 时间轴、组合、命中事件    | 完整技能动画         |
| 11       | 离线采样与导出            | 游戏 Sprite Sheet    |
| 12       | 自动化检查、视觉迭代      | 批量生产特效素材     |

---

## 二十五、这个项目最值得学习的设计思想

最后，我们回到最开始的问题。

为什么这样一个规模不大的 JavaScript 项目，能够生成如此丰富的动态像素图案？

我认为可以归纳为六点。

### 1. 图案可以由数学函数描述

一个圆、一束光、一圈水波、一条闪电，都可以通过坐标、距离、角度和函数来表达。

### 2. 动画可以由时间驱动

只要让图案的某些参数随时间变化，就可以生成连续的动画。

`Image(x, y, t) = f(x, y, t, seed, options)`

这个表达式尤其适合概括直接绘制型特效。

### 3. 复杂视觉效果可以拆解成简单组件

一颗火球可以拆成：

```text
不规则圆形
+ 周期噪声
+ 火舌
+ 尾焰粒子
+ 烟雾
+ 余烬
+ 光照
```

一次攻击还可以继续组合：

```text
角色姿势
+ 蓄力
+ 火球
+ 运动轨迹
+ 爆炸
+ 受击
+ 震屏
```

### 4. 渲染与运动相互独立

火球负责自身的外观。

运动轨迹负责它的位置。

时间轴负责何时出现。

角色系统负责身体如何配合。

Painter 负责将这些信息变成最终像素。

### 5. 实时生成与离线素材可以共享同一套引擎

```mermaid
flowchart LR
    Code["特效源码"] --> Engine["统一像素引擎"]
    Engine --> Runtime["实时生成"]
    Engine --> Offline["离线生成"]

    Runtime --> Web["浏览器游戏"]
    Runtime --> Preview["交互式预览"]

    Offline --> PNG["PNG"]
    Offline --> GIF["GIF"]
    Offline --> MP4["MP4"]
    Offline --> Sheet["Sprite Sheet"]
```

### 6. 编程也可以成为像素美术的创作工具

pixelfx 还提供了 `skills/pixelfx`，指导 AI 辅助创作特效。

它的创作流程可以概括为：

```mermaid
flowchart LR
    A["描述视觉目标"] --> B["编写特效算法"]
    B --> C["渲染逐帧预览"]
    C --> D["观察视觉问题"]
    D --> E["调整参数与算法"]
    E --> C

    D --> F["自动化质量检查"]
    F --> G["导出游戏资产"]
```

这也是整个项目最有启发性的地方。

**它将像素美术创作转化为一套可以参数化、组合、复用、验证和自动化生产的程序化动画系统。**

从源码规模来看，最值得优先精读的是 `painter.js`、`math.js`、`particles.js`、`sim.js`、`rig.js` 和 `act.js`。理解这六个模块之后，再阅读各个特效分类，就能够从单纯观察视觉效果，逐渐过渡到理解它们背后的生成算法。
