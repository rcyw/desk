---
title: Orbital 如何把 Claude Code 的任务交给 Codex 接手？
description: 从一个 Go 服务的取消与重试问题出发，追踪切换执行者时会补发哪些消息、哪些约束能留到下次会话，以及接手者该去哪里核对代码和工具输出。
lang: zh-CN
publishedAt: '2026-12-04'
topics:
  - agent-collaboration
  - state-recovery
sources:
  - label: zqiren/Orbital · 源码快照
    url: https://github.com/zqiren/Orbital
    revision: d004ffc34a329dfdfe570d2244a37ceeecb40ab0
  - label: Orbital · v0.26.0 发行说明
    url: https://github.com/zqiren/Orbital/releases/tag/v0.26.0
    revision: v0.26.0
---

Orbital 是一个在本机运行的开源 Agent 工作台。你可以在项目里直接使用已经安装、登录的 Claude Code 或 Codex，也可以让 Orbital 自己担任管理 Agent，调用模型和工具，再把具体工作委派给其他 Agent。它把一次协作留下的代码、会话日志和需要长期遵守的决定放在可追溯的位置，让下一个执行者知道从哪里开始。本文以 12 月 2 日发布的 v0.26.0 为功能基线。所读主干提交比发行标签多一笔 README、文档和图片调整。[项目仓库][repo] · [发行说明][release] · [固定源码][tree]

理解这个项目，先区分三种都可能被称为“记住了”的用户体验。

| 用户的操作 | Orbital 使用的机制 | 新执行者实际上得到什么 |
| --- | --- | --- |
| 在同一段聊天里，从 Claude Code 换到 Codex | 共享会话与按接收方生成的对话补发（recap） | 可见聊天中的相关历史、必要的日志路径、同一项目工作区 |
| 第二天在同一项目新开会话 | 项目指令、结构化记忆和工作区产物 | 仍然有效的约束、当前进度、文件导航和可查证的代码 |
| 同一 Agent 连续工作，上下文快满了 | 会话压缩（compaction） | 旧消息的摘要、需要保留的用户消息和近期历史 |

