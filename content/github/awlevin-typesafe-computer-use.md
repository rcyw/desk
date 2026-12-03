---
title: TypeSafe Computer Use 如何用 Jev 选择 macOS 桌面动作
description: 跟随一次桌面操作，看本地感知如何生成候选项、Jev 如何选择动作，以及执行器何时停下。
lang: zh-CN
publishedAt: '2026-12-02'
topics:
  - agent-runtimes
  - desktop-graphics
sources:
  - label: awlevin/typesafe-computer-use
    url: https://github.com/awlevin/typesafe-computer-use
    revision: cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1
---

> 一个 macOS Computer-use Agent 的循序渐进解析：本地感知负责整理界面，Jev 负责选择动作，程序负责执行，通用大模型负责开放式文字生成和最终回答。

**整理日期：2026 年 9 月 22 日**

**项目地址：** <https://github.com/awlevin/typesafe-computer-use>

**源码分析基准：** `cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1`

本文根据前述 README 与源码分析重新整理。源码说明以该快照为准，不代表已经重新验证最新 `main`；本文也没有在真实 macOS GUI 上运行项目。性能数字来自作者报告或前述分析引用的服务价格，不是独立实测。

---

## 阅读导图

本文按照下面的顺序建立整体模型：

```text
这个项目做什么
    ↓
为什么把 Computer-use 拆成“感知 + 选择 + 执行”
    ↓
桌面怎样变成结构化状态和候选项
    ↓
Jev 怎样选择动作、目标和网站
    ↓
程序怎样执行，通用 LLM 在哪里介入
    ↓
置信度、停止条件与成本口径
    ↓
本地体验、源码阅读与运行记录
    ↓
能力边界，以及对 Agent Harness 的启发
```

## 一、先建立整体认识：这是什么项目？

### 1.1 一句话定位

**`typesafe-computer-use` 是一个以 Jev 为动作决策核心的轻量 macOS 桌面 Agent：它把当前界面整理成候选项，让 Jev 选择下一步动作，再由 Python 执行。需要生成文字、提出网址或组织最终回答时，才调用通用大模型。**[^readme][^decide][^writer]

它最值得研究的并不是“自动点击”，而是：

> 怎样把一个看起来需要大模型反复理解和推理的任务，改造成“程序整理状态 + 模型回答选择题 + 程序执行”的闭环。

### 1.2 从一个简单目标开始

假设用户输入：

> 打开 TypeSafe 控制台，进入 Playground。

固定脚本往往会事先写好操作顺序：

```text
打开浏览器
→ 打开固定网址
→ 点击固定元素或固定坐标
→ 等待
→ 点击下一个元素
```

这个项目则是每执行一步，都重新观察当前桌面，再决定下一步：

```mermaid
flowchart TD
    G[用户目标] --> O[观察当前桌面]
    O --> S[整理结构化状态和候选项]
    S --> D[Jev 选择下一步动作]
    D --> Q{是否继续执行？}
    Q -->|继续| A[Python 执行一个动作]
    A --> W[等待界面稳定]
    W --> O
    Q -->|停止| R[可选：生成最终回答]
```

这个闭环由 `runner.py` 管理，感知、决策和执行则由不同模块承担。[^runner]

因此，可以把它理解为一个 **Computer-use Agent Harness**：它组织模型与真实环境之间的交互，而不是只提供一次模型调用。

### 1.3 它不是什么？

| 容易产生的理解            | 更准确的定位                                 |
| ------------------------- | -------------------------------------------- |
| Jev 的训练代码            | 这是调用 TypeSafe API 的应用项目             |
| 在 Mac 上运行 Jev 权重    | 本地负责感知和执行，Jev 决策通过 API 完成    |
| 完全不需要通用大模型      | 自由文本、目录外网址和最终回答仍使用通用模型 |
| 现成的 Linux Sandbox 平台 | 当前实现面向 macOS 桌面                      |
| 完整的 RL 训练框架        | 没有完整的训练、奖励计算和模型更新链路       |
| 已成熟的生产级桌面代理    | 项目元数据将开发状态标为 Alpha               |

这些边界可以从项目依赖、模块布局和实际调用路径中看出。[^pyproject][^decide][^writer][^readme]

---

## 二、为什么不让大模型每一步都看截图？

### 2.1 两种不同的任务分解方式

一种常见的 Computer-use 设计是：

```text
截图
  ↓
视觉大模型理解界面
  ↓
生成下一步操作及参数
  ↓
执行
```

这个项目采用的路径是：

```text
截图 + 系统界面信息
  ↓
本地提取文字、控件和位置
  ↓
整理成候选列表
  ↓
Jev 选择下一步动作
  ↓
程序执行
```

右侧各个环节分别对应 `perception.py`、`decide.py` 和 `actions.py`。[^perception][^decide][^actions]

| 环节 | 每步调用视觉大模型的设计 | 本项目的设计 |
| --- | --- | --- |
| 读取界面 | 向视觉模型发送截图 | 本地 OCR，加上 Accessibility 信息 |
| 确定下一步 | 模型生成动作描述及参数 | Jev 从动作集合和动态候选项中选择 |
| 确定点击位置 | 模型可能直接给坐标或目标描述 | 程序保存候选项对应的坐标或控件引用 |
| 填写自由文本 | 大模型生成 | 仍交给 Writer 模型 |
| 执行动作 | 自动化程序 | 自动化程序 |

这里的左列是一种用于比较的设计模式，不表示所有其他 Computer-use 系统都采用完全相同的实现。

### 2.2 核心想法：把开放式生成收缩成选择题

假设界面已被整理为：

```text
[0] Overview
[1] API Keys
[2] Playground
[3] Billing
```

目标明确要求进入 Playground，那么当前问题就可以收缩为：

