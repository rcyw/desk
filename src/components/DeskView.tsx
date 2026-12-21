import { useMemo, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { deskAppIds, deskApps, type DeskApp } from '../lib/desk-apps';
import { leaveList, resumeList } from '../lib/reading-position';
import { ranges, type RangeDays } from '../lib/latest';
import { LatestCount, LatestList, LatestRanges, useLatest } from './Latest';
import {
  PromptLibrary,
  PromptFilters,
  usePromptLibrary,
  promptSearchEntries,
} from './PromptLibrary';
import { BlogPosts } from './BlogPosts';
import { useSearchCatalog } from './useSearchCatalog';
import {
  ListSearch,
  matchingEntries,
  SearchResults,
  type Listing,
} from './ListSearch';

export interface DeskPage {
  app: DeskApp;
  path: string;
  height: number;
  html: string;
  views: string;
  footer: string;
  listing?: Listing;
}

interface Props {
  page: DeskPage;
  active: boolean;
  shaded: boolean;
  onLaunch: (app: DeskApp, path: string) => void;
}

export function DeskView({ page, active, shaded, onLaunch }: Props) {
  const { listing, app } = page;
  const { label, mainId } = deskApps[app];
  const content = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const beforeSearch = useRef(0);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const [selectedDays, setDays] = useState<RangeDays>();
  const latest = useLatest(
    listing?.kind === 'item' ? listing : undefined,
    selectedDays,
    needle,
  );
  const days = latest?.days;
  function changeDays(value: RangeDays) {
    if (value === days) return;
    position.current = beforeSearch.current = 0;
    setDays(value);
  }
  const library = usePromptLibrary(
    listing?.kind === 'prompt' ? listing.entries : undefined,
  );
  const {
    collections,
    view: { filter, collapsed },
  } = library;
  const blog = listing?.kind === 'post' ? listing : undefined;
  const index = useSearchCatalog(listing, !!needle);
  const blogIndex = index && 'posts' in index ? index : undefined;
  const posts = needle
    ? blogIndex?.posts.filter((post) =>
        post.title.toLowerCase().includes(needle),
      )
    : blog?.posts;
  const scope = listing && 'scope' in listing ? listing.scope : undefined;
  const entries = index && 'entries' in index ? index.entries : undefined;
  const scoped = useMemo(() => {
    if (collections && entries)
      return promptSearchEntries(collections, entries);
    return scope
      ? entries
          ?.filter((entry) =>
            entry.topics?.some((topic) => topic.id === scope.id),
          )
          .map((entry) => ({
            ...entry,
            topics: entry.topics?.filter((topic) => topic.id !== scope.id),
          }))
      : entries;
  }, [entries, scope, collections]);
  const results =
    scoped && needle ? matchingEntries(scoped, needle) : undefined;
  const searchStatus =
    listing && !latest && needle && !index
      ? index === null
        ? 'Search unavailable. Close and reopen search to retry.'
        : 'Loading search…'
      : undefined;
  const count = results?.length ?? posts?.length ?? 0;

  const focusArticle = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const saved = resumeList(page.path);
    if (!saved) return;
    position.current = saved.top;
    if (saved.days && ranges.includes(saved.days)) setDays(saved.days);
    if (saved.prompts && listing?.kind === 'prompt')
      library.restore(saved.prompts);
    if (listing) {
      beforeSearch.current = saved.beforeSearch ?? 0;
      setQuery(saved.query);
    }
    if (saved.keyboard)
      focusArticle.current = saved.article + (saved.hash ?? '');
  }, [page.path, listing]);

  useLayoutEffect(() => {
    if (focusArticle.current && !searchStatus) {
      // Wait for the original search results before returning keyboard focus.
      const frame = requestAnimationFrame(() => {
        const article = focusArticle.current;
        focusArticle.current = undefined;
        if (document.activeElement !== document.body) return;
        const links = content.current!.querySelectorAll<HTMLAnchorElement>(
          'a[data-astro-reload]',
        );
        [...links]
          .find((link) => link.pathname + link.hash === article)
          ?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [page.path, searchStatus]);

  useLayoutEffect(() => {
    if (searchStatus) return;
    const main = content.current!;
    const remember = () => {
      if (main.clientHeight) position.current = main.scrollTop;
    };
    const restore = () => {
      if (main.clientHeight) main.scrollTop = position.current;
    };
    // Raising a window or moving the persisted island can reset nested scroll containers.
    restore();
    main.addEventListener('scroll', remember);
    document.addEventListener('astro:before-swap', remember);
    document.addEventListener('astro:after-swap', restore);
    return () => {
      main.removeEventListener('scroll', remember);
      document.removeEventListener('astro:before-swap', remember);
      document.removeEventListener('astro:after-swap', restore);
    };
  }, [active, shaded, query, days, filter, searchStatus]);

  function handleLink(event: MouseEvent) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !(event.target instanceof Element)
    )
      return;
    const link = event.target.closest<HTMLAnchorElement>('a[href]');
    if (!link || link.origin !== location.origin) return;
    if (link.hasAttribute('data-astro-reload')) {
      leaveList({
        path: page.path,
        article: link.pathname,
        hash: link.hash,
        days: selectedDays,
        prompts: collections ? library.view : undefined,
        top: content.current!.scrollTop,
        query,
        beforeSearch: needle ? beforeSearch.current : undefined,
        keyboard: event.detail === 0,
      });
    } else if (link.dataset.deskApp) {
      if (link.href === location.href) event.preventDefault();
      onLaunch(link.dataset.deskApp as DeskApp, link.pathname);
    }
  }

  return (
    <div
      className="blog-window"
      onClick={handleLink}
      data-searching={needle ? true : undefined}
    >
      <nav className="blog-toolbar" aria-label={label + ' navigation'}>
        {latest ? (
          <LatestRanges days={latest.days} onDays={changeDays} />
        ) : collections ? (
          <PromptFilters
            value={filter}
            onChange={(value) => {
              if (value === filter) return;
              position.current = beforeSearch.current = 0;
              library.select(value);
            }}
          />
        ) : (
          <div
            className="blog-slot"
            dangerouslySetInnerHTML={{ __html: page.views }}
          />
        )}
        {listing && (
          <ListSearch
            listing={listing}
            total={
              latest?.total ??
              collections?.length ??
              blogIndex?.posts.length ??
              scoped?.length
            }
            label={label}
            query={query}
            onQuery={(value) => {
              if (!needle) beforeSearch.current = content.current!.scrollTop;
              position.current = value.trim() ? 0 : beforeSearch.current;
              setQuery(value);
            }}
          />
        )}
        <div className="blog-toolbar-actions">
          {deskAppIds
            .filter((id) => id !== app)
            .map((id) => (
              <a
                key={id}
                className="blog-toolbar-link"
                href={deskApps[id].entryPath}
                data-desk-app={id}
              >
                {deskApps[id].label}
              </a>
            ))}
        </div>
      </nav>
      <div
        ref={content}
        className="blog-content"
        role="main"
        aria-label={label}
        id={mainId}
        tabIndex={-1}
      >
        {latest ? (
          <div className="blog-page latest-page">
            <LatestList view={latest} onDays={changeDays} needle={needle} />
          </div>
        ) : results ? (
          <div className="blog-page">
            <SearchResults scope={scope} entries={results} needle={needle} />
          </div>
        ) : searchStatus ? (
          <div className="blog-page">
            <p>{searchStatus}</p>
          </div>
        ) : collections ? (
          <PromptLibrary
            entries={collections}
            filter={filter}
            collapsed={collapsed}
            onToggle={library.toggle}
          />
        ) : blog && posts ? (
          <div className="blog-page">
            <BlogPosts
              posts={posts}
              topics={(needle && blogIndex ? blogIndex : blog).topics}
              needle={needle}
            />
          </div>
        ) : (
          <div
            className="blog-page"
            dangerouslySetInnerHTML={{ __html: page.html }}
          />
        )}
      </div>
      <footer className="reading-footer blog-footer">
        {latest ? (
          <LatestCount view={latest} />
        ) : (
          listing && (
            <output className="blog-result-count" aria-live="polite">
              {searchStatus ??
                (needle
                  ? `${count} ${count === 1 ? 'match' : 'matches'}`
                  : collections
                    ? `${collections.length} ${collections.length === 1 ? 'collection' : 'collections'}`
                    : '')}
            </output>
          )
        )}
        {/* Reading controls may already have upgraded this server-rendered markup. */}
        <div
          className="blog-slot"
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: page.footer }}
        />
      </footer>
    </div>
  );
}
