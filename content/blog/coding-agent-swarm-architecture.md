---
title: 从任务分派到代码合并，图解七个 Coding Agent 协作项目
description: 用一次日期筛选漏数的故障，读懂七个项目如何组织通信、投递任务、处理抢单、隔离代码、验证合并、恢复会话和控制预算。
kind: article
lang: zh-CN
publishedAt: '2026-12-20'
topics:
  - agent-engineering
  - agent-infrastructure
sources:
  - label: gastownhall/gastown
    url: https://github.com/gastownhall/gastown/tree/c781c1204077a55db0f0a5413293d518ca69ee43
    revision: 'c781c1204077a55db0f0a5413293d518ca69ee43'
  - label: gastownhall/gascity
    url: https://github.com/gastownhall/gascity/tree/ceb401fc4e48e9f43960a6d7722cd67f6361fde2
    revision: 'ceb401fc4e48e9f43960a6d7722cd67f6361fde2'
  - label: Yeachan-Heo/oh-my-codex
    url: https://github.com/Yeachan-Heo/oh-my-codex/tree/b3891a535ce857b621e7b7fd52649b7bc70ab38f
    revision: 'b3891a535ce857b621e7b7fd52649b7bc70ab38f'
  - label: Yeachan-Heo/oh-my-claudecode
    url: https://github.com/Yeachan-Heo/oh-my-claudecode/tree/ae4e9e9886706334ba01f7602ce2fc56bbd62db7
    revision: 'ae4e9e9886706334ba01f7602ce2fc56bbd62db7'
  - label: OrchestratorInc/agent-orchestrator
    url: https://github.com/OrchestratorInc/agent-orchestrator/tree/3d4932e62c054103f8c55b604cc7200beb365bf7
    revision: '3d4932e62c054103f8c55b604cc7200beb365bf7'
  - label: paperclipai/paperclip
    url: https://github.com/paperclipai/paperclip/tree/b2e6b6373fc080b1b6c9619545baab3072b11985
    revision: 'b2e6b6373fc080b1b6c9619545baab3072b11985'
  - label: ruvnet/ruflo
    url: https://github.com/ruvnet/ruflo/tree/9c032d260830b225d9c75e995d664b1a8cdfe625
    revision: '9c032d260830b225d9c75e995d664b1a8cdfe625'
---

给搜索页加一个日期筛选。一个 Agent 改查询接口，一个改日期控件，第三个写端到端测试。三个 Agent 都交了代码，测试却发现，选中 5 月 1 日到 5 月 3 日，只能搜到前两天的记录。

接口把结束时间当作区间上界，前端把用户选中的最后一天零点传了过去。两个分支可以毫无冲突地合并，两个 Agent 也都能拿出通过的单元测试。第一次需要团队一起做的决定，发生在写代码之前。

下面用这个假想需求读七个开源项目。先看任务怎么拆，再跟踪一次投递、一次抢单和一次会话中断，最后回来查这条漏掉的记录。首尾两张图是案例的任务依赖和排查顺序，中间的图分别说明各项目的角色关系或一段具体实现。文中的失败场景是根据源码推演的，未做跨项目联调。

## 先画任务依赖，再决定开几个窗口

约定用户选的是本地日历日，界面包含首尾两天，接口接收左闭右开的区间。用户选到 5 月 3 日，前端就要把结束边界换算为当地 5 月 4 日零点。选定时区后再转成接口要求的时间格式。遇到夏令时切换，直接加 24 小时可能跨过当地午夜。

把这条约定写进任务 A。准备两条数据，一条在 3 日深夜，一条恰好在 4 日零点。验收时前者应出现，后者应排除。

```mermaid
flowchart TD
    A["A · 确定日期约定"]
    A --> B["B 接口"]
    A --> C["C 控件"]
    A --> D["D 测试"]
    B --> E["E · 组合验证"]
    C --> E
    D --> E
    E --> F{"只返回 3 日数据？"}
    F -->|是| G["允许合并"]
    F -->|否| H["核对请求与查询"]
```

