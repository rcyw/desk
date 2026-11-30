---
title: Graph Engineering 从单代理循环到可验证的并行工作流
description: 沿 codila 的五步教程拆解依赖、运行、复核、六种应用和验收规则，用 Claude Code 文档与 Bun 迁移记录核对规模、成本和适用条件。
lang: zh-CN
archiveDate: '2026-07-22'
sourceDate: '2026-07-21'
publishedAt: '2026-12-01'
sources:
  - label: codila · Graph Engineering
    url: https://x.com/0xCodila/status/2079597821511020996
    revision: '2026-07-21 UTC'
  - label: Graph Engineering · 全文镜像
    url: https://teapawt.net/0xCodila/article/2079597821511020996
  - label: codila · Loop Engineering
    url: https://x.com/0xCodila/status/2072329149520232639
  - label: Peter Steinberger · 关于 loops 与 graphs 的讨论
    url: https://x.com/steipete/status/2078277297791189132
  - label: Anthropic · Introducing dynamic workflows in Claude Code
    url: https://claude.com/resources/articles/introducing-dynamic-workflows-in-claude-code
  - label: Claude Code · Dynamic Workflows 发布记录
    url: https://github.com/anthropics/claude-code/releases/tag/v2.1.154
    revision: v2.1.154
  - label: Claude Code Docs · Dynamic workflows
    url: https://code.claude.com/docs/en/workflows
  - label: Claude Code 团队 · A harness for every task
    url: https://claude.dev/blog/a-harness-for-every-task-dynamic-workflows-in-claude-code/
  - label: Claude Code 团队 · How the Claude Code team thinks about verification
    url: https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/
  - label: Anthropic · Loop engineering
    url: https://claude.com/resources/articles/getting-started-with-loops
  - label: Anthropic · Building effective agents
    url: https://www.anthropic.com/research/building-effective-agents
  - label: Panickssery 等 · LLM Evaluators Recognize and Favor Their Own Generations
    url: https://arxiv.org/abs/2404.13076
  - label: Anthropic · How we built our multi-agent research system
    url: https://www.anthropic.com/research/multi-agent-research-system
  - label: Jarred Sumner · Rewriting Bun in Rust
    url: https://bun.com/blog/bun-in-rust
  - label: Anthropic · How to migrate your codebase with Claude Code
    url: https://claude.com/resources/articles/ai-code-migration
  - label: Bun · Rust 迁移合并提交
    url: https://github.com/oven-sh/bun/commit/23427dbc12fdcff30c23a96a3d6a66d62fdc091d
    revision: 23427db
  - label: Andrew Kelley · My Thoughts on the Bun Rust Rewrite
    url: https://andrewkelley.me/post/my-thoughts-bun-rust-rewrite.html
---

命令行工具发新版前，维护者要对照候选构建的帮助输出，检查 12 个子命令的文档。一个代理可以逐页核对，再写报告。这样做有两笔开销。检查 `export` 页得等到 `import` 页做完，尽管两页互不依赖。每页的帮助输出、疑点和交涉又都留在同一段对话里，最后要从越来越长的历史中找回每条证据。前一笔是排队时间，后一笔是主会话的上下文负担。换成并行分支后，汇总仍需等各页报状态，疑点也要复核，否则只会更快收到一份漏查的报告。

codila 在 2026 年 7 月 21 日（UTC）把这种工作设计称为 **Graph Engineering**。本文沿原文的五步教程追问一件事。把单代理循环接成图以后，哪些等待能消掉，哪些依赖、复核和验收决定最后能交付什么？这里的 12 页核对是贯穿全文的假设案例。Claude Code 的具体操作按 2026 年 12 月 1 日核对的文档说明，实际运行效果另看有记录的案例。[codila 原文镜像][article] · [Dynamic Workflows 发布公告][announcement]

## 从 Loop Engineering 到 Graph Engineering

codila 在 7 月 1 日的 Loop Engineering 前文讨论把一次请求变成可迭代的任务。代理先尝试，观察结果，再调整做法，直到满足停止条件。Claude Code 团队也用触发方式和停止条件来区分循环。同一个文档代理可以修一处示例、跑检查、读失败记录、再修一次。只要检查有可靠信号，循环就能节省维护者反复接手的时间。7 月 18 日 Peter Steinberger 把讨论引到图上，codila 接着写了这篇教程。图上的分支可以分别运行自己的循环，也可以安排另一条分支独立观察、检查执行结果。[Loop Engineering 前文][loop-article] · [Claude Code 团队对循环的定义][loops] · [Peter Steinberger 的帖子镜像][peter-mirror]

