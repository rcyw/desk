import { execFileSync } from 'node:child_process';
import { existsSync, statSync, readFileSync } from 'node:fs';
import {
  akernelId,
  briefId,
  libraryId,
  postId,
  promptPath,
  topicId,
} from '../src/lib/content-paths.ts';

const base = process.argv[2];
if (!base) throw new Error('Pass the Git base revision to check.');

const worktree = process.argv.includes('--worktree');
const render = process.argv.includes('--render');
const routes = new Set();

function includeAssetOwner(file) {
  if (!render || !file.startsWith('content/')) return;
  const owner = file.match(/^(.+)\/assets\/([^/]+)\//);
  if (!owner) return;
  const article = owner[1] + '/' + owner[2] + '.md';
  const route = existsSync(article) && contentRoute(article);
  if (route) routes.add(route);
}

const changes = execFileSync(
  'git',
  [
    'diff',
    '--name-status',
    '--diff-filter=ACDMR',
    '--find-renames',
    '-z',
    base,
    ...(worktree ? [] : ['HEAD']),
    '--',
  ],
  { encoding: 'utf8' },
).split('\0');

// git diff omits new files until staged. Include them in local previews.
if (worktree) {
  const untracked = execFileSync(
    'git',
    ['ls-files', '--others', '--exclude-standard', '-z', '--', 'content'],
    { encoding: 'utf8' },
  );
  for (const file of untracked.split('\0').filter(Boolean)) {
    includeAssetOwner(file);
    const route = contentRoute(file);
    if (route) checkPage(file, route, 'This new entry has no published page.');
  }
}

function contentRoute(file, legacy = false) {
  const [folder, collection, ...parts] = file.split('/');
  if (file === 'content/akernel/overview.yaml') return 'akernel';
  if (folder !== 'content' || parts.includes('assets') || !/\.md$/i.test(file))
    return;

  if (
    (collection === 'blog' || collection === 'github') &&
    parts[0] === 'topics'
  ) {
    topicId(parts.slice(1).join('/'));
    // A valid topic only gets a page once an entry uses it.
    return;
  }

  const entry = parts.join('/');
  if (collection === 'akernel') {
    const id = akernelId(entry);
    const [kind, slug] = id.split('/');
    if (kind === 'events') return 'akernel/timeline#event-' + slug;
    return 'akernel/' + id;
  }
  if (collection === 'prompts') {
    // Only pre-migration sources may have a flat filename.
    const slug =
      legacy && parts.length === 1
        ? libraryId(entry, 'prompts')
        : promptPath(entry).slug;
    return `prompts/${slug}`;
  }
  if (
    collection === 'papers' ||
    collection === 'github' ||
    collection === 'research'
  )
    return `${collection}/${libraryId(entry, collection)}`;
  if (collection === 'blog') return `blog/${postId(entry)}`;
  if (collection === 'briefs') return `brief/${briefId(entry)}`;
  throw new Error(`Unknown content collection for ${file}.`);
}

function checkPage(file, route, message) {
  const [path, identifier] = route.split('#');
  if (path === 'akernel') {
    checkPage(file, 'akernel/work', message);
    checkPage(file, 'akernel/timeline', message);
  }
  routes.add(path);
  const output = `dist/${path}/index.html`;
  const page = statSync(output, { throwIfNoEntry: false });
  if (!page?.isFile() || page.size === 0) {
    console.error(`::error file=${file}::${message} Missing ${output}.`);
    process.exitCode = 1;
  } else if (identifier) {
    const expected = 'id="' + identifier + '"';
    if (!readFileSync(output, 'utf8').includes(expected)) {
      console.error(
        `::error file=${file}::Missing AKernel link or anchor ${identifier}. ${message}`,
      );
      process.exitCode = 1;
    }
  }
}

// Git's NUL-delimited name-status records have two paths for detected renames
// and copies. Read both sides across the full diff to catch moves out of content.
// Deliberate deletions appear as D records and remain outside this gate.
for (let index = 0; index < changes.length - 1;) {
  const kind = changes[index++][0];
  const source = kind === 'R' || kind === 'C' ? changes[index++] : undefined;
  const file = changes[index++];
  includeAssetOwner(file);
  if (source) includeAssetOwner(source);
  if (kind === 'D') continue;
  const route = contentRoute(file);
  if (route) {
    checkPage(
      file,
      route,
      'This entry has no published page. Check its filename and route.',
    );
  }
  if (kind === 'R') {
    let oldRoute;
    try {
      oldRoute = contentRoute(source, true);
    } catch {
      // A case or path correction can make a previously invalid entry public.
    }
    if (oldRoute && oldRoute !== route) {
      checkPage(file, oldRoute, `Renamed entries must preserve /${oldRoute}/.`);
    }
  }
}

if (render && routes.size && !process.exitCode) {
  const { checkArticles } = await import('./check-article-render.mjs');
  await checkArticles(routes);
}
