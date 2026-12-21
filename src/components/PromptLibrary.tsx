import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PromptView } from '../lib/reading-position';
import type { SearchEntry } from './ListSearch';
import { promptCategories, type PromptCategory } from '../lib/content-paths';
import type { PromptSummary } from '../lib/prompts';

type PromptFilter = PromptView['filter'];
const categories = Object.keys(promptCategories) as PromptCategory[];
const filters = { all: 'All', ...promptCategories };

export function usePromptLibrary(entries?: PromptSummary[]) {
  const [view, setView] = useState<PromptView>({
    filter: 'all',
    collapsed: [],
  });
  const { filter, collapsed } = view;
  const collections = useMemo(
    () =>
      filter === 'all'
        ? entries
        : entries?.filter((item) => item.category === filter),
    [entries, filter],
  );
  function restore(saved: PromptView) {
    setView({
      filter: entries?.some((item) => item.category === saved.filter)
        ? saved.filter
        : 'all',
      collapsed: Array.isArray(saved.collapsed) ? saved.collapsed : [],
    });
  }
  function toggle(category: PromptCategory) {
    setView({
      filter,
      collapsed: collapsed.includes(category)
        ? collapsed.filter((id) => id !== category)
        : [...collapsed, category],
    });
  }
  return {
    view,
    collections,
    restore,
    toggle,
    select: (filter: PromptFilter) => setView({ filter, collapsed }),
  };
}

// Use the visible library for membership, even if an offline index predates a category move.
export function promptSearchEntries(
  collections: PromptSummary[],
  index: SearchEntry[],
) {
  const sections = new Map(index.map((entry) => [entry.href, entry.sections]));
  return collections.map((entry) => ({
    ...entry,
    sections: sections.get(entry.href),
  }));
}

function CategoryArrow() {
  return (
    <svg
      aria-hidden="true"
      width="9"
      height="5"
      viewBox="0 0 9 5"
      shapeRendering="crispEdges"
    >
      <path
        fill="currentColor"
        d="M0 0h9v1H8v1H7v1H6v1H5v1H4V4H3V3H2V2H1V1H0z"
      />
    </svg>
  );
}

export function PromptFilters({
  value,
  onChange,
}: {
  value: PromptFilter;
  onChange: (category: PromptFilter) => void;
}) {
  return (
    <>
      <div className="prompt-filters" role="group" aria-label="Category">
        {Object.entries(filters).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="p9-button surface-button"
            aria-pressed={value === key}
            onClick={() => onChange(key as PromptFilter)}
          >
            {label}
          </button>
        ))}
      </div>
      <span className="prompt-filter">
        <select
          className="p9-button surface-button"
          aria-label="Category"
          value={value}
          onChange={(event) => onChange(event.target.value as PromptFilter)}
        >
          {Object.entries(filters).map(([key, label]) => (
            <option key={key} value={key}>
              {key === 'all' ? 'All categories' : label}
            </option>
          ))}
        </select>
        <CategoryArrow />
      </span>
    </>
  );
}

export function PromptLibrary({
  entries,
  collapsed,
  onToggle,
  filter,
}: {
  entries: PromptSummary[];
  collapsed: PromptCategory[];
  onToggle: (category: PromptCategory) => void;
  filter: PromptFilter;
}) {
  const toggled = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    // Collapsing a sticky group can move its button above the scrollport.
    toggled.current?.scrollIntoView({ block: 'nearest' });
    toggled.current = null;
  }, [collapsed]);
  const Heading = filter === 'all' ? 'h3' : 'h2';
  return (
    <div className="blog-page prompt-library">
      <h1 className="visually-hidden">Prompts</h1>
      {!entries.length && (
        <p className="blog-empty">No prompt collections yet.</p>
      )}
      {categories.map((category) => {
        const group = entries.filter((entry) => entry.category === category);
        if (!group.length) return null;
        const open = filter !== 'all' || !collapsed.includes(category);
        const label = promptCategories[category];
        return (
          <section key={category}>
            {filter === 'all' && (
              <h2>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={(event) => {
                    toggled.current = event.currentTarget;
                    onToggle(category);
                  }}
                >
                  <CategoryArrow />
                  {label}
                  <span>
                    {group.length}{' '}
                    {group.length === 1 ? 'collection' : 'collections'}
                  </span>
                </button>
              </h2>
            )}
            {open && (
              <ol className="post-list" role="list" aria-label={label}>
                {group.map(({ href, title, lang, detail, count }) => {
                  return (
                    <li key={href}>
                      <a
                        className="post-preview"
                        href={href}
                        data-astro-reload=""
                      >
                        <Heading className="post-preview-title" lang={lang}>
                          {title}
                        </Heading>
                        <span className="prompt-count">
                          {count} {count === 1 ? 'prompt' : 'prompts'}
                        </span>
                        <p lang={lang}>{detail}</p>
                      </a>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        );
      })}
    </div>
  );
}
