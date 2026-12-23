import { navigate } from 'astro:transitions/client';
import { akernelSections, workspacePath } from '../lib/desk-apps';
import {
  actions,
  compareDates,
  filterQuery,
  githubObject,
  matchesRecord,
  readFilters,
  type EngineeringEvent,
  type Filters,
  type View,
  type Work,
  type Workspace,
  type WorkspaceListing,
} from '../lib/akernel-model';
import { PixelIcon, SelectArrow } from '../platinum';
import { highlightMatches } from './ListSearch';

function link(view: View, filters: Filters = {}) {
  return workspacePath(view) + filterQuery(filters, view);
}
function label(id: string) {
  return id === 'sdk'
    ? 'SDK'
    : id[0].toUpperCase() + id.slice(1).replace('-', ' ');
}
const monthName = new Intl.DateTimeFormat('en', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const dayName = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function selectRecords(
  listing: WorkspaceListing,
  query: string,
  needle: string,
) {
  const { view, workspace } = listing;
  const { filters, ignored, choices } = readFilters(workspace, query, view);
  const matches = (item: Work | EngineeringEvent) =>
    matchesRecord(item, filters, needle);
  const work =
    view === 'timeline' && workspace.events.length && !filters.publications
      ? []
      : workspace.work.filter(matches);
  const events = view === 'work' ? [] : workspace.events.filter(matches);
  return {
    view,
    workspace,
    needle,
    filters,
    ignored,
    work,
    events,
    count: work.length + events.length,
    choices,
  };
}
type Selection = ReturnType<typeof selectRecords>;

export function WorkspaceTabs({ view, filters, workspace }: Selection) {
  return (
    <>
      {akernelSections.map(({ label: title, view: section }) => (
        <a
          key={section}
          className="p9-button surface-button"
          aria-current={section === view ? 'page' : undefined}
          href={link(section, filters)}
        >
          {title}
        </a>
      ))}
      <span className="ak-picker ak-repo-picker">
        <select
          className="p9-button surface-button"
          aria-label="Repository"
          value={filters.repo ?? ''}
          onChange={(e) =>
            void navigate(
              link(view === 'overview' ? 'work' : view, {
                ...filters,
                repo: e.target.value,
              }),
            )
          }
        >
          <option value="">All repos</option>
          {workspace.repositories.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        <SelectArrow />
      </span>
    </>
  );
}

function WorkspaceFilters({ choices, filters, view }: Selection) {
  const hasFilters = Object.keys(filters).some((key) => key !== 'order');
  const ascending = filters.order === 'asc';
  const sortAction = ascending ? 'Sort newest first' : 'Sort oldest first';
  return (
    <div className="ak-controls" role="group" aria-label="Filters">
      {(['component', 'work'] as const).map(
        (key) =>
          choices[key].length > 0 && (
            <span
              className="ak-picker"
              data-active={filters[key] ? true : undefined}
              key={key}
            >
              <select
                aria-label={key === 'work' ? 'Work type' : 'Component'}
                value={filters[key] ?? ''}
                onChange={(e) =>
                  void navigate(
                    link(view, { ...filters, [key]: e.target.value }),
                  )
                }
              >
                <option value="">
                  {key === 'work' ? 'All types' : 'All components'}
                </option>
                {choices[key].map((id) => (
                  <option key={id} value={id}>
                    {label(id)}
                  </option>
                ))}
              </select>
              <SelectArrow />
            </span>
          ),
      )}
      {hasFilters && (
        <a
          className="ak-reset"
          href={link(view, { order: filters.order })}
          aria-label="Reset filters"
          title="Reset filters"
        >
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M2 1v4h4M2.2 5a5.1 5.1 0 1 1 .3 4.5" />
          </svg>
        </a>
      )}
      {view === 'timeline' && (
        <a
          className="ak-order"
          href={link(view, { ...filters, order: ascending ? '' : 'asc' })}
          aria-label={sortAction}
          title={sortAction}
        >
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="currentColor"
            shapeRendering="crispEdges"
          >
            <path d="M1 2h7v2H1zm0 4h5v2H1zm0 4h3v2H1z" />
            <path
              d={
                ascending
                  ? 'M10 12V5H8l3-4 3 4h-2v7z'
                  : 'M10 2v7H8l3 4 3-4h-2V2z'
              }
            />
          </svg>
          <span>{ascending ? 'Oldest' : 'Newest'}</span>
        </a>
      )}
      {view === 'timeline' && choices.publications.length > 0 && (
        <label>
          <input
            type="checkbox"
            checked={!!filters.publications}
            onChange={(e) =>
              void navigate(
                link(view, {
                  ...filters,
                  publications: e.target.checked ? '1' : '',
                }),
              )
            }
          />
          Include publications
        </label>
      )}
    </div>
  );
}

function Sources({ sources }: { sources: EngineeringEvent['sources'] }) {
  return sources.map(({ url, label, revision }) => (
    <a key={url} href={url} title={revision}>
      {label}
      {revision &&
        ' · ' +
          (/^[0-9a-f]{40}$/.test(revision) ? revision.slice(0, 7) : revision)}
    </a>
  ));
}

function EventSource({
  item,
  workspace,
}: {
  item: EngineeringEvent;
  workspace: Workspace;
}) {
  const { url, label } = item.sources[0];
  const object = githubObject(url);
  const repo = workspace.repositories.find(
    (r) =>
      r.url.toLowerCase() ===
      'https://github.com/' + object?.repo.toLowerCase(),
  );
  return (
    <a href={url} title={label}>
      {object
        ? (repo?.title ?? object.repo) +
          ' ' +
          object.label.replace(/^(PR|Issue) /, '')
        : label}
    </a>
  );
}

function Overview({ workspace }: Selection) {
  const { work, events } = workspace;
  const groups = Map.groupBy(work, (item) => item.workType);
  return (
    <>
      {Array.from(groups, ([type, items]) => (
        <section key={type}>
          <h2>
            <a href={link('work', { work: type })}>
              <PixelIcon name="folder" size={16} />
              {label(type)}
            </a>
          </h2>
          {items.map((item) => (
            <ArticleLink key={item.id} item={item} />
          ))}
        </section>
      ))}
      {!!events.length && (
        <section>
          <h2>Recent events</h2>
          {events.slice(0, 3).map((item) => (
            <div className="ak-event" key={item.id}>
              <div className="ak-meta">
                <time dateTime={item.eventAt}>
                  {dayName.format(new Date(item.date))}
                </time>
                <EventSource item={item} workspace={workspace} />
              </div>
              <a href={link('timeline') + '#event-' + item.id} lang={item.lang}>
                {item.title}
              </a>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function ArticleLink({ item }: { item: Work }) {
  return (
    <a className="ak-article" href={item.href} data-astro-reload="">
      <span lang={item.lang}>{item.title}</span>
      <time dateTime={item.date}>{dayName.format(new Date(item.date))}</time>
    </a>
  );
}

function Related({
  item,
  workspace,
}: {
  item: EngineeringEvent | Work;
  workspace: Workspace;
}) {
  return item.related?.map((key) => {
    const doc = workspace.work.find((w) => w.id === key)!;
    return (
      <a key={key} href={doc.href} data-astro-reload="" lang={doc.lang}>
        {doc.title}
      </a>
    );
  });
}

function WorkMeta({ item, workspace }: { item: Work; workspace: Workspace }) {
  const names = workspace.repositories
    .filter((r) => item.repositories?.includes(r.id))
    .map((r) => r.title);
  return (
    <>
      <strong>{label(item.workType)}</strong>
      {!!names.length && <span>{names.join(' · ')}</span>}
    </>
  );
}

function WorkRow({ item, selection }: { item: Work; selection: Selection }) {
  const { workspace, needle } = selection;
  const Heading = selection.view === 'overview' ? 'h3' : 'h2';
  return (
    <article className="ak-work" data-reading-key={item.id}>
      <a href={item.href} data-astro-reload="">
        <div className="ak-meta">
          <time dateTime={item.date}>{item.date}</time>
          <WorkMeta item={item} workspace={workspace} />
        </div>
        <Heading lang={item.lang}>
          {highlightMatches(item.title, needle)}
        </Heading>
        <p lang={item.lang}>{highlightMatches(item.description, needle)}</p>
      </a>
      <Related item={item} workspace={workspace} />
    </article>
  );
}

function EventRow({
  item,
  selection,
}: {
  item: EngineeringEvent;
  selection: Selection;
}) {
  const { workspace, filters, needle } = selection;
  const id = 'event-' + item.id;
  return (
    <div className="ak-event" id={id} data-reading-key={id}>
      <div className="ak-meta">
        <time dateTime={item.eventAt}>
          {dayName.format(new Date(item.date))} {item.time?.slice(0, 5)}
        </time>
        <strong>{actions[item.action]}</strong>
        <EventSource item={item} workspace={workspace} />
      </div>
      <details>
        <summary lang={item.lang}>
          {highlightMatches(item.title, needle)}
        </summary>
        <p lang={item.lang}>{highlightMatches(item.detail, needle)}</p>
        <div className="ak-links">
          {item.author && (
            <span>
              {item.action === 'issue-opened' ? 'Reported' : 'By'}{' '}
              <a href={'https://github.com/' + item.author}>@{item.author}</a>
            </span>
          )}
          {item.mergedBy && (
            <span>
              Merged by{' '}
              <a href={'https://github.com/' + item.mergedBy}>
                @{item.mergedBy}
              </a>
            </span>
          )}
          <a href={link('timeline', filters) + '#' + id}>Permalink</a>
        </div>
        <div className="ak-links">
          <Sources sources={item.sources} />
        </div>
        <Related item={item} workspace={workspace} />
      </details>
    </div>
  );
}

function Timeline(selection: Selection) {
  const { work, events, filters } = selection;
  const rows = [...events, ...work].sort((a, b) =>
    compareDates(a, b, !!filters.order),
  );
  const months = Map.groupBy(rows, (row) => row.date.slice(0, 7));
  return Array.from(months, ([month, items]) => (
    <section key={month}>
      <h2>{monthName.format(new Date(month + '-01'))}</h2>
      {items.map((item) =>
        'action' in item ? (
          <EventRow key={item.id} item={item} selection={selection} />
        ) : (
          <div className="ak-event ak-publication" key={item.id}>
            <time dateTime={item.date}>
              {dayName.format(new Date(item.date))}
              {selection.workspace.events.length > 0 && ' · Published'}
            </time>
            <a data-astro-reload="" href={item.href} lang={item.lang}>
              {highlightMatches(item.title, selection.needle)}
            </a>
          </div>
        ),
      )}
    </section>
  ));
}

function Results(selection: Selection) {
  const { view, work, events, count, needle } = selection;
  const timeline = view === 'timeline';
  return (
    <>
      {!count && (
        <p className="blog-empty">
          {needle
            ? 'No matches. Try another search.'
            : 'No matches. Try another filter.'}
        </p>
      )}
      {!timeline && !!work.length && (
        <section>
          {view === 'overview' && <h2>Work</h2>}
          {work.map((item) => (
            <WorkRow item={item} key={item.id} selection={selection} />
          ))}
        </section>
      )}
      {timeline ? (
        <Timeline {...selection} />
      ) : (
        view === 'overview' &&
        !!events.length && (
          <section>
            <h2>Events</h2>
            {events.map((item) => (
              <EventRow key={item.id} item={item} selection={selection} />
            ))}
          </section>
        )
      )}
    </>
  );
}

export function AKernelWorkspace(selection: Selection) {
  return (
    <>
      {selection.view !== 'overview' && <WorkspaceFilters {...selection} />}
      <div className="ak-workspace" data-repository={selection.filters.repo}>
        <h1 className="visually-hidden">AKernel {label(selection.view)}</h1>
        {selection.ignored && (
          <p role="status">
            Unknown filters were ignored.{' '}
            <a href={link(selection.view, selection.filters)}>
              Clear invalid filters
            </a>
          </p>
        )}
        {selection.view === 'overview' && !selection.needle ? (
          <Overview {...selection} />
        ) : (
          <Results {...selection} />
        )}
      </div>
    </>
  );
}