> 哪个候选项最有助于完成目标？

这适合表示成一个 `Choice`。模型不需要生成一整段操作说明，只需要从程序提供的选项中选择。TypeSafe 的 `Choice` 接口会返回选项、概率分布和 confidence。[^choice-doc]

**这里减少的，是每一步开放式输出的自由度；并不是自动消除了任务本身的复杂性。**

如果正确目标没有被感知到，或者候选描述缺少关键信息，选择模型仍然会受限。

### 2.3 “不让大模型每步看截图”不等于“没有视觉技术”

项目依然使用截图和 OCR。OCR 本身是视觉识别技术，不宜把整个感知过程理解成纯规则程序或完全不会出错的确定性解析。

更准确的说法是：

> 日常决策循环中，不让通用视觉大模型直接承担每一步的界面读取和动作规划；先通过本地感知与工程处理，把界面转成文本化状态，再交给 Jev。

前述分析引用的 TypeSafe 文档将 Jev 描述为文本输入模型，因此截图需要先转换成可供其判断的文本或结构化状态。[^system-one-doc][^perception]

---

## 三、第一步：桌面怎样变成结构化状态？

### 3.1 不是把整屏 OCR 文字直接塞给模型

本项目同时采集多种信息，再进行过滤、合并和整理：

```mermaid
flowchart LR
    P[屏幕截图] --> O[本地 OCR]
    O --> B[文本行合并与过滤]
    A[Accessibility 树] --> C[提取带标签的控件]
    B --> M[合并为统一 Item 列表]
    C --> M
    F[前台应用、URL、聚焦字段] --> S[结构化状态]
    H[目标、时间、最近动作] --> S
    M --> S
    S --> J[Jev]
```

相关处理主要在 `perception.py`，最终发送状态的组织逻辑在 `decide.py`。[^perception][^decide]

### 3.2 OCR：提取文字、位置和识别置信度

项目使用 `ocrmac` 接入 macOS Vision OCR，把屏幕文字识别为带位置和识别置信度的文本行，再合并成文本块。[^readme][^perception]

可以把单个结果理解成下面这样，数值仅作示意：

```text
文字：Playground
位置：(x1, y1, x2, y2)
OCR confidence：0.98
```

有了位置，程序就能计算文本块中心，将它作为一个候选点击位置。

但是：

> **识别到了文字，不等于识别到了可操作控件。**

例如，“Submit”可能是按钮，也可能只是文档中的一个词。因此，仅靠 OCR 不够。

### 3.3 Accessibility：读取应用暴露的控件信息

Accessibility，下面简称 **AX**，是项目读取界面控件的另一条通道。

它可以取得应用暴露的控件角色、标签、位置以及部分操作能力。例如：

```text
role：button
label：Share
frame：一个矩形区域
```

这比“屏幕上有一段 Share 文字”多了一层语义：

> 应用声明这里存在一个叫 Share 的按钮。

项目会遍历前台应用的辅助功能树，提取有标签的控件。但不同应用的 AX 覆盖程度不同，所以 AX 是 OCR 的补充，而不是替代品。[^readme][^perception]

### 3.4 OCR 与 AX 合并为统一的 Item

项目按照文字和位置重合情况，把两路信息合并、去重，形成统一候选列表。

本地 `Item` 数据结构保留以下来源标记：

| `source` | 含义                                |
| -------- | ----------------------------------- |
| `ocr`    | 只从截图识别到了这个文本块          |
| `ax`     | 只从 Accessibility 获取到了这个控件 |
| `ax+ocr` | 两路信息对应到了同一个对象          |

每个 `Item` 还保留编号、文字、坐标、角色等信息。[^models][^perception]

例如，候选列表可能是：

```text
[0] link "Overview"      top-left
[1] link "Playground"    middle-left
[2] button "Share"       top-right
[3] "Welcome back"       middle-center
```

这里最重要的职责划分是：

```text
Jev：选哪个编号？

程序：这个编号对应哪个真实控件或屏幕坐标？
```

精确坐标和 AX 控件引用主要保留在本地执行层。发送给 Jev 的内容侧重编号、文字、角色和粗粒度位置，不要求 Jev 自己生成坐标。[^decide][^models]

### 3.5 状态还包含哪些上下文？

`base_state()` 构造的状态主要包括：

| 字段 | 作用 |
| --- | --- |
| `goal` | 用户想完成什么 |
| `now` | 本地时间、时区和日期 |
| `frontmost_app` | 当前前台应用 |
| `browser_active_tab_url` | 浏览器活动标签页 URL |
| `focused_field` | 聚焦输入框的角色、标签、placeholder 和当前值摘要 |
| `previous_actions` | 最近八条动作记录 |
| `screen_items_in_reading_order` | 按阅读顺序排列的候选项 |
| `offscreen_controls` | 存在时加入的离屏控件信息 |

这些字段来自当前源码，而不是一个抽象的推荐 schema。[^decide]

下面是简化的示意状态，并非真实运行记录：

```json
{
  "goal": "Open the Playground",
  "frontmost_app": "Google Chrome",
  "focused_field": null,
  "previous_actions": ["opened the TypeSafe console"],
  "screen_items_in_reading_order": [
    {
      "i": 0,
      "text": "Overview",
      "role": "link",
      "where": "top-left"
    },
    {
      "i": 1,
      "text": "Playground",
      "role": "link",
      "where": "middle-left"
    }
  ]
}
```

**到这里，Jev 面对的已经不是一张原始图片，而是一个经过工程整理的决策状态。**

---

## 四、第二步：Jev 到底回答哪些问题？

### 4.1 不是笼统地问“下一步怎么办”

项目把当前步骤的决策拆成多个 `Choice`，放在同一次 TypeSafe 请求里：

