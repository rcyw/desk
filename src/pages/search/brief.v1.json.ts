import { briefHref, readBriefs } from '../../lib/briefs';
export async function GET() {
  const briefs = await readBriefs();
  return Response.json({
    entries: briefs.map(({ id, data }) => ({
      href: briefHref(id),
      title: data.title,
      lang: data.lang,
      detail: data.description,
      date: id,
    })),
  });
}