原文用客服工单说明单个循环可能往哪个方向偏。如果团队只奖励结单率，代理可能把工单关得很快，用户的问题却没有解决，满意度随之下降。古德哈特定律描述的就是指标变成目标后，可能失去作为衡量尺度的价值。在客服例子里，可以让处理环继续办工单，再让检查环独立抽样，核对同一问题是否复发。在文档例子里，检查环得知道页面是否真的核完，不能用报告里剩几条差异来代表质量。[codila 原文镜像][article] · [Anthropic 的评估与迭代模式][evaluation]

循环回答的是**一项工作失败之后怎么再试**。图回答的是**哪些工作可以同时开始、哪个结果必须先到、谁有权让结果进入下一步**。只给任务加更多代理会扩大处理量，也会扩大同一种判断错误。只有交接条件和复核证据一并设计，图才能改变结果的可靠性。[Anthropic 的工作流模式][patterns]

## 第一步 找出每一条依赖

图由节点和边构成。节点是有明确输入、输出的一项工作，比如对照 `export` 文档和它的帮助快照。边表示一项结果或条件是下一项工作的前提。原文让读者想象先总结一份文件，再查天气。天气查询用不上文件摘要，两项工作可以同时开始。若摘要是为了给后续译文提纲，翻译就得等摘要。原有的串行流程也是一种图，依赖贯穿全链时，上游阻塞会让后续工作一起等。[codila 原文镜像及依赖示意][article] · [Anthropic 的并行模式][patterns]

回到 12 页检查。维护者先锁定文档提交、候选构建和受检页面清单，保存每个子命令的 `--help` 输出，并记录构建标识和快照路径。之后各节点只读同一版输入，交回自己的页面、选项、证据位置与状态。每一页的候选差异一到就可以开始复核。报告节点需要所有页面的状态，包括完成、超时和待查。它如果只接收差异列表，一页未运行就会和一页通过长得一样。

识别依赖时还要看状态和资源。两个分支可能都需要改公共选项表，或同时写同一份报告。解决方式可以是各交一份补丁，再由一个节点归并。两个节点即使没直接连线，也可能经由第三个节点间接互相等待。共享模型配额、磁盘或其他外部资源时，调度也要为这些资源留容量。能否同时启动与是否值得同时启动，需要分别判断。

```mermaid
flowchart TD
  accTitle: 发布文档核对中哪些工作可以同时进行
  accDescr: 固定文档与帮助快照后，各页按同一流程独立核对。以 export 页为例，有候选差异时立即复核，缺证据时标为待查。集齐各页状态后才汇总。
  S["固定文档提交和帮助快照"] --> A["核对 export 页"]
  S --> B["其余各页独立核对与复核"]
  A --> R{"export 页的结果"}
  B -->|提交各页状态| F["集齐各页状态后汇总"]
  R -->|有候选差异| V["独立复核原始证据"]
  R -->|已完成且未发现差异| F
  R -->|超时或缺证据| U["标为待查"]
  V -->|有明确结论| F
  V -->|仍有分歧| U
  U --> F
```

可以用一笔假设账估算上限。假定每页都花 2 分钟，准备和汇总各花 1 分钟，没有复核、重试和启动损耗。串行运行是 26 分钟，4 个并发槽处理 3 批，理想时间是 8 分钟。如果最长的一条分支本身就需要 10 分钟，增加并发也得等它。估算实际提速时，把准备、复核和汇总计入依赖链，再找出耗时最长的**关键路径**。可用并发槽不足、启动开销和限流带来的额外等待还会拉长总用时。先量哪些页在等待，才能知道扩大并发会省下什么。

## 第二步 用 Claude Code 跑出第一张图

### 从手头的仓库开始，先限制任务规模

Claude Code 在 2026 年 5 月 28 日的 v2.1.154 引入 Dynamic Workflows，可以用 `claude --version` 核对本机版本。codila 当时列举 Max、Team 和 Enterprise 默认开启，Pro 可在 `/config` 打开 **Dynamic workflows**。现行文档列出所有付费计划、Anthropic API 和支持的第三方云平台，Pro 仍需开启该选项。原文从熟悉的真实仓库选一类文件做只读检查，先限制到最多 20 个文件。选熟悉的项目，维护者能凭已有行为判断报告有没有误报。限制当前批次，则能先看到每页检查和复核各花多少用量。[v2.1.154 发布记录][release] · [发布公告与套餐][announcement] · [当前文档][workflows]

按同样方式，12 页文档可以这样试跑。这里的输入路径使用维护者实际准备好的清单和构建记录，例子并未运行一个真实项目的检查。