| 问题        | 决定什么                         | 何时提供         |
| ----------- | -------------------------------- | ---------------- |
| `kind`      | 下一步采用哪种动作               | 始终提供         |
| `site`      | 假如使用浏览器，应该显示哪个网站 | 始终提供         |
| `item`      | 假如点击可见项，应该点击哪个     | 存在屏幕候选项时 |
| `offscreen` | 假如操作离屏控件，应该选择哪个   | 存在离屏候选项时 |

因此，一次请求通常包含三个问题，也可能是两个或四个。[^decide]

### 4.2 `kind`：做哪种动作？

动作集合包括：

| 动作 | 含义 |
| --- | --- |
| `click_item` | 点击一个屏幕候选项 |
| `use_browser` | 切换到浏览器，按 `site` 选择继续当前页面或打开网站 |
| `type_text` | 在聚焦字段中填写 Writer 生成的文本 |
| `type_email` | 填写配置中的邮箱；仅配置了邮箱时提供 |
| `press_enter` | 按回车 |
| `press_escape` | 按 Escape |
| `scroll_down` / `scroll_up` | 滚动 |
| `wait` | 等待界面加载或变化 |
| `done` | 判断目标已经完成 |
| `none` | 判断当前没有有助于目标的动作 |
| `press_offscreen` | 操作离屏 AX 控件；仅存在相关候选时提供 |

这些动作及其描述由普通代码预先定义，而不是让 Jev 任意创造新的动作。[^decide][^actions]

### 4.3 `item`：如果点击，点哪个？

候选项来自刚才构建的界面列表：

```text
0 → Overview
1 → Playground
2 → API Keys
3 → Billing
```

目标是进入 Playground 时，一个可能的结果是：

```text
item = "1"
```

当前代码将选项上限设置为 `255`，与其使用的 `Choice` 上限对应。候选项的构造与裁剪，因而也是系统能力的一部分。[^config][^decide][^perception]

### 4.4 `site`：如果使用浏览器，应该去哪？

项目维护了一个小型站点目录，包括 GitHub、Gmail、Notion、Slack 和 TypeSafe Console 等。

此外还有两个特殊值：

```text
none  → 不需要打开新网站，继续浏览器当前页面
other → 需要一个不在目录中的网站
```

选择目录中的站点时，程序查表取得 URL；选择 `other` 时，再请求 Writer 提出网址。[^config][^actions]

这说明 `use_browser` 并不总是“打开一个新页面”，也可能只是把浏览器切到前台。

### 4.5 `offscreen`：如果目标不在可见区域里？

部分应用会在 AX 树中暴露当前不可见的控件。

项目将这些控件单独列为候选，通过 AX 操作它们，而不是尝试点击一个不存在的可见屏幕位置。[^decide][^actions]

```text
可见候选项
→ 可以尝试 AX 操作，必要时点击坐标

离屏候选项
→ 只能尝试 AX 操作，没有可靠像素位置可供回退
```

### 4.6 关键区别：同一次请求，不是串行推理

它不是这样工作：

```text
请求 1：先判断 kind
请求 2：拿到 kind 后，再判断 item
请求 3：根据前两个答案，再判断 site
```

而是：

```mermaid
flowchart TD
    S[共享的当前状态] --> K[kind：下一步做什么？]
    S --> I[item：假如点击，点谁？]
    S --> W[site：假如用浏览器，去哪？]
    S --> O[offscreen：假如操作离屏控件，选谁？]
    K --> R[同一次请求返回答案]
    I --> R
    W --> R
    O --> R
    R --> B{Python 检查 kind}
    B -->|click_item| C[使用 item]
    B -->|use_browser| U[使用 site]
    B -->|press_offscreen| P[使用 offscreen]
    B -->|其他| F[执行固定动作或停止]
```

TypeSafe 文档说明，同一请求中的问题基于共享状态独立、并行评估。也就是说，`item` 并不是先看到 `kind` 的结果，再继续推理，而是预先回答一个带条件的问题。[^introduction-doc][^decide]

下面的代码只展示应用层分支，不是可直接运行的完整程序：

```python
if kind == "click_item":
    execute_click(item)
elif kind == "use_browser":
    execute_browser_action(site)
elif kind == "press_offscreen":
    execute_ax_press(offscreen)
else:
    execute_fixed_action_or_stop(kind)
```

**它是在一次请求中回答“当前一步可能需要的多个字段”，不是一次规划未来多个步骤。**

---

## 五、第三步：谁执行动作？LLM 在哪里介入？

### 5.1 点击：优先操作控件，再回退到坐标

对于有 AX 引用的候选项，程序优先调用 `AXPress`。

没有 AX 引用，或者 AX 操作未成功时，程序尝试点击候选框中心。屏幕像素与系统坐标之间的换算，也在本地完成。[^actions][^models]

```text
Jev 选择 Item 7
       ↓
本地查找 Item 7
       ↓
是否有 AX 控件引用？
   ┌───┴───┐
  有       没有
   ↓        ↓
AXPress   点击中心坐标
   ↓
若 AXPress 未成功，再尝试坐标点击
```

对于离屏控件，AX 操作失败后会按无效动作处理，不再回退到鼠标点击。[^actions]

还需要区分：

> 执行接口返回成功，不一定等于用户目标已经推进；这仍需要后续观察和验证。

### 5.2 输入文字：Jev 决定“该输入”，Writer 决定“输入什么”

假设当前聚焦的是搜索框。

Jev 可以选择：

```text
kind = type_text
```

但具体关键词由 Writer 生成。Writer 会收到用户目标、最近动作、输入框信息、周围文字等上下文，返回是否填写以及具体内容。[^writer]

