---
title: Claude Ship 接手 PR 后，谁决定能否合并
description: 从一次配置解析改动出发，追踪 PR 如何经过审查、修订和签核，看看 Claude Ship 能省下哪段等待，以及团队该怎样验证效果。
lang: zh-CN
archiveDate: '2026-11-24'
sourceDate: '2026-11-23'
publishedAt: '2026-12-01'
sources:
  - label: Anthropic · Introducing Claude Ship
    url: https://claude.com/resources/articles/introducing-claude-ship
  - label: ClaudeDevs · 发布帖
    url: https://x.com/ClaudeDevs/status/2124959436640858475
  - label: Claude Code Docs · Claude Ship
    url: https://code.claude.com/docs/en/claude-ship
  - label: Claude Code Docs · Code Review
    url: https://code.claude.com/docs/en/code-review
  - label: Claude Code Docs · Set up Code Review
    url: https://code.claude.com/docs/en/code-review-setup
  - label: Claude Code Docs · PR Steward
    url: https://code.claude.com/docs/en/pr-steward
  - label: Claude Code Docs · Work with PR Steward on a pull request
    url: https://code.claude.com/docs/en/pr-steward-pull-requests
  - label: Claude Code Docs · Claude Approvals
    url: https://code.claude.com/docs/en/approvals
  - label: Claude Code Docs · Claude Approvals policy file reference
    url: https://code.claude.com/docs/en/approvals-policy
  - label: Claude Code Docs · Claude Approvals and your GitHub rules
    url: https://code.claude.com/docs/en/approvals-github-rules
  - label: Claude Code Docs · Get a pull request ready with /ship and /steward
    url: https://code.claude.com/docs/en/ship-command
  - label: GitHub Docs · About protected branches
    url: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
  - label: GitHub Docs · Troubleshooting required status checks
    url: https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks
  - label: Claude Code 团队 · How the Claude Code team does code review
    url: https://claude.dev/blog/solving-code-review-at-anthropic/
---

早上你提交一个 GitHub 拉取请求（PR），让程序在读到空配置时明确报错。你开始做下一件事，持续集成（CI）却报告旧的默认值仍然会生效。过一会儿，评审又指出只含空格的配置也会漏过检查。两个问题都能写成测试，修起来可能只要几分钟。PR 却要等到你有空、重新读过上下文、推送修订，再跑一轮检查。即使检查全过了，代码所有者可能还没开始审阅。

Claude Ship 主要接手的是 **反馈出现到下一版修订提交之间的工作**。原有的 Code Review 把问题写到 PR 上，新增的 PR Steward 尝试把可处理的反馈变成提交，Claude Approvals 则按仓库策略指出还欠哪些签核，以及 Claude 在哪里可以批准。每一次新提交都会改变接下来要核对的内容，GitHub 依据目标分支规则判断何时可以合并。下文用这条假设的配置 PR 逐步推演。产品行为依据截至 2026 年 11 月 30 日核对的公开资料。[Anthropic 发布公告][launch] · [Claude Ship 文档][overview]

## PR 打开以后，时间花在哪里

一次返工通常经历四件事。CI 或评审先发现问题，作者接手并定位原因，修订提交触发后续检查，最后由符合条件的人完成签核。CI 的运行时间可以从日志里看到。两次活动之间的空档也很重要，比如测试已经失败但没人接手，或修订已经就绪但评审者还没回来。把这两段时间分开，才能判断哪一段值得交给 Agent。

配置 PR 正好有两种可以区分的工作。修复空输入是一个可复现的行为问题，测试能告诉 Steward 修订有没有生效。决定这种输入应该报错，还是应该沿用历史默认值，是兼容性取舍，需要维护者给出预期。Claude Ship 对前一类工作有直接的施力点。后一类工作的进展取决于团队能否把意图说清楚。Anthropic 的发布案例也保留了这一分工。在一次 Analytics API 文档修正中，团队报告由 Agent 开 PR，Code Review 完成审查，文档审阅者签核后才合并。[Anthropic 发布公告][launch]