1. **确定范围。** 在熟悉的仓库打开会话，准备候选构建与页面清单。首次只给 `export`、`import` 和第三个子命令的文档。核对选项是否可用、参数拼写与格式是否一致。每页交付文档位置、构建标识、候选差异和覆盖状态。
2. **请求工作流。** 在交互输入里明确要求使用 workflow，也可以用 `ultracode` 触发单次运行。请 Claude 逐页派发，另设复核代理读取原始资料，最后交一份报告，把没有核到的页面列出来。输入关键字会高亮，随后 Claude 根据任务写 JavaScript 脚本。CLI 的逐次审批界面会显示计划阶段，阅读范围、分发、复核和汇总后，选择 **Yes, run it**。提示频率取决于权限模式，节点工具仍按会话权限检查。[触发方式][invoke] · [审批与权限][approve]
3. **看单页如何交接。** 工作流在当前会话后台运行，前台可继续交互。在 `/workflows` 进入本次运行，按阶段展开代理，能看到它的任务、最近的工具调用和结果。例如找一条 `export` 差异，从检查节点跳回复核节点的原始证据，确认两者用的是同一个构建。还可通过进度视图暂停、恢复或停止运行。[进度视图][watch]
4. **读一份报告，回查本次脚本。** 会话拿到的是最终产物。先核对报告按输入清单逐页登记，再分别看实际完成和仍待查的页数。点开一条已确认差异，检查页面行号、命令和退出结果都可回查。再检查复核推翻的候选是否有理由，失败分支是否单列。文档说明，Claude Code 通常会把生成脚本保存到当前会话在 `~/.claude/projects/` 下的目录，请 Claude 给出脚本路径即可对照本次实际的分支和停止条件。[脚本与会话记录][runtime]

把候选构建、页面和快照路径代入后，可以这样提出请求。

> 请用 workflow 核对我列出的三页命令文档、指定的候选构建及其帮助快照。每页派一个代理，只读检查选项名、参数与文档示例。每条候选差异交给一个独立代理，从原始文档和同一构建重查证据。最后交一份报告，逐页写明覆盖状态，列出已确认差异、证据推翻的候选和缺证据的待查项。为每条结论保留页面行号与构建标识。范围以我提供的清单为准。

<figure class="source-figure">
  <a href="https://pbs.twimg.com/media/HNweGVPXYAE__QE.png" aria-label="查看 codila 的工作流示意原图">
    <img src="https://pbs.twimg.com/media/HNweGVPXYAE__QE.png" width="836" height="549" loading="lazy" decoding="async" alt="一条请求交给 JavaScript 编排脚本，脚本分发给多个代理，收集中间结果，向会话交回一份报告。" />
  </a>
  <figcaption>codila 在原文第二步用这张图表示分发和汇总。上面的请求把每个分支要交回的覆盖状态也列了出来。<a href="https://teapawt.net/0xCodila/article/2079597821511020996">图源 2026 年 7 月 21 日原文</a>，点图查看原尺寸。</figcaption>
</figure>

### 脚本如何分发、等待和保存结果

Claude Code 团队区分两种调度。`parallel()` 展开一批任务并等待其全部返回。`pipeline()` 让清单里的每项工作沿各自的阶段推进。文档核对用后者时，某页一有候选就可复核，其他页继续进行。最后再等待各页状态齐备。脚本负责分支、循环、传递结果和组织报告，实际读文件、运行命令交给子代理。可以用结构化输出约定每页必须返回标识、状态和证据。某次代理调用因中止或不可恢复的运行错误返回 `null` 时，`pipeline()` 会保留该结果位置。按原清单记下这一页的失败原因，再决定补跑或交回维护者。[Claude Code 团队的调度图与说明][harness] · [脚本及返回值][results]

主会话把中间结果让给脚本变量，省下的是交接时反复读整段过程的用量。生成脚本和最终汇总可能调用模型，每个工作节点也有自己的输入和输出。多个节点在相同模型、工具、工作目录等条件下可共享公共提示前缀的缓存，文档所述的短暂错峰是为了让后发节点读到该缓存。每页自己的材料、工具输出、复核和失败重试仍会占用预算。首批跑完，可以用 `/workflows` 的记录、会话用量或 API 用量把这些开销对回实际处理的页数。[运行机制][runtime] · [并行提示缓存][cache] · [费用说明][cost]

一次工作流累计上限是 **1,000 个子代理**，默认最多同时运行 **16 个**，可用 CPU 较少时还会下降。自 v2.1.269 起，可将 `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` 配为 1 至 256。原文标题用「1000+」形容规模，实际调度以单次运行的 1,000 个为硬上限。一次检查、一次复核分别启动代理就占两个名额，而单个代理又可能自己迭代数轮。以 16 个槽位跑 1,000 个等时任务，光分发就至少相当于 63 批。真实任务会边完成边腾出槽位，任务时间也有长有短。大范围逐文件迁移、整库检查和多视角检索适合分批铺开，质量和完成时间仍取决于分支交接与总预算。[Claude Code 的运行限制][limits]

