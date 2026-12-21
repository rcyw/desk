import { promptCatalog } from '../../lib/prompts';

export async function GET() {
  const entries = (await promptCatalog()).map(
    ({ summary: { title, detail, lang, date, href }, sections }) => ({
      href,
      title,
      lang,
      detail,
      date,
      sections,
    }),
  );
  return Response.json({ entries });
}
