import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const project = new URL('../', import.meta.url);
const fixtures = new URL('fixtures/content/', import.meta.url);
const run = promisify(execFile);

test(
  'public content and invalid frontmatter in a production build',
  { timeout: 60_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'desk-content-'));
    const root = pathToFileURL(`${directory}${sep}`);
    t.after(() => rm(root, { recursive: true, force: true }));

    const projectFiles = [
      'astro.config.mjs',
      'scripts/build-offline-shell.mjs',
      'package.json',
      'tsconfig.json',
      'src',
      'public',
    ];
    const dependencies = fileURLToPath(new URL('node_modules', project));
    const caches = new Set([
      join(dependencies, '.astro'),
      join(dependencies, '.vite'),
    ]);
    await Promise.all([
      ...projectFiles.map((path) =>
        cp(new URL(path, project), new URL(path, root), { recursive: true }),
      ),
      cp(fixtures, new URL('content', root), { recursive: true }),
      // Keep pnpm's relative links while giving Astro a dependency tree under the test root.
      cp(dependencies, new URL('node_modules', root), {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        filter: (source) => !caches.has(source),
      }),
    ]);

    // Include a slug shared with Blog and enough projects to fill a second page.
    const projectSlugs = [
      'published-note',
      ...Array.from({ length: 9 }, (_, index) => `project-${index + 1}`),
    ];
    for (const slug of projectSlugs) {
      const topics =
        slug === 'project-1' ? '[research, research]' : '[research]';
      await writeFile(
        new URL(`content/github/${slug}.md`, root),
        `---
title: Project ${slug}
description: Project reference.
lang: en
publishedAt: '2026-11-01'
topics: ${topics}
sources:
  - label: Example
    url: https://example.com/project
    revision: v1
---
`,
      );
    }

    for (let number = 1; number <= 10; number++) {
      await writeFile(
        new URL(`content/blog/archive-${number}.md`, root),
        `---
title: Archive note ${number}
description: Blog pagination fixture.
kind: note
lang: en
publishedAt: '2026-10-01'
updatedAt: '${number === 1 ? '2026-11-02' : '2026-10-01'}'
topics: [research]
---
`,
      );
    }

    for (let number = 1; number <= 8; number++) {
      await writeFile(
        new URL(`content/research/archive-${number}.md`, root),
        `---
title: Research archive note ${number}
description: An older research note.
lang: en
archiveDate: '2026-10-01'
publishedAt: '2026-12-01'
sources:
  - label: Example
    url: https://example.com/research/archive-${number}
---
`,
      );
    }

    const require = createRequire(new URL('package.json', root));
    const astroPackage = pathToFileURL(require.resolve('astro/package.json'));
    const { bin } = JSON.parse(await readFile(astroPackage, 'utf8'));
    const astroCli = fileURLToPath(new URL(bin.astro, astroPackage));
    const build = () =>
      run(process.execPath, [astroCli, 'build'], {
        cwd: directory,
        timeout: 40_000,
      });
    await build();

    const { preview } = await import(
      pathToFileURL(require.resolve('astro')).href
    );
    const server = await preview({
      root: directory,
      logLevel: 'warn',
      server: { host: '127.0.0.1', port: 0 },
    });
    const origin = `http://127.0.0.1:${server.port}`;
    const articlePath = '/desk/blog/published-note/';
    const topicPath = '/desk/blog/topics/research/';
    const latestBriefPath = '/desk/brief/2026-11-18/';
    const olderBriefPath = '/desk/brief/2026-10-20/';
    const paperPath = '/desk/papers/local-summary-retrieval/';

    async function readPage(path, status = 200) {
      const response = await fetch(new URL(path, origin), {
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      });
      const html = await response.text();
      assert.equal(
        response.status,
        status,
        `${path} should return HTTP ${status}`,
      );
      return html;
    }

    try {
      const [home, topics, topic, article] = await Promise.all([
        readPage('/desk/blog/'),
        readPage('/desk/blog/topics/'),
        readPage(topicPath),
        readPage(articlePath),
      ]);
      await t.test(
        'AKernel renders notes once and keeps index records out of Latest',
        async () => {
          const path = '/desk/akernel/';
          const [start, work, timeline, note, featured, latest, search] =
            await Promise.all(
              [
                path,
                path + 'work/',
                path + 'timeline/',
                path + 'notes/sample/',
                path + 'notes/featured/',
                '/desk/latest/',
                '/desk/search/desk.v1.json',
              ].map((p) => readPage(p)),
            );
          assert.match(home, /data-icon-id="akernel"/);
          assert.match(
            start,
            /href="\/desk\/akernel\/work\/\?work=engineering"/,
          );
          assert.match(start, /href="\/desk\/akernel\/notes\/sample\/"/);
          assert.match(start, /href="\/desk\/akernel\/notes\/featured\/"/);
          assert.doesNotMatch(start, /Maintainer|@rcyw/);
          assert.match(work, /href="\/desk\/akernel\/notes\/sample\/"/);
          assert.match(timeline, /id="event-first"/);
          assert.match(timeline, /Nov 2/);
          assert.match(note, /Standalone body/);
          assert.doesNotMatch(
            featured,
            /aria-label="Repositories"|id="project-heading"/,
          );
          assert.match(note, /href="\/desk\/akernel\/timeline\/#event-first"/);
          assert.ok(latest.includes(path + 'notes/featured/'));
          assert.ok(!latest.includes(path + 'notes/sample/'));
          assert.ok(!latest.includes('Reported issue'));
          const { entries } = JSON.parse(search);
          for (const href of [
            path,
            path + 'notes/sample/',
            path + 'notes/featured/',
            '/desk/blog/published-note/',
            '/desk/github/published-note/',
          ])
            assert.equal(
              entries.filter((entry) => entry.href === href).length,
              1,
              href,
            );
          assert.doesNotMatch(search, /Standalone body|Reported issue/);
        },
      );
      await t.test(
        'Latest indexes the original collections without topic pages',
        async () => {
          const latest = await readPage('/desk/latest/');
          // With Dec 1 as the newest date, Nov 2 is the inclusive 30-day boundary.
          assert.ok(!latest.includes(articlePath));
          for (const path of [
            '/desk/blog/archive-1/',
            latestBriefPath,
            paperPath,
            '/desk/github/temporal-worker-restart/',
            '/desk/research/approval-notes/',
            '/desk/prompts/decision-fixture/',
          ]) {
            assert.ok(latest.includes(path), path);
          }
          assert.ok(!latest.includes(topicPath));
        },
      );
      await t.test(
        'Desk opens Latest and both Blog lists paginate under their own URL',
        async () => {
          const launch = await readPage('/desk/');
          assert.doesNotMatch(launch, /http-equiv="refresh"|Redirecting to/i);
          assert.ok(launch.includes('id="latest-content"'));
          assert.ok(launch.includes(latestBriefPath));
          assert.ok(
            launch.includes(
              'rel="canonical" href="https://me.rcyw.fun/desk/latest/"',
            ),
          );

          for (const [base, first] of [
            ['/desk/blog/', home],
            [topicPath, topic],
          ]) {
            const next = base + 'page/2/';
            assert.ok(first.includes(`href="${next}" rel="next"`));
            const second = await readPage(next);
            assert.ok(second.includes(`href="${base}" rel="prev"`));
            assert.ok(
              second.includes(
                `rel="canonical" href="https://me.rcyw.fun${next}"`,
              ),
            );
          }
          for (const path of [
            '/desk/posts/published-note/',
            '/desk/topics/research/',
            '/desk/page/2/',
          ])
            await readPage(path, 404);
        },
      );

      const blogToolbar =
        home.match(
          /<nav\b[^>]*aria-label="Blog navigation"[^>]*>[\s\S]*?<\/nav>/,
        )?.[0] ?? '';

      await t.test(
        'Desk starts with its Control Strip shortcuts expanded',
        () => {
          assert.match(home, /class="p9-control-strip is-expanded"/);
          const controls = [
            ...home.matchAll(
              /aria-label="(Open AI Brief|Open Papers|Switch Window|Collapse Control Strip)"/g,
            ),
          ].map((match) => match[1]);
          assert.deepEqual(controls, [
            'Open AI Brief',
            'Open Papers',
            'Switch Window',
            'Collapse Control Strip',
          ]);
        },
      );

      await t.test(
        'the built site exposes an installable Desk app',
        async () => {
          for (const html of [home, topics, topic, article]) {
            assert.ok(
              html.includes('rel="manifest" href="/desk/manifest.webmanifest"'),
            );
            assert.ok(
              html.includes('name="apple-mobile-web-app-title" content="Desk"'),
            );
            assert.ok(
              html.includes(
                'rel="apple-touch-icon" href="/desk/icons/desk-180.png"',
              ),
            );
          }

          const manifest = JSON.parse(
            await readPage('/desk/manifest.webmanifest'),
          );
          assert.equal(manifest.id, './');
          assert.equal(manifest.name, 'Desk');
          assert.equal(manifest.short_name, 'Desk');
          assert.equal(manifest.start_url, './');
          assert.equal(manifest.scope, './');
          assert.equal(manifest.display, 'standalone');
          const icons = manifest.icons.filter(
            ({ purpose }) => purpose === 'any',
          );
          assert.ok(icons.some(({ sizes }) => sizes === '192x192'));
          assert.ok(icons.some(({ sizes }) => sizes === '512x512'));
          assert.ok(
            manifest.icons.some(
              ({ purpose, sizes }) =>
                purpose === 'maskable' && sizes === '1024x1024',
            ),
          );
          for (const { src, sizes } of [
            ...manifest.icons,
            { src: './icons/desk-180.png', sizes: '180x180' },
          ]) {
            const icon = await readFile(new URL(`dist/${src}`, root));
            assert.equal(icon.toString('ascii', 1, 4), 'PNG');
            assert.equal(
              `${icon.readUInt32BE(16)}x${icon.readUInt32BE(20)}`,
              sizes,
            );
          }

          await readPage('/desk/desk-sw.js');
          assert.match(
            await readPage('/desk/offline.html'),
            /<h1>Offline<\/h1>/,
          );
        },
      );

      await t.test(
        'the Blog index links to a categorized article at its canonical URL',
        async () => {
          assert.ok(home.includes(`href="${articlePath}"`));
          assert.match(home, /class="p9-window-title">Blog<\/span>/);
          assert.match(article, /<title>阅读 Open Source — Blog<\/title>/);
          assert.match(
            article,
            /<h1 id="article-title">阅读 Open Source<\/h1>/,
          );
          assert.match(
            article,
            /Published <time datetime="2026-11-01"[\s\S]*?<h1 id="article-title"/,
          );
          assert.doesNotMatch(article, /Updated <time/);
          assert.match(article, /这篇笔记用于验证独立阅读页。/);
          const imagePath = article.match(
            /<img\b(?=[^>]*\balt="Fixture diagram")[^>]*\bsrc="([^"]+)"/,
          )?.[1];
          assert.ok(imagePath?.startsWith('/desk/_astro/'));
          assert.match(await readPage(imagePath), /<svg\b/);
        },
      );

      await t.test(
        'the topic index, topic page, and article link to each other',
        () => {
          const row = home
            .match(/<li\b[^>]*class="blog-post-row"[^>]*>[\s\S]*?<\/li>/g)
            ?.find((html) => html.includes(`href="${articlePath}"`));
          assert.deepEqual(
            [...(row ?? '').matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g)].map(
              ([, href]) => href,
            ),
            [articlePath, topicPath],
          );
          assert.ok(topics.includes(`href="${topicPath}"`));
          assert.ok(topic.includes(`href="${articlePath}"`));
          assert.ok(article.includes(`href="${topicPath}"`));
        },
      );

      await t.test('topics without articles are excluded', async () => {
        for (const html of [home, topics, topic, article]) {
          assert.doesNotMatch(html, /Empty Topic|\/topics\/empty-topic\//);
        }
        await readPage('/desk/blog/topics/empty-topic/', 404);
      });

      await t.test(
        'GitHub has its own window, paginated project library and reading pages',
        async () => {
          const projectPath = '/desk/github/temporal-worker-restart/';
          const [library, secondPage, document, sharedSlug] = await Promise.all(
            [
              readPage('/desk/github/'),
              readPage('/desk/github/page/2/'),
              readPage(projectPath),
              readPage('/desk/github/published-note/'),
            ],
          );
          assert.match(home, /data-icon-id="github" aria-label="GitHub"/);
          assert.match(
            blogToolbar,
            /href="\/desk\/github\/"[^>]*data-desk-app="github"/,
          );
          assert.doesNotMatch(
            blogToolbar,
            /href="https:\/\/github\.com\/rcyw\/?"/,
          );
          for (const html of [home, topics, topic, article]) {
            assert.doesNotMatch(
              html,
              /工作流如何接续|\/github\/temporal-worker-restart\//,
            );
          }
          assert.match(library, /class="p9-window-title">GitHub<\/span>/);
          assert.match(library, /aria-label="GitHub navigation"/);
          assert.ok(library.includes(`href="${projectPath}"`));
          assert.match(library, /<p\b[^>]*>从运行历史跟踪一次恢复。<\/p>/);
          assert.ok(library.includes('href="/desk/github/page/2/" rel="next"'));
          assert.ok(secondPage.includes('href="/desk/github/" rel="prev"'));
          assert.ok(secondPage.includes('href="/desk/github/published-note/"'));
          for (const html of [library, secondPage]) {
            assert.ok(!html.includes(`href="${articlePath}"`));
          }
          assert.match(
            sharedSlug,
            /<h1 id="article-title">Project published-note<\/h1>/,
          );
          assert.match(document, /<title>工作流如何接续 — GitHub<\/title>/);
          assert.match(
            document,
            /Published <time datetime="2026-11-18"[\s\S]*?<h1 id="article-title"/,
          );
          assert.ok(
            document.includes(`href="https://me.rcyw.fun${projectPath}"`),
          );
          assert.ok(document.includes('href="/desk/github/"'));
          assert.doesNotMatch(document, /href="\/desk\/blog\/topics\//);
          assert.match(document, /Repository Research/);
          assert.match(document, /data-language="mermaid"/);
          await readPage('/desk/blog/project-1/', 404);
        },
      );

      await t.test(
        'GitHub topics keep their own definitions, counts, pages and article links',
        async () => {
          const base = '/desk/github/topics/';
          const research = base + 'research/';
          const workflow = base + 'workflow-systems/';
          const project = '/desk/github/temporal-worker-restart/';
          const [library, index, first, next, single, detail] =
            await Promise.all([
              readPage('/desk/github/'),
              readPage(base),
              readPage(research),
              readPage(research + 'page/2/'),
              readPage(workflow),
              readPage(project),
            ]);
          assert.ok(index.includes('aria-label="GitHub navigation"'));
          assert.match(
            index,
            /href="\/desk\/github\/topics\/"[^>]*aria-current="page"/,
          );
          const rows = [
            ...index.matchAll(
              /<a class="topic-preview" href="([^"]+)">([\s\S]*?)<\/a>/g,
            ),
          ];
          assert.deepEqual(
            rows.map((row) => row[1]),
            [workflow, research],
          );
          assert.match(index, /class="topic-count-heading">Projects<\/span>/);
          assert.match(
            rows[0][2],
            /\b1\s*<span class="visually-hidden">\s*project\s*<\/span>/,
          );
          assert.match(
            rows[1][2],
            /\b11\s*<span class="visually-hidden">\s*projects\s*<\/span>/,
          );
          assert.match(
            first,
            /href="\/desk\/github\/topics\/"[^>]*aria-current="location"/,
          );
          assert.ok(first.includes(`href="${research}page/2/" rel="next"`));
          assert.ok(next.includes(`href="${research}" rel="prev"`));
          assert.ok(next.includes('href="/desk/github/published-note/"'));
          assert.ok(first.includes(`href="${project}"`));
          assert.ok(single.includes(`href="${project}"`));
          assert.equal((single.match(/class="post-preview"/g) ?? []).length, 1);
          const projectLinks = (html) => {
            const row = html
              .match(/<li\b[^>]*class="project-row"[^>]*>[\s\S]*?<\/li>/g)
              ?.find((item) => item.includes(`href="${project}"`));
            return [
              ...(row ?? '').matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g),
            ].map(([, href]) => href);
          };
          assert.deepEqual(projectLinks(library), [
            project,
            workflow,
            research,
          ]);
          assert.deepEqual(projectLinks(first), [project, workflow]);
          assert.deepEqual(projectLinks(single), [project, research]);
          for (const path of [base, workflow, research])
            assert.ok(detail.includes(`href="${path}"`));
          for (const html of [index, first, next, single, detail]) {
            assert.doesNotMatch(
              html,
              /href="\/desk\/blog\/topics\/|href="\/desk\/blog\/published-note\/|Unused Project Topic/,
            );
          }
          for (const html of [topics, topic, article]) {
            assert.doesNotMatch(
              html,
              /Repository Research|Workflow Systems|href="\/desk\/github\/topics\//,
            );
          }
          await readPage(base + 'unused/', 404);
          await readPage(base + 'empty-topic/', 404);
          await readPage('/desk/blog/topics/workflow-systems/', 404);
        },
      );

      await t.test(
        'the Blog toolbar opens AI Brief and its latest issue has a reading page',
        async () => {
          const [brief, issue, backfill] = await Promise.all([
            readPage('/desk/brief/'),
            readPage(latestBriefPath),
            readPage(olderBriefPath),
          ]);

          assert.ok(blogToolbar.includes('href="/desk/brief/"'));
          assert.equal(
            home.match(/<a\b[^>]*href="\/desk\/brief\/"/g)?.length,
            1,
          );
          assert.doesNotMatch(home, /Latest Issue|href="\/desk\/brief\/2026-/);

          assert.ok(brief.includes(`href="${latestBriefPath}"`));
          assert.ok(!brief.includes(`href="${olderBriefPath}"`));
          assert.match(brief, /November fixture highlight/);
          assert.match(
            issue,
            /<h1 id="article-title">November fixture brief<\/h1>/,
          );
          assert.match(
            issue,
            /This issue verifies the standalone brief reading page\./,
          );
          assert.match(issue, /data-language="mermaid"/);
          assert.match(issue, /Coverage date <time datetime="2026-11-18"/);
          assert.doesNotMatch(issue, /article-publication-dates/);
          assert.match(
            backfill,
            /Coverage date <time datetime="2026-10-20"[\s\S]*?<h1 id="article-title"/,
          );
          assert.match(
            backfill,
            /<p class="article-dek"[\s\S]*?Published <time datetime="2026-11-19"/,
          );
          assert.doesNotMatch(backfill, /Updated <time/);
          for (const html of [topics, topic, article]) {
            assert.doesNotMatch(html, /href="\/desk\/brief\/2026-/);
          }
        },
      );

      await t.test(
        'the brief archive groups published issues by coverage month',
        async () => {
          const olderMonthPath = '/desk/brief/archive/2026-10/';
          const [archive, olderMonth] = await Promise.all([
            readPage('/desk/brief/archive/'),
            readPage(olderMonthPath),
          ]);
          assert.ok(archive.includes(`href="${latestBriefPath}"`));
          assert.ok(archive.includes(`href="${olderMonthPath}"`));
          assert.ok(!archive.includes(`href="${olderBriefPath}"`));
          assert.ok(olderMonth.includes(`href="${olderBriefPath}"`));
          assert.ok(!olderMonth.includes(`href="${latestBriefPath}"`));
          await readPage('/desk/brief/archive/2026-12/', 404);
        },
      );

      await t.test(
        'Papers opens published notes with their original source and version',
        async () => {
          const [papers, note] = await Promise.all([
            readPage('/desk/papers/'),
            readPage(paperPath),
          ]);
          assert.match(home, /data-icon-id="papers"/);
          assert.ok(home.includes('href="/desk/papers/"'));
          assert.ok(papers.includes(`href="${paperPath}"`));
          assert.match(papers, /用局部摘要理解分层检索/);
          assert.match(papers, /Example Preprint/);
          assert.doesNotMatch(home, /用局部摘要理解分层检索/);
          assert.doesNotMatch(topic, /用局部摘要理解分层检索/);

          assert.match(note, /<html\b[^>]*\blang="zh-CN"/);
          assert.ok(note.includes(`href="https://me.rcyw.fun${paperPath}"`));
          assert.match(
            note,
            /<h1 id="article-title">用局部摘要理解分层检索<\/h1>/,
          );
          assert.match(
            note,
            /Published <time datetime="2026-11-21"[\s\S]*?<h1 id="article-title"/,
          );
          assert.match(
            note,
            /<p class="article-dek"[\s\S]*?Updated <time datetime="2026-11-24"/,
          );
          assert.ok(note.includes('href="/desk/papers/"'));
          assert.ok(
            note.includes(
              'href="https://example.com/papers/local-summary-retrieval-v2"',
            ),
          );
          assert.match(note, /Hierarchical Retrieval with Local Summaries/);
          assert.match(note, /\bv2\b/);
          assert.match(note, /<span\b[^>]*>Empty Topic<\/span>/);
          assert.ok(!note.includes('href="/desk/blog/topics/empty-topic/"'));
          assert.match(note, /data-language="mermaid"/);
        },
      );

      await t.test(
        'Research lists entries by archive date and opens a standalone note',
        async () => {
          const researchPath = '/desk/research/';
          const notePath = researchPath + 'approval-notes/';
          const [library, older, note, revised] = await Promise.all([
            readPage(researchPath),
            readPage(researchPath + 'page/2/'),
            readPage(notePath),
            readPage(researchPath + 'review-notes/'),
          ]);
          assert.match(home, /data-icon-id="research" aria-label="Research"/);
          assert.ok(home.includes(`href="${researchPath}"`));
          assert.match(library, /class="p9-window-title">Research<\/span>/);
          const previews = [
            ...library.matchAll(
              /<a class="post-preview" href="([^"]+)" data-astro-reload>/g,
            ),
          ].map(([, href]) => href);
          assert.equal(previews.length, 10);
          assert.deepEqual(previews.slice(0, 3), [
            notePath,
            researchPath + 'review-notes/',
            researchPath + 'older-event/',
          ]);
          assert.ok(
            library.includes(`href="${researchPath}page/2/" rel="next"`),
          );
          assert.ok(older.includes(`href="${researchPath}" rel="prev"`));
          assert.ok(
            older.includes(
              `href="${researchPath}archive-8/" data-astro-reload`,
            ),
          );
          assert.ok(!older.includes(`href="${notePath}"`));
          assert.match(
            library,
            /<time datetime="2026-11-21">2026-11-21<\/time>/,
          );
          assert.match(note, /<html\b[^>]*\blang="zh-CN"/);
          assert.match(note, /class="article-type">Research Note<\/span>/);
          assert.ok(note.includes(`href="https://me.rcyw.fun${notePath}"`));
          assert.ok(note.includes(`href="${researchPath}"`));
          assert.match(
            note,
            /Archive date <time datetime="2026-11-24"[\s\S]*?<h1 id="article-title"/,
          );
          assert.match(
            note,
            /<p class="article-dek"[\s\S]*?Source date <time datetime="2026-11-23"/,
          );
          assert.match(note, /Published <time datetime="2026-11-30"/);
          assert.match(revised, /Archive date <time datetime="2026-11-24"/);
          assert.match(revised, /Updated <time datetime="2026-11-24"/);
          assert.doesNotMatch(revised, /Source date <time/);
          assert.ok(
            note.includes('href="https://example.com/approval-launch"'),
          );
        },
      );

      await t.test(
        'Prompts opens an independent reading page with copyable template text',
        async () => {
          const promptPath = '/desk/prompts/decision-fixture/';
          const [library, document] = await Promise.all([
            readPage('/desk/prompts/'),
            readPage(promptPath),
          ]);
          assert.match(home, /data-icon-id="prompts"/);
          assert.ok(home.includes('href="/desk/prompts/"'));
          assert.ok(library.includes(`href="${promptPath}" data-astro-reload`));
          assert.match(library, /判断练习/);
          assert.match(library, /aria-label="Productivity"/);
          assert.match(
            library,
            /class="prompt-count">1(?:<!-- -->)? (?:<!-- -->)?prompt<\/span>/,
          );
          assert.doesNotMatch(home, /判断练习/);
          assert.match(document, /<html\b[^>]*\blang="zh-CN"/);
          assert.match(document, /<h1 id="article-title">判断练习<\/h1>/);
          assert.match(
            document,
            /Published <time datetime="2026-11-24"[\s\S]*?<h1 id="article-title"/,
          );
          assert.doesNotMatch(
            document,
            /class="article-meta article-publication-dates"/,
          );
          assert.ok(document.includes('href="/desk/prompts/"'));
          const template = document.match(
            /<pre\b[^>]*data-language="text"[^>]*>[\s\S]*?<\/pre>/,
          )?.[0];
          assert.ok(template?.includes('我希望处理 {{问题}}。'));
          assert.doesNotMatch(template, /decision-reference|用下面的模板/);
          const english = document.match(
            /<details class="prompt-language" lang="en">[\s\S]*?<\/details>/,
          )?.[0];
          assert.ok(english?.includes('<summary>English</summary>'));
          assert.match(
            english,
            /data-language="text"[\s\S]*Give me one verifiable criterion for completion\./,
          );
          assert.ok(
            document.includes('href="https://example.com/decision-reference"'),
          );
        },
      );
    } finally {
      await server.stop();
    }

    await t.test('prompt tags must be unique regardless of case', async () => {
      const file = new URL(
        'content/prompts/productivity/decision-fixture.md',
        root,
      );
      const markdown = await readFile(file, 'utf8');
      await writeFile(
        file,
        markdown.replace(/^---\n/, '---\ntags: [Three.js, three.js]\n'),
      );
      try {
        await assert.rejects(build(), ({ stderr }) => {
          assert.match(stderr, /Duplicate prompt tag/);
          return true;
        });
      } finally {
        await writeFile(file, markdown);
      }
    });

    await t.test('prompt slugs must be unique across categories', async () => {
      const folder = new URL('content/prompts/engineering/', root);
      await mkdir(folder);
      try {
        await cp(
          new URL('content/prompts/productivity/decision-fixture.md', root),
          new URL('decision-fixture.md', folder),
        );
        await assert.rejects(build(), ({ stderr }) => {
          assert.match(stderr, /Duplicate prompt slug "decision-fixture"/);
          return true;
        });
      } finally {
        await rm(folder, { recursive: true });
      }
    });

    await t.test('a misplaced GitHub topic fails the build', async () => {
      const folder = new URL('content/github/topics/nested/', root);
      await mkdir(folder);
      await cp(
        new URL('content/github/topics/research.md', root),
        new URL('research.md', folder),
      );
      try {
        await assert.rejects(build(), ({ stderr }) => {
          assert.match(stderr, /Found nested\/research\.md/);
          return true;
        });
      } finally {
        await rm(folder, { recursive: true });
      }
    });

    await t.test(
      'a GitHub project must identify the repository version it covers',
      async () => {
        const file = new URL('content/github/project-2.md', root);
        const markdown = await readFile(file, 'utf8');
        await writeFile(file, markdown.replace('    revision: v1\n', ''));
        try {
          await assert.rejects(build(), ({ stderr }) => {
            assert.match(stderr, /Include a repository URL and its revision/);
            return true;
          });
        } finally {
          await writeFile(file, markdown);
        }
      },
    );

    await t.test(
      'a project must reference at least one topic from the GitHub catalog',
      async () => {
        const file = new URL('content/github/project-2.md', root);
        const markdown = await readFile(file, 'utf8');
        try {
          for (const [references, diagnostic] of [
            ['[]', /topics/],
            ['[empty-topic]', /references an unknown topic: empty-topic/],
          ]) {
            await writeFile(file, markdown.replace('[research]', references));
            await assert.rejects(build(), ({ stderr }) => {
              assert.match(stderr, diagnostic);
              return true;
            });
          }
        } finally {
          await writeFile(file, markdown);
        }
      },
    );

    for (const [path, value] of [
      ['blog/engineering/published-note.md', 'true'],
      ['briefs/2026/11/2026-11-18.md', 'false'],
      ['papers/local-summary-retrieval.md', 'null'],
      ['github/temporal-worker-restart.md', 'true'],
    ]) {
      await t.test(`the build rejects draft: ${value} in ${path}`, async () => {
        const file = new URL(`content/${path}`, root);
        const markdown = await readFile(file, 'utf8');
        await writeFile(
          file,
          markdown.replace(/^---\n/, `---\ndraft: ${value}\n`),
        );
        try {
          await assert.rejects(build(), ({ stderr }) => {
            assert.match(
              stderr,
              /Remove the draft field from publishable Markdown\./,
            );
            return true;
          });
        } finally {
          await writeFile(file, markdown);
        }
      });
    }
  },
);
