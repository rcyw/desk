# AKernel 文档维护工作流

从[共享内容工作流](../content-workflow.md)开始。Wayne 通常在实际工程环境中完成 Markdown，Desk 负责整理公开版本、建立关联和提供阅读入口。**默认导入或更新已有文档，尽量保留原文。** 作者可以直接提供普通 Markdown 和配图，无需提前套用 Desk 模板。

| 收到的任务 | 默认处理 |
| --- | --- |
| “把这篇 MD 整理到 AKernel” | 查重后导入，补齐站点所需的元数据和资源。 |
| “这是上次那篇的新版本” | 比对新版与站内原文，把变化合入同一篇。 |
| “把站内这篇文章关联到 AKernel” | 只补项目关联，保留正文和发布日期。 |
| “根据这个 PR 写一篇复盘” | 用户明确要求创作时，按[从零写作](#从零写作可选)处理。 |

## 导入已有 Markdown

可以把原稿和配图直接放到本地工作区，说明要整理的文件或目录。无需预建栏目、专题或事件。只处理这次交付的材料，放入工作区不会自动收录或发布。

1. **读原稿和配套材料。** 确认文档回答的问题、适用版本及公开范围。先在来源位置检查正文、配图和附件，按[公开范围检查](#公开范围检查)处理。工作区外的原件保留在来源位置。
2. **查找站内对应稿。** 按主题、标题、公开直链、仓库与 PR 编号、Tag 或 SHA 查找已有稿件和任务 PR。命中同一文档时转到[更新已有文档](#更新已有文档)。同一主题下有独立问题和结论的文档可以单独收录。
3. **按原稿用途选择栏目。** 确认目标文件名和公开路径未占用后，将用户交给 Desk 整理的本地稿件移到对应栏目，补齐必填字段和项目关联。整理配图并修正相对链接，共用资源保留原位。保留原文的语言、行文风格、章节顺序、有意义的换行、技术判断、实验条件、数据和代码示例。
4. **核对改动。** 把导入结果与原稿对照。除非用户要求改写，沿用原有叙述，不扩写背景、重排论证或强制改成教程。发现技术疑点、证据缺口或版本冲突时，单独向用户说明对应段落和影响，避免擅自改写结论。

## 更新已有文档

- 找到现有文件后，对照新稿、站内版本及相关配图。能取得上次导入的原稿时，用它区分来源更新和 Desk 上的编辑。只合入有变化的段落和资源，保留站内已有的脱敏处理、校订、链接和项目关联。
- 新稿与站内修订冲突时，先处理没有争议的部分。对无法判断的段落保留站内版本，列出差异和待确认事项。不要用整份新稿覆盖站内修订，也不要把先前移除的内部信息带回来。
- 保留原栏目、`slug`、公开 URL、`publishedAt` 和仍被引用的来源 ID。正文或证据实质更新时填写 `updatedAt`。只补关联、修正格式或调整资源路径时保留原日期。内容和版本都相同则无需改动。
- 原稿记录的是当时的实现。后续版本改变行为时，保留旧结论适用的版本和条件，在相应位置说明变化及其依据。需要移动 Blog 源目录时使用 `pnpm content:move`。

## 文档分类与存放位置

站内每篇正文只维护一份。已有文章在原栏目增加项目关联，工作区自动聚合。新文件名用小写字母、数字和连字符，避开 `index`、`assets` 和导航保留名。

| 文档用途 | 维护位置和判断依据 |
| --- | --- |
| 故障复盘、工程实践、测试报告或架构分析 | 可独立阅读的长文按 [Blog](blog.md) 规则收录，例如 `content/blog/akernel/<slug>.md`。保留工程文档原有结构。 |
| 从资料出发验证项目中的一个问题 | 收录到 [Research](research.md)。能说明资料如何影响项目判断时才加关联。仅提到相同的运行时或组件还不够。 |
| 系统的仓库参考或论文读解 | 沿用 [GitHub](github.md) 或 [Papers](papers.md) 的版本、来源与专题规范。 |
| 独立的维护短记 | 收录到 `content/akernel/notes/<slug>.md`，公开路径为 `/akernel/notes/<slug>/`。 |
| 跨仓功能或故障演进 | 在原文标注相关仓库。需要串联多篇内容时，用 `related` 链接已有文章。 |

## Frontmatter 与项目关联

从原文提取 `title`、`description` 和 `lang`，保留可公开核对的 `sources` 和 `revision`。原稿有 frontmatter 时按[内容定义](../../src/content.config.ts)映射字段。新稿的 `publishedAt` 记录 Desk 首发日，工作文档的创建时间、实验日期或 PR 合并时间各自保留原意。

Blog 需要 `kind` 和 `topics`，优先复用已有专题。对 Blog、Research、GitHub 和 Papers 的稿件，在原有 frontmatter 中合入以下字段，按原文实际内容填写。完整例子见[按需拉取](../../content/blog/akernel/akernel-dind-on-demand.md)。

```yaml
projects:
  akernel:
    workType: engineering
    repositories: [akernel, sandboxd, distill-fs]
    components: [images, storage]
```

- `workType` 取一个主类型。可用 `architecture`、`engineering`、`debugging`、`performance`、`research`。
- `repositories` 引用 [overview.yaml](../../content/akernel/overview.yaml) 中的仓库 ID。文章列出实质讨论的仓库，事件列出动作实际发生的仓库。例如 MySQL 问题的复现涉及镜像格式，映射修复只发生在维护版 gVisor。
- `components` 使用 `control-plane`、`lifecycle`、`runtime`、`storage`、`images`、`networking`、`build`、`sdk`。仓库与组件至少填写一项。新增词先核对[词表](../../src/lib/akernel-model.ts)。
- `related` 可指向另一篇已关联的文章或短记，使用 `blog/<slug>`、`research/<slug>`、`github/<slug>`、`papers/<slug>`、`akernel/notes/<slug>`。键不带部署前缀、分类目录、斜线结尾或文件扩展名。可选数组没有值时省略。
- Overview 自动按 `workType` 分组，每篇文章只在目录里出现一次。Work 按首发日展示摘要。All Desk 直接索引原文。Latest 继续按原栏目规则收录，项目关联不会再产生一条记录。

独立短记将 `workType`、`repositories`、`components` 等字段直接放在顶层。`workType` 默认是 `engineering`，`latest` 默认是 `false`，需要进入 Latest 时设置 `latest: true`。

## 配图、链接、代码与 Mermaid

- 阅读页从 `title` 生成唯一的一级标题。原稿开头有重复标题时，将其移入 frontmatter，正文小节从 `##` 开始，保留层级关系。更新受影响的目录、锚点和跨文档链接。
- 将允许公开且实际引用的配图复制到稿件旁的 `assets/<slug>/`，使用 `./assets/<slug>/文件名` 引用。保留图注、替代文字和来源。站内文章链接按公开 URL 计算相对路径，检查工作环境中的绝对路径、`.md` 链接和私有地址。
- 保留命令、代码块、日志、表格和 Mermaid 源码。只做渲染所需的语法适配，核对代码缩进、图中节点、箭头方向和条件。缺失的附件或无法解析的链接单独列出，不臆造内容。

## 公开范围检查

在写入 `content/` 前检查正文、frontmatter、注释、日志、示例、截图和配图。公开仓库的分支、Draft PR 和构建产物都可能被读取。Desk 会拒绝 `draft` 字段，未来日期也无法阻止稿件随部署公开。

仅将可公开的内容带入 Desk。私稿、凭据、内部端点、环境标识、未披露问题、未授权数据和决策讨论留在私有位置。可安全省略的环境细节在公开版本中作最小处理。若删改会影响复现条件或结论，或公开范围不明，暂时保留相关材料在私有位置，向用户说明需确认的范围。

## 从零写作（可选）

用户明确要求根据 PR、Issue、链接或其他材料撰写新文时，先查重，再按目标栏目的指南核对来源、组织正文。区分实际观察、方案设想、作者判断和已确认的决定。只描述有依据的验证过程和结果。

下面的模板供新建独立短记时参考。按内容选择小节，替换占位符。导入已有短记时沿用原稿结构。

```markdown
---
title: '<一句话说明问题>'
description: '<变化、证据与适用范围>'
lang: zh-CN
publishedAt: '<Desk 首发日>'
workType: debugging
repositories: [gvisor]
components: [runtime]
latest: false
sources:
  - label: '<公开来源>'
    url: '<公开链接>'
    revision: '<当时的版本>'
---

## 问题与条件

## 变化和验证

## 限制与后续
```

## 工程事件（可选）

导入或更新文章时，默认不额外创建事件、仓库文档或专题。没有独立事件时，Timeline 仅按首发日列出文章。有了独立事件后，默认展示事件，可勾选 Include publications 叠加文章。只有值得长期保留、能够公开核对的工程事实，才在 `content/akernel/events/<id>.md` 单独记录，保持事件 ID 稳定。

### 从 PR 记录事件

分别核对报告人、作者、审阅人和合并者，不能由合并者推断代码作者。

先核对目标仓、公开状态、时间和代码版本。主仓及 akernel-dev 维护分支跟踪 `develop`，协作仓分别核实跟踪分支。可用 `gh pr view <编号> --repo <owner/repo> --json url,author,mergedBy,baseRefName,mergedAt,mergeCommit`。已关闭的 PR 仍需确认是否合并。阅读修订号对应的代码、描述与验证范围。不要把计划、提交时间、合并时间、制品可用时间和部署时间互相替代。

事件正文写一段简短纯文本。链接、版本和关联放入 frontmatter。需要小节、代码或 Mermaid 时使用完整文章或短记。下面用[公开的 PR](https://github.com/inclusionAI/AKernel/pull/231) 演示字段。使用模板时请替换成新事实。

```markdown
---
kind: event
title: Buildx 按摘要拉回远端构建结果
lang: zh-CN
action: pr-merged
eventAt: '2026-12-23T04:14:11Z'
author: hky1999
mergedBy: rcyw
workType: engineering
repositories: [akernel]
components: [build, images]
related: [blog/akernel-dind-remote-build]
sources:
  - label: 'AKernel PR #231'
    url: https://github.com/inclusionAI/AKernel/pull/231
    revision: 251e80d04a094c8d5be09a6123c753cdec495eb9
---

可选插件把构建交给远端 BuildKit，再将结果接回已有的按需拉取路径。关联文章记录的是这一版的行为。
```

| 动作 | 依据 |
| --- | --- |
| `issue-opened` | Issue 的 created_at。故障可能更早发生。 |
| `pr-merged` | 已合并 PR 的 merged_at。另行核对 PR 头和合并提交。 |
| `pre-release`、`release-published` | Release 的 published_at 与 prerelease 标记。保留原始 Tag、制品和兼容范围。 |
| `validated`、`deployed`、`decision-made`、`milestone` | 仅在对应结果有公开证据时使用。跨仓联合里程碑应有自己的意义和覆盖各仓的证据。 |

`eventAt` 填带时区的 ISO 时间戳，或在仅能确定日期时填 `YYYY-MM-DD`。上海日期负责分组，日级记录排在同日精确记录之后。没有日期依据的事实暂不进 Timeline。Include publications 叠加的是 `publishedAt`。Research 仍保留独立的 `archiveDate` 和 `sourceDate`。同一 GitHub 对象的相同动作只记一次，新增证据补入原事件。

已有文章的来源可直接复用。给原文对应 `sources` 项补唯一的 `id`，保留 label、url 和 revision。然后在事件里用下面一行替换 `sources`。这会自动关联原文，从 `related` 中移除该文。例如要引用 [MySQL 复盘](../../content/blog/gvisor/gvisor-overlay-mmap-lifetime.md)中的 PR #32，可先为这条来源增加 `id: overlay-fix`。

```yaml
sourceRef: 'blog/gvisor-overlay-mmap-lifetime#overlay-fix'
```

### 新增仓库

首次收录涉及新仓库的内容时，核对仓库公开地址和项目关系，在 [overview.yaml](../../content/akernel/overview.yaml) 的 `repositories` 列表中补充仓库 ID、显示名称和 URL。沿用已有 ID，避免影响旧稿。版本依据保留在对应文章或事件里。

```yaml
- id: gvisor
  title: gVisor
  url: https://github.com/akernel-dev/gvisor
```

### 决策和版本演进

记录决定或发布时，先核实公开依据。需要解释原因、兼容限制、迁移或回退步骤时，可收录为 Blog 或独立短记。正式 ADR、专题正文和 Release History 留待后续实现，当前集合不会收录这些目录。准备 ADR 时保留背景、问题、约束、候选方案、选择依据、后果、验证和重新评估条件。获得公开授权后再分配稳定编号，记录决定日期和状态。后续替代关系应双向可查，保留原有结论和当时的理由。

整理一周进展时，按上海日期选取事件，用仓库、对象编号、动作去重。核对跨仓依赖和仍未完成的验证。有独立解读价值时再写短记或 Blog 周报。

## 验证

1. 运行 `pnpm dev --host 127.0.0.1`，从 `/desk/akernel/` 检查 Overview、Work 和 Timeline。按仓库、组件和类型交叉筛选，检查空结果。涉及独立事件时检查 `#event-<id>` 直链。核对原栏目、搜索、Latest、文章顶部和底部返回，预览手机与桌面明暗模式。
2. 格式化改动文件，执行 `pnpm verify`，检查实际选择的验证范围与耗时。涉及缓存时使用生产构建和 `pnpm test:pwa` 检查离线体验。外部证据的公开性和事实需要人工复核，构建检查无法替代。
3. 按[审阅与发布](../content-workflow.md#审阅与发布)及用户指令交付。交付时简述导入或更新的文件、相对原稿的改动、来源版本、验证结果和待确认事项。获得相应授权后再提交、开 PR 或合并。
