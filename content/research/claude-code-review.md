---
title: Claude Code 把审查交给机器后，哪些决定还需要人
description: 沿一条自动更新器改动读解 Claude Code 团队的审查、签核与发布流程，结合 X 原文六张图，追查自动审查如何收敛，以及团队如何衡量代价。
lang: zh-CN
archiveDate: '2026-10-26'
sourceDate: '2026-10-26'
publishedAt: '2026-12-01'
sources:
  - label: Addy Osmani · How the Claude Code team does code review（X 改写版）
    url: https://x.com/addyosmani/status/2114604912520921136
  - label: Claude 工程博客 · How the Claude Code team does code review（2026-10-15）
    url: https://claude.dev/blog/solving-code-review-at-anthropic/
  - label: Anthropic · Bringing Code Review to Claude Code（2026-03-09）
    url: https://claude.com/resources/articles/code-review
  - label: Anthropic · Redesigning source control at Anthropic
    url: https://www.anthropic.com/research/redesigning-source-control
  - label: Claude Code Docs · Code Review
    url: https://code.claude.com/docs/en/code-review
  - label: Claude Code Docs · Read and request reviews on a pull request
    url: https://code.claude.com/docs/en/code-review-pull-requests
  - label: Claude Code Docs · Customize Code Review
    url: https://code.claude.com/docs/en/code-review-customize
  - label: GitHub Docs · Managing a merge queue
    url: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue
---

假设你让 Claude 修正更新失败时的帮助说明。它改完文案，又顺手改了自动更新器的重试条件。拉取请求（PR）的标题仍写着「修正帮助说明」，但新版可能让用户在断网后反复重试。如果人工审查要等 PR 写完才开始，评审者既要发现这次改动超出了任务范围，又要琢磨重试逻辑会怎样出错。两种判断都集中在合并之前的最后一站。

Claude Code 团队把发现问题的工作移到了写代码、开 PR、合并和发布等阶段，同时按照改动的实际风险来分配人手。他们的目标是在回滚和事故率不升高的前提下，让大部分 PR 在合并前最多有一人介入，这个人可以是作者。团队把等待人审的时间与上线后修故障的人力都算在成本里。文章开头提到 Claude 编写了 Claude Code 自身约九成的代码，这是这套流程运行的背景。[博客的审查目标与人力指标][attention]

研究起点是 Addy Osmani 于 2026 年 10 月 26 日北京时间 14:27 发布的 X 长文。文末说明它改写自 10 月 15 日发布的同题工程博客，博客由 Osmani、Morgan Westlee Lunt 和 Qing Wang 合著。下文图 A 到图 F 均来自 10 月 26 日的 X 版。十月复盘用于核对团队内部的做法，2026 年 12 月 1 日核对的产品文档用于解释外部团队在 GitHub 上能看到什么。[X 原文][post] · [Claude 工程博客][original]

## 验证从开 PR 前开始

<figure class="source-figure">
  <a href="https://pbs.twimg.com/media/HVf9yKZbwAAQXG9?format=jpg&amp;name=orig" aria-label="查看图 A 原尺寸">
    <img src="https://pbs.twimg.com/media/HVf9yKZbwAAQXG9?format=jpg&amp;name=orig" width="1370" height="1236" loading="lazy" decoding="async" alt="一条改动从提交前验证出发，经过 PR 内的 CI、AI 审查、安全审查和人工签核，再经过合并队列、内部试用、分阶段发布以及故障处理。" />
  </a>
  <figcaption>图 A 把一条改动从作者本地跟到用户手里。图中 CI、AI 审查和安全审查处于同一个 PR 阶段，都可以给后续签核提供证据。<a href="https://x.com/addyosmani/status/2114604912520921136">10 月 26 日 X 原文</a></figcaption>
</figure>