第一次结果对得上后，在 `/workflows` 选中该运行按 `s` 保存，按 `Tab` 选择保存位置。个人目录 `~/.claude/workflows/` 可跨项目复用，项目目录 `.claude/workflows/` 可随仓库分享。保存后通过 `/<name>` 调用，脚本可从 `args` 读入新一轮的页面清单或研究问题。可以保留分发和复核方式，换成检查 JavaScript 异步操作的失败是否处理、筛出超过 100 行的函数，或者核查另一组命令的帮助。若用量增加而报告质量下降，应先调整任务的粒度以及复核触发条件。[保存与复用][save] · [传入新一轮输入][args] · [codila 原文镜像][article]

### 中断之后从哪里继续

暂停后可在 `/workflows` 按 `p` 恢复。停止后用同一脚本重新发起时，运行时按代理启动顺序重放，匹配的已完成结果可复用。遇到失败或提示变化后，后续代理可能重新运行，已完成的也可能被带上。文档还指出，代理停滞重启时会重新拿原提示，上一轮已写的文件和消耗的用量仍在。退出会话后，继续工作需要用原会话的记录重新发起。文档核对的只读分支便于补跑。写入型分支要记录已提交的产物和基准版本，重试前确认同一份补丁是否已经应用。[重放规则][replay] · [离开会话后的恢复][resume] · [停滞重启的副作用][stall]

## 第三步 两种会让并行放大错误的失效

### 执行者和复核者共享了同一种解释

假设 `export` 页还推荐 `--format json`，候选构建的帮助只列 `--output-format`。检查者可以报出「旧选项可能已移除」，也可能把自己的猜测说成事实。若复核者沿用第一段对话的判断经过，它更容易从猜测往下补理由。给复核节点一个新上下文，传入待查的主张、文档行号、构建标识和验收条件，让它独立打开文档与快照，并用同一候选构建运行无副作用的检查。如果旧选项仍是可用别名，这项候选应撤回。如果复核运行了旧构建，结论保持待查，补齐同版本证据后才可更新。通过的证据包含实际命令、执行状态以及能支持该结论的输出片段。[codila 的独立验证思路][article] · [Claude Code 团队的复核模式][harness]

隔离的是任务上下文。复核者仍可能因为相同模型、相同资料缺口或过于宽松的标准而犯同样的错。Panickssery 等在对模型生成摘要的实验中观察到，一些评估模型会偏好自己的输出。该实验让人有理由警惕模型自评，文档案例的正确与否则应回到指定构建上的实际行为。争议项可让维护者对照证据裁定，并保留原有的候选和复核记录，以便发现是哪一步看错。[模型自评偏好的实验][self-preference] · [Claude Code 团队的验收方法][verification]

### 分开推理的代理写进了同一个工作区

图里两个任务可以逻辑独立，却往同一个地方写。`export` 和 `import` 都引用同一张公共选项表。如果各自的代理都能随手编辑公共表，合并时可能覆盖刚写好的变更。如果代理共享 Git 工作区，全局操作还会让另一条分支看到文件突然变化。Bun 迁移第一次放大运行时就遇到了这种情况。并行代理在共享工作区先后操作暂存与重置，干扰了彼此的工作。团队限制影响整个工作区的操作，再将并行工作分给四个各有工作树的分片。工作树是同一 Git 仓库的独立检出目录，隔离日常文件与索引状态。按代理逐一建工作树还要计入整个仓库的磁盘成本。[Bun 的并行失败复盘][bun-false-starts]

本例在出报告前保持只读。如果后续要改文档，先指定每项修改在哪个目录或工作树发生、由谁归并、意见冲突时要看哪份证据。比如各代理交针对同一基准提交的补丁，公共选项表由归并节点统一更新。若两个补丁都改一个选项，从同一候选构建重查命令行为，解决冲突后在归并结果上重跑检查。还要给共享磁盘、命令进程和模型配额设合理并发。把工作树隔离以后，运行在同一台机器上的代理仍会争用这些资源。[Bun 的本地测试与资源隔离][bun-local-tests]

## 第四步 六种图各用在哪里

原文把同一套编排放进六个任务。它们会使用不同的扇出单位、核对证据和结束条件。一条合适的边可以是验证完成、补丁能合并、获得新来源，或一轮结束时发现数达到事先约定的停止条件。[codila 的六种应用][article] · [Claude Code 团队的工作流拓扑][harness]