## 从提交 A 到提交 B

### 提交 A 出现两类反馈

假设仓库约定空字符串和只含空白的配置都应返回明确错误。提交 A 改了 `packages/config/src/parse.ts` 和对应测试。在这个推演里，CI 的失败日志显示空字符串仍走默认值分支，Code Review 的行内评论则指出只含空白的输入也会绕过校验。复核时，可以用日志确认用例和实际结果，用行内评论定位相关的代码路径。[Code Review 的工作方式][review]

一个容易误读的界面信号是 **Claude Code Review** 检查已完成。这个检查用来发布审查结果，里面仍可能有重要发现。要知道 Claude 看到了什么，要打开检查详情或行内评论。后面审批策略里的 `claude/code_review = pass` 是策略读取的审查结果，和看见 GitHub 检查已完成是两回事。[Code Review 的检查详情][review] · [审批策略示例][policy]

### Steward 把反馈变成一条新提交

当 Steward 在这条 PR 上运行时，它可以尝试处理改动范围内的 CI 故障、Code Review 标为 **Important** 的发现，以及明确、局部的人类评审意见。按本例给定的输入约定，它可以在解析入口拦住两种输入，保留已经失败的空字符串用例，再补一条纯空白用例。它把修订推到 PR 分支，记新提交为 B。Steward 的进度评论会交代改动和提交编号，维护者可以对照差异审阅，必要时先停下 Steward，再撤销对应提交。[PR Steward 处理范围][steward] · [推送记录与撤销流程][steward-pr]

此时要切到 B 看结果。GitHub 要求适用的必需检查在最新提交上满足条件，PR 的检查框会说明当前看的是分支头提交还是测试合并提交。Code Review 是否重跑则看仓库配置，例如每次推送审查或按需请求，以及 Approvals 策略对触发的影响。如果 B 再次暴露同一个故障，先读新日志和这次推送的差异，判断是修订没覆盖根因，还是用例的预期需要作者或维护者澄清。[GitHub 必需检查说明][checks] · [Code Review 触发方式][review-setup] · [Claude Approvals 对自动审查的影响][approvals]

<figure class="source-figure">
  <a href="https://assets.claude.com/2a72b687af32e0d798bd2859b12576be1f607f13.png" aria-label="查看 Claude Ship 流程图原尺寸">
    <img src="https://assets.claude.com/2a72b687af32e0d798bd2859b12576be1f607f13.png" width="3000" height="1530" loading="lazy" decoding="async" alt="Code Review 提出发现，PR Steward 两次推送修订，新提交通过审查后由 Claude Approvals 按策略审批。" />
  </a>
  <figcaption>图里的虚线每落到修订一行，就有新提交进入下一轮审查。上面的例子只推演了 A 到 B 一次，真实的 PR 可能多走几轮。<a href="https://claude.com/resources/articles/introducing-claude-ship">图源 Anthropic 发布公告</a>，点图查看原尺寸。</figcaption>
</figure>

## B 的 CI 通过后，还缺谁的签核

现在假设 B 的测试已通过。仓库为目标分支设置了必需的 CI 和 **Claude Approvals** 检查，以及至少一条批准评审。仓库还通过 `CODEOWNERS` 指定了 `packages/config/src/` 的代码所有者，并在 GitHub 启用了代码所有者必审。此时 PR 页面会出现三个不同问题，各有各的记录可查。[GitHub 分支保护][github] · [Claude Approvals 与 GitHub 规则][rules]

