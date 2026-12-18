import { render } from 'astro:content';
import { promptHref, readPrompts } from '../../lib/prompts';

export async function GET() {
  const prompts = await readPrompts();
  const entries = await Promise.all(
    prompts.map(async (prompt) => {
      const { id, data } = prompt;
      const { headings } = await render(prompt);
      return {
        href: promptHref(id),
        title: data.title,
        lang: data.lang,
        detail: data.description,
        date: data.updatedAt ?? data.publishedAt,
        sections: headings
          .filter(({ depth }) => depth === 2 || depth === 3)
          .map(({ text, slug }) => ({ title: text, slug })),
      };
    }),
  );
  return Response.json({ entries });
}
