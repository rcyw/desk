import { useLayoutEffect, useRef, useState } from 'react';
import type { PromptSummary } from '../lib/prompts';
import type { LatestListing } from '../lib/latest';
import type { BlogCatalog } from '../lib/blog';

import type { WorkspaceListing } from '../lib/akernel-model';

export type BlogListing = BlogCatalog & {
  kind: 'post';
  total: number;
};

export interface SearchEntry {
  title: string;
  href: string;
  lang: string;
  detail: string;
  date: string;
  tags?: string[];
  topics?: BlogCatalog['topics'];
  source?: string;
  keywords?: string;
  app?: string;
  launch?: 'akernel';
  sections?: { title: string; slug: string }[];
}

type SearchScope = { id: string; title: string; lang: string };

export type Listing =
  | WorkspaceListing
  | LatestListing
  | BlogListing
  | { kind: 'prompt'; total: number; entries: PromptSummary[] }
  | {
      kind: 'project' | 'issue' | 'paper' | 'note';
      scope?: SearchScope;
      total: number;
    };

const magnifier = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    shapeRendering="crispEdges"
    aria-hidden="true"
  >
    <path
      fill="currentColor"
      d="M4 1h5v1h2v2h1v5h-1v1h1v1h1v1h1v1h1v2h-2v-1h-1v-1h-1v-1h-1v-1H9v1H4v-1H2V9H1V4h1V2h2z"
    />
    <path fill="#c4d2ed" d="M4 3h5v1h1v5H9v1H4V9H3V4h1z" />
    <path fill="#fff" d="M4 4h3v1H5v2H4z" />
  </svg>
);

export function ListSearch({
  listing,
  total = 'total' in listing ? listing.total : undefined,
  label,
  query,
  allDesk,
  onScope,
  onQuery,
}: {
  listing: Listing;
  total?: number;
  label: string;
  query: string;
  allDesk: boolean;
  onScope?: (value: boolean) => void;
  onQuery: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const expanded = open || !!query;
  const unit = listing.kind === 'prompt' ? 'collection' : listing.kind;
  const localLabel =
    listing.kind === 'post' ? 'Search Blog titles' : `Search ${label}`;
  const action = expanded
    ? 'Close search'
    : onScope
      ? `Search ${listing.kind}s`
      : localLabel;

  // A restored query should not bring up the phone keyboard.
  useLayoutEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function close() {
    onScope?.(false);
    onQuery('');
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }

  return (
    <div className="blog-search">
      {expanded && (
        <label>
          {magnifier}
          <input
            ref={input}
            className="p9-field"
            type="search"
            value={query}
            autoComplete="off"
            spellCheck={false}
            aria-label={allDesk ? 'Search All Desk' : localLabel}
            placeholder={onScope ? 'Search' : localLabel}
            onFocus={() => setOpen(true)}
            onChange={(event) => onQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                close();
              }
            }}
          />
          {!allDesk && total !== undefined && (
            <span className="blog-search-total" aria-hidden="true">
              {total} {unit}
              {total === 1 ? '' : 's'}
            </span>
          )}
        </label>
      )}
      {expanded && onScope && (
        <button
          type="button"
          className="p9-button surface-button scope-toggle"
          aria-pressed={allDesk}
          onClick={() => {
            onScope(!allDesk);
            input.current?.focus();
          }}
        >
          All Desk
        </button>
      )}
      <button
        ref={button}
        type="button"
        className="p9-button surface-button"
        aria-label={action}
        title={action}
        aria-expanded={expanded}
        onClick={expanded ? close : () => setOpen(true)}
      >
        {expanded ? 'Close' : magnifier}
      </button>
    </div>
  );
}

export function highlightMatches(title: string, needle: string) {
  if (!needle) return title;
  const parts = [];
  const text = title.toLowerCase();
  let start = 0;
  let index = text.indexOf(needle);
  while (index !== -1) {
    parts.push(
      title.slice(start, index),
      <mark key={index}>{title.slice(index, index + needle.length)}</mark>,
    );
    start = index + needle.length;
    index = text.indexOf(needle, start);
  }
  return [...parts, title.slice(start)];
}

