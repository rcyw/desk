import { useEffect, useState } from 'react';
import type { Listing, SearchEntry } from './ListSearch';
import type { BlogCatalog } from '../lib/blog';
import { sitePath } from '../lib/site-path';

const catalogs = {
  post: 'blog',
  project: 'github',
  issue: 'brief',
  paper: 'papers',
  note: 'research',
  prompt: 'prompts',
} as const;
type Kind = keyof typeof catalogs;
type Catalog = BlogCatalog | { entries: SearchEntry[] };
const pending = new Map<Kind, Promise<Catalog>>();
let owner: ServiceWorker | null | undefined;

function loadCatalog(kind: Kind) {
  const worker = navigator.serviceWorker?.controller;
  if (owner !== worker) {
    pending.clear();
    owner = worker;
  }
  const existing = pending.get(kind);
  if (existing) return existing;
  const request = fetch(sitePath(`/search/${catalogs[kind]}.v1.json`), {
    cache: 'no-cache',
  }).then(async (response) => {
    if (!response.ok) throw new Error('Search catalog unavailable');
    const data = await response.json();
    if (
      kind === 'post'
        ? !Array.isArray(data?.posts) || !Array.isArray(data?.topics)
        : !Array.isArray(data?.entries)
    )
      throw new Error('Invalid search catalog');
    if (kind === 'project') {
      const {
        topics,
        entries,
      }: {
        topics: BlogCatalog['topics'];
        entries: (SearchEntry & { topicIds: string[] })[];
      } = data;
      return {
        entries: entries.map(({ topicIds, ...entry }) => ({
          ...entry,
          topics: topics.filter((topic) => topicIds.includes(topic.id)),
        })),
      };
    }
    return data as Catalog;
  });
  pending.set(kind, request);
  request.catch(() => {
    if (pending.get(kind) === request) pending.delete(kind);
  });
  return request;
}

export function useSearchCatalog(
  listing: Listing | undefined,
  searching: boolean,
) {
  const kind = listing?.kind === 'item' ? undefined : listing?.kind;
  const [catalog, setCatalog] = useState<Catalog | null>();
  useEffect(() => {
    if (!kind) return;
    const key = kind;
    let active = true;
    const sw = navigator.serviceWorker;
    function read() {
      const request = loadCatalog(key);
      request.then(
        (data) => {
          if (active && request === pending.get(key)) setCatalog(data);
        },
        () => {
          if (active && searching && !pending.has(key))
            setCatalog((previous) => previous ?? null);
        },
      );
    }
    async function prepare() {
      // Wait for the installing worker so the first background read is cached offline.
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
  }, [kind, searching]);
  return catalog;
}