1. **对同类文件做防御性审查。** 原文举的是鉴权覆盖检查。输入是维护者负责的代码和既定权限要求，各分支识别候选缺口，复核者比较代码与已有验证记录，维护者最后处理有证据的发现。我们的文档核对采用相同编排，每页独立读，候选逐条回查，最后按覆盖范围汇总。
2. **写有引文的研究报告。** Claude Code 内置 `/deep-research`。它按问题拆出检索角度，查找和交叉核对来源，再按主张汇总参考。它需要可用的 WebSearch。比如研究一个命令的行为改动，可以分别查发布记录、版本文档和代码测试。来源冲突时保留各自版本，核查节点因限流或错误没能打开来源时，结果属于未核实。给出反证需要另有材料支持。[内置 `/deep-research` 的运行方式][deep-research]
3. **并行迁移模块。** 先把可独立处理的文件或模块拆成批次。每项有明确旧接口、新接口和行为等价条件，由独立工作位置产出补丁，再经过测试。失败时用编译错误或测试日志返工，最后在合并后的版本运行跨模块检查。CLI 文档从旧选项格式迁到新格式时，也可以先分组修订，再把共用示例放在一起跑。
4. **按改动规模选择审查方式。** 对一个简单、局部的代码差异（diff），一次完整审查往往足够。对横跨多个组件的改动，可以先按风险和依赖划分，再由几个代理分别找可能的行为变化，回查候选并汇总。决定分多少支时除了文件数，还要看是否碰到同一个公共接口。它可能需要一轮贯穿所有分支的整体验证。[按改动分工及汇总的文档例子][review-example]
5. **周期性扫描生态变化。** 把同一套抓取发布记录、查证和去重流程保存起来，按名称复用，每轮用新时段和上一轮记录作为输入。举例来说，每周收集依赖的新版本和兼容性声明，先拿事件标识去重，再只把有可靠来源的变化加入本周报告。保存提供了可重跑的命令，周期触发需在运行环境另行设置。Claude Code 团队给出的会话内做法是结合 `/loop`。单次输入中的 `ultracode` 关键字有自己的交互触发范围。[可重复工作流与 `/loop`][harness] · [关键字适用范围][keyword]
6. **追查规模一开始未知的问题。** 多个代理按各自线索发现候选，拿本轮候选与已有记录对照，复核版本、去重，再把未覆盖的线索送入下一轮。codila 用连续两轮无新增作停止条件。实际还可给轮次或用量设置上限。需要区分一轮已完成且无新发现与若干分支因为限流或超时没完成。只有前者适合用来计数。文档核对如果起初没有完整命令清单，可以先从不同索引找出命令，再按已确认的清单进入逐页核对。[重复发现直到名单稳定的例子][discovery]

### Bun 实录 从三个文件到四个并行工作树

codila 用 Bun 的 Zig 到 Rust 迁移说明规模。Jarred Sumner 的复盘交代了为什么这件事可拆。原先的 Zig 代码有 535,496 行，口径排除注释。团队追求行为尽可能等价，沿用以 TypeScript 写成的测试套件，再先确定迁移规范 `PORTING.md` 与生命周期约定 `LIFETIMES.tsv`。在试跑的 3 个文件里，一位代理负责移植，两位在独立上下文复核，另一位应用反馈。随后才扩大到 1,448 个 Zig 文件。到合并时，公开仓库里还留着按文件路径生成迁移目标、逐项实现和复核、按复核结果修订的工作流脚本，可与试跑设计对照。[迁移的出发点与测试基础][bun-why] · [试跑记录][bun-trial] · [按文件编排脚本，第 134 至 194 行][bun-script]

复盘把约 50 个工作流分在准备、文件移植、修编译错误、跑通子命令、过测试和清理等阶段。光移植完文件，代码还跑不起来。下一阶段以 `cargo check` 的输出生成约 16,000 条错误的工作队列，按 crate，也就是 Rust 的编译单元，分给代理。编译器再决定哪一批工作能往下走。改动遇到上游 crate 的错误时，脚本会等待并重查。合并版本的脚本在连续三轮被上游挡住时返回阻塞。复盘还记到，代理一度用空实现来消除编译错误。这让编译信号改善，却丢掉了程序行为，Sumner 因此补上复核规则，之后再以实际子命令和测试验证。[工作流阶段与人工监控][bun-loops] · [编译错误队列][bun-compilation] · [等待和停止条件，第 56 至 86 行][bun-blocked-script]

