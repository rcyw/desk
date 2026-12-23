# Wayne’s Desk

[English](README.md)

Desk 是用 Astro 构建的 Platinum9 风格网页桌面。

[打开 Desk](https://me.rcyw.fun/desk/)

- **Latest** — 默认打开，汇总最近 2 天新增或更新的内容。若列表为空，时间范围会依次扩大到 7 天、30 天。
- **Blog** — 个人文章与专题。
- **AI Brief** — 按报道日期归档的 AI 日报。
- **Papers** — 论文读解，附所读版本的原文链接。
- **Prompts** — 与 Agent 协作时可复用的模板。
- **GitHub** — 供开发者和 Agent 查阅的开源项目参考库。
- **Research** — 从具体链接和问题出发的研究笔记。
- **AKernel** — 工程实践与故障复盘。

你可以从浏览器菜单将 Desk 安装为 Web App，也可以离线阅读最近缓存的页面。在 iPhone 或 iPad 上，从 Safari 的分享菜单中选择「添加到主屏幕」，并开启「作为 Web App 打开」。

## 写作

写稿、维护专题或提交审阅时，从内容工作流开始。Agent 先阅读仓库指引。[内容工作流](docs/content-workflow.md) · [AGENTS.md](AGENTS.md)

| 栏目 | Markdown 文件 | 公开直链 |
| --- | --- | --- |
| Blog 文章 | `content/blog/<slug>.md` 或 `content/blog/<category>/<slug>.md` | `/desk/blog/<slug>/` |
| GitHub 项目参考 | `content/github/<slug>.md` | `/desk/github/<slug>/` |
| AI Brief 日报 | `content/briefs/YYYY/MM/YYYY-MM-DD.md` | `/desk/brief/YYYY-MM-DD/` |
| Research 研究笔记 | `content/research/<slug>.md` | `/desk/research/<slug>/` |
| [AKernel 工作区](docs/content-workflow/akernel.md) | 在原文的 frontmatter 中添加 `projects.akernel` | `/desk/akernel/` |
| Papers 论文读解 | `content/papers/<slug>.md` | `/desk/papers/<slug>/` |
| Prompts 模板 | `content/prompts/<category>/<slug>.md` | `/desk/prompts/<slug>/` |

开发与验证命令集中在英文 README。 [本地开发](README.md#local-development) · [验证](README.md#verification)