其结构化回复包含如下字段：

```json
{
  "fill": true,
  "text": "要填写的内容",
  "reason": "填写理由"
}
```

以上内容仅展示返回结构，不是真实模型结果。

两者的职责可以概括为：

```text
Jev：现在是否应该填写输入框？

Writer：这个输入框应该填写什么内容？
```

程序先尝试通过 AX 设置字段值并回读确认；如果该路径未能成功填写，则回退到键盘事件。[^actions]

### 5.3 输入完成后，再用 Jev Noul 做局部验证

`type_text` 执行之后，会再次请求 Jev，询问：

> 输入是否成功？字段现在的内容是否适合这个输入框和用户目标？

这次使用 `Noul`，不是 `Choice`。代码将返回值与 `0.5` 比较；低于阈值时清空字段，并记录验证失败。[^decide][^actions]

```mermaid
flowchart TD
    J[Jev 选择 type_text] --> W[Writer 生成文本]
    W --> E[程序填写聚焦字段]
    E --> V[Jev Noul 检查填写结果]
    V --> Q{结果是否达到阈值？}
    Q -->|是| C[记录结果并继续]
    Q -->|否| X[清空字段并记录失败]
```

Jev 在这里承担了两种不同职责：

| 位置             | 职责                                     |
| ---------------- | ---------------------------------------- |
| 执行之前         | 动作选择器，承担一部分 Agent Policy 职责 |
| 自由文本填写之后 | 局部语义验证器                           |

因此，**这个项目中的 Jev 不只是 Judge，也参与了动作策略本身。**

源码还有一个值得注意的差异：上述 Noul 检查用于 `type_text`；`type_email` 没有走完全相同的验证链。[^actions]

### 5.4 目录外的网址也由 Writer 生成

当 `kind = use_browser` 且 `site = other` 时，Writer 会提出一个 URL。

当前实现的 `valid_url()` 检查主要涉及 `https`、`netloc` 中的点号以及空白字符。它是一种基本格式过滤，不能等同于域名可信性验证或严格的安全 URL 策略。[^writer]

这里的职责仍然是：

```text
Jev：需要去一个目录外的网站
      ↓
Writer：提出具体网址
      ↓
程序：检查格式并打开
```

### 5.5 最终回答仍然可能使用截图

循环停止后，项目会把最后的截图、屏幕文字、动作历史和停止原因交给 Answer 模型，让其组织用户可读的结果。[^writer][^runner]

所以，准确的表述是：

> **它避免每一步都调用视觉大模型，但不是整个运行过程绝不向大模型发送截图。**

最终返回的 `achieved` 也是模型基于最后界面的判断，不等于一个独立、确定性的任务成功证明。[^writer]

### 5.6 通用模型的三个明确调用位置

| 调用位置       | 输入与输出                 | 是否承担持续动作规划 |
| -------------- | -------------------------- | -------------------- |
| `type_text`    | 根据字段上下文生成填写内容 | 否                   |
| `site = other` | 根据目标提出网址           | 否                   |
| 最终回答       | 根据最终截图和轨迹说明结果 | 否                   |

这三个位置可以在 `writer.py` 中直接找到。不能因为系统调用了 Writer，就认为它已经实现了复杂任务的自动重新规划。[^writer][^runner]

---

## 六、哪些“智能工作”被搬到了普通代码里？

### 6.1 日期解析和计算

假设目标是：

> 打开最近一个尚未开始的活动。

页面中存在：

```text
September 10, 2026
October 13, 2026
```

假设运行日期是 **2026 年 9 月 22 日**，程序可以先解析日期并计算相对时间：

```text
2026-09-10 → 12 days ago
2026-10-13 → in 21 days
```

这样 Jev 不需要独自完成完整的日历运算，而是利用明确的时间事实进行选择。

这正是 `dates.py` 的职责。它还会把日期提示关联到附近的候选项，帮助模型将按钮、链接与日期联系起来。[^dates]

```text
原始日期文字
      ↓
Python 解析与计算
      ↓
明确的相对时间事实
      ↓
Jev 做语义选择
```

不过，日期解析及“附近”的关联是启发式逻辑，不保证覆盖任意语言、日期表达和页面布局。[^dates]

### 6.2 让动作集合尽量互斥

假设同时提供：

```text
open_browser
activate_browser
navigate_to_website
click_address_bar
```

在某些状态下，它们可能都看起来合理，导致模型在多个近义选项之间分散概率。

本项目将相关行为收敛到 `use_browser`，再由 `site` 区分继续当前页、打开已知站点或访问目录外站点。动作说明也要求通过这一路径访问网站，而不是点击地址栏来表达相同意图。[^decide]

这里可以提炼出一个设计原则：

> **模型犹豫，有时不是理解能力不足，而是候选集合本身存在语义重叠。**

因此，设计 `Choice` 时应同时检查问题、上下文和候选集合，而不是只反复修改 prompt。

### 6.3 为 OCR 做区域裁剪和增量缓存

模型决策变快之后，观察环境可能成为主要耗时。

项目实现了 OCR 区域裁剪和缓存：优先读取前台窗口相关区域，比较相邻截图，只重新识别变化区域；切换应用、移动窗口或变化范围过大时，再重新读取完整相关区域。[^perception][^readme]

可以把它理解为：

```text
不是每轮都重新解析整个屏幕
而是尽量复用没有变化的观测结果
```

这体现了一种工程上的重心变化：

> 换用更便宜的决策模型之后，状态构造、感知性能和执行可靠性会占据更重要的位置。

---

## 七、置信度、停止条件与“卡住”检测

### 7.1 点击动作同时看 kind 和 item

对于点击动作，代码使用：

```latex
c_{\text{action}} = \min\left(c_{\text{kind}}, c_{\text{item}}\right)
```