峰值约 64 个代理来自 4 个同时运行的工作流，每个工作流有独立工作树和 16 个并发槽。11 天是从 2026 年 5 月 3 日开始到 5 月 14 日合入主分支的时段。期间使用的主要模型之一是预发布的 Claude Fable 5。按复盘披露，合并前共有约 59 亿未缓存输入 token、6.9 亿输出 token 和 720 亿缓存读取 token。token 是模型处理文本的计量单位。把这些用量按 API 标价换算约为 16.5 万美元，反映了该阶段的模型用量价，不包含人员、算力等所有项目成本。[Bun 的并发、时间与用量统计][bun-stats] · [合并提交][bun-commit]

<figure class="source-figure">
  <a href="https://assets.claude.com/1e6eaf73247b9ed6a2e2317b09b53321bcf3e5ee.png" aria-label="查看 Bun 迁移合并截图原尺寸">
    <img src="https://assets.claude.com/1e6eaf73247b9ed6a2e2317b09b53321bcf3e5ee.png" width="875" height="674" loading="lazy" decoding="async" alt="Bun Rust 迁移 PR #30412 的合并页面显示 2,188 个文件、1,009,257 行新增和 4,024 行删除。" />
  </a>
  <figcaption>Bun 的 Rust 迁移 PR #30412。右上角统计的是 Git 差异，包含这次合并的所有新增行。<a href="https://claude.com/resources/articles/ai-code-migration">图源 Anthropic 的迁移案例</a>，点图查看原尺寸。</figcaption>
</figure>

合并记录的约 101 万行是新增差异，原来约 53.5 万行 Zig 是去掉注释的源码统计。要验证迁移的行为效果，可以看合并前的 Buildkite 持续集成（CI）记录。PR 状态在合并前记录了构建 #54202 通过，Bun 的复盘展示六个平台的测试分组全绿。Sumner 仍手动核对测试确实执行了，跑了本地检查，并在过程中阅读产物和修订工作流。Zig 作者 Andrew Kelley 公开质疑既有测试能否为这种体量的改写提供足够把握。Bun 后续披露了 19 项已知回归，其中一项 React 热更新问题在发布构建里才显现，有单独的修复记录。测试通过支持的是受检行为，在未覆盖的构建方式和运行场景下还要继续核验。[合并前 CI 记录][bun-ci] · [测试回放及合并说明][bun-test-run] · [Kelley 的技术质疑][bun-critique] · [回归记录][bun-regressions] · [热更新修复 PR][bun-hmr-fix]

这份记录展示了人、脚本、并行代理和既有测试如何组成一次大迁移。11 天是一次开发周期，公开材料缺少同任务、同模型与同验收标准的串行对照。codila 导语用「10 倍」形容展开的规模，也没有给出对照基线。要找带对照的耗时记录，可以看 Anthropic 在 2025 年披露的 Claude Research 实现。团队将顺序检索改为同时启动 3 至 5 个子代理，且让各子代理并行调用多个工具，报告复杂查询的用时最多下降 90%。两项改动一同实施，材料也没有披露代表性样本的耗时分布，因此这个数字只说明该团队观察到的最大降幅。[codila 原文镜像][article] · [Anthropic Research 的用时记录][research-latency]

同一份报告还给出两种比较。在内部研究评估中，Opus 4 带 Sonnet 4 子代理的系统相对单代理 Opus 4 提升了 90.2%。该对照测的是完成研究任务的表现，两组的模型组合不同，文章也没有给出等用量的结果。团队另外发现多代理系统通常消耗约 15 倍普通聊天的 token。这项用量比较的基线是普通聊天。覆盖更多资料的系统可以更快结束，同时花更多用量，是否划算要回到同一项任务看最终质量和完成时间。[内部评估与用量口径][research-tokens]

## 第五步 固定工作流的验收依据

codila 提醒，图上的代理都认可一条结论时，仍要问谁实际触碰了证据。原文提出三项约束。测试要真的执行。复核要检查能支撑主张的原始材料。优化结果的节点不能顺手调整验收规则。在本例里，执行者和复核者都读同一候选构建，维护者确认要检查的页面与选项，把版本、范围、断言和未完成时的处置写进验收约定。[codila 关于验收的原文][article] · [Claude Code 团队如何保护验证规则][verification]

- **实际运行的测试。** 如果本轮要验证 `export --format json`，日志要含准确命令、构建标识、退出状态和实际输出，并注明结果是否符合预期。报告写「测试通过」之前，确认该用例在本轮执行过。一个链接或帮助截图可以证明某个文字出现过，是否还能使用旧选项则要查实际调用。
- **可独立核对的证据。** 复核者拿到问题位置与原始资料，按同一版本重查。结果可标为确认差异、证据推翻候选或待查。比如复核者找不到候选构建时，报告保留该页和缺失证据，等维护者补齐。存在异议时，先定位双方命令或构建哪里不同，再决定是否重跑。
- **固定的验收条件。** 例如维护者预先锁定 12 页清单、帮助快照和用例，内容代理只提交文档修改。即使某一页很难通过，修改者也无权将它从清单删去、跳过失败用例或把新构建结果和旧构建混用。如果确实要更新预期，由维护者独立审批并开启新一轮核对。