在更新器的假设案例里，作者先写清预期。断网后最多重试几次，恢复连接时应进入哪个状态，重试用尽时显示什么。Claude 可以跑覆盖这些路径的测试并附输出。如果只是修改帮助页，验证可以缩小到文档构建和链接。证据来自这次实际运行的命令与结果。截图可以验证用户看到的提示，重试退出条件仍要用能走到该分支的测试核对。[博客的提交前验证][verify]

接着让一个没有参与实现的子代理检查代码差异，给它 PR 原来要解决的问题。这一遍可以问，改动是否超出了帮助文案的范围，改到重试逻辑时是否补了对应的验证。团队也把重复问题移回更早的位置。能写成静态检查的就改 lint 规则，项目约定写进 `CLAUDE.md`，审查才需要的判据写进 `REVIEW.md`。例如「改到重试条件时，指明哪个用例覆盖最后一次失败」可以成为审查判据，测试实际通过仍要看 CI。[博客的提交前验证][verify] · [Code Review 指引文件][guidance]

## 开 PR 后，三种检查各自留下什么

假设作者保留了重试逻辑，把第一版记为 A。评审代理会拿 PR 的目的和差异去读周边代码。几个代理各自找候选问题，另一组核验，确认后的发现才发布。团队把只涉及样式、诊断或整理的建议滤掉，给保留项标严重程度，并标出已存在的问题。假设 A 有一条关于退出条件的行内评论，先核对评论指向的路径、它依赖的输入与验证理由，再决定是修代码，还是说明已有保护条件并解决线程。[博客的 AI 审查流程][ai-review] · [产品的发现级别和处理方式][findings]

持续集成（CI）给的是执行记录。测试、类型检查和构建能直接指出哪条断言失败、哪个平台构建失败。在这个例子里，CI 可能跑过了正常更新和一次网络失败，但还缺连续失败的用例。审查代理可以从分支里找到这个风险，补过用例后还得再看执行结果。安全审查是另一项自动检查。团队内部，普通评审和安全审查中悬而未决的发现都会挡住合并，作者要修复，或记录理由并关闭对应线程。PR 模板还要求作者确认怎么测过、怎么撤回。[博客的安全审查与 CI][security]

<figure class="source-figure">
  <a href="https://pbs.twimg.com/media/HVf-M9yawAAIxYF?format=jpg&amp;name=orig" aria-label="查看图 B 原尺寸">
    <img src="https://pbs.twimg.com/media/HVf-M9yawAAIxYF?format=jpg&amp;name=orig" width="1370" height="930" loading="lazy" decoding="async" alt="提交前验证、CI、AI 审查、安全审查、人工签核、合并队列与功能开关各有盲点。穿过所有检查的问题仍可通过快速回滚处理。" />
  </a>
  <figcaption>图 B 用每层的缺口表示各项检查的覆盖边界。图上的路径用来理解漏检和兜底，缺口的大小与位置是示意。<a href="https://x.com/addyosmani/status/2114604912520921136">10 月 26 日 X 原文</a></figcaption>
</figure>

原文描述了团队内部的合并条件。外部团队可以在自己的 GitHub PR 上查看公开版 Code Review 的输出。公开版从代码差异和周边代码出发，产出行内评论、摘要与名为 **Claude Code Review** 的检查记录。Checks 页能看按严重程度排列的发现，也能看到 GitHub 没能挂到行内的项目。按产品文档，检查可用 `neutral`（中性）或 `skipped`（跳过）结项，GitHub 会把两者计作必需检查已满足。一个仍开放的发现是否挡住合并，要看仓库的对话解决规则或审批策略。因此即使合并框把 A 的必需检查视为已满足，维护者还得读发现详情和仓库的合并条件。[Code Review 工作方式][product] · [检查结果与线程规则][findings]

## 修改了更新器，为什么要重新签核

