---
title: 审计 Agent 指令并用盲法消融验证
description: 把可执行的指令转为代码与检查，再用盲法消融评测判断剩余文本是否有用。
lang: zh-CN
publishedAt: '2026-12-06'
sources:
  - label: Lauren (@poteto) · X 原帖
    url: https://x.com/poteto/status/2128595523787431957
---

## 审计指令与上下文收益

```text
审计本仓库所有面向 Agent 的非结构化文本（AGENTS.md、Skills、Cursor 规则、架构与规格 Markdown 文档），尽可能用可执行代码、类型、Lint 规则和测试取代它们。然后通过实证证明，哪些文本值得占用上下文窗口。

1. 盘点：列出每份文档、规则和 Skill 文件及其字节数，并将其中每条主张归为：
   - 重复描述代码或类型（删除）
   - 可以机械化执行（改写为 Lint、编译器检查、类型化 API 或测试，然后删除文字说明）
   - 无法机械化的判断（仅在足够简洁时考虑保留）

2. 精简并强制执行：先将可执行规则迁入 CI、Lint 或测试，再删除无效的说明文字；根目录指令只保留自动化检查无法捕捉的内容。

3. 在决定保留任何剩余指令或 Skills 之前，进行盲法消融评测：
   - 从仓库选出 1 至 2 个有代表性的真实任务，制定客观评分标准和压力测试。
   - 评测前预先登记删减规则（例如：文本较多的一组，中位数必须至少比文本较少的一组高 2 分，否则删去较多文本）。
   - 每种条件各运行 3 次全新、相互隔离的重复实验；使用干净的提交，提交之间只能有待测文本的差异：
     - A：当前完整的指令和 Skills
     - B：仅保留领域指令
     - C：仅保留最简根目录指令（无 Skills 或额外文档）
   - 审核执行记录是否存在信息泄漏（核实哪些文件确实被打开，哪些只是出现在系统提示中）。
   - 仅根据匿名化的代码差异和构建产物评分（去掉分支名、提交 SHA 和备注），使用独立的评审模型和自动化探针测试。

4. 报告得分表、哪些文档或 Skills 从未被打开、额外文本在哪些地方有帮助或造成损害，并删除所有未通过预先登记删减规则的内容。把反复出现的失败模式变成测试或 Lint 规则，不要写成新的说明文字。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
Audit all unstructured agent-facing text in this repo (AGENTS.md, skills, cursor rules, architecture/spec markdown docs) and replace as much of it as possible with executable code, types, lints, and tests. Then prove empirically what text actually earns its context window.

1. Inventory: list every doc, rule, and skill file, its byte size, and classify each claim into:
   - Restates code or types (delete)
   - Mechanically enforceable (convert into a linter, compiler check, typed API, or test, then delete the prose)
   - Irreducible judgment call (candidate to keep, only if concise)

2. Prune and enforce: move enforceable rules into CI/lints/tests first, delete the dead prose, and shrink root instructions to only what automated checks cannot catch.

3. Run a blinded ablation eval before keeping any remaining instructions/skills:
   - Pick 1 to 2 representative real tasks from this repo with an objective rubric and stress tests.
   - Pre-register a prune rule before running (for example: drop the larger text set unless its median beats the smaller set by at least 2 points).
   - Run 3 fresh isolated replicates per condition on clean commits that differ ONLY in the text under test:
     - A: full current instructions/skills
     - B: domain-only instructions
     - C: minimal root instructions only (0 skills/extra docs)
   - Audit transcripts for leaks (verify which files were actually opened vs just sitting in the system prompt).
   - Grade blinded diffs + built artifacts only (strip branch names, SHAs, and notes) using a separate judge model + automated probe tests.

4. Report the scorecard, which docs/skills were never opened, where extra text hurt or helped, and delete everything that fails the pre-registered prune rule. Turn any recurring failure modes into tests or lints, not new prose.
```

</details>