例如，仅作示意：

```text
kind confidence = 0.92
item confidence = 0.48

最终动作 confidence = 0.48
```

这避免了“很确定应该点击，但不确定点谁”仍被当成高置信度动作。离屏控件也采用类似逻辑。[^decide]

`use_browser` 则没有将 `site` confidence 纳入同样的取最小值规则。这是当前实现的策略选择，不是适用于所有动作的通用原则。[^decide]

### 7.2 confidence 不等于正确率

默认动作 confidence 阈值为 `0.4`。[^config]

但是：

> **`confidence = 0.4` 不表示“这个动作有 40% 的正确率”。**

前述分析引用的 TypeSafe 文档将 confidence 描述为由概率分布形状计算出的统计量，用于反映分布集中程度。它不能直接等同于具体任务上的成功概率；实际阈值需要结合自己的样本和风险验证。[^confidence-doc]

同样，上面的 `min()` 是应用层保守组合规则，不是联合正确概率的数学计算。

### 7.3 什么情况下停止？

| 条件                       | 当前实现的行为               |
| -------------------------- | ---------------------------- |
| `kind = done`              | 停止，记录模型判断目标完成   |
| `kind = none`              | 停止，记录没有可用的推进动作 |
| 动作 confidence 低于阈值   | 停止，不继续执行该动作       |
| 连续无效或重复动作达到上限 | 记录 `stalled` 并停止        |
| 达到最大步数               | 记录 `step limit` 并停止     |
| 用户中止                   | 记录中止状态                 |

默认最多 100 步；连续 no-op 上限为 2。源码中，`done` 和 `none` 的检查位于动作 confidence 检查之前，因此这两种停止判断并不经过完全相同的动作阈值检查。[^runner][^config]

### 7.4 低置信度时，不会自动升级成强模型规划

当前流程是：

```text
Jev 低置信度
   ↓
停止执行
   ↓
可能调用最终回答模型说明现状
```

不是：

```text
Jev 低置信度
   ↓
强模型重新规划
   ↓
带着新计划继续操作
```

因此，不能把当前仓库描述成已经实现了完整的“System 1 快速执行 + System 2 自动接管规划”。通用模型的角色主要仍是 Writer 和最终结果读取器。[^runner][^writer]

### 7.5 卡住检测是启发式，不是严格的进展证明

项目根据动作描述中的拒绝、失败、等待标记，以及重复动作描述和 URL 是否变化等信息，判断是否出现连续 no-op。[^actions][^runner]

它不等于：

```text
完整比较前后界面
→ 判断业务状态完全一致
→ 严格证明没有推进用户目标
```

更适合将其看作基础防死循环机制，而不是完整的任务进展验证器。

---

## 八、怎样理解作者报告的速度和费用？

### 8.1 先明确数据来源

README 报告了下面这组比较：

| 指标                    |     Jev 路径 | README 中的视觉大模型对照 |
| ----------------------- | -----------: | ------------------------: |
| 单次决策费用            |   约 $0.0002 |                 约 $0.032 |
| 模型调用延迟            | 0.13–0.38 秒 |                 约 5.2 秒 |
| 含截图与 OCR 的单步时间 |    约 1.5 秒 |                 约 5.5 秒 |

**这些是作者报告的数据，不是本文实测。** 其基础比较是相同截图、相同目标下的单次决策，不能直接当作大规模、等成功率条件下的端到端评测。[^readme]

README 也承认：视觉大模型可以直接从图片处理的某些信息，在这个方案里需要额外写成确定性的状态处理逻辑。[^readme]

### 8.2 单次 Jev 费用的估算

前述分析引用的官方价格为每百万输入 token **$0.042**，输出 token 免费。这里仅按当时引用的价格展示估算方法，实际使用应以服务方最新价格和账单为准。[^models-doc]

对于约 4,882 个输入 token：

```latex
C_{\text{decision}}
= 4882 \times \frac{0.042}{10^6}
\approx \$0.000205
```

这一量级与 README 的单次决策费用相符。[^readme]

### 8.3 完整任务费用不能只乘步数

根据实际调用路径，模型 API 费用应至少拆为：

```latex
C_{\text{task}}
=
C_{\text{Jev 动作决策}}
+
C_{\text{Jev 输入验证}}
+
C_{\text{Writer}}
+
C_{\text{最终回答}}
```

自由文本输入、目录外网址生成和最终截图读取都会引入额外调用。[^actions][^writer]

因此，“每步 Jev 决策很便宜”不能直接推导出“完整任务只需要步数乘这个价格”。上述公式也没有计入本地计算、网络和额外重试等运行成本。

### 8.4 单步耗时与用户感知耗时不是一回事

默认每次动作之后等待 **2 秒**。而 `timing["total"]` 在这次等待之前已经记录。[^config][^runner]

所以必须区分：

| 时间指标         | 衡量什么                                     |
| ---------------- | -------------------------------------------- |
| 模型延迟         | 一次决策 API 调用的时间                      |
| 记录的单步时间   | 该步骤内感知、决策、执行等已经计入的时间     |
| 完整任务墙钟时间 | 全部步骤、等待、失败处理及最终回答等整体耗时 |

不能只看到“决策约 200 毫秒”，就推断 Agent 每 200 毫秒完成一次真实交互。

### 8.5 对 Harness 评测更有意义的指标

对自己的实验，我更建议同时记录任务成功率、完整任务时间、模型 API 总费用、动作错误与恢复情况。

一个实用的成本指标是：

```latex
C_{\text{每个成功任务}}
=
\frac{\text{所有评测尝试的总成本}}{\text{成功完成的任务数}}
```

这能把失败重试带来的成本纳入比较。它是评测建议，不是仓库已经提供的完整评测能力。

