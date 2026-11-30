import { getCollection } from 'astro:content';
import type { CollectionEntry } from 'astro:content';
import { deskApps } from './desk-apps';

export type ResearchNote = CollectionEntry<'research'>;

export const researchHref = (id: string) =>
  `${deskApps.research.entryPath}${id}/`;

export async function readResearchNotes(): Promise<ResearchNote[]> {
  const notes = await getCollection('research');
  return notes.sort(
    (a, b) =>
      b.data.archiveDate.localeCompare(a.data.archiveDate) ||
      a.id.localeCompare(b.id),
  );
}