让两位代理互相验证，仍可能漏掉同样的错误。以文档修订为例，可把检查失败和输入位置交回指定分支，固定相同检查再跑。通过后归并。到重试上限仍失败就带证据交回维护者，报告保留未解决项。另有两种适合停止的情况。连续几轮没有推进，继续调用代理只会消耗用量。证据与输入版本改变，当前结果已不足以支持同一条结论，需要重设基准。[Anthropic 对循环停止条件的说明][loops] · [Claude Code 团队的验收方法][verification]

```mermaid
flowchart TD
  accTitle: 一项文档修订何时可以从分支进入归并
  accDescr: 维护者先固定输入和检查，分支提交修订后独立运行。通过才归并，有可处理的失败则返工，缺证据或达到上限时交回维护者。
  I["固定版本、用例与重试上限"] --> P["提交修订"]
  P --> G{"独立运行固定检查"}
  G -->|通过且证据齐备| M["归并，运行整体检查"]
  G -->|失败且可返工| P
  G -->|缺证据或达到上限| H["带记录交回维护者"]
```

## 哪些任务用简单循环就够了

原文列出四种应缩小编排的情况。这里只检查一页选项，起两个代理、生成脚本再汇总的固定开销可能比核对本身更长。若每一步都要人工批准，把阶段拆开，人签字后再开始下一轮。Claude Code 工作流运行中没有通用的阶段签核点，文档也建议把需要签核的阶段各自独立运行。如果还没弄清要找什么，例如不知道文档问题源于版本差异还是产品决策，先与一个代理查明问题和输入。若每步确实需要上一阶段的输出，例如必须等候选构建产出才有帮助快照，保留这条串行链。可以在其中某一步找到独立的分支，再局部展开。[codila 的适用边界][article] · [Claude Code 的运行限制][limits]

粗看任务规模容易选错方案。小改动的两个检查可能各有独立资料并且都很慢，值得同时进行。很大的项目也可能被单个集成测试、一次发布审批或一套共享写入资源制约，继续放更多代理只会让它们排队。决定是否把任务交给图，先找有多条独立工作可做的阶段，再确认下游能按可读的记录对齐版本和错误状态。[Anthropic 关于并行工作流的适用条件][patterns]

## 怎样验证这张图值不值得长期跑

用同一次发布的候选构建、12 页文档和预先核定的结果做对照。样本可包含曾经出现过的选项拼写错误、实际上仍有效的旧别名、缺少候选构建记录的页面，以及完全正确的页面。启动前冻结这些输入和规则。先用 3 页验证记录能否回查，再扩大到同一批 12 页。把三种运行方式给相同的期限与覆盖要求，区分两类问题。

| 运行方式 | 对照要回答的问题 |
| --- | --- |
| 一个代理逐页核对并汇总 | 当前做法的等待、模型用量和人工返工是多少 |
| 同一套检查与复核节点，逐页串行运行 | 增加独立复核与结构化交接后，多花了多少工作，避免了哪些错误 |
| 同一套检查与复核节点，开放并行 | 相同节点与证据口径下，改调度本身能省下多少时间 |

每次记录开始和报告可交付的时间，以及每页检查和复核的起止时间。这样能把准备、排队、单页处理、最后汇总拆开看。再记代理调用和重试次数、用量、人工复核分钟数。以维护者的事前标注核对报告，比较真差异有多少留到了终稿、候选中误报有多少经证据撤回、哪些真差异在复核或汇总时消失，以及哪些页面根本没查齐。尽量重复运行，保持模型、权限、输入版本和预算一致，另记缓存是否已热，避免把偶然一次缓存命中当成调度收益。

如果并行版更快，真差异的检出率、误报数和待查页数与串行版相当或更好，且用量与人工复核在预算内，再提高并发或扩大清单。若最慢的是共享测试或一次审批，先量这一个节点。若真差异在复核环节被漏掉，调整证据和验收条件再测。实际使用时值得保留的正是这三个决策。独立分支在哪里展开，什么证明能让结果往下走，哪些检查规则应由维护者固定。[Agent Team 的上下文与交接成本](../../blog/agent-team-context-cost/)

## 来源与归档

原帖标注 2026 年 7 月 21 日，时间为 16:02 UTC，对应北京时间 7 月 22 日 00:02，本篇按上海日期归档。原帖页面未能直接读取，正文依据公开全文镜像核对。[X 原帖][original] · [全文镜像][article] · [发帖时间镜像][timestamp]

