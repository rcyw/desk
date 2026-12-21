# Prompts 模板

把同一使用场景的模板放在 `content/prompts/<category>/<slug>.md`，直链为 `/prompts/<slug>/`。同一场景优先更新原文，适合单独分享或长期独立维护的模板才另建一篇。

按主要用途选择目录。工程开发与审查放在 `engineering`，视觉创作与交互体验放在 `creative`，学习与研究放在 `learning`，决策与日常协作放在 `productivity`。目录决定分类，文件名在所有分类中必须唯一。调整分类时保留文件名，公开链接不变。

列表按最近更新或发布日期倒序排列。每个二级标题计为一条提示词，翻译不单独计数。每个独立用途用二级标题和一个顶层 `text` 围栏。围栏里的文字会被复制，应保留原提示词的使用时机、动作、交付物和默认条件，只在确有需要时加参数。说明、可调项和出处放在围栏外，在 `sources` 记录原始出处。

所附英文版可放进 `<details class="prompt-language" lang="en">`，用 `<summary>English</summary>` 和单独的 `text` 围栏提供独立复制。本地预览时逐一点击 `Copy Prompt`，核对每个按钮复制出的提示词。

[共用写作与发布流程](../content-workflow.md)
