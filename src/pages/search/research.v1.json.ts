import { readResearchNotes, researchHref } from '../../lib/research';

export async function GET() {
  const notes = await readResearchNotes();
  return Response.json({
    entries: notes.map(({ id, data }) => ({
      href: researchHref(id),
      title: data.title,
      lang: data.lang,
      detail: data.description,
      date: data.archiveDate,
    })),
  });
}