---

## 九、在 Mac 上循序渐进地体验

### 9.1 运行条件和整体分工

README 要求 macOS 14 或更新版本、Python 3.12 或更新版本，并使用 `uv` 安装。[^readme][^pyproject]

对于你的 Mac，本项目的本地部分主要承担截图、OCR、AX 访问和动作执行；Jev 与 Writer 通过 API 调用。它不是一个需要在本地训练或部署 Jev 权重的项目。[^perception][^decide][^writer]

### 9.2 安装

```bash
git clone https://github.com/awlevin/typesafe-computer-use
cd typesafe-computer-use

uv sync
cp .env.example .env
```

在 `.env` 中填写配置：

```dotenv
TYPESAFE_API_KEY=你的_TypeSafe_API_Key
ANTHROPIC_API_KEY=你的_Anthropic_API_Key
```

常见配置项如下：

| 配置项                 | 用途                                     |
| ---------------------- | ---------------------------------------- |
| `TYPESAFE_API_KEY`     | Jev 动作决策和相关验证                   |
| `ANTHROPIC_API_KEY`    | Writer 与最终回答                        |
| `CLICKER_EMAIL`        | 可选，提供 `type_email` 使用的邮箱       |
| `CLICKER_BROWSER`      | 可选，浏览器名称；代码默认 Google Chrome |
| `CLICKER_WRITER_MODEL` | 可选，覆盖 Writer 模型配置               |
| `CLICKER_ANSWER_MODEL` | 可选，覆盖最终回答模型配置               |

没有 Anthropic 凭据时，相关 Writer 功能会关闭。模型标识及账户可用性应结合实际服务配置确认，不能把源码默认值当成可用性保证。[^config][^cli][^writer]

还需要在 macOS 的“系统设置 → 隐私与安全性”中，为运行终端授予**屏幕录制**和**辅助功能**权限。[^readme]

### 9.3 第一步：只观察它“看见了什么”

```bash
uv run clicker-inspect "Open the Playground" --countdown 5
```

倒计时期间切换到目标界面。

该命令会保存原始截图、标注截图，以及将要构造的状态和候选描述。**根据当前源码，`clicker-inspect` 不调用 Jev，也不执行点击。**[^cli]

先检查：目标按钮有没有被发现，OCR 和 AX 是否重复识别，同名按钮能否区分，聚焦字段是否正确。

> 感知结果已经错误时，先换模型通常不能解决根本问题。

### 9.4 第二步：做一次决策，但不执行动作

```bash
uv run clicker "Open the TypeSafe console"
```

默认是 dry run：观察并进行决策，但不实际点击或输入。[^cli][^runner]

**Dry run 不等于不调用 API。** 它仍然需要请求 Jev。此时重点查看 `kind`、`item`、概率分布和 payload，而不是急着增加运行步数。

### 9.5 第三步：允许少量真实操作

```bash
uv run clicker \
  "Open the TypeSafe console and go to the Playground" \
  --act \
  --steps 10
```

初次实验建议选择无敏感数据、无不可逆副作用的测试界面，并限制步数。这个建议是为了缩小错误影响，不表示项目已具备独立的安全沙箱。

运行期间不要和程序争夺鼠标、键盘和前台焦点。需要中止时，可以在终端获得焦点后按 Ctrl-C，或者把鼠标移到主显示器左上角触发中止检查。[^readme][^macos]

---

## 十、怎样阅读源码和排查问题？

### 10.1 模块地图

```text
typesafe_computer_use/
  cli.py          命令行入口：clicker、clicker-inspect
  config.py       默认参数、环境变量、站点目录
  models.py       Screen、Item、Field、AxNode 等数据结构
  runner.py       主循环、停止条件、运行记录、最终回答衔接
  decide.py       state、Choice、Noul 和 confidence 组合
  actions.py      动作执行、输入操作与输入后的验证
  perception.py   OCR、AX 合并、候选项、区域裁剪和缓存
  macos.py        macOS 事件、AX、AppleScript 与截图适配
  writer.py       自由文本、网址和最终回答
  dates.py        日期解析与相对时间提示
  report.py       日志、截图标注和 payload
  timing.py       阶段计时与汇总

tests/
  ...             对日期、候选整理、决策等逻辑的测试
```

模块职责与仓库 README 及实现对应。[^readme][^cli][^models][^runner]

### 10.2 推荐阅读顺序

对于熟悉后端、Linux、容器和 Harness 的开发者，建议先读：

```text
runner.py → decide.py → actions.py
```

先回答三个问题：

```text
一次观察怎样变成一个决策？
决策怎样变成真实副作用？
系统什么时候停止？
```

之后再看 `models.py`、`perception.py` 和 `macos.py`，理解观察与执行的可靠性。最后阅读 `writer.py`、`dates.py` 和日志模块。

这样可以避免一开始陷入 OCR 缓存或系统 API 细节，反而看不清 Agent 的整体闭环。

### 10.3 每次运行会记录什么？

运行目录大致如下：

```text
runs/<timestamp>/
  run.log
  run.json
  step-001-raw.png
  step-001.png
  step-001-payload.txt
  step-001-answers.json
  ...
  answer-raw.png          # 需要重新捕获最终界面时保存
```

| 文件                    | 内容                                     |
| ----------------------- | ---------------------------------------- |
| `run.log`               | 运行日志                                 |
| `run.json`              | 目标、结果、动作历史、配置和计时汇总等   |
| `step-NNN-raw.png`      | 原始截图                                 |
| `step-NNN.png`          | 候选项及选择结果的标注截图               |
| `step-NNN-payload.txt`  | 发送的状态、问题描述和候选信息           |
| `step-NNN-answers.json` | 选择结果、概率分布、字段信息及分阶段计时 |
| `answer-raw.png`        | 最终回答所用的新截图，按需产生           |

