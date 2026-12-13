import { useLayoutEffect, useRef, useState } from 'react';
import type { BlogCatalog } from '../lib/blog';

export type Listing = BlogCatalog & { offset: number; size: number };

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

export function BlogSearch({
  total,
  query,
  onQuery,
}: {
  total: number;
  query: string;
  onQuery: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const expanded = open || !!query;
  const action = expanded ? 'Close search' : 'Search posts';

  // A restored query should not bring up the phone keyboard.
  useLayoutEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function close() {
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
            aria-label="Search Blog titles"
            placeholder={`Search ${total} ${total === 1 ? 'post' : 'posts'}`}
            onFocus={() => setOpen(true)}
            onChange={(event) => onQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                close();
              }
            }}
          />
        </label>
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

export function matchingPosts(
  { posts, offset, size }: Listing,
  needle: string,
) {
  return needle
    ? posts.filter((post) => post.title.toLowerCase().includes(needle))
    : posts.slice(offset, offset + size);
}

function highlightedTitle(title: string, needle: string) {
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

export function BlogPosts({
  posts,
  topics,
  needle,
}: BlogCatalog & { needle: string }) {
  return (
    <>
      <h1 className="visually-hidden">Posts</h1>
      {posts.length ? (
        <ol className="post-list" role="list">
          {posts.map((post) => (
            <li className="blog-post-row" key={post.href}>
              <h2 className="post-preview-title" lang={post.lang}>
                <a
                  className="blog-post-title"
                  href={post.href}
                  data-astro-reload=""
                >
                  {highlightedTitle(post.title, needle)}
                </a>
              </h2>
              <div className="blog-post-meta">
                {post.topics.length > 0 && (
                  <span
                    className="topic-links"
                    role="group"
                    aria-label="Topics"
                  >
                    {topics
                      .filter((topic) => post.topics.includes(topic.id))
                      .map((topic) => (
                        <a key={topic.id} href={topic.href} lang={topic.lang}>
                          {topic.title}
                        </a>
                      ))}
                  </span>
                )}
                <time dateTime={post.date}>{post.date}</time>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="blog-empty">
          {needle ? 'No matching titles. Try another search.' : 'No posts yet.'}
        </p>
      )}
    </>
  );
}
