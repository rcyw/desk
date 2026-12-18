import { paperHref, readPapers } from '../../lib/papers';

export async function GET() {
  const { papers } = await readPapers();
  return Response.json({
    entries: papers.map(({ id, data }) => ({
      href: paperHref(id),
      title: data.title,
      lang: data.lang,
      detail: data.paper.title,
      date: data.publishedAt,
      source: `${data.paper.source} · ${data.paper.version}`,
    })),
  });
}