这些记录由 `runner.py` 和报告相关模块组织。[^readme][^runner]

### 10.4 排障应该沿着流水线进行

不要只问“模型为什么点错了”，而要逐层定位：

```text
感知层：目标有没有被提取出来？
    ↓
候选层：候选描述是否明确，有没有歧义或遗漏？
    ↓
决策层：Jev 有没有选对？
    ↓
执行层：程序有没有操作到正确对象？
    ↓
验证层：操作之后是否真的推进了任务？
```

这一分层排障方法比只更换 prompt 更适合长期维护 Agent Harness。

### 10.5 截图 replay 不等于完整状态重放

仓库支持：

```bash
uv run clicker "same goal" \
  --image runs/<timestamp>/step-003-raw.png \
  --app "Google Chrome" \
  --url "https://example.com/"
```

这里的 replay 主要重建截图侧的感知与决策，不会恢复当时的 AX 控件句柄、聚焦输入框和完整动态界面状态。上述指定了图片与应用的路径会避开相应实时 AX 采集，但决策仍然通过 TypeSafe API 完成。[^perception][^runner]

因此，要区分：

| 说法                         | 是否准确     |
| ---------------------------- | ------------ |
| 可以用保存的截图再次分析决策 | 是           |
| replay 不会执行真实点击      | 是           |
| 还原了当时完整桌面状态       | 否           |
| 不需要任何网络或模型服务     | 否           |
| 保证得到与原来完全相同的答案 | 不能这样保证 |

若要严格比较两个决策模型，更合适的实验方式是固定保存好的 `state + questions`，让两个模型回答同一份输入，而不只是从同一张截图重新开始感知。

---

## 十一、必须明确的能力和安全边界

### 11.1 候选集合限制了模型可做出的选择

仓库列出的限制包括只捕获主显示器、OCR 无法覆盖纯图标目标、AX 依赖应用暴露信息，以及同名候选只能依赖粗粒度位置区分等。[^readme]

因此：

> **闭集输出更可控，不等于闭集已经覆盖了正确答案。**

如果目标既没有可识别文字，也没有可用的 AX 描述，Jev 就无法凭空把它加入候选列表。

### 11.2 动作集合有限，不等于权限边界明确

候选项来自真实界面，并不代表动作安全。例如，候选项可能对应删除、发送或提交操作。

当前链路主要依靠动作选择、confidence 和部分局部检查，没有形成独立、完整的高风险操作审批层。[^actions][^runner]

对于生产系统，更合理的扩展是：

```text
模型选出的动作
      ↓
确定性权限与风险检查
      ↓
必要时请求用户确认
      ↓
执行
```

这不是把 confidence 阈值调高就能替代的。

### 11.3 凭据提示约束不等于安全保证

Writer 的提示要求不要编造凭据、密码或个人信息；README 也建议依赖密码管理器或 SSO。[^writer][^readme]

但应将其理解为项目的行为意图及提示约束，而不是覆盖所有界面和攻击情形的强制安全证明。需要保护敏感操作时，应在执行层增加独立限制。

### 11.4 它不是“所有桌面内容始终留在本地”的系统

实际的数据路径包括：

```text
屏幕文字和字段摘要
→ 进入模型请求

原始截图、字段和动作记录
→ 写入本地运行目录

最终截图
→ 在启用最终回答模型时，可能发送给模型服务
```

这些行为可以从状态构造、运行记录和最终回答代码中确认。[^decide][^runner][^writer]

实验时应避免暴露密码、密钥、私人消息或其他敏感数据；分享日志和截图前也应检查并脱敏。

### 11.5 对“不可信界面内容”的处理仍需单独设计

从系统设计角度，网页或应用中的文字应被视为环境数据，而不是自动拥有改变用户目标、权限或安全规则的权力。

因此，后续扩展应考虑在状态和执行层明确区分用户意图、环境内容与系统约束。这是安全架构建议，不表示本仓库已经完成了全面的提示注入防护。

---

## 十二、对你做 Agent Harness、Sandbox 和 RL 的启发

### 12.1 最值得抽象出来的不是鼠标点击，而是职责分层

结合 SWE、Terminal 和 Sandbox 场景，可以把这套设计归纳成：

```mermaid
flowchart TD
    O[Observer：观察环境] --> S[State Builder：整理状态并补充确定性事实]
    S --> C[Candidate Generator：生成候选动作]
    C --> D[Decision Model：选择动作]
    D --> G[Guard：权限和风险检查]
    G --> E[Executor：执行副作用]
    E --> V[Verifier：检查结果并记录进展]
    V --> O
```

**这是对架构的归纳和扩展建议，不是仓库已经提供的标准接口。** 特别是独立的 Guard 和完整任务级 Verifier，不能直接当作当前实现已经具备的能力。

| 抽象层 | 在本项目中的对应思路 | 可迁移的问题 |
| --- | --- | --- |
| Observer | 截图、OCR、AX、URL 和聚焦字段 | 观察工具返回值、环境状态和执行结果 |
| State Builder | 去噪、合并候选、日期处理、最近动作 | 摘要状态、提取确定性事实、控制上下文 |
| Candidate Generator | 动作列表、屏幕候选、站点目录 | 构造明确且可验证的局部选项 |
| Decision Model | Jev Choice | 工具路由或有限集合中的下一步选择 |
| Executor | AX、鼠标键盘、浏览器操作 | 工具调用和环境副作用 |
| Verifier | 部分输入后的 Noul 检查 | 局部结果判断与独立任务验证 |

### 12.2 哪些环节适合 Jev，哪些保留给 LLM？

