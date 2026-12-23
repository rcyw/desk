import { getCollection, type CollectionEntry } from 'astro:content';
import { postHref } from './blog';
import { projectHref } from './github';
import { paperHref } from './papers';
import { researchHref } from './research';
import { sitePath } from './site-path';
import { postId } from './content-paths';
import {
  actions,
  compareDates,
  shanghaiDate,
  sourceTerms,
  validateReferences,
  type AKernelNote,
  type Workspace,
  type Work,
  type Association,
  type EngineeringEvent,
} from './akernel-model';

export const noteHref = (id: string) => sitePath('/akernel/' + id + '/');
function isNote(entry: CollectionEntry<'akernel'>): entry is AKernelNote {
  return entry.data.kind === 'note';
}
export async function readAKernelNotes() {
  return (await getCollection('akernel')).filter(isNote);
}

const libraries = {
  posts: { app: 'blog', href: postHref },
  github: { app: 'github', href: projectHref },
  papers: { app: 'papers', href: paperHref },
  research: { app: 'research', href: researchHref },
  akernel: { app: 'akernel', href: noteHref },
} as const;
type Publication =
  CollectionEntry<Exclude<keyof typeof libraries, 'akernel'>> | AKernelNote;
function documentKey({ collection, id }: Publication) {
  return (
    libraries[collection].app + '/' + (collection === 'posts' ? postId(id) : id)
  );
}

function metadata(entry: Publication): Association | undefined {
  if (entry.collection !== 'akernel') return entry.data.projects?.akernel;
  const { repositories, workType, components, related } = entry.data;
  return { repositories, workType, components, related };
}

// Static pages share a snapshot. Dev requests must see content edits immediately.
let snapshot: Promise<Workspace> | undefined;
export function readWorkspace() {
  if (import.meta.env.DEV) return buildWorkspace();
  return (snapshot ??= buildWorkspace());
}

export async function projectLinks(entry: Publication) {
  const project = metadata(entry);
  if (!project) return;
  const id = documentKey(entry);
  const { repositories, events, work } = await readWorkspace();
  return {
    repositories: repositories.filter((repo) =>
      project.repositories?.includes(repo.id),
    ),
    events: events.filter((event) => event.related?.includes(id)),
    related: project.related?.map((key) =>
      work.find((item) => item.id === key)!,
    ),
  };
}

async function buildWorkspace(): Promise<Workspace> {
  const [index, ...articles] = await Promise.all([
    getCollection('akernel'),
    getCollection('posts'),
    getCollection('github'),
    getCollection('papers'),
    getCollection('research'),
  ]);
  let overview: Workspace['overview'] | undefined;
  let repositories: Workspace['repositories'] = [];
  const timeline = [];
  for (const { id, data, body } of index) {
    if (data.kind === 'note') continue;
    if (data.kind === 'overview') {
      const { repositories: repos, ...info } = data;
      repositories = repos;
      overview = info;
      continue;
    }
    const detail = body?.trim() ?? '';
    if (!detail || detail.includes('\n\n'))
      throw Error(id + '.md: Expected one short text paragraph.');
    timeline.push({ ...data, id: id.split('/').at(-1)!, detail });
  }
  if (!overview) throw Error('Missing content/akernel/overview.yaml');
  function keywords({
    workType,
    repositories: repos,
    components,
  }: Association) {
    return [
      'AKernel',
      workType,
      ...(components ?? []),
      ...repositories
        .filter((r) => repos?.includes(r.id))
        .map((r) =>
          [r.title, r.url.replace('https://github.com/', '')].join(' '),
        ),
    ].join(' ');
  }

  const work: Work[] = [];
  const sources = new Map<string, EngineeringEvent['sources'][number]>();
  for (const entry of [...articles.flat(), ...index.filter(isNote)]) {
    const attrs = metadata(entry);
    if (!attrs) continue;
    const id = documentKey(entry);
    const { title, lang, description, publishedAt } = entry.data;
    const { href } = libraries[entry.collection];
    const refs = entry.data.sources ?? [];
    for (const source of refs) {
      if (!source.id) continue;
      const key = id + '#' + source.id;
      if (sources.has(key) || !source.url)
        throw Error('Duplicate source ID or missing URL at ' + key);
      sources.set(key, { ...source, url: source.url });
    }
    work.push({
      ...attrs,
      id,
      title,
      lang,
      description,
      href: href(entry.id),
      date: publishedAt,
      keywords: keywords(attrs) + ' ' + sourceTerms(refs),
    });
  }

  const byId = new Map(work.map((doc) => [doc.id, doc]));
  const events = timeline.map(
    ({ sources: direct, sourceRef, related, ...item }): EngineeringEvent => {
      let refs = direct;
      if (sourceRef) {
        const source = sources.get(sourceRef);
        if (!source)
          throw Error(item.id + '.md: Unknown sourceRef ' + sourceRef);
        refs = [source];
        const key = sourceRef.split('#')[0];
        if (related?.includes(key))
          throw Error(item.id + '.md: Duplicate related document ' + key);
        related = [key, ...(related ?? [])];
      }
      if (!refs) throw Error(item.id + '.md: Missing sources');
      const terms = sourceTerms(refs);
      for (const key of related ?? []) {
        const doc = byId.get(key);
        if (doc) doc.keywords += ' ' + terms;
      }
      return {
        ...item,
        ...shanghaiDate(item.eventAt),
        related,
        sources: refs,
        keywords: [
          keywords(item),
          actions[item.action],
          item.author,
          item.mergedBy,
          terms,
        ].join(' '),
      };
    },
  );

  const workspace = {
    overview,
    repositories,
    work: work.sort(compareDates),
    events: events.sort(compareDates),
  };
  validateReferences(workspace);
  return workspace;
}