图 C 给出团队内部风险分级的起点。一条由受信任作者提交的纯帮助页改动，自动检查满足后可走零人工签核路径。保留更新器的代码差异时，图中给出的常见等级是中风险，对应一个人工名额。风险由改动内容决定。团队还用第二个分类器识别需要额外复核的 PR，维护者标记的敏感路径和 CI 工作流始终要求人参与。较宽松的路径只适用于信任名单内的作者。名单外的作者还需要另一位人员批准。代理写代码时，指挥它的人算一个人工名额。规则要求额外的人工名额时，必须由符合条件的人员签核。[博客的签核规则][approval]

<figure class="source-figure">
  <a href="https://pbs.twimg.com/media/HVf_D--bcAAPXY-?format=jpg&amp;name=orig" aria-label="查看图 C 原尺寸">
    <img src="https://pbs.twimg.com/media/HVf_D--bcAAPXY-?format=jpg&amp;name=orig" width="1324" height="562" loading="lazy" decoding="async" alt="团队的风险表列出零、一、两个基础人工签核名额。低风险举例为文档和文案，中风险包括常规产品改动与更新器等敏感区域，高风险包括最高风险代码和固定需要两人批准的少量路径。" />
  </a>
  <figcaption>图 C 是风险分级的基础表。读具体 PR 时还要加上路径规则、作者信任资格和额外复核。<a href="https://x.com/addyosmani/status/2114604912520921136">10 月 26 日 X 原文</a></figcaption>
</figure>

继续推演。代理提交 B，为连续失败补了测试，也修了重试上限。下一步先在 PR 时间线确认 B 的提交编号，在 Checks 页定位适用的 CI 和 Code Review 记录，再核对原评论是否已经解决。一次新推送是否触发重审取决于产品配置。有的推送虽然改变了提交编号，但相对目标分支增删的行相同，例如一次干净变基。公开版在某些条件下会沿用上次结果，检查标题会提示这一点。[产品的复审触发与结果保留][re-review]

假设评审者核对 B 后签了字，代理又推了 C，改动重试等待时间。团队的签核绑定到具体提交，系统无法确认可信的新提交会要求重新批准。此时要看仍有效的评审、C 的差异和 C 对应的验证。原文给出的人工工作也在这里体现。测试可以证明三次就停止，人要判断三次是否符合发布策略，以及故障时想让用户等待多久。[博客的签核有效期][approval] · [博客的人工职责][humans]

## 检查全绿之后，合并和发布怎样发现回归

假设 C 已获签核，并进入合并队列。另一个 PR 正好先进入队列，改了共用的网络错误分类器。两个 PR 各自的测试都可以通过，组合后却可能把某种失败当成可重试错误。GitHub 的合并队列会在目标分支最新版本和排在前面的改动之上测试这条 PR。用 GitHub Actions 做必需检查时，可在 `merge_group` 事件的运行记录中核对这次组合验证，PR 自己的测试记录对应的是另一份代码组合。[博客的合并与发布流程][release] · [GitHub 合并队列文档][queue]

再假设合并队列也通过，但内部试用发现失败次数异常。团队通常先通过功能开关向内部员工启用新行为，公开版先进入 `latest`，之后才到 `stable`。如果重试新逻辑受开关控制，作者和值班人员可以先关开关缩小影响，再判断要向前修还是回滚。对于开关覆盖不到的改动，得靠可执行的撤回路径。原文描述的团队复盘会追问哪个环节原本能发现问题，以及该新增用例、审查判据还是发布信号。当时仍靠作者和值班人员结合仪表盘识别回归。让事故率或回滚率触发自动收紧签核，还只是团队讨论的方向。[博客的检测与回滚一节][rollback] · [小改动如何明确责任][ownership]

## 一条 PR 为什么能反复审五十多轮

上面的更新器 PR 是推演。团队公开的实际例子是一条命令行工具 PR。审查代理发现问题，写代码的代理修复并提交，接着又触发评审，一夜来回五十多轮，最后由作者停下。团队用 `git blame` 回查审查器在多轮评审里指出的代码，发现其中约 59% 从第一轮审查时就已存在。第一次审查是这个数字的基线，其中有些行可能是该 PR 最初带来的。新评论可能指出真问题。如果作者把这些后来才发现的问题逐项纳入同一条 PR，修订就有机会不断触发新的审查。[X 原文][post] · [博客的重审复盘][convergence]

