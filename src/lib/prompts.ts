import { getCollection } from 'astro:content';
import { sitePath } from './site-path';

export const promptHref = (id: string) => sitePath(`/prompts/${id}/`);

export async function readPrompts() {
  return (await getCollection('prompts')).sort(
    (a, b) =>
      b.data.publishedAt.localeCompare(a.data.publishedAt) ||
      a.id.localeCompare(b.id),
  );
}
