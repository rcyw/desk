# Wayne’s Desk

[简体中文](README.zh-CN.md)

Desk is a Platinum9-style web desktop built with Astro.

[Open Desk](https://me.rcyw.fun/desk/)

- **Latest** — Opens by default and shows new and updated items from the last 2 days. If the list is empty, it expands to 7 days and then 30 days.
- **Blog** — Personal articles organized by topic.
- **AI Brief** — Daily AI briefings archived by coverage date.
- **Papers** — Reading notes with links to the paper versions reviewed.
- **Prompts** — Reusable templates for working with agents.
- **GitHub** — Open-source project references for developers and agents.
- **Research** — Research notes exploring questions raised by individual links.
- **AKernel** — Engineering articles and debugging notes on AKernel.

You can install Desk as a web app from your browser’s menu and read recently cached pages offline. On iPhone or iPad, choose **Add to Home Screen** from Safari’s Share menu and enable **Open as Web App**.

## Local development

Use the Node.js and pnpm versions pinned by this repository. [Node.js version](.node-version) · [pnpm version](package.json)

```sh
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1
```

After `pnpm build`, run `pnpm preview --host 127.0.0.1` to test installation and offline reading.

## Writing

Use the content workflow to choose a writing guide, manage topics, and prepare entries for review. Agents start with the repository instructions. [Content workflow in Chinese](docs/content-workflow.md) · [AGENTS.md](AGENTS.md)

| Collection | Markdown file | Published URL |
| --- | --- | --- |
| Blog articles | `content/blog/<slug>.md` or `content/blog/<category>/<slug>.md` | `/desk/blog/<slug>/` |
| GitHub project references | `content/github/<slug>.md` | `/desk/github/<slug>/` |
| AI Brief daily issues | `content/briefs/YYYY/MM/YYYY-MM-DD.md` | `/desk/brief/YYYY-MM-DD/` |
| Research notes | `content/research/<slug>.md` | `/desk/research/<slug>/` |
| [AKernel workspace](docs/content-workflow/akernel.md) | Original article with `projects.akernel` in its frontmatter | `/desk/akernel/` |
| Paper notes | `content/papers/<slug>.md` | `/desk/papers/<slug>/` |
| Prompt collections | `content/prompts/<category>/<slug>.md` | `/desk/prompts/<slug>/` |

## Verification

Format edited files with `pnpm exec prettier --write <file>`, then run `pnpm verify`. It selects checks from your changes and reports step timings locally and in the [CI](.github/workflows/ci.yml) run summary.

For article checks, run `pnpm exec playwright install --only-shell chromium` once. For full checks, add `webkit` to the command. On Linux, add `--with-deps` if system libraries are missing.

[Check selection](scripts/verify.mjs) · [Article checks and timings](docs/content-workflow.md#文章渲染检查与耗时)

## License

The code, tests, and original interface assets are MIT-licensed. Article and image licensing follows the terms stated in each entry. Fonts, Mermaid, and GitHub’s Octicons retain their respective licenses. [MIT license](LICENSE) · [Third-party licenses](public/licenses/)