团队因此在三轮后提醒作者退一步重想方案，初期过后聚焦新差异，按问题类别给反馈，避免复报同一发现。旧问题另有夜间巡检。回到推演中的 B，如果它只改了退出条件，重审的核心就是这次修订引入或留下的风险。如果连续几版仍说不清失败时应进入什么状态，值得重想的是实现策略。图 E 的改进后数据里仍有达到五轮的 PR，三轮提醒是改变处理方式的节点。[博客的重审复盘][convergence]

这里有两份不同的差异。第一次全量看的是 PR 相对于目标分支改了什么，增量重审看的是上一次评审之后又改了什么。公开产品文档给了可复核的线索。自动重审的摘要可能列出由于范围或严重程度而省略的发现，手动用 `@claude review` 请求时则会重新检查整条 PR。把这两种方式用在不同目的上，才能同时控制重复劳动和覆盖面。[产品的重审范围说明][re-review-scope]

## 事故怎样进入评测，轮次数据能说明什么

让重审更快以前，团队得能观察是否漏了真的问题。Claude Code 团队把事故 PR、后续修复和回滚交给熟悉模块的工程师核对，标出真实缺陷及其位置，加入每日运行的评测集。改审查提示词、工具或模型时，修改要在同一套案例上重新打分。团队还记录人怎么处理评论，包括修复、驳回、说明是预期行为或认为不值得处理，并用已知干净的 PR 观察审查器会不会给出导致有害修改的建议。[博客的审查器评测][convergence]

<figure class="source-figure">
  <a href="https://pbs.twimg.com/media/HVf_nM4aIAAKyCq?format=jpg&amp;name=orig" aria-label="查看图 D 原尺寸">
    <img src="https://pbs.twimg.com/media/HVf_nM4aIAAKyCq?format=jpg&amp;name=orig" width="1370" height="584" loading="lazy" decoding="async" alt="事故和回滚经过专家核实后成为评测案例。审查器的提示词、工具或模型改动每次都用评测集衡量，得分改善时保留改动。" />
  </a>
  <figcaption>图 D 说明团队如何从事故里得到一条可重跑的评测记录。它能用来比较审查器对已知问题的表现，也提醒读者检查评测集覆盖了哪些缺陷。<a href="https://x.com/addyosmani/status/2114604912520921136">10 月 26 日 X 原文</a></figcaption>
</figure>

这套评测的价值在于能用同一批已知缺陷比较两版审查器。把上文的更新器案例代入，如果真实事故源于跨平台的重试路径，就要先核实是哪条改动、哪个运行条件和哪组后续证据解释了事故。只有一句「更新失败」不足以写成可评分的预期。团队规定先抓住真实缺陷、再减少审查轮次。历史案例提供了第一项的基线，线上事故和回滚则继续反馈新类型的问题。[博客的审查器评测][convergence]

<figure class="source-figure">
  <a href="https://pbs.twimg.com/media/HVgAB3aaYAApPEZ?format=jpg&amp;name=orig" aria-label="查看图 E 原尺寸">
    <img src="https://pbs.twimg.com/media/HVgAB3aaYAApPEZ?format=jpg&amp;name=orig" width="1370" height="698" loading="lazy" decoding="async" alt="调整重审方式后，内部 PR 一轮审查和修订后通过的比例从 65% 升到 78%，五轮及以上的比例从 8.9% 降到 1.5%，平均通过轮次从 2.08 降到 1.32。" />
  </a>
  <figcaption>图 E 是重审调整前后内部 PR 的对比。平均轮次和需要五轮及以上的占比都下降，样本量、统计窗口和逐项措施的效果未披露。<a href="https://x.com/addyosmani/status/2114604912520921136">10 月 26 日 X 原文</a></figcaption>