- **这个版本验证过了吗？** 看 CI 对适用提交的运行及结果。一次通过能说明现有用例通过，测试覆盖了哪些行为仍得回看日志和差异。[GitHub 必需检查说明][checks]
- **这条 PR 满足团队写下的审批策略了吗？** Claude Approvals 从默认分支读取 `.claude/approvals.yml`，按改动路径和规则条件做判断。多项规则同时适用时，审批取更严格的结果，各规则的人数要求都要满足。启用执行模式并让 GitHub 把该检查设为必需，策略的结果才会约束合并。[审批策略参考][policy] · [Claude Approvals 与 GitHub 规则][rules]
- **GitHub 要求的评审都拿到了吗？** 策略允许时，Claude 可以另发一条批准评审，GitHub 有可能把这条机器人评审计作一条通用批准。GitHub 自己要求的代码所有者评审仍按仓库的 CODEOWNERS 和分支规则核对。策略里的 `seats` 也有自己的计数口径，符合条件的 PR 作者可能直接占一个普通名额。如果团队要做独立复核，策略应明确排除作者，验证实际需要谁签字。[Claude Approvals 如何计数][policy] · [Claude Approvals 与 GitHub 规则][rules]

```mermaid
flowchart TD
  accTitle: GitHub 如何判断提交 B 可以合并
  accDescr: 从提交 B 出发，先查看 CI 和审批策略等必需检查，再查看批准评审。两类条件都齐全时可合并。
  B["提交 B"] --> C["核对必需检查"]
  C --> R["核对必需评审"]
  R --> M["条件齐全才可合并"]
```

拿 B 和一个测试专用 PR 做对照。在测试专用 PR 中，假设相关策略允许在 Code Review 通过且席位满足时由 Claude 批准，也没有代码所有者必审。CI 和审批检查通过后，若 GitHub 把 Claude 的评审计作所需批准，这条 PR 就可进入合并。在原来的 B 中，改动触碰了配置源码。即使 Claude Approvals 已显示通过，GitHub 仍会等对应代码所有者。仓库是在批准评审里满足了这个条件之后，才会让有权限的维护者合并，或在已开启自动合并的情况下交由 GitHub 完成。[Claude Approvals 与 GitHub 规则][rules] · [GitHub 分支保护][github]

<figure class="source-figure">
  <a href="https://assets.claude.com/635a1675ea125007f1d5f686db25959d8485d5fc.png" aria-label="查看 Claude Approvals 示例原尺寸">
    <img src="https://assets.claude.com/635a1675ea125007f1d5f686db25959d8485d5fc.png" width="3000" height="2664" loading="lazy" decoding="async" alt="Anthropic 的 GitHub PR 示例展示 Claude Approvals 判定该 PR 满足审批策略。" />
  </a>
  <figcaption>这是 Anthropic 提供的策略通过示例。读真实 PR 时，要把这个审批结果和该仓库的必需 CI、代码所有者评审一起核对。<a href="https://claude.com/resources/articles/introducing-claude-ship">图源 Anthropic 发布公告</a>，点图查看原尺寸。</figcaption>
</figure>

假如代码所有者已审过 B，Steward 随后又推了 C，团队还要检查这个签核是否仍有效。如果 GitHub 配置为新提交改变差异时撤销旧批准，或要求最近一次可审阅的推送得到批准，就按相应规则重审。日常定位卡点，可以依次确认最新提交、缺失的必需检查、仍欠的评审和仓库是否开了自动合并。[GitHub 分支保护][github] · [Claude Approvals 对既有批准的处理][rules]

## 本地命令和仓库级 Agent 怎么选

只想观察手上这条 PR 时，可以在本地 Claude Code 会话用 `/ship`。它可以用当前用户身份提交、推送并开 PR，做一次代码审查，再继续处理反馈。PR 已经打开且只需跟进时，可以用 `/steward` 直接开始。两者用当前会话的权限和用量。按文档的常规操作，PR 就绪后由用户合并，已经开启 GitHub 自动合并的 PR 也可能在最后一项要求满足后自动合入。[Claude Code 命令文档][ship]

想让一组 PR 稳定走同一套流程，再考虑仓库级配置。它由 Team 或 Enterprise 组织管理，PR Steward 以 Claude GitHub App 的身份处理 PR，费用记入组织用量。Code Review 已正式可用，PR Steward 和 Claude Approvals 处于公开测试。两条路径的区别在于由谁发起、用谁的权限运行，以及规则能否成为仓库日常流程的一部分。[PR Steward 文档][steward] · [Claude Ship 计划与计费][overview]

