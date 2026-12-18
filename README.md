# Wayne’s Desk

[简体中文](README.zh-CN.md)

Desk is a Platinum9-style web desktop built with Astro. It opens **Blog** for personal articles and their topics. **GitHub** opens a separate library of repository references for developers and agents designing products or implementing features. **AI Brief** organizes daily issues by coverage date, and **Research** investigates questions prompted by individual links. **Papers** collects paper reading notes with links to the original versions. **Prompts** provides reusable instructions for working with agents.

[Open Desk](https://me.rcyw.fun/desk/)

Use the magnifying glass in **Blog** to search titles across all pages, even offline. Follow the back link in an article to return to your place in the list. On small screens, tap **Contents** to jump to a section.

Install Desk from your browser’s menu. On iPhone or iPad, use Safari’s **Add to Home Screen** and enable **Open as Web App**.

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
| Paper notes | `content/papers/<slug>.md` | `/desk/papers/<slug>/` |
| Prompt collections | `content/prompts/<slug>.md` | `/desk/prompts/<slug>/` |

## Verification

Format edited files with `pnpm exec prettier --write <file>`, then run `pnpm verify` from the repository root. It compares the working tree, including untracked files, with the merge base of `origin/main` and `HEAD`. Pass another base with `pnpm verify <ref>` if needed. The command prints the selected scope.

| Changes | Checks |
| --- | --- |
| Only Markdown under `content/` and images in its `assets/` directories | Changed Markdown formatting, Astro checks, production build, publication routes and their tests |
| Only `README.md`, `AGENTS.md` or Markdown under `docs/` | Changed Markdown formatting |
| Mixed, unknown or empty changes | Full formatting, lint, Astro checks, production build, publication routes, all Node and PWA tests |

Before your first full local run, install browsers with `pnpm exec playwright install --with-deps --only-shell chromium webkit`. Preview edited articles separately to check diagrams, images and links.

[CI](.github/workflows/ci.yml) uses the same [verification script](scripts/verify.mjs) for ready pull requests. Drafts wait until ready for review. Content and full builds produce a review artifact. Pushes to `main` and manual runs always use full verification. The publication route check needs a comparison base and runs on PRs and updates to an existing branch. Only successful builds on `main` deploy.

## License

The code, tests, and original interface assets are MIT-licensed. Article and image licensing follows the terms stated in each entry. Fonts, Mermaid, and GitHub’s Octicons retain their respective licenses. [MIT license](LICENSE) · [Third-party licenses](public/licenses/)