</figure>

文章引用的几组数字分别在回答改动量、评论覆盖和返工的问题。把它们放回各自的样本，才能判断作者实际报告了什么。

| 指标 | 样本与比较基线 | 能读出的结果 |
| --- | --- | --- |
| 日合入约 2,500 次 → 超过 30,000 次 | 2026 年 5 月和 9 月，Anthropic 单体仓库 | 说明公司层面的改动量增长。Claude Code 使用独立仓库。[源代码管理工程报告][monorepo] |
| 合并 PR 数增至两倍以上，回滚占比相对下降超过 40% | 2026 年 6 月到 9 月，Claude Code 代码库 | 吞吐与回滚占比同期改善。要比较回滚绝对次数需要原始计数，要归因于某一层需要对照。[博客开头][original] |
| 收到实质性评论的 PR 占比 16% → 54% | Anthropic 内部推广 Code Review 前后，2026 年 3 月公开预览公告已披露 | 说明更多 PR 收到了实质性反馈。估计缺陷召回率仍要知道实际缺陷总数。[3 月的产品公告][preview-launch] |
| 平均通过轮次 2.08 → 1.32，一轮审查和修订后通过 65% → 78%，五轮或以上 8.9% → 1.5% | 团队内部 PR，调整重审策略前后 | 说明平均轮次减少，需要多轮的比例下降。要量化省下多少人时，还需要评审等待、主动处理和发布后的记录。[博客的重审复盘][convergence] |

回滚率的分母随吞吐一起变动。假设一个月 100 条合并、回滚 10 条，另一个月 220 条合并、回滚 12 条，回滚占比会从 10% 到约 5.5%，相对下降约 45%。这是假设数字，用来说明为什么团队若想衡量实际修复工作，既要看合并后发生故障的比例，也要记录回滚次数、影响和人工处理时间。

## 逐行读代码减少以后，团队还怎样共享上下文

原文把判断产品方向、评审会被他人沿用的架构、检查高风险改动和验证证据留给人。回到开头的更新器，维护者可以在第一轮讨论就问，用户问题究竟是提示不清楚，还是更新策略本身不合理。如果只需要帮助信息，越早拆掉重试改动，越少让后面的层次为一个超出范围的方案忙碌。团队通常在开放频道讨论改动，让熟悉过去决策的人能及时介入，必要时重做方案或者关闭 PR。[博客的人工职责][humans] · [博客的方向调整案例][direction]

<figure class="source-figure">
  <a href="https://pbs.twimg.com/media/HVgAZymawAAx2IG?format=jpg&amp;name=orig" aria-label="查看图 F 原尺寸">
    <img src="https://pbs.twimg.com/media/HVgAZymawAAx2IG?format=jpg&amp;name=orig" width="3200" height="1800" loading="lazy" decoding="async" alt="团队成员提出 Claude Code 如何读取托管设置的问题，Claude 针对这部分代码生成讲解，也可以生成小型可视化材料，帮助成员理解即将修改的模块。" />
  </a>
  <figcaption>图 F 的例子是按需理解托管设置的读取路径。图中展示了团队的学习方式，原文称，当时团队还没有统一规定成员该怎么了解由代理审查的代码。<a href="https://x.com/addyosmani/status/2114604912520921136">10 月 26 日 X 原文</a></figcaption>
</figure>

按需讲解适合回答「这段代码现在怎么运作」。如果你要了解为什么放弃过某种重试策略，当前代码可能只留了结果。要回答过去的约束和决策，需要找当时的讨论、PR 或设计记录。对一个依赖日常人审培训新人的团队，我会把这种上下文获取也算进试点。可以记录新人能否找到负责模块的人、定位决策记录、独立解释一次改动的验证边界。[博客的团队上下文一节][context]

## 试点要记录哪一段时间