[original]: https://x.com/0xCodila/status/2079597821511020996
[article]: https://teapawt.net/0xCodila/article/2079597821511020996
[timestamp]: https://teapawt.net/0xCodila/status/2079597821511020996
[loop-article]: https://x.com/0xCodila/status/2072329149520232639
[peter-mirror]: https://teapawt.net/steipete/status/2078277297791189132
[loops]: https://claude.com/resources/articles/getting-started-with-loops
[patterns]: https://www.anthropic.com/research/building-effective-agents#workflow-parallelization
[evaluation]: https://www.anthropic.com/research/building-effective-agents#workflow-evaluator-optimizer
[release]: https://code.claude.com/docs/en/changelog#2-1-154
[announcement]: https://claude.com/resources/articles/introducing-dynamic-workflows-in-claude-code
[workflows]: https://code.claude.com/docs/en/workflows
[harness]: https://claude.dev/blog/a-harness-for-every-task-dynamic-workflows-in-claude-code/
[verification]: https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/
[invoke]: https://code.claude.com/docs/en/workflows#ask-for-a-workflow-in-your-prompt
[approve]: https://code.claude.com/docs/en/workflows#approve-the-plan-before-it-runs
[watch]: https://code.claude.com/docs/en/workflows#watch-the-run
[runtime]: https://code.claude.com/docs/en/workflows#how-a-workflow-runs
[results]: https://code.claude.com/docs/en/workflows#what-the-saved-script-looks-like
[cache]: https://code.claude.com/docs/en/workflows#prompt-caching-in-a-fan-out
[cost]: https://code.claude.com/docs/en/workflows#cost
[limits]: https://code.claude.com/docs/en/workflows#behavior-and-limits
[save]: https://code.claude.com/docs/en/workflows#save-the-workflow-for-reuse
[args]: https://code.claude.com/docs/en/workflows#pass-input-to-a-saved-workflow
[replay]: https://code.claude.com/docs/en/workflows#which-agents-run-again
[resume]: https://code.claude.com/docs/en/workflows#resume-after-you-leave-the-session
[stall]: https://code.claude.com/docs/en/workflows#when-an-agent-stalls-and-restarts
[deep-research]: https://code.claude.com/docs/en/workflows#run-a-bundled-workflow
[review-example]: https://code.claude.com/docs/en/workflows#review-every-changed-file-and-write-one-summary
[keyword]: https://code.claude.com/docs/en/workflows#where-the-keyword-works
[discovery]: https://code.claude.com/docs/en/workflows#find-issues-until-the-list-stops-growing
[self-preference]: https://arxiv.org/abs/2404.13076
[bun-why]: https://bun.com/blog/bun-in-rust#why-rust
[bun-trial]: https://bun.com/blog/bun-in-rust#trial-run
[bun-loops]: https://bun.com/blog/bun-in-rust#loops-that-write-review-code
[bun-false-starts]: https://bun.com/blog/bun-in-rust#false-starts
[bun-script]: https://raw.githubusercontent.com/oven-sh/bun/23427dbc12fdcff30c23a96a3d6a66d62fdc091d/.claude/workflows/phase-a-port.workflow.js
[bun-compilation]: https://bun.com/blog/bun-in-rust#compiler-errors-as-a-work-queue
[bun-blocked-script]: https://raw.githubusercontent.com/oven-sh/bun/23427dbc12fdcff30c23a96a3d6a66d62fdc091d/.claude/workflows/phase-d-crate-shard.workflow.js
[bun-local-tests]: https://bun.com/blog/bun-in-rust#get-the-test-suite-passing-locally
[bun-stats]: https://bun.com/blog/bun-in-rust#stats
[bun-commit]: https://github.com/oven-sh/bun/commit/23427dbc12fdcff30c23a96a3d6a66d62fdc091d
[bun-ci]: https://github.com/oven-sh/bun/pull/30412#issuecomment-4410229313
[bun-test-run]: https://bun.com/blog/bun-in-rust#get-the-test-suite-passing-in-ci
[bun-critique]: https://andrewkelley.me/post/my-thoughts-bun-rust-rewrite.html
[bun-regressions]: https://bun.com/blog/bun-in-rust#porting-mistakes
[bun-hmr-fix]: https://github.com/oven-sh/bun/pull/30977
[research-latency]: https://www.anthropic.com/research/multi-agent-research-system#prompt-engineering-and-evaluations-for-research-agents
[research-tokens]: https://www.anthropic.com/research/multi-agent-research-system#benefits-of-a-multi-agent-system
