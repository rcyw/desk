import { getCollection } from 'astro:content';
import type { SearchEntry } from '../../components/ListSearch';
import { deskApps } from '../../lib/desk-apps';
import { postHref } from '../../lib/blog';
import { projectHref } from '../../lib/github';
import { briefHref } from '../../lib/briefs';
import { researchHref } from '../../lib/research';
import { paperHref } from '../../lib/papers';
import { promptCatalog } from '../../lib/prompts';
import { readWorkspace } from '../../lib/akernel';

// One record per original document, with project terms folded into the same hit.
export async function GET() {
  const [workspace, prompts, blogTopics, githubTopics] = await Promise.all([
    readWorkspace(),
    promptCatalog(),
    getCollection('blogTopics'),
    getCollection('githubTopics'),
  ]);
  const { overview, work } = workspace;
  const projects = new Map(work.map((item) => [item.href, item.keywords]));
  const entries: SearchEntry[] = [];
  for (const [collection, app, href] of [
    ['posts', 'blog', postHref],
    ['github', 'github', projectHref],
    ['briefs', 'brief', briefHref],
    ['research', 'research', researchHref],
    ['papers', 'papers', paperHref],
  ] as const) {
    const topics = app === 'github' ? githubTopics : blogTopics;
    for (const { id, data } of await getCollection(collection)) {
      const { title, lang, description, publishedAt } = data;
      const topicNames =
        'topics' in data
          ? data.topics.map(
              ({ id }) => topics.find((topic) => topic.id === id)?.data.title,
            )
          : [];
      const url = href(id);
      const keywords = [projects.get(url), ...topicNames]
        .filter(Boolean)
        .join(' ');
      entries.push({
        app: deskApps[app].label,
        href: url,
        title,
        lang,
        detail: description,
        date:
          app === 'brief'
            ? id
            : 'archiveDate' in data
              ? data.archiveDate
              : publishedAt,
        source:
          'paper' in data
            ? data.paper.title +
              ' · ' +
              data.paper.source +
              ' · ' +
              data.paper.version
            : undefined,
        keywords: keywords || undefined,
      });
    }
  }
  for (const {
    summary: { href, title, detail, lang, date },
    sections,
  } of prompts)
    entries.push({
      app: deskApps.prompts.label,
      href,
      title,
      detail,
      lang,
      date,
      sections,
    });
  for (const { id, title, lang, href, description, date, keywords } of work)
    if (id.startsWith('akernel/notes/'))
      entries.push({
        app: deskApps.akernel.label,
        title,
        lang,
        href,
        detail: description,
        date,
        keywords,
      });
  entries.sort(
    (a, b) => b.date.localeCompare(a.date) || a.href.localeCompare(b.href),
  );
  entries.unshift({
    app: 'Workspace',
    title: overview.title,
    lang: overview.lang,
    detail: overview.description,
    date: '',
    href: deskApps.akernel.entryPath,
    launch: 'akernel',
    keywords: workspace.repositories.map((repo) => repo.title).join(' '),
  });
  if (new Set(entries.map((entry) => entry.href)).size !== entries.length)
    throw Error('Duplicate All Desk search entry');
  return Response.json({ entries });
}