阅读顺序：[工作案例](#case) · [任务入口与架构](#architecture) · [会话交接](#handoff) · [项目记忆](#memory) · [模型上下文](#window) · [委派与队列](#delegation) · [运行边界](#runtime) · [对 Agent Infra 的启示](#infra) · [可复现实验](#lab) · [源码阅读路径](#reading)

<a id="case"></a>

## 1. 从一个 Go 服务的重试问题开始

假设一个 Go 服务在请求取消后，后台还会再发起一次重试。你给 Claude Code 的任务是先复现，再修复。调查中发生了四件事：

1. 它写了一个失败测试 `retry_test.go`，并修改了重试循环。
2. 你补充了一个约束：现有调用方使用 `errors.Is`，修复必须保留原始错误的匹配语义。
3. 它已经检查了超时分支，但没有证明取消后 goroutine 一定退出。
4. 你让 Codex 接手 review，重点检查取消分支，随后准备在第二天继续处理指标口径。

这是教学案例。文件名、对话和技术决策用于说明信息怎样流动；文末实验使用合成消息验证了 Orbital 的相应代码路径。

**同一个目录只能直接解决第一件事。** Codex 打开代码库就能看见修改和测试，却无法单凭 diff 推断“保留错误语义”是谁要求的、为什么重要、还有哪条分支没有检查。反过来，即便把聊天全文交给 Codex，它仍然需要查看当前磁盘上的实现，才能辨别先前的判断是否过时。不同信息需要不同载体。

| 要回答的问题 | 在 Orbital 中优先查看 |
| --- | --- |
| 实际改了什么？这个断言还在吗？ | 源文件、测试、当前 diff、工作产物 |
| 用户刚才要求我 review 哪个分支？上一位 Agent 如何回答？ | 当前 Orbital 会话中的用户消息与回复 |
| 哪些约束在下一次任务中也要遵守？ | `orbital/instructions/` 与 `orbital/DECISIONS.md` |
| 下次从哪里继续？还有什么等用户决定？ | `orbital/PROJECT_STATE.md` 与 `orbital/ASKS.md` |
| 先前那个命令实际输出了什么？ | 可用的原生日志、Orbital 会话或 worker transcript，并核对当前代码 |

所以看到项目首页的树形图或星系视图时，可以把它理解为工作区的另一种浏览方式：它把文件、记忆、会话、编辑来源和用量放在一起展示。真正决定下一位 Agent 能看到什么的，是后端的会话、适配器和上下文组装逻辑。[项目页数据组装][page] · [v0.26.0 项目视图说明][release]

<a id="architecture"></a>

## 2. 一条工作台任务如何到达 Agent

### 2.1 先分清项目、会话和运行

- **项目（project）** 绑定工作目录，保存长期目标、项目配置和记忆。同一项目可以有多次独立会话。
- **Orbital 会话（session）** 是用户看见的一条协作时间线。有些消息来自用户，有些来自管理 Agent，还有些是 worker 完成、等待或切换产生的事件。
- **运行（run）** 是管理循环的一次执行边界。一次运行可以调用模型和工具多次，同一会话也可以经历多次运行。
- **原生线程（native thread）** 是具体 CLI 自己管理的上下文。Orbital 可以记录并尝试恢复它。一个 Orbital 会话可以对应不同 worker 的多个原生线程。

这四个概念有助于定位故障。重启某个 worker 影响它的运行或原生线程；新建一个项目会话仍可以读项目决策；把另一个 worker 加入原会话，又涉及“它漏掉了什么”的问题。[会话及线程记录][session] · [上下文的运行边界][beginrun]

### 2.2 桌面 UI、本机 daemon 与两条执行路径

```mermaid
flowchart TD
    UI["工作台界面或脚本"] --> D["本机 FastAPI daemon"]
    D --> S["建立会话并记录事件"]
    D --> M["Orbital 管理 Agent"]
    D --> W["直接选定的 CLI worker"]
    M --> T["模型 API 与内置工具"]
    M --> W
    W --> A["Claude Code、Codex、Pi 等"]
    A --> P["共享项目工作区"]
    T --> P
    P --> F["代码、产物与项目记忆"]
```

前端用 React、TypeScript 和 Vite，Python 后端以 FastAPI 提供服务。选择 **Orbital** 时，它自己的循环组装上下文、调用配置的模型、执行工具，并决定是否发起委派。选择 **Codex 或 Claude Code** 时，该工具可以直接负责本轮对话，后台 daemon 仍负责会话、事件和工作台展示。已有 CLI 沿用各自的认证。Orbital 自身可配置模型提供方，v0.25.0 也加入了 ChatGPT 登录路径。[后端入口][app] · [管理循环][loop] · [认证与派发卡片的版本说明][v25]

### 2.3 选项目与选执行者是两次决策

**项目路由**回答“这件事属于哪一个目录”。未手动指定时，Workbench 可以将候选项目的名称、目标、当前状态开头以及最近最多三个会话名交给路由模型。没有目标和状态的新项目还可以提供 `CLAUDE.md`、用户的 `AGENTS.md` 或 README 的开头。项目历史再长，路由输入也有界。无独立模型凭据时，适用条件下已登录的 worker 也可以协助路由。[候选项目与输入组装][route] · [运行时路由分支][routing] · [v0.25.0 说明][v25]

**执行者选择**回答“这个会话交给谁”。用户可以明确指定。使用项目默认值时，后端会考虑此前固定的 worker、它是否可用、管理 Agent 能否运行，以及已知配额状态。一个只能启动 Codex 的项目和一个可以使用内置管理 Agent 的项目，即使接收相同任务，也可能得到不同的默认执行者。[默认 worker 选择][pin]

### 2.4 把外部脚本接到工作台

在已经运行 Orbital 且启用了 Codex 的实际项目中，脚本可以这样提交任务。`proj_example` 需换成真实项目 ID，可从项目设置或 `GET /api/v2/projects` 获取。示例端口是 8000，桌面实例可能使用其他端口。

```bash
curl -sS http://127.0.0.1:8000/api/v2/workbench/tasks \
  -H 'Content-Type: application/json' \
  -d '{
    "project_id": "proj_example",
    "agent": "codex",
    "text": "复核取消后的重试逻辑，检查 retry_test.go 是否覆盖后台退出。"
  }'
```

`project_id` 和 `agent` 都可省略。以仓库 API 测试中的另一条请求为例，明确给出项目、未指定 worker 且管理 Agent 可用时，下面是测试夹具给出的响应形态。`s_1` 是夹具值。

```json
{
  "project_id": "proj_app",
  "session_id": "s_1",
  "agent": "orbital",
  "by": "given",
  "inject": { "status": "started" }
}
```

`by` 描述项目如何选定，`session_id` 用于追踪，`inject` 说明消息投递状态。后续从会话或 `GET /api/v2/workbench/feed` 读取结果。这个接口创建工作台会话，与往项目持久队列里追加任务有不同的语义。超时后盲目重发，有可能创建第二个会话。[接口文档][api-doc] · [实际处理函数][submit] · [响应测试][api-test]

<a id="handoff"></a>

## 3. 同一个聊天里切换 Agent，究竟传了什么

### 3.1 共享时间线如何补齐一个 worker 漏看的消息

Orbital 维护公共时间线。Claude Code 和 Codex 可以各自保留原生线程。daemon 准备向某个 worker 派发消息时，`build_recap()` 从公共时间线选取它需要补看的部分，再与当前任务一起交给它。**recap 在这一层主要是筛选和格式化消息，不需要先让另一个模型重写整段聊天。** [recap 规则与实现][recap]

用一段按时间排列的事件观察这个算法：

| 时点 | 共享会话发生什么 | 接收方需要知道什么 |
| --- | --- | --- |
| T1 | 用户让 Claude Code 复现重复重试，daemon 写入派发标记 | Claude Code 原生线程里已有初始任务 |
| T2 | Claude Code 回复“已复现，测试在 `retry_test.go`” | 用户可以看到结论，后续 worker 也能收到 |
| T3 | 用户切到首次加入的 Codex，要求复核取消分支 | Codex 的新线程可以收到此前可见任务与结论，当前 review 请求单独送达 |
| T4 | Codex 回复“取消分支缺少断言” | 结论进入共享聊天 |
| T5 | 用户切回可恢复原生线程的 Claude Code | 它主要补收 T3 和 T4 的内容，随后继续当前请求 |

用于计算缺口的位置，是**上次真正发出任务时的标记**。假如 Claude Code 在 T1 开始跑测试，用户在测试结束前又补充一条要求，而工具在之后才回报完成，选择完成时刻做起点就可能跳过这条要求。选择派发时刻，再剔除目标 worker 已经原生持有的行，可以覆盖这段并发窗口。仓库有专门测试模拟这类交错。[交接与并发用例][recap-tests]

### 3.2 接手时可见的内容和需要回查的内容

| 信息 | 怎样到达接手方 |
| --- | --- |
| 用户消息、管理 Agent 的文本回复、其他 worker 已保存的回复 | 在尺寸预算内进入 recap。此前回复统一以 `assistant` 显示 |
| 当前工作区的修改和测试 | 文件继续存在于同一目录，worker 可以直接读、做 diff 或重新运行测试 |
| 目标 worker 自己曾经看到的内容 | 其原生线程恢复成功时由该线程承载，recap 尽量避免重发 |
| 普通工具调用、原始 stdout、内部维护事件 | 通常从 recap 正文中过滤。需要时由接手方查阅对应日志和产物 |
| 私有模型状态、进程内存、打开的文件描述符 | 由模型提供方或执行环境管理，跨 CLI 交接协议没有可移交这些状态的通用表示 |

日志路径还有优先级。能定位之前 Agent 的原生会话日志时，daemon 可以给出该路径；原生日志无法定位时，可能回退到 Orbital 捕获的 worker transcript，并标明它是部分记录。文件可用性、适配器暴露的细节和工作区的实际内容共同决定了新 Agent 能查到什么。[原生日志与 transcript 的选择][logptr]

### 3.3 为什么是 60,000 字节

默认 recap 上限是 **60,000 UTF-8 字节**，计算范围包括开头、角色标签、正文和省略提示。接收方报告的上下文空间不足时，预算还可下调。预算紧张时，算法在条件允许时优先保留首条用户消息，给省略计数与日志提示留出空间，再从近期消息向前填充。相同字符数的中文和英文会占用不同的 UTF-8 字节数，同一上限也不会对应所有模型统一的 token 数。[交接预算算法][recap-budget] · [字节预算测试][recap-bytes]

这意味着，重要约束如果只出现在很早的一句聊天里，长期依赖它被动留在 recap 中并不稳妥。如“保留 `errors.Is` 语义”确实是长期决定，把理由写成项目决策，后续 Agent 便多了一条检索路径。

<a id="memory"></a>

## 4. 新会话如何继承项目知识

### 4.1 目录结构对应哪些职责

一个普通项目的业务文件仍在原位置。Orbital 使用工作区下的 `orbital/` 管理自己的元数据。下表列出具有代表性的逻辑路径，文件会随项目活动逐步出现。这里的 `orbital/` 是**当前项目内**的目录，与用户主目录下的 daemon 数据目录有不同用途。

| 相对路径 | 谁会用它 | Go 案例里可以留下什么 |
| --- | --- | --- |
| `AGENTS.md` | 从项目根目录进入的外部工具 | 指向本项目目标、决策和工作资料的入口 |
| `orbital/instructions/project_goals.md`、`user_directives.md` | 管理 Agent 与项目执行者 | 项目目标、用户明确的兼容性要求 |
| `orbital/PROJECT_STATE.md` | 下一次启动的项目 Agent | 测试已复现；取消分支尚待补断言 |
| `orbital/DECISIONS.md` | 后续需要作设计选择的 Agent | 保留 `errors.Is` 匹配语义以及依赖此行为的原因 |
| `orbital/LESSONS.md` | 再次遇到同类问题的 Agent | 取消测试要显式等待后台 goroutine 退出，避免偶发通过 |
| `orbital/INDEX.md` | 需要定位工作资料的 Agent | 重试实现、测试和设计记录的路径 |
| `orbital/ASKS.md` | 用户与工作台 | 是否调整已有重试指标口径，供跨会话追踪和关闭 |
| `orbital/sessions/*.jsonl` | daemon、历史查看器与交接逻辑 | 用户消息、worker 结果、派发及维护标记 |
| `orbital/sub_agents/`、`orbital/tool-results/` | 需要回查某次执行的人或 Agent | worker 运行记录、按实现保留的工具结果和 worker 记忆 |
| `orbital/*_ARCHIVE.md`、`orbital/skills/` | 需要深入查证或复用流程的 Agent | 归档的项目条目、项目内的重复工作步骤 |
| `orbital/queue.json`、`orbital/ledger/usage.jsonl` | 队列调度与用量展示 | 任务尝试及终态、可归集的模型用量 |

普通新项目可以在根目录生成 `AGENTS.md` 作为路标。模板被设计为用户所有、可以提交到自己的仓库；已有用户文件和后续手工修改应受到保留。第三方 CLI 阅读项目说明文件的习惯不同，Orbital 也会结合协议能力传递路径或提示。项目记忆采用普通文本的直接收益是：用户可以读、审查版本差异、手动纠正，并在工具之外使用它。[路径定义][paths] · [根目录文件生成约定][seeder] · [worker 继承提示][inherit]

### 4.2 导入已有目录，如何利用原先的工作

一个长时间使用 Claude Code 或 Codex 的仓库，本来就可能有很多原生会话。Orbital 按目录发现可识别的会话，先读取用于列表显示的元数据。当用户首次打开某条原生历史时，可以把受支持的可见交互转换成 Orbital 的消息形态，在适用时附上恢复原生线程的记录。转换有边界，例如该提交定义了最近 400 个交互轮次与 2 MiB 回复文本的上限。阅读原生会话与转换后能看到的内容仍受各工具格式约束。[会话导入与转换边界][import]

这一点对理解启动成本很重要。早期设计会在导入后让模型逐项目扫描；该版本保留项目列表与历史入口，等实际开始工作后再利用记录环节拟定目标，并可请用户确认。一个项目出现在工作台，只能证明它已经可选；项目目标和决策的质量，还要看后续写回的内容。[导入设计的演进][import-scan]

### 4.3 谁把当前工作写成下一次还能使用的结论

以管理 Agent 为例，符合条件的运行在正常文本收尾、某些队列完成路径，或者具备剩余空间的压缩前，可以进入一次**记忆记录回合**。该回合让模型回看本轮工作，用有限的文件工具写下值得留存的变化，也可以判定这次没有新增内容。运行时负责约束工具与可写路径，并对同一项目的记录写入做协调。[记录回合与调用边界][record-run] · [触发条件][record-gate]

三个例子比「每轮自动记忆」更能说明实际行为：

- 只是查询一个已知事实，没有形成新的项目知识时，记录回合可以不改文件。scratch 会话缺乏项目级写回作用域，也不会把临时任务的结论带给其他临时任务。
- 本段已经写过记忆且项目已有目标时，管理循环通常跳过重复记录。若目标仍缺失，可以继续触发，以便提出第一版项目目标。用户的新消息正在排队时，先处理用户，后续记录可以补上本轮改动。
- 直接固定到一个 worker 时，成功收尾、协议能提供结构化信号等条件会影响是否收到记录提醒。被管理 Agent 委派的子 worker，通常通过回报把结果交回管理 Agent。不同 transport 的提示注入和文件写入约定存在差异。[固定 worker 的记录分支][worker-record] · [不同角色的提示约定][inherit]

在 Go 案例中，“新增某条断言”通常是当前状态；“兼容既有错误匹配语义”是决策；“如何稳定复现后台退出问题”才可能成为长期经验。同一件工作可产生三种不同寿命的信息。把它们分开记录，能够减少下周误把已完成事项当成当前阻塞的情况。

### 4.4 Markdown 文件怎样长期增长而不挤满窗口

Orbital 对状态、决策、经验采用结构化条目。每条有可独立阅读的主句，可以有缩进细节，并带 daemon 管理的 ID、创建和更新日期。模型输入中的视图可以省掉管理注释。源码中的默认预算如下，单位是实现估算的 token。

| 文件               | 软预算 | 硬预算 | 使用方式                       |
| ------------------ | -----: | -----: | ------------------------------ |
| `DECISIONS.md`     |  7,000 |  9,000 | 条目、理由与替代关系           |
| `LESSONS.md`       |  5,000 |  6,000 | 经验主句与操作细节             |
| `PROJECT_STATE.md` |  1,800 |  2,000 | 当前进度与阻塞，较紧的活跃视图 |
| `INDEX.md`         |  1,500 |  2,000 | 文件导航，保持简短             |

这四个硬预算合计 19,000。针对较小模型窗口，`budgets_for_window()` 会按比例缩小注入预算，使合计值不超过窗口的 25%。软预算用于判断整理压力，硬预算用于限制提交给模型的视图。**文件在磁盘上的字节数、算法估算的 token、提供方最终计量的 token 是三种不同的量。** [预算常量][budgets] · [小窗口的缩放公式][window-budgets]

在窗口里，先保留条目主句，再在容量允许时为固定或近期更新的条目带上细节。连主句都放不下时，按章节折叠并留出可追查的提示。这个过程可以从文件内容确定性地计算，正常形成视图不需要发起模型调用。`INDEX.md` 使用较简单的长度处理。[视图算法][view]

在磁盘上，当前状态与持久决定又有不同处理。超预算的状态可以把旧条目先写入 `PROJECT_STATE_ARCHIVE.md`，确认归档写入成功后再更新活跃状态。对于决策和经验，新的决定可以显式取代旧条目，专门的 Memory session 也可以判断哪些已经失效或应合并。程序在整理前后检查条目 ID 有无去向，重要条目可受到额外保护。这样的检查可以发现意外丢失；一条“保留旧错误语义”的决策是否已被新接口推翻，仍要依靠语义判断和项目证据。[状态先归档后更新][state-archive] · [持久记忆写入][on-write] · [整理前后校验][editor]

<a id="window"></a>

## 5. 模型这一刻实际看到了什么

### 5.1 一次运行内，给模型保留稳定的项目记忆快照

管理 Agent 在 run 开始时重置内存快照；第一次组装模型输入时读取四个核心文件，按预算渲染。其注入顺序是 `DECISIONS.md → LESSONS.md → INDEX.md → PROJECT_STATE.md`。经常变化的当前状态靠后，使较稳定的内容有机会形成可复用前缀。后续模型调用复用同一 run 的快照；如果磁盘有变化，系统在输入尾部增加提示，Agent 可以主动读最新文件。快照冻结的是输入中的字节，用户和其他执行者仍然可以写磁盘。[运行边界][beginrun] · [内容排序与变化提示][ctx] · [注入过程][assemble]

以条目 A、B 为例，A 表示“保留原始错误语义”，B 表示“既有重试指标口径也保持稳定”。本地验证观测到以下行为：

| 操作 | 观察结果 |
| --- | --- |
| 普通项目已有 A，开始一次 run | 快照带有 A |
| 同一 run 内从外部向文件补写 B，再次组装输入 | 原快照仍为 A，尾部提示磁盘内容已经变化 |
| 在该项目开启下一次 run 或新项目会话 | 项目视图可以读到 A 和 B |
| 不带项目的 scratch 会话 | 这个项目的决策没有进入模型输入 |

如果让每个工具调用都刷新全部前缀，模型总能看到最新版本，但相邻请求开头的字节也会经常变化。当前设计选择“同一 run 使用快照 + 尾部提示变化”，把读取最新内容的成本留给真正依赖它的步骤。它也意味着，**要重建某次真实模型输入，只保留运行结束时的记忆文件是不够的。**

关于缓存，有一组适用范围明确的历史数据。作者在 **v0.4.2** 使用 Kimi K2.5 做三轮真实 API 对话时，报告基线前缀缓存命中率为 15%–22%，分区布局下为 **94.8%（4,352 / 4,593 token）**。这个指标衡量指定调用中输入前缀的复用。它没有测量不同 CLI 接手后的解题质量，也没有给出所有项目工作负载的成本降幅。[作者实验与原表][cache]

### 5.2 当前会话太长时，如何压缩

管理 Agent 的会话不断积累工具调用和输出。常规大窗口路径在接近原始窗口 80% 时触发压缩判断；小窗口会结合为模型回复预留的空间调整阈值。`compaction.run()` 划分旧历史与近期尾部，使用可用的摘要模型整理旧部分，保留部分关键用户请求以及仍应相邻的工具调用和结果。随后写入压缩标记，供 `Session.get_model_messages()` 构建后续模型视图。[触发阈值][compact-threshold] · [压缩与尾部选择][compact] · [模型历史视图][model-view]

这是一条管理 Agent 的实现路径。直接使用 Codex 或 Claude Code 时，各自原生线程对上下文管理也有自己的逻辑。可以把三种“变短”操作这样区分：

| 操作 | 缩减什么 | 可去哪里找更多细节 |
| --- | --- | --- |
| worker 交接时裁短 recap | 发给另一位 worker 的对话补发文本 | 可访问的原生日志、会话日志或部分 transcript |
| 渲染项目记忆时折叠条目 | 给管理 Agent 的项目记忆视图 | 活跃 Markdown 文件与相应归档 |
| 管理 Agent 的会话压缩 | 本轮之后进入模型窗口的旧消息 | 本次压缩前已经落盘的 JSONL 行 |

附录的实验给出一个具体数值。向真实 `Session` 写入一条用户消息和十组工具调用／结果，每个结果含约 4,000 个 ASCII 字符。固定摘要返回、近期保留预算为 3,000。压缩后日志由 **22 行变成 23 行**，新文件以原文件的全部字节开头，新增一条压缩标记；当场读取的模型历史视图则只有 **6 行**。这个结果验证了该压缩操作的追加写语义。它没有评价真实模型的摘要质量，也不代表所有会话管理操作都只追加文件。

<a id="delegation"></a>

## 6. 跨 Agent 委派、协议适配与队列

### 6.1 切换和委派的用户体验为什么不同

**切换**是用户把下一条消息交给另一位执行者。**委派**保留了主任务的负责人，由它请另一位 worker 完成边界清楚的子任务，结果再回到发起方。继续 Go 案例，如果你希望 Claude Code 在接到意见后自行修订，那么 Claude Code 应当委派 review；如果你希望直接和 Codex 讨论取消分支，那么在聊天中切换即可。

```mermaid
sequenceDiagram
    participant P as 主执行者 Claude Code
    participant D as Orbital daemon
    participant W as 审查者 Codex
    P->>D: dispatch，说明待审代码和验收条件
    D-->>P: 已派发
    D->>W: 在同一项目中执行审查
    W-->>D: 返回审查结果与终态
    D->>P: 将子任务结果送入后续回合
    P->>D: 主任务继续，修订或答复用户
```

Orbital 自己担任管理 Agent 时，通过 `agent_message` 委派。顶层 CLI worker 可以在适配器支持时，通过本机 MCP 的 `dispatch` 发起委派。daemon 记录项目、会话和发起者，统一进入 `SubAgentManager.send()`。工具返回的第一条确认只表示派发已受理。子 worker 的结果随后进入父 worker 的下一轮；若父方仍忙，可排队送达。子 worker 不会沿这条路径继续获得同等的递归委派权。[委派契约][dispatch] · [委派的权限与发起者标记][dispatch-rule] · [结果回送父 worker][worker-return]

### 6.2 一个工作台怎样适配多种 CLI

| Worker 示例 | 接入方式 | 读源码时应留意的差异 |
| --- | --- | --- |
| Claude Code | Claude Agent SDK | 可利用 SDK 提供的结构化事件与会话能力 |
| Codex | `codex app-server`，stdio 上的 JSON-RPC | 走原生线程与事件路径。当前 transport 对定制系统提示的接收方式和 SDK 路径不同 |
| Cursor、Kimi Code、MiniMax Code、Antigravity | ACP，即 Agent Client Protocol | 能否恢复会话、是否可挂载远程 MCP，以及传递定制配置的方式取决于具体实现 |
| Pi | `pi --mode rpc`，stdio 上的 JSONL | 普通任务走原生 RPC；顶层委派需要额外扩展注册 MCP 工具 |
| Aider 等交互式 CLI | PTY，模拟终端交互 | 能驱动交互式程序，事件、工具与路径的结构化程度受 CLI 输出约束 |

一个具体例子是 Antigravity。仓库在该版本 manifest 中记录了它可以恢复 ACP 会话，同时协商出的能力不足以挂载 Orbital 使用的 HTTP MCP 委派工具。Pi 则在原生 RPC 之外，给顶层 worker 加载一个扩展，利用 Pi 自己的 MCP 客户端注册委派工具。由此应该逐项看五件事：能否执行、能否恢复原生会话、能否读项目资料、能否接收运行中消息、能否反过来委派。挂在同一个下拉菜单里，只保证用户拥有共同的操作入口。[适配器清单][manifests] · [Antigravity 能力记录][agy] · [Pi 的两种接入职责][pi] · [worker 派发管理][sam]

### 6.3 队列何时把任务标成完成

项目队列把任务记录与每次尝试分开。任务项有 `queued`、`running`、`done`、`blocked` 等状态。一次尝试另有会话 ID、开始与结束时间、结果、摘要或阻塞原因。这样 daemon 才能区分“工作者中途中断”“任务需要用户介入”和“某次尝试正常收尾”。[队列模型][queue-model]

- **管理 Agent 执行队列任务。** 它可以调用 `mark_task_complete(summary)` 或 `mark_task_blocked(reason)`，让调度器依据明确的结果推进。
- **用户给队列项指定 worker。** 如果没有要求 `review_before_advance`，该 worker 发出 `completed` 终态即可将任务项置为 `done`。其他异常终态可落为 `blocked`；如果配置了推进前审阅，交给管理 Agent 判定。
- **daemon 重启。** 启动对账会保留暂停队列。对其他队列中残留的运行任务，未关闭的 attempt 会被记为中断。累计第一次中断的任务回到队首重试，达到两次时转入 `blocked`。这样会留下可解释的失败记录，也避免同一条任务持续占用队首。

队列按项目维护自身的串行推进顺序，同一项目的其他会话仍可能并行工作。因此，不应把“处于同一项目”理解成所有文件修改天然串行。如果 Claude Code 和 Codex 同时参与一次修复，让一个负责写补丁、另一个限定在 review，比让两者同时重写同一个文件更容易归因。[任务收尾工具][queue-tools] · [worker 终态映射][queue-done] · [启动恢复][queue-reclaim]

<a id="runtime"></a>

## 7. 运行在哪里，权限和预算由谁控制

官方 v0.26.0 桌面安装包面向 **Apple Silicon、macOS 13 及以上**，以及 **Windows 10/11**。Workbench 在该版本仍标为 beta。daemon、项目文件和工作台在本机；使用托管模型或已登录的云端 CLI 时，模型请求会走对应提供方。运行本地控制平面与推理完全离线，是两项可以分别判断的属性。[官方安装与已知问题][release]

| 层面 | 该版本可以从源码确认的行为 | 使用时的含义 |
| --- | --- | --- |
| Orbital 自己的 shell | macOS 有 Seatbelt 路径，Windows 有低权限账户与 ACL 路径。普通新建项目 UI 的 Safe mode 初值为关闭 | 要判断命令权限，先看当前执行者、平台和这个项目的实际设置 |
| Linux 平台实现 | 工厂在 Linux 选择 `NullProvider`，报告 `isolation_method="none"` | 可以在 Linux 阅读或运行部分逻辑，不能由此推断项目提供 Linux 沙箱隔离 |
| 外部 CLI 的权限 | 会话直接固定到外部 worker 时，该 worker 使用自己的权限系统。前端也据此处理访问级别选择器 | Orbital 内置 shell 的配置无法替所有外部 CLI 作出权限承诺 |
| 项目用量与预算 | 项目 ledger 可归集多种用量。当前预算守卫用 `sources=["management"]` 计算触发额度，在相应模型调用或队列派发边界检查 | 工作台能展示某个 worker 的用量，与 Orbital 能按此计费数值停止该 worker，是两种能力 |
| 运行中发消息 | 发行说明记录 Claude Code 有实机验证；该次发行的 Codex、Pi 路径有测试覆盖 | 当某个 transport 声称支持同一 UI 功能时，应同时查看该能力的验证方式 |

这些边界与项目心智模型直接相关。“保留错误类型”可以作为文本被任何 worker 阅读；某条 shell 命令究竟以哪个用户运行、远端模型还剩多少配额、后台进程能否存活，则有各自的执行主体。[平台工厂][platform] · [macOS 实现][mac] · [Windows 实现][win] · [新项目默认值][safe-default] · [权限选择器][access] · [预算守卫][guard] · [用量账本][ledger]

<a id="infra"></a>

## 8. 放到 Agent Harness、Sandbox 和 Agentic RL 里怎么看

### 8.1 Harness 可以复用的设计

设计多个 CLI 共用的 Harness 时，可以把数据模型拆成三条查询。

| 下游要问的问题 | Orbital 的对应做法 | 工程收益 |
| --- | --- | --- |
| 项目到现在已经确定了什么？ | 项目记忆、长期指令、产物及其路径 | 新会话可以快速恢复背景，人能直接纠正过时结论 |
| 这次协作按什么顺序发生？ | 共享会话记录与 worker 生命周期事件 | 可以还原谁提出约束、谁发起委派、谁返回结果 |
| 某个 worker 上次实际收到了什么？ | 原生线程恢复记录、派发标记与接收方专属 recap | 支持换 Agent、断开后续跑，以及对交接遗漏的排查 |

三条查询的主语分别是项目、会话和 worker。若所有状态都装进一个 `messages[]`，实现分享很直接，要同时支持跨天冷启动、跨 CLI 交接和精确故障恢复就会越来越困难。Orbital 的工程取舍是保留多份可追溯数据，再根据接收方当下需要生成较小的视图。[共享历史与线程记录][session] · [会话交接][recap] · [模型输入组装][assemble]

### 8.2 项目记忆和 Sandbox checkpoint 分别恢复什么

沿用重试案例：Claude Code 在本机启动测试，留下代码、日志以及一个仍在运行的测试进程。Codex 从这些文件与对话里能知道“正在验证 goroutine 退出”，但这句话不足以在另一台机器恢复那个 goroutine。

| 需要恢复的对象 | Orbital 可以提供什么 | 平台仍需提供什么 |
| --- | --- | --- |
| 用户约束、设计理由、下一步 | 记忆文件、聊天记录、交接正文 | 在目标机器提供这些数据的同一版本 |
| 代码、测试、构建产物 | 同一工作区中可读取的真实文件 | 跨机器时可用版本控制、卷快照或制品存储搬运对应状态 |
| 活跃进程、进程内存、临时服务 | 可记录状态说明、命令和证据路径 | 能覆盖该状态的运行时快照，或者一套明确可重建它的步骤 |
| 模型或 CLI 的原生会话 | 首选恢复记录，条件不足时从可见历史重建工作背景 | 提供方实际支持的会话接口及所需原始数据 |

如果要做分支 rollout，最值得继承这个思路的地方，是把**项目记忆版本、执行环境快照、分支点之前的会话位置**分别记录。一条分支基于哪个补丁、哪个环境和哪一版约束开始，就可以分别说明。此处是将 Orbital 思路用于训练基础设施的设计推演。

### 8.3 交接文本、训练 trajectory 和 reward 应怎样衔接

交接追求的是让下一位工作者尽快干活；训练或严格评测则需要说清楚“策略在什么观测下选择了什么动作”。前面看到，recap 会过滤普通 tool 行、裁短可见历史，运行快照也可能落后于磁盘。直接导出收尾时的聊天和项目文件，无法精确重建该次 rollout 的每一个观测。

| 对训练有意义的数据 | 实际应该另外记录或核对什么 |
| --- | --- |
| 每个决策时刻的 observation | 实际传给模型的消息、当时注入的记忆快照、工具定义与上下文截断或压缩边界 |
| action 与环境反馈 | 具体 worker、模型版本、工具调用及返回值、退出原因与时间次序 |
| 环境复现 | 任务初态、工作区与环境版本、最终 diff，以及可重建运行条件的产物或快照 |
| 任务 reward | 可重复执行的测试、业务验收或独立 verifier 的结果与日志 |

例如 Codex 可以正常发出 `completed`，Orbital 因此将 review 项置为 `done`，但隐藏测试仍可能发现取消路径继续重试。前者表达“worker 已正常交付答复”，后者才测到本题要求的行为。另一个容易忽略的问题是跨 episode 污染：如果同一道题第二次运行时可以读取第一次解出的 `DECISIONS.md`，两次采样就不再拥有相同的初始观测。[worker 完成语义][queue-done] · [交接过滤规则][recap]

**怎样测出它到底帮了多少？** 一个可操作的评测设计，是固定环境、任务、模型版本与提交点，在同一可重复的中断位置交接，分别给新 worker 提供“工作区”“工作区 + 可见聊天”“工作区 + 聊天 + 项目记忆”。给三组相同的源文件与测试权限，然后同时比较隐藏测试通过率、对既有错误语义的遵守率、重复调查次数、额外输入成本和接手用时。这样能把“少读了多少”和“是否做对了”分别量化。该对照是研究建议，本文没有运行这一任务级评测。

<a id="lab"></a>

## 9. 复现实验：离线检查三条核心路径

下面直接调用固定提交里的 Python 实现。实验把磁盘写入限制在系统临时目录，只为会话压缩提供一个固定回复的摘要替身。它不需要启动桌面 UI、配置 API key 或登录任何 CLI。实测环境为 **Python 3.12.16、PyYAML 6.0.3**。

**准备**　在具备 Git 和 Python 3.12 的环境中，执行以下命令。首次获取仓库和安装 PyYAML 需要网络；后续运行脚本可以离线。在仓库根目录新建 `orbital_doc_repro.py`，粘贴下方完整代码。

```bash
git clone https://github.com/zqiren/Orbital.git
cd Orbital
git checkout --detach d004ffc34a329dfdfe570d2244a37ceeecb40ab0
python3.12 -m venv .venv
.venv/bin/python -m pip install PyYAML==6.0.3
```

**运行**　在 macOS 或 Linux 使用 `.venv/bin/python orbital_doc_repro.py`。在 Windows 中，创建环境时可用 `py -3.12 -m venv .venv`，之后用 `.venv\Scripts\python.exe` 代替示例里的 `.venv/bin/python`。

| 检查 | 对源码做的事情 | 断言检验的意义 |
| --- | --- | --- |
| `check_recap` | 向相同目标构建 fresh 与 resumed 两种文本，混入原始工具输出 | 新接手者和已看过旧任务的 worker 获得不同补发，普通工具输出被过滤 |
| `check_snapshot` | 在一次运行内直接改写磁盘，随后开始下一 run | 旧前缀保持一致、尾部提示变化、下一 run 采用更新 |
| `check_compaction` | 追加十轮调用与较长结果，再运行真实压缩代码 | 原文件字节保留、追加压缩标记、模型历史明显缩短 |

```python
import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from agent_os.agent import compaction
from agent_os.agent.context import ContextManager
from agent_os.agent.prompt_builder import Autonomy, PromptBuilder, PromptContext
from agent_os.agent.session import Session
from agent_os.agent.workspace_files import WorkspaceFileManager
from agent_os.daemon_v2.recap import build_recap


def check_recap():
    rows = [
        {"role": "user", "target": "codex", "content": "First assignment"},
        {"role": "system", "source": "daemon", "content": "Sent",
         "_meta": {"dispatch_id": "d1", "handle": "codex"}},
        {"role": "tool", "content": "Raw diagnostic"},
        {"role": "assistant", "source": "management", "content": "Later decision"},
    ]
    fresh = build_recap(rows, "codex", fresh=True)
    resumed = build_recap(rows, "codex", fresh=False)
    assert "First assignment" in fresh and "First assignment" not in resumed
    assert "Later decision" in fresh and "Later decision" in resumed
    assert "Raw diagnostic" not in fresh and "Raw diagnostic" not in resumed
    print("recap: fresh=first+later, resumed=later, tool output excluded")


def check_snapshot(root):
    ws = WorkspaceFileManager(root)
    ws.ensure_dir()
    session = Session.new("snapshot", root)
    session.append({"role": "user", "source": "user", "content": "Read state"})
    ctx = PromptContext(workspace=root, model="demo", autonomy=Autonomy.CHECK_IN,
                        enabled_agents=[], tool_names=["read"], os_type="linux",
                        datetime_now="2026-12-04T00:00:00Z")
    manager = ContextManager(session, PromptBuilder(root), ctx, workspace_files=ws)
    state = Path(root) / "orbital" / "PROJECT_STATE.md"
    state.write_text("# State\n- First fact\n", encoding="utf-8")
    manager.begin_run()
    manager.prepare()
    first = dict(manager.layer1_snapshot())["PROJECT_STATE.md"]
    state.write_text("# State\n- First fact\n- Second fact\n", encoding="utf-8")
    messages = manager.prepare()
    second = dict(manager.layer1_snapshot())["PROJECT_STATE.md"]
    assert first == second and "First fact" in first and "Second fact" not in second
    assert "[MEMORY SNAPSHOT]" in json.dumps(messages[-1], ensure_ascii=False)
    manager.begin_run()
    manager.prepare()
    assert "Second fact" in dict(manager.layer1_snapshot())["PROJECT_STATE.md"]
    print("snapshot: same run=frozen, drift notice=yes, next run=updated")


class FixedSummary:
    async def complete(self, messages, tools=None):
        return SimpleNamespace(text="Earlier files were read.", has_tool_calls=False)


def check_compaction(root):
    session = Session.new("compact", root)
    session.append({"role": "user", "source": "user", "content": "Read all files"})
    for i in range(10):
        call = {"id": f"t{i}", "type": "function",
                "function": {"name": "read", "arguments": json.dumps({"path": f"f{i}"})}}
        session.append({"role": "assistant", "source": "management",
                        "content": None, "tool_calls": [call]})
        session.append_tool_result(f"t{i}", f"file{i}:" + "x" * 4000)
    path = Path(session._filepath)
    before = path.read_bytes()
    asyncio.run(compaction.run(session, FixedSummary(), keep_tokens=3000))
    after = path.read_bytes()
    assert after.startswith(before) and json.loads(after.splitlines()[-1])["_compaction"]
    before_rows, after_rows = len(before.splitlines()), len(after.splitlines())
    view = session.get_model_messages()
    assert after_rows == before_rows + 1 and view[0]["content"] == "Earlier files were read."
    print(f"compaction: disk={before_rows}->{after_rows}, model_view={len(view)}, "
          "prior bytes preserved=yes")


if __name__ == "__main__":
    check_recap()
    with TemporaryDirectory() as root:
        check_snapshot(root)
        check_compaction(root)
```

**本次实际输出**

```text
recap: fresh=first+later, resumed=later, tool output excluded
snapshot: same run=frozen, drift notice=yes, next run=updated
compaction: disk=22->23, model_view=6, prior bytes preserved=yes
```

上面验证的是信息如何筛选、保存和投递。若想验证一个真实 CLI **会不会采用**交接的信息，可以在桌面端用同一 Go 仓库作第二层测试：让第一个 Agent 记录“保留原始错误语义”，中途换到另一个 CLI，观察它是否找到了已有测试、是否能指出约束的来源，最后直接运行能覆盖取消与错误匹配行为的测试。这个桌面步骤是复现实验的扩展，本文未以真实账号运行。

<a id="reading"></a>

## 10. 源码阅读路径

| 顺序 | 先带着这个问题读 | 起点 |
| --: | --- | --- |
| 1 | 一个会话怎样同时记录多个 worker 的原生线程？ | [Session][session]、[原生历史导入][import] |
| 2 | 已恢复线程与首次加入的 worker 分别收到什么？ | [build_recap][recap]、[覆盖交错消息的测试][recap-tests] |
| 3 | 管理模型看到的项目记忆和磁盘有何差异？ | [ContextManager][ctx]、[记忆注入视图][view] |
| 4 | 一个变更如何被记住、归档，或在下一次运行生效？ | [记录回合][record-run]、[记忆写入][on-write]、[Memory session][editor] |
| 5 | 窗口缩短时，磁盘证据怎样保留？ | [会话压缩][compact]、[get_model_messages][model-view] |
| 6 | CLI 间如何委派，谁有权再发起一次委派？ | [dispatch][dispatch]、[适配器清单][manifests]、[回送结果][worker-return] |
| 7 | 工作台何时显示完成，失败后如何恢复？ | [工作台提交入口][submit]、[队列状态][queue-model]、[队列恢复][queue-reclaim] |

读完整条路径后，可以用三个问题检查自己的理解：**它保存了什么原始证据？当前接收者实际看到了哪一部分？当系统显示完成时，谁验证了任务目标？** 在 Orbital 中，这三个答案分别来自存储、上下文组装与验收逻辑；将它们分开，也就能说明这个项目的工程价值和适用边界。

[repo]: https://github.com/zqiren/Orbital
[release]: https://github.com/zqiren/Orbital/releases/tag/v0.26.0
[tree]: https://github.com/zqiren/Orbital/tree/d004ffc34a329dfdfe570d2244a37ceeecb40ab0
[cache]: https://github.com/zqiren/Orbital/releases/tag/v0.4.2
[v25]: https://github.com/zqiren/Orbital/releases/tag/v0.25.0
[manifests]: https://github.com/zqiren/Orbital/tree/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agents/manifests
[page]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/context_page/page.py
[session]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/session.py
[beginrun]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/context.py#L537-L568
[app]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/api/app.py
[loop]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/loop.py#L1196-L1252
[route]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/api/routes/workbench.py#L734-L831
[routing]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/api/routes/workbench.py#L904-L959
[pin]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/agent_manager.py#L2339-L2376
[api-doc]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/docs/workbench-tasks-api.md
[submit]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/api/routes/workbench.py#L1152-L1206
[api-test]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/tests/unit/test_workbench_tasks_162.py#L191-L221
[recap]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/recap.py#L5-L49
[recap-tests]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/tests/unit/test_recap_shared_chat.py#L97-L213
[logptr]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/recap.py#L350-L433
[recap-budget]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/recap.py#L240-L348
[recap-bytes]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/tests/unit/test_recap_byte_budget_181.py
[paths]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/project_paths.py
[seeder]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/agent_md_seeder.py
[inherit]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/sub_agent_prompt.py#L89-L254
[import]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/onboarding/session_import.py
[import-scan]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/onboarding/import_scan.py#L5-L22
[record-run]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/loop.py#L2768-L2926
[record-gate]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/loop.py#L2486-L2518
[worker-record]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/agent_manager.py#L3080-L3136
[budgets]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/memory_entries.py#L63-L109
[window-budgets]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/memory_entries.py#L363-L390
[view]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/memory_entries.py#L1094-L1181
[state-archive]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/memory_entries.py#L1342-L1417
[on-write]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/memory_entries.py#L2308-L2426
[editor]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/memory_editor.py#L710-L808
[ctx]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/context.py#L28-L103
[assemble]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/context.py#L676-L739
[compact-threshold]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/context.py#L118-L163
[compact]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/compaction.py#L82-L182
[model-view]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/session.py#L1319-L1416
[dispatch]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/dispatch_tools.py
[dispatch-rule]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/dispatch_tools.py#L159-L191
[worker-return]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/agent_manager.py#L3298-L3324
[agy]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agents/manifests/antigravity.yaml#L11-L20
[pi]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agents/manifests/pi.yaml#L36-L54
[sam]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/daemon_v2/sub_agent_manager.py
[queue-model]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/queue/models.py
[queue-tools]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/agent/tools/queue_signals.py
[queue-done]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/queue/dispatcher.py#L996-L1065
[queue-reclaim]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/queue/dispatcher.py#L132-L191
[platform]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/platform/__init__.py
[mac]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/platform/macos/provider.py
[win]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/platform/windows/provider.py
[safe-default]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/web/src/components/CreateProject.tsx#L62-L75
[access]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/web/src/components/AccessLevelSelect.tsx#L5-L20
[guard]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/budget/guard.py#L115-L175
[ledger]: https://github.com/zqiren/Orbital/blob/d004ffc34a329dfdfe570d2244a37ceeecb40ab0/agent_os/budget/ledger.py#L5-L34
