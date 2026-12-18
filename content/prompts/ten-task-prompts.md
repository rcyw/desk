---
title: 10 个 AI 协作提示词：从澄清需求到交付自查
description: 用中英双语模板安排长任务、修复缺陷、分析音视频、检查界面和比较方案。每条都可单独复制。
lang: zh-CN
publishedAt: '2026-12-18'
sources:
  - label: '@0xCodez · GPT-6.3 Astra - how to get 101% of the best OpenAI model ( full prompting course)'
    url: https://x.com/0xCodez/status/2131667061084446925
---

这十条摘自 [@0xCodez 的文章](https://x.com/0xCodez/status/2131667061084446925) 末节《10 Prompts for GPT-6.3 Astra》，按所提供的英文摘录整理。每条先给中译，展开 English 可复制英文原文。使用前替换方括号里的内容。

换个模型也可以沿用这套写法。先说清要得到什么、哪些地方不能动，再指定怎样检查结果。比如第 3 条里，把「修好搜索」写成「清空搜索框后恢复全部结果，保留当前排序」，再让助手用同一组操作验证修复前后的差别。

长时间运行、调用子智能体、读取音视频和剪辑都依赖所用工具。复制前按实际能力和授权范围调整，尤其要写清无人值守时哪些操作必须等你确认。

## 1 · 审计 AGENTS.md

原文建议每个仓库在切换到 6.3 后运行一次，使用 Codex 的中等推理强度。换用其他模型时，把第一行换成对应的提示词指南。

```text
阅读 https://developers.openai.com/api/docs/guides/latest-model 中的「Prompting best practices」，对照检查 AGENTS.md 和 .agents/。
标出以下几类问题：可以试着移除并观察效果的宽泛格式、风格和前端规则，Pro 或 Ultrafast 配置，已测试过的任务仍需确认的规定，以及无法验证结果的任务。
逐项引用指南和仓库中对应的原句，提出最小改动方案。
单独列出安全规则，保持原样。先给出计划。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**1 · AGENTS.md audit**

Run once per repo, right after you switch to 6.3. Codex, medium effort.

```text
Read https://developers.openai.com/api/docs/guides/latest-model
(Prompting best practices). Review AGENTS.md and .agents/ against it.
Flag broad formatting, style and frontend rules to test-remove, Pro or
Ultrafast configs, confirmation rules on tested tasks, and tasks with
no way to verify. Quote both lines, propose the smallest diff.
List security rules separately and don't touch them. Plan first.
```

</details>

## 2 · 先弄清项目意图

项目资料零散或需求模糊时用。原作者注明灵感来自 [@gabriel1 的 The Master Prompt](../master-prompt/)。

```text
动手前，按时间从新到旧读完我为这个项目写过的所有内容。
用三句话告诉我，我真正想达成什么，做给谁用。列出你认为值得质疑的地方。
然后提出能达到目标的最简单方案，说明我们怎么证明它有效。等我确认再继续。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**2 · Intent first**

For any messy project or vague ask. Inspired by gabriel1's master prompt.

```text
Before doing anything, read everything I've written about this
project, newest first. Tell me in 3 sentences what I'm actually
trying to achieve and who it's for. List what you'd question.
Then propose the simplest version that reaches that goal, and how
we'd prove it works. Wait for my OK.
```

</details>

## 3 · 复现、修复并验证缺陷

```text
目标：[修复后应当成立的事实]
背景：[复现步骤、日志、最后一次正常工作的提交]
边界：[哪些内容必须保持不变]
验证：先复现，再修复，重新执行复现步骤，运行最小的一组相关测试，报告所用命令和结果。
如果某一部分遇到阻碍，完成其余部分，并说明还剩什么。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**3 · Outcome + verify (bug)**

```text
GOAL: [what should be true when you're done]
CONTEXT: [repro steps, logs, last good commit]
BOUNDARY: [what must not change]
VERIFY: reproduce first, fix, re-run the repro, run the smallest
relevant test suite, report commands and results.
If a blocker hits one part, finish the rest and explain what's left.
```

</details>

## 4 · 持续执行到验证通过

原文在 Codex 中开启 ∞，仅用于能自动判定是否通过的任务。工具不支持 `/goal` 时，可以把首行改成普通的目标描述。

```text
/goal [用一句话描述预期结果]。
约束：[可用工具、操作边界、应避免的事项]。
验证：[测试、指标、截图检查] 必须通过。
期限：在 [时间] 前准备好供我审阅。有帮助的话可以使用子智能体。
每完成一个阶段或改变方向时，向我同步进展。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**4 · Persistent goal**

Codex, ∞ on. Only when the check is automatic.

```text
/goal [outcome in one sentence].
Constraints: [tools, boundaries, things to avoid].
Verification: [tests, metric, screenshot check] must pass.
Deadline: ready for review by [time]. Use subagents if it helps.
Update me when you finish a stage or change direction.
```

</details>

## 5 · 夜间按优先级批量处理反馈

```text
以下是我今晚的全部反馈，按优先级排列：
1. […]  2. […]  3. […]
你有 [N] 小时。用子智能体分工处理。
不用等我。遇到需要我做决定的地方，选最安全且可撤销的做法，记下你的选择，继续推进。
明早报告改了什么、替我做了哪些决定、还剩什么。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**5 · Overnight batch**

```text
Here's all my feedback for tonight, in priority order:
1. [...]  2. [...]  3. [...]
You have [N] hours. Use subagents to divide the work.
Don't wait for me. When something needs my decision, make the
safest reversible choice, note it, and keep going.
Morning report: what changed, what you chose for me, what's left.
```

</details>

## 6 · 听出转写稿遗漏的细节

```text
听所附的录音。[谁在说话，这是什么录音。]
列出最重要的 5 个时刻（分:秒 + 原话）、语气变化、背景中发生的事，以及其他转写稿会遗漏的细节。
无法确定说话人时标为「未知」。不要写总结段。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**6 · Audio review**

```text
Listen to the attached recording. [Who is speaking, what it is.]
Give me: the 5 moments that matter most (mm:ss + quote), tone
shifts, background events, and anything a transcript would miss.
Mark unsure speakers as unknown. No summary paragraph.
```

</details>

## 7 · 用声音定位视频片段，再逐帧分析

```text
打开声音观看所附视频。[视频里发生了什么。]
找出 [某个时刻 / 某处错误 / 某个变化]。先用声音缩小搜索范围，再以更高的帧率检查那几秒。
给出时间戳，逐帧说明你看到了什么。
然后制作一段 30 秒的讲解视频，配上箭头标注和旁白。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**7 · Video breakdown**

```text
Watch the attached video with sound. [What happens in it.]
Find [the moment / the mistake / the change] using the audio to
narrow the search, then inspect those seconds at a higher frame rate.
Answer with timestamps and what you saw frame by frame.
Then make a 30s explainer clip with arrows and a voiceover.
```

</details>

## 8 · 写清设计要求，检查桌面和手机首屏

```text
为处于 [使用情境] 的 [目标用户] 构建 [产品]。
它给人的感觉应当是 [三个词]。参考：[一张真实图片或一个网站]。
首屏直接展示产品本身，不放营销内容。
完成前，用 Playwright 分别截取桌面版和 390px 宽的手机版画面。查看截图，修复元素重叠的问题，改掉缺乏特色的设计。把两张截图都给我看。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**8 · Design brief**

```text
Build [product] for [audience] who [situation].
It should feel [3 words]. Reference: [one real image or site].
First screen = the real product, not marketing.
Before finishing: Playwright screenshots on desktop + 390px mobile,
look at them, fix overlaps and anything generic. Show me both.
```

</details>

## 9 · 按同一标准并排比较两个方案

```text
让两个子智能体各自在独立的 Git 工作树中实现 [方案 A] 和 [方案 B]，使用相同的数据和验收标准：[标准]。
把两个方案的截图并排展示，按每项标准打分，推荐其中一个。
不要合并。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**9 · Two options side by side**

```text
Build [option A] and [option B] in two subagents, separate worktrees,
same data and acceptance criteria: [criteria].
Screenshot both side by side, score every criterion, recommend one.
Don't merge.
```

</details>

## 10 · 交付前自查并修复影响最大的问题

```text
以负责线上维护的工程师的身份，审查你刚完成的工作。
按影响从大到小列出前 10 个问题，附上证据（文件名:行号、执行失败的命令、截图）。把需求规格遗漏的产品问题也算进去。
修复前 3 个问题，逐一证明修复有效，把其余问题列给我。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

**10 · Self-audit**

```text
Audit what you just built as the engineer who owns it in production.
Top 10 issues by impact with evidence (file:line, failing command,
screenshot). Include product gaps the spec missed.
Fix the top 3, prove each fix, list the rest for me.
```

</details>