如果瓶颈确实在例行审查，可以从一个 CI 稳定、变更容易撤回的仓库开始，沿用现有人工审批。在同一仓库选规模和风险接近的两批 PR，对比沿用原流程和启用自动审查的表现。从 PR 标记为可审阅起，记录第一条可采取行动的评论何时出现、修复提交何时通过验证，以及何时开始和结束等待人工签核。PR 时间线、Checks 和审批记录可以用来比较这些阶段各自用时。要估计人实际投入了多少时间，还要另外记录审查和返工的工时。团队在原文中也记录了每条 PR 的人工批准数（中位数和第 95 百分位）、人工评论数与等待人工的时长。[博客的人力指标][attention] · [博客的采纳建议][adopt]

质量的一侧，用相同的合并后观察窗口核对每批改动的回滚、事故和人工修复。抽查自动审查未报问题的差异，并让已由维护者确认的历史缺陷跑一次评测。范围先保持小，例如只试文档和易撤回的改动，分别记录路径、准入规则和实际结果。只有在同类 PR 上观察到等待减少、缺陷发现与发布指标也达到团队事先认定的标准，才有依据考虑放宽签核。遇到像更新器这样回滚可能需要重新发版的改动，发布前的证据与人工责任仍然决定能放多宽。[博客的采纳建议][adopt]

如果要看后来发布的 Claude Ship 如何把反馈变成修订、再接进 GitHub 的审批条件，可以接着读 [Claude Ship 接手 PR 后，谁决定能否合并](../claude-ship/)。

[post]: https://x.com/addyosmani/status/2114604912520921136
[original]: https://claude.dev/blog/solving-code-review-at-anthropic/
[attention]: https://claude.dev/blog/solving-code-review-at-anthropic/#the-scarce-resource-human-time-and-attention
[verify]: https://claude.dev/blog/solving-code-review-at-anthropic/#1-the-work-is-verified-before-anyone-else-looks
[ai-review]: https://claude.dev/blog/solving-code-review-at-anthropic/#2-ai-review-on-every-pull-request
[security]: https://claude.dev/blog/solving-code-review-at-anthropic/#3-security-review-that-can-block
[approval]: https://claude.dev/blog/solving-code-review-at-anthropic/#5-human-approval-scaled-by-risk
[release]: https://claude.dev/blog/solving-code-review-at-anthropic/#6-merge-queue-flags-and-a-gradual-release
[rollback]: https://claude.dev/blog/solving-code-review-at-anthropic/#7-fast-detection-fast-rollback
[ownership]: https://claude.dev/blog/solving-code-review-at-anthropic/#you-land-it-you-own-it
[convergence]: https://claude.dev/blog/solving-code-review-at-anthropic/#how-we-make-the-reviewer-better
[humans]: https://claude.dev/blog/solving-code-review-at-anthropic/#where-humans-stay-in-the-loop
[direction]: https://claude.dev/blog/solving-code-review-at-anthropic/#when-we-change-direction
[context]: https://claude.dev/blog/solving-code-review-at-anthropic/#sharing-context-across-the-team
[adopt]: https://claude.dev/blog/solving-code-review-at-anthropic/#how-you-can-adopt-this-process
[monorepo]: https://www.anthropic.com/research/redesigning-source-control
[preview-launch]: https://claude.com/resources/articles/code-review#managing-the-review-bottleneck
[product]: https://code.claude.com/docs/en/code-review#how-reviews-work
[guidance]: https://code.claude.com/docs/en/code-review-customize#use-review-md-for-review-only-rules
[findings]: https://code.claude.com/docs/en/code-review-pull-requests#respond-to-findings
[re-review]: https://code.claude.com/docs/en/code-review-pull-requests#when-a-push-keeps-the-earlier-result
[re-review-scope]: https://code.claude.com/docs/en/code-review-pull-requests#what-a-later-review-covers
[queue]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue#configuring-continuous-integration-ci-workflows-for-merge-queues