export function PreviewTitle({
  as: Heading = 'h2',
  title,
  lang,
  tags,
  needle = '',
}: Pick<SearchEntry, 'title' | 'lang' | 'tags'> & {
  as?: 'h2' | 'h3' | 'span';
  needle?: string;
}) {
  const heading = (
    <Heading className="post-preview-title" lang={lang}>
      {highlightMatches(title, needle)}
    </Heading>
  );
  if (!tags?.length) return heading;
  return (
    <div className="tagged-title">
      {heading}
      {tags.map((tag) => (
        <span className="tech-tag" key={tag}>
          {highlightMatches(tag, needle)}
        </span>
      ))}
    </div>
  );
}

export function TopicLinks({
  topics,
  needle = '',
}: {
  topics: BlogCatalog['topics'];
  needle?: string;
}) {
  if (!topics.length) return null;
  return (
    <span className="topic-links" role="group" aria-label="Topics">
      {topics.map((topic) => (
        <a key={topic.id} href={topic.href} lang={topic.lang}>
          {highlightMatches(topic.title, needle)}
        </a>
      ))}
    </span>
  );
}

export function matchingEntries(entries: SearchEntry[], needle: string) {
  const matches = (value?: string) => value?.toLowerCase().includes(needle);
  const results: SearchEntry[] = [];
  for (const entry of entries) {
    const { title, detail, date, source, topics, sections } = entry;
    const matchedSections = sections?.filter((section) =>
      matches(section.title),
    );
    if (
      matchedSections?.length ||
      [title, detail, date, source, entry.app, entry.keywords].some(matches) ||
      entry.tags?.some(matches) ||
      topics?.some((topic) => matches(topic.title))
    ) {
      results.push(sections ? { ...entry, sections: matchedSections } : entry);
    }
  }
  return results;
}

export function SearchResults({
  scope,
  entries,
  needle,
}: {
  scope?: SearchScope;
  entries: SearchEntry[];
  needle: string;
}) {
  return (
    <>
      {scope ? (
        <header className="blog-heading" lang={scope.lang}>
          <h1>{scope.title}</h1>
        </header>
      ) : (
        <h1 className="visually-hidden">Search results</h1>
      )}
      {entries.length ? (
        <ol className="post-list" role="list">
          {entries.map(
            ({
              title,
              href,
              lang,
              detail,
              date,
              tags,
              topics,
              source,
              sections,
              app,
              launch,
            }) => {
              const time = date && (
                <time dateTime={date}>{highlightMatches(date, needle)}</time>
              );
              return (
                <li key={href} className={topics ? 'project-row' : undefined}>
                  <a
                    className="post-preview"
                    href={href}
                    data-desk-app={launch}
                    data-astro-reload={launch ? undefined : ''}
                  >
                    <div className="post-preview-copy">
                      {app && <span className="desk-search-app">{app}</span>}
                      <PreviewTitle
                        title={title}
                        lang={lang}
                        tags={tags}
                        needle={needle}
                      />
                      <p lang={source ? undefined : lang}>
                        {highlightMatches(detail, needle)}
                      </p>
                      {source && <p>{highlightMatches(source, needle)}</p>}
                    </div>
                    {!topics && time}
                  </a>
                  {!!sections?.length && (
                    <ul className="prompt-matches" lang={lang}>
                      {sections.map(({ title, slug }) => (
                        <li key={slug}>
                          <a href={href + '#' + slug} data-astro-reload="">
                            {highlightMatches(title, needle)}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                  {topics && (
                    <div className="project-meta">
                      <TopicLinks topics={topics} needle={needle} />
                      {time}
                    </div>
                  )}
                </li>
              );
            },
          )}
        </ol>
      ) : (
        <p className="blog-empty">No matches. Try another search.</p>
      )}
    </>
  );
}