一个可用于实验的分工原则是：

| 工作类型                         | 更适合的处理方式                |
| -------------------------------- | ------------------------------- |
| 明确候选集合中的选择             | 可以尝试 Jev 这类结构化决策模型 |
| 局部语义验证                     | 可以尝试 Noul 等结构化判断      |
| 日期计算、映射、格式与硬规则检查 | 普通代码                        |
| 自由文本生成                     | 通用 LLM                        |
| 复杂代码生成、开放式问题求解     | 通用 LLM 或专用模型与工具链     |
| 高风险副作用授权                 | 独立的程序约束及必要的用户确认  |

这不是一个对所有模型和任务都成立的性能排名，而是从本项目提炼出的任务分解方法。

尤其不应为了迁就 `Choice`，把任意 Shell 命令构造、复杂代码修改或长程求解强行压成几个粗糙选项。应先寻找边界清晰、能独立评测的短决策。

### 12.3 可以研究的升级路径，不等于仓库现有功能

例如，可以设计：

```text
Jev 高置信度且风险可接受
→ 执行局部动作

Jev 低置信度或多次无进展
→ 调用强模型分析缺失信息或重新规划
→ 重新构造状态和候选项
→ 回到执行循环
```

但当前仓库在低置信度时主要是停止，并不包含这条完整的自动升级闭环。[^runner]

因此，扩展时需要自己定义接管条件、预算、恢复状态、失败处理和评测方法。

### 12.4 运行轨迹不是天然正确的训练标签

本项目记录了状态、候选项、选择结果、概率分布和动作历史，这些可以作为实验材料。[^runner]

但是：

```text
模型当时选择了某个动作
≠
这个动作一定正确
```

要把它们用于微调或 RL，还需要独立任务成功判定、动作质量标签、失败归因，以及适合训练目标的数据处理。

对于你的工作方向，日志、可重放决策输入和独立验证器，是连接 Agent Harness 与训练链路时很值得优先设计的部分。

---

## 十三、最后建立一个不会混淆的整体模型

```text
本地感知
把桌面整理成结构化状态和候选目标
    ↓
Jev Choice
选择动作及相关目标
    ↓
普通代码
查表、计算、控制流程和执行操作
    ↓
必要时调用通用 LLM
生成自由文本、提出网址、读取最终界面并回答
    ↓
部分结果使用 Jev Noul
做局部语义验证
```

这些职责都能在当前分析快照中找到对应实现。[^perception][^decide][^actions][^writer]

**这个项目的关键价值，不是证明 Jev 可以全面替代大模型，而是展示了如何通过状态整理、候选设计和确定性执行，让一个回答结构化问题的模型成为真实 Agent 的动作决策核心。**

可以用三句话记住它：

> 边界清晰的动作选择和局部验证，可以交给 Jev。
>
> 开放式内容生成保留给通用 LLM。
>
> 状态组织、执行、副作用控制和硬约束，由程序掌控。

---

## 参考链接与源码索引

下面的源码链接固定到分析时的 commit，便于对照阅读；官方文档链接用于继续查阅相关概念，价格和接口应以实际访问时的版本为准。

[^readme]: [项目 README（分析快照）](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/README.md)。项目定位、安装方法、架构说明、作者性能报告、运行记录及已知限制。

[^pyproject]: [`pyproject.toml`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/pyproject.toml)。Python 要求、平台、开发状态、依赖与命令入口。

[^decide]: [`typesafe_computer_use/decide.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/decide.py)。状态构造、多 Choice 请求、动作定义、confidence 组合和 Noul 验证。

[^writer]: [`typesafe_computer_use/writer.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/writer.py)。自由文本生成、网址生成与校验、最终截图读取和回答。

[^runner]: [`typesafe_computer_use/runner.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/runner.py)。主循环、停止条件、no-op 处理、计时、运行文件和最终回答衔接。

[^perception]: [`typesafe_computer_use/perception.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/perception.py)。截图和 replay 路径、OCR、AX 融合、候选项裁剪、阅读顺序与缓存。

[^actions]: [`typesafe_computer_use/actions.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/actions.py)。点击、离屏控件、浏览器、字段填写、验证与回退逻辑。

[^models]: [`typesafe_computer_use/models.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/models.py)。Item、AxNode、Field、Screen 和坐标换算。

[^config]: [`typesafe_computer_use/config.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/config.py)。默认 confidence、步数、等待时间、模型配置与站点目录。

[^dates]: [`typesafe_computer_use/dates.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/dates.py)。日期解析、偏移计算和附近候选提示。

[^cli]: [`typesafe_computer_use/cli.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/cli.py)。安装配置后的命令行行为、dry run、真实操作和 inspect 模式。

[^macos]: [`typesafe_computer_use/macos.py`](https://github.com/awlevin/typesafe-computer-use/blob/cc7b5066ae1a07b5e3182e8f87a9b5b6dfdcffc1/typesafe_computer_use/macos.py)。系统事件、辅助功能接口、AppleScript、屏幕捕获和中止检查。

[^choice-doc]: [TypeSafe：Choice](https://docs.typesafe.ai/primitives/choice)。候选项、选择结果、概率分布和 confidence。

[^system-one-doc]: [TypeSafe：System One](https://docs.typesafe.ai/concepts/system-one)。System One 与结构化决策模型的定位。

[^introduction-doc]: [TypeSafe：Introduction](https://docs.typesafe.ai/introduction)。请求结构及多问题评估方式。

[^confidence-doc]: [TypeSafe：Confidence](https://docs.typesafe.ai/confidence)。confidence 的含义和解读。

[^models-doc]: [TypeSafe：Models](https://docs.typesafe.ai/models)。模型信息与价格；实际价格请以服务方最新说明和账单为准。