图里的箭头表示后一个任务需要前一个任务的结果。D 可以提前写，E 必须等三个输入凑齐。假如只有两个执行者，B 和 C 先做，先空出来的执行者接 D。给 E 多开一个窗口，也无法让缺失的接口提前出现。

接下来要画另一张图。C 想问 B 一个问题，是否必须通过负责人转达？把 B 和 C 之间加上通信通道，会不会改变 E 的开始条件？

## Ruflo 让谁能直接联系谁

看 Ruflo 的 [TopologyManager](https://github.com/ruvnet/ruflo/blob/9c032d260830b225d9c75e995d664b1a8cdfe625/v3/@claude-flow/swarm/src/topology-manager.ts)。加入节点时，它先确定角色，再由 `calculateInitialConnections` 计算连接。假设负责人 Queen 先加入，其后依次加入接口、前端和测试三个执行者，连接上限足够容纳四个节点。

先看 Hierarchical。新 Worker 查找 Queen，四个节点形成 3 对邻居。

```mermaid
flowchart LR
    Q["Queen"] --- B["接口"]
    Q --- C["前端"]
    Q --- D["测试"]
```

再看 Mesh。新节点在这个版本的初始化路径中最多选取 10 个已有节点。四个节点可以两两相连，形成 6 对邻居。

```mermaid
flowchart TD
    L["负责人"] --- X["接口"]
    L --- Y["前端"]
    L --- Z["测试"]
    X --- Y
    X --- Z
    Y --- Z
```

这里的线只表示逻辑邻接。要是每对邻居都互相同步一次，后一种安排就要多处理一倍的交流。实际消息量还取决于发送策略。

假设消息通道按 Mesh 的邻接关系传递信息，前端和接口就可以直接讨论日期边界。问题是，两人私下改成“结束时间也包含在内”，测试仍按原约定写。**通信图解决了找谁谈，任务图决定哪些产物需要重新核对。** 我的做法是把修订写回 A，明确通知 B、C、D，再决定哪些结果可以复用。

## Oh My ClaudeCode 怎样把任务送进会话

先看执行者所在的地方。这里选 Oh My ClaudeCode 的 CLI Team 路径，以通过 tmux 直接发送提示的成功路径为例。tmux 的一个窗格可以运行一个独立的命令行 Agent。负责人需要把任务正文交给它，还要让正在等待输入的进程知道现在有活干。

```mermaid
sequenceDiagram
    participant L as Team Runtime
    participant I as Worker 收件箱
    participant P as tmux 窗格
    participant W as CLI Worker
    L->>P: 启动 Worker 并检查就绪情况
    L->>L: 入队并去重
    L->>I: 写入任务 C 的指令
    L->>P: 提示读取 inbox.md
    P->>W: 传入提示
    L->>L: 标记 notified
    W->>I: 读取具体任务
    W-->>L: 报告执行进度
```

[启动逻辑](https://github.com/Yeachan-Heo/oh-my-claudecode/blob/ae4e9e9886706334ba01f7602ce2fc56bbd62db7/src/team/runtime-v2.ts)中能看到两份不同的内容。大段指令放进 Worker 自己的 `inbox.md`，短提示告诉它从哪里读。启动时的关联键还带有 Worker、任务和本次启动尝试的标识。

沿着 [queueInboxInstruction](https://github.com/Yeachan-Heo/oh-my-claudecode/blob/ae4e9e9886706334ba01f7602ce2fc56bbd62db7/src/team/mcp-comm.ts) 往下读，可以看到入队和去重发生在写收件箱之前。碰到重复的待发请求，这次调用会提前返回。通知得到确认时，这个函数把请求标为 `notified`。

再读[投递队列](https://github.com/Yeachan-Heo/oh-my-claudecode/blob/ae4e9e9886706334ba01f7602ce2fc56bbd62db7/src/team/dispatch-queue.ts)，就能理解为什么界面上“已经发出”仍然值得追问。

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> notified
    pending --> failed
    notified --> delivered
    notified --> failed
```

图中是队列允许的状态迁移。一次启动通知可以停在 `notified`。即使到了 `delivered`，也不能据此勾掉任务 C。要是发送提示后窗格一直没动，先核对对应的收件箱、投递记录和 Worker 进度。直接再开一个 Worker，可能让两个 Worker 同时改日期控件。

## Oh My Codex 怎样处理两个 Worker 抢同一单

假设接口和前端几乎同时完成，两个 Worker 都看见 D 待领取。读到同一份待办列表很正常，关键在于谁能把领取结果写回去。

在 Oh My Codex 的 [tasks.ts](https://github.com/Yeachan-Heo/oh-my-codex/blob/b3891a535ce857b621e7b7fd52649b7bc70ab38f/src/team/state/tasks.ts) 中，`claimTask` 先检查依赖，取得任务锁后再读一次。下面只画两个 Worker 竞争同一条普通待办的路径。

```mermaid
sequenceDiagram
    participant B as 接口 Worker
    participant S as 任务状态
    participant C as 前端 Worker
    B->>S: 读到 D 可领取
    C->>S: 读到 D 可领取
    B->>S: 取得 D 的锁，复查依赖和状态
    S-->>B: 写入领取人，返回令牌和期限
    C->>S: 取得锁后重新读取 D
    S-->>C: 发现已有领取人，拒绝本次领取
    B->>S: 携带令牌申请完成 D
    S->>S: 校验状态、归属、令牌和期限
```

锁只保护这次读写。B 写测试可能花十几分钟，这期间靠租约记录谁有权推进任务。这个版本的初始租约是 15 分钟，并提供续租路径。提交状态变更时，如果令牌不匹配会遇到 `claim_conflict`，租约过期则可能得到 `lease_expired`。

想象 B 的电脑休眠，D 被重新分配，B 醒来后仍能保存本地文件。旧令牌会阻止它把新一轮任务标成完成，Git 却不会替任务系统检查令牌。接下来要解决两个问题，旧代码放在哪里，旧反馈还能不能继续用。

## Agent Orchestrator 怎样隔开代码并过滤过期反馈

Git worktree 让同一个仓库拥有多个独立的工作目录。以 Agent Orchestrator 的并行开发方式为例，B 和 C 各自在自己的分支上改文件，随后发起 Pull Request（PR），请求把变更合入目标分支。持续集成服务（CI）在相应版本上运行检查。

```mermaid
flowchart TD
    M["主会话"] --> B["接口 Worker"]
    M --> C["前端 Worker"]
    B --> WB["工作目录 B · 分支 B"]
    C --> WC["工作目录 C · 分支 C"]
    WB --> PB["接口 PR"]
    WC --> PC["前端 PR"]
    PB --> O["观察 CI、评审和合并状态"]
    PC --> O
    O --> L["Lifecycle Manager"]
    L --> N["向对应会话排队发送提醒"]
```

[Lifecycle Manager](https://github.com/OrchestratorInc/agent-orchestrator/blob/3d4932e62c054103f8c55b604cc7200beb365bf7/backend/internal/lifecycle/manager.go) 会根据 PR 的观察结果处理 CI 失败、评审意见和合并冲突等提醒。这里最容易忽略的是排队时间。假设 C 正在修日期转换，第一次 CI 失败时它还没结束当前轮次。等到可以接收提醒，第二次 CI 已经通过了。

```mermaid
sequenceDiagram
    participant O as PR 观察器
    participant S as 本地 PR 记录
    participant Q as Chat 队列
    participant C as 前端 Worker
    O->>S: 记录检查失败
    Q->>Q: 修复提醒排队
    O->>S: 更新为通过
    Q->>S: 发出前复核提醒依据
    alt 失败已经消失
        Q->>Q: 丢弃过期提醒
    else 仍需处理
        Q->>C: 发送修复提醒
    end
```

[QueuedNudgeStale](https://github.com/OrchestratorInc/agent-orchestrator/blob/3d4932e62c054103f8c55b604cc7200beb365bf7/backend/internal/lifecycle/nudge_revalidate.go) 在出队时查询已保存的 PR 事实。好处是发送消息不必等待远端服务，代价是复核结果受观察器刷新速度影响。排查一条多余的修复指令时，要对照 CI 变绿、本地记录更新和提醒发出三个时间点。

工作目录隔开了文件写入，两份 PR 也都有了各自的检查记录。开头那个漏掉 3 日数据的问题依然可能存在，因为还没有人测过两个分支放在一起的行为。

## Gas Town 由谁接手组合验证

[Gas Town 的角色设计](https://github.com/gastownhall/gastown/blob/c781c1204077a55db0f0a5413293d518ca69ee43/README.md)把两类故障交给不同的角色。一个开发者的会话卡住了，由 Witness 关注。几个开发者的改动放在一起过不了检查，走 Refinery 的合并队列。两条路径在 Worker 提交候选改动时交接。

```mermaid
flowchart TD
    U["开发者"] --> M["Mayor · 协调任务"]
    M --> T[("Beads · 持久化工作记录")]
    subgraph R["Rig · 一个项目"]
        P["Polecat · 执行开发任务"]
        W["Witness · 监控会话"] -.->|检查卡住或退出| P
        P -->|gt done| Q["合并请求队列"]
        Q --> F["Refinery · 组合验证"]
    end
    M -->|gt sling 分派| P
    P -.->|更新工作记录| T
    F -->|通过| G["目标分支"]
    F -.->|记录待返工项| T
```

上图选用 [gt done](https://github.com/gastownhall/gastown/blob/c781c1204077a55db0f0a5413293d518ca69ee43/internal/cmd/done.go) 提交合并请求的路径。本地合并策略或 `no_merge` 标志可以绕过队列。

再看 [Refinery 的批处理实现](https://github.com/gastownhall/gastown/blob/c781c1204077a55db0f0a5413293d518ca69ee43/internal/refinery/batch.go)。`AssembleBatch` 从就绪请求中组批，`ProcessBatch` 尝试把改动依次叠到目标分支上，区分叠加冲突和验证失败。批次检查失败时，可以按配置重试，再拆小批次定位问题。

```mermaid
flowchart TD
    A["挑选就绪的合并请求"] --> B["在目标分支上依次叠加"]
    B -->|冲突项| C["单独处理冲突"]
    B -->|至少两条| D{"批次检查通过？"}
    D -->|通过| E["复核并尝试推进目标分支"]
    D -->|失败| F{"启用重试且重建后通过？"}
    F -->|是| E
    F -->|仍失败或不重试| H["二分批次，缩小排查范围"]
    H -->|有可合并子集| V{"重建子集后检查通过？"}
    V -->|是| E
    V -->|否| X["中止本批合并"]
```

这张图描述函数内部的算法。全部候选都有冲突时，函数直接返回。若叠加后仅剩一条，就直接验证并尝试推送，跳过二分。这个版本的 Go 源码中，我只在[批处理测试](https://github.com/gastownhall/gastown/blob/c781c1204077a55db0f0a5413293d518ca69ee43/internal/refinery/batch_test.go)里找到 `ProcessBatch` 的直接调用，无法确认每次入队都会执行这套算法。

这里有个容易误判的结果。把接口和前端拆开后，两边各自都能通过，只有组合起来才漏掉 3 日的记录。此时单独追究哪个分支“有错”帮助有限。还要保留失败时的组合版本，在同一组数据上核对浏览器发出的参数与服务端生成的查询。

如果请求里已经是 3 日零点，那么错误发生在日期转换。如果请求传的是 4 日零点，数据库却丢了 3 日深夜的数据，就继续查接口的时区转换和比较运算。**合并队列能改变测试哪些版本，能否看见缺陷取决于检查项是否包含任务 E。** 这里假设团队已把边界测试接入批次检查。

## Gas City 在重启后怎样判断该启动谁

把故障时间往前挪一点。C 已经提交代码，尚未报告完成，管理进程就重启了。此时直接重发任务有两个风险，原会话可能还活着，原分支也可能已有可用的成果。

Gas Town 的角色说明有助于判断谁负责处理。Gas City 则把问题展开到运行时。Gas Town 官方提供了在 Gas City 中使用 Gastown pack 的路径。Pack 把角色和工作流程组织为可复用配置。下面只看 Gas City 如何决定会话的去留。

```mermaid
flowchart TD
    A["角色配置、工作需求"] --> D["计算期望会话集合"]
    S[("持久化会话记录")] --> D
    D --> R{"对照期望、记录与运行现场"}
    O["运行时观测"] --> R
    R -->|创建中且本次实例存活| K["接管已有实例"]
    R -->|缺失且允许启动| B["启动或重新拉起"]
    R -->|受限或暂不可用| H["暂缓并记录原因"]
    K --> T["下一轮重算期望并观察"]
    B --> T
    H --> T
    T -.-> O
```

[buildDesiredState](https://github.com/gastownhall/gascity/blob/ceb401fc4e48e9f43960a6d7722cd67f6361fde2/cmd/gc/build_desired_state.go) 根据配置等信息构造期望集合。使用持久化存储时，会话名可以从会话记录的 ID 派生。这样，控制器反复运行仍能指向同一个逻辑会话。[启动决策](https://github.com/gastownhall/gascity/blob/ceb401fc4e48e9f43960a6d7722cd67f6361fde2/cmd/gc/reconcile_arms_start.go)还区分接管、启动、心跳异常后重启，以及因隔离或运行环境异常而暂缓等情况。例如，`armAdopt` 要求记录仍处于创建中，重新检查也确认本次实例存活。仅凭窗格同名就接管，可能误用上一次启动的进程。

回到 C。先核对会话身份和实际进程，避免再开一个相同的执行者。随后查分支上最后一次提交和任务记录。若代码已经提交，就从复查日期转换开始。若只留下未提交的改动，就先核对原工作目录。这后半段是开发团队需要制定的恢复流程。一个重新活跃的会话本身无法证明改动已经保存。

## Paperclip 为什么还需要一次运行的身份

假设这套流程要每天执行，夜间自动处理积压的修复。前端 Agent 可以长期负责搜索页，昨晚的运行却可能已经结束。今天又收到同一张工单时，需要分清长期负责人、这一次执行和它能使用的预算。

```mermaid
flowchart TD
    A["Agent · 长期身份"] --> R["Heartbeat Run · 一次运行"]
    W["定时或事件唤醒"] --> R
    R --> B{"本次执行能否预留预算？"}
    B -->|获准| X["通过适配器进入执行"]
    B -->|未获准| H["拒绝本次派发"]
    X --> C["尝试 checkout 工单"]
    I[("Issue · 状态与归属")] --> C
    C -->|符合条件| D["登记本次领取，继续处理"]
    C -->|有冲突| E["核对现有领取与运行状态"]
```

图中选取一次执行中主动领取工单的情形。Paperclip 的 Heartbeat 可以触发一轮工作。这里的 checkout 是领取工单，和 Git 切换分支是两件事。

- [Heartbeat 服务](https://github.com/paperclipai/paperclip/blob/b2e6b6373fc080b1b6c9619545baab3072b11985/server/src/services/heartbeat.ts)在进入适配器执行前调用 `reserveRunBudget`。[预算预留](https://github.com/paperclipai/paperclip/blob/b2e6b6373fc080b1b6c9619545baab3072b11985/server/src/services/budget-reservations.ts)会计入未结束运行已占用的额度。可用额度不足时会抛出冲突错误。预留可能要等待记账锁，因此这段路径还把最后一次执行权检查放在等待之后。
- [Issue 服务](https://github.com/paperclipai/paperclip/blob/b2e6b6373fc080b1b6c9619545baab3072b11985/server/src/services/issues.ts)的 `checkout` 接收 Agent 身份、期望的工单状态和可选的 `checkoutRunId`。遇到领取冲突，先核对是哪一轮运行占用了工单。相同的 Agent 名称可以出现在多次运行里。

把它和 Oh My Codex 的租约放在一起看。前者能追问“这笔执行费用属于哪次运行、哪张工单由它领取”，后者能追问“此刻谁还能推进本地任务状态”。如果一个夜间任务持续花费预算却没有新提交，就从运行记录查到工单，再回到工作目录。只看 Agent 是否在线，很难分清它是在等待、重复处理，还是做了工作却没能交付。

## 遇到漏数，先查哪一层

第二天收到报告，日期筛选仍然漏数据。面对一排在线的 Agent，我会从用户能观察到的结果往回查。下图是排查顺序，方框中的项目提供对应的设计参考。

```mermaid
flowchart TD
    U["5 月 3 日深夜的数据消失"] --> A{"交付版本包含两边的改动？"}
    A -->|是| B["Gas Town · 复现批次测试"]
    B --> C["Ruflo · 找到应核对约定的参与者"]
    A -->|否| D["Agent Orchestrator · 核对分支和 PR"]
    D --> E{"缺失的改动有人在做吗？"}
    E -->|领取不清| F["Oh My Codex · 检查租约"]
    E -->|已派发无进度| G["Oh My ClaudeCode · 检查投递"]
    G --> H["Gas City · 核对会话与进程"]
    H --> I["Paperclip · 核对运行和预算"]
```

如果正在搭第一支 Coding Agent 团队，我建议按遇到的问题增加机制。下面每一行都给出一个可以实际检验的结果。

| 什么时候值得加 | 先读哪个实现 | 用什么场景验证 |
| --- | --- | --- |
| 两个人对接口约定理解不同 | Ruflo 的节点连接 | 改一次结束边界，检查所有受影响的参与者能否找到同一份约定 |
| 发出任务后一直没动静 | Oh My ClaudeCode 的投递队列 | 在通知前中断，区分已写入和已通知 |
| 多个 Worker 共享待办 | Oh My Codex 的领取锁与租约 | 两人同时领取 D，确认过期令牌无法提交完成状态 |
| 多个分支同时接受评审 | Agent Orchestrator 的提醒复核 | 让 CI 在消息排队期间恢复并更新本地记录，观察旧提醒是否仍会发出 |
| 分支各自通过，合并后失败 | Gas Town 的批次验证 | 组合 B、C、D，确认能捕获 3 日深夜那条记录的遗漏 |
| 管理进程需要反复重启 | Gas City 的会话协调 | 保留原 Worker 再重启管理进程，检查是否重复启动 |
| 团队开始无人值守地运行 | Paperclip 的运行与工单 | 追踪一次预算不足的派发，确认停在哪一步 |

对这个搜索需求，第一版我会保留一份日期约定、两个独立工作目录和一条组合测试。先让测试在错误版本上失败，再修正结束边界，确认同一条测试返回 3 日深夜的记录并排除 4 日零点的记录。做到这里，就有了衡量后续调度改动的基准。无论团队后来增加多少 Worker，验收条件始终可以复用。

如果想把上述检查落实到数据模型，可以接着读[多智能体编排器怎样在重试和重启后验收正确的版本？](../../research/multi-agent-orchestrator/)，重点看如何把一次执行、产物版本和验收记录关联起来。
