import { useEffect, useState } from 'react';
import { highlightMatches, TopicLinks, type BlogListing } from './ListSearch';
import type { BlogCatalog } from '../lib/blog';
import { sitePath } from '../lib/site-path';

let pending: Promise<BlogCatalog> | undefined;
let owner: ServiceWorker | null | undefined;

function loadCatalog() {
  const worker = navigator.serviceWorker?.controller;
  if (pending && owner === worker) return pending;
  owner = worker;
  const request = fetch(sitePath('/search/blog.v1.json'), {
    cache: 'no-cache',
  }).then(async (response) => {
    if (!response.ok) throw new Error('Blog catalog unavailable');
    const data = await response.json();
    if (!Array.isArray(data?.posts) || !Array.isArray(data?.topics))
      throw new Error('Invalid Blog catalog');
    return data as BlogCatalog;
  });
  pending = request;
  request.catch(() => {
    if (pending === request) pending = undefined;
  });
  return request;
}

export function useBlogCatalog(
  blog: BlogListing | undefined,
  searching: boolean,
) {
  const [catalog, setCatalog] = useState<BlogCatalog | null>();
  useEffect(() => {
    if (!blog) return;
    let active = true;
    const sw = navigator.serviceWorker;
    function read() {
      const request = loadCatalog();
      request.then(
        (data) => {
          if (active && request === pending) setCatalog(data);
        },
        () => {
          if (active && searching && !pending)
            setCatalog((previous) => previous ?? null);
        },
      );
    }
    async function prepare() {
      // The first install fetches this file. Let controllerchange reuse it.
      if (
        sw &&
        !sw.controller &&
        (await sw.getRegistration().catch(() => undefined))?.installing
      )
        return;
      if (active) read();
    }
    sw?.addEventListener('controllerchange', read);
    let frame = 0;
    if (searching) read();
    else
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(prepare);
      });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      sw?.removeEventListener('controllerchange', read);
    };
  }, [blog, searching]);
  return catalog;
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
                  {highlightMatches(post.title, needle)}
                </a>
              </h2>
              <div className="blog-post-meta">
                <TopicLinks
                  topics={topics.filter((topic) =>
                    post.topics.includes(topic.id),
                  )}
                />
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
