import { sitePath } from './site-path';
import { getCollection } from 'astro:content';
import type { CollectionEntry } from 'astro:content';

export type Brief = CollectionEntry<'briefs'>;

export const briefName = 'AI Brief';
export const briefHref = (id: string) => sitePath(`/brief/${id}/`);

export function briefListing(briefs: Brief[]) {
  return {
    kind: 'issue' as const,
    entries: briefs.map(({ id, data }) => ({
      href: briefHref(id),
      title: data.title,
      lang: data.lang,
      detail: data.description,
      date: id,
    })),
  };
}

export async function readBriefs(): Promise<Brief[]> {
  const briefs = await getCollection('briefs');
  return briefs.sort((a, b) => b.id.localeCompare(a.id));
}
