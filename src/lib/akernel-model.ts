import type { CollectionEntry } from 'astro:content';

export const workTypes = [
  'architecture',
  'engineering',
  'debugging',
  'performance',
  'research',
] as const;
export const components = [
  'control-plane',
  'lifecycle',
  'runtime',
  'storage',
  'images',
  'networking',
  'build',
  'sdk',
] as const;
export const actions = {
  'pr-merged': 'Merged',
  'issue-opened': 'Opened',
  'pre-release': 'Pre-release',
  'release-published': 'Released',
  validated: 'Validated',
  deployed: 'Deployed',
  'decision-made': 'Decision',
  milestone: 'Milestone',
};

type IndexData = CollectionEntry<'akernel'>['data'];
export type RecordData<K extends IndexData['kind']> = Extract<
  IndexData,
  { kind: K }
>;
export type AKernelNote = CollectionEntry<'akernel'> & {
  data: RecordData<'note'>;
};
export type Association = NonNullable<
  CollectionEntry<'posts'>['data']['projects']
>['akernel'];
export type Work = Association & {
  id: string;
  title: string;
  description: string;
  lang: string;
  href: string;
  date: string;
  keywords: string;
};
export type Repository = RecordData<'overview'>['repositories'][number];
export type EngineeringEvent = Omit<
  RecordData<'event'>,
  'sources' | 'sourceRef'
> & {
  id: string;
  detail: string;
  sources: NonNullable<RecordData<'event'>['sources']>;
  date: string;
  time?: string;
  keywords: string;
};
export interface Workspace {
  overview: Omit<RecordData<'overview'>, 'repositories'>;
  repositories: Repository[];
  work: Work[];
  events: EngineeringEvent[];
}
const workFilters = ['repo', 'component', 'work'] as const;
export const workspaceFilters = {
  overview: [],
  timeline: [...workFilters, 'order', 'publications'],
  work: workFilters,
} as const;
export type View = keyof typeof workspaceFilters;
export const workspaceViews = Object.keys(workspaceFilters) as View[];
type FilterKey = (typeof workspaceFilters)[View][number];
export type Filters = Partial<Record<FilterKey, string>>;
export interface WorkspaceListing {
  kind: 'record';
  view: View;
  workspace: Workspace;
}

// A day without a clock time is never converted through UTC.
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
export function shanghaiDate(eventAt: string) {
  if (eventAt.length === 10) return { date: eventAt };
  const [date, time] = clock.format(new Date(eventAt)).split(' ');
  return { date, time };
}
type Dated = { date: string; eventAt?: string; id: string };
export function compareDates(a: Dated, b: Dated, ascending = false) {
  const order = ascending ? 1 : -1;
  const day = a.date.localeCompare(b.date);
  if (day) return order * day;
  const preciseA = a.eventAt && a.eventAt.length > 10;
  const preciseB = b.eventAt && b.eventAt.length > 10;
  if (!!preciseA !== !!preciseB) return preciseA ? -1 : 1;
  if (preciseA && preciseB) {
    const delta = Date.parse(a.eventAt!) - Date.parse(b.eventAt!);
    if (delta) return order * delta;
  }
  return a.id.localeCompare(b.id);
}

function options({ repositories, events, work }: Workspace) {
  const records = [...work, ...events];
  return {
    repo: repositories.map((r) => r.id),
    component: components.filter((c) =>
      records.some((record) => record.components?.includes(c)),
    ),
    work: workTypes.filter((w) =>
      records.some((record) => record.workType === w),
    ),
    order: ['asc'],
    publications: events.length ? ['1'] : [],
  };
}

export function readFilters(workspace: Workspace, query: string, view: View) {
  const choices = options(workspace);
  const keys: readonly FilterKey[] = workspaceFilters[view];
  const filters: Filters = {};
  let ignored = false;
  for (const [key, value] of new URLSearchParams(query)) {
    const facet = keys.find((name) => name === key);
    if (
      facet &&
      choices[facet].some((item) => item === value) &&
      !filters[facet]
    )
      filters[facet] = value;
    else ignored = true;
  }
  return { filters, ignored, choices };
}

export function filterQuery(filters: Filters, view: View) {
  const search = new URLSearchParams();
  for (const key of workspaceFilters[view]) {
    const value = filters[key];
    if (value) search.set(key, value);
  }
  return search.size ? '?' + search : '';
}

export function matchesRecord(
  record: Work | EngineeringEvent,
  filters: Filters,
  needle: string,
) {
  const includes = (values: readonly string[] | undefined, value?: string) =>
    !value || !!values?.includes(value);
  return (
    includes(record.repositories, filters.repo) &&
    includes(record.components, filters.component) &&
    (!filters.work || filters.work === record.workType) &&
    (!needle ||
      [
        record.title,
        record.date,
        record.keywords,
        'detail' in record ? record.detail : record.description,
      ].some((t) => t.toLowerCase().includes(needle)))
  );
}

type Source = { url?: string; revision?: string };
export function githubObject(url?: string) {
  if (!url) return;
  const match =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|issues|commit|releases\/tag)\/([^?#]+?)(?:[?#]|$)/i.exec(
      url,
    );
  if (!match) return;
  const [, repo, kind, path] = match;
  const number = /^(pull|issues)$/.test(kind);
  const id = number ? /^\d+(?=\/|$)/.exec(path)?.[0] : path.replace(/\/$/, '');
  if (!id) return;
  const label = number
    ? (kind === 'issues' ? 'Issue' : 'PR') + ' #' + id
    : kind === 'commit'
      ? id.slice(0, 7)
      : id;
  return {
    key: repo.toLowerCase() + '/' + (number ? 'number' : kind) + '/' + id,
    label,
    repo,
  };
}

export function validateReferences(workspace: Workspace) {
  const { repositories, events, work } = workspace;
  const ids = new Set(work.map((w) => w.id));
  const urls = new Set(
    repositories.map((r) => r.url.toLowerCase().replace(/\/$/, '')),
  );
  if (new Set(repositories.map((r) => r.id)).size !== repositories.length)
    throw Error('overview.yaml: Duplicate repository ID');
  if (ids.size !== work.length) throw Error('Duplicate AKernel document key');
  if (urls.size !== repositories.length)
    throw Error('Duplicate AKernel repository URL');
  for (const entry of [...work, ...events]) {
    for (const id of entry.repositories ?? [])
      if (!repositories.some((r) => r.id === id))
        throw Error(entry.id + ': Unknown repository ' + id);
    for (const key of entry.related ?? [])
      if (!ids.has(key) || key === entry.id)
        throw Error(entry.id + ': Invalid related document ' + key);
  }
  const unique = new Map<string, string>();
  for (const event of events) {
    for (const source of event.sources) {
      const url = new URL(source.url);
      const obj = githubObject(url.href);
      const key = event.action + ' ' + (obj?.key ?? url.origin + url.pathname);
      const previous = unique.get(key);
      if (previous)
        throw Error(
          event.id + ': Duplicate event in ' + previous + ' for ' + key,
        );
      unique.set(key, event.id);
    }
  }
}

export function sourceTerms(sources: Source[]) {
  return sources
    .flatMap(({ url, revision }) => {
      const object = githubObject(url);
      return [object?.label, object?.repo, revision].filter(Boolean);
    })
    .join(' ');
}