## 有多少证据支持提速

Anthropic 援引了 Claude Code 团队在 2026 年 6 月到 9 月的内部记录。该代码库合并的 PR 数量增至两倍以上，被回滚 PR 的占比相对下降超过 40%。这个时期早于 11 月的 Claude Ship 公告。团队披露的流程还包含人工评审分层、多轮机器检查、测试和发布后的回滚措施。公开结果说明这套流程曾经在同一个团队里伴随吞吐提高和回滚占比下降。单条 PR 节省了几分钟、Steward 单独能减少多少返工，还需要单独衡量。[Claude Code 团队的内部记录][team-review]

同一篇记录还写到一条 CLI PR 在一夜里经历了五十多轮审查和修订，最后由作者停下。团队回看发现，反复审查经常重新找到已经存在的问题，后来给重审轮次设了上限，并把后续审查收窄到新差异。试点时可以同时记录作者被打断的次数和修订轮数。自动修订如果反复触发 CI，合并前的等待仍可能增加。[Claude Code 团队的重审复盘][team-review]

## 怎样做一轮可复核的试点

如果团队眼下最常见的卡点是作者忙于别的事，导致一个已经定位的测试问题迟迟没人修，我会先挑一个 CI 稳定、变更容易撤回的仓库，用手动触发的 Steward 接管一批类似 PR，保留现有签核。对 Approvals 先开 **observe**。让它在检查里报出策略拟议结果，然后拿这个结果和维护者到最后实际做的决定对照。[Claude Ship 设置建议][overview] · [Claude Approvals 观察模式][approvals]

对照可以从同仓库、类似风险和规模的 PR 做起。记录首条可行动反馈的时间和提交编号，以及首次解决这条反馈的修订何时推送。用 PR 时间线和后续检查确认修订是否有效，两个时间点相减就是反馈到修订的时长。同时记录哪些修订需要人工重做、何时满足全部合并条件。CI 与人工签核可能并行，各自记录起止时间。对已经合并的 PR，用相同观察窗口比较启用与未启用 Steward 的类似改动，追踪回滚或后续修复。样本少时，结论限于这个仓库的试点。

最后检查两项配置影响。观察模式启动的审查和分类仍按用量计费。默认分支新增审批策略后，如果 PR 的改动都落在策略覆盖范围内，而适用规则没引用 `claude/code_review`，已有的自动 Code Review 可能停止。试点前挑一条原本会自动审查的 PR，试点后再用同类 PR 看检查有没有出现。只有当修订等待确实缩短、人工返工可控，而且需要人审的路径没有被策略放行，我才会扩大自动修订范围或让审批策略约束合并。[Claude Approvals 对审查和计费的影响][approvals] · [Claude Approvals 与 GitHub 规则][rules]

## 归档与关联

原公告标注 2026 年 11 月 23 日。同期官方发布帖对应北京时间 11 月 24 日 04:13，本篇按该时间归档，与 AI Brief 的期次一致。[官方发布帖](https://x.com/ClaudeDevs/status/2124959436640858475) · [11 月 24 日 AI Brief 的 Claude Ship 条目](../../brief/2026-11-24/#claude-ship-把修订与审批接进-github-pr)

[launch]: https://claude.com/resources/articles/introducing-claude-ship
[overview]: https://code.claude.com/docs/en/claude-ship
[review]: https://code.claude.com/docs/en/code-review#how-reviews-work
[review-setup]: https://code.claude.com/docs/en/code-review-setup#set-when-reviews-run
[steward]: https://code.claude.com/docs/en/pr-steward
[steward-pr]: https://code.claude.com/docs/en/pr-steward-pull-requests
[approvals]: https://code.claude.com/docs/en/approvals
[policy]: https://code.claude.com/docs/en/approvals-policy
[rules]: https://code.claude.com/docs/en/approvals-github-rules
[ship]: https://code.claude.com/docs/en/ship-command
[github]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
[checks]: https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks
[team-review]: https://claude.dev/blog/solving-code-review-at-anthropic/
