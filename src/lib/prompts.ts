import { getCollection, render } from 'astro:content';
import { sitePath } from './site-path';
import { promptPath } from './content-paths';

export const promptHref = (entry: string) =>
  sitePath(`/prompts/${promptPath(entry).slug}/`);

export async function readPrompts() {
  const prompts = await getCollection('prompts');
  const files = new Map<string, string>();
  for (const { id } of prompts) {
    const { slug } = promptPath(id);
    const previous = files.get(slug);
    if (previous)
      throw new Error(
        `Duplicate prompt slug "${slug}" in ${previous} and ${id}`,
      );
    files.set(slug, id);
  }
  return prompts.sort(
    (a, b) =>
      (b.data.updatedAt ?? b.data.publishedAt).localeCompare(
        a.data.updatedAt ?? a.data.publishedAt,
      ) || a.id.localeCompare(b.id),
  );
}

export async function promptCatalog() {
  const prompts = await readPrompts();
  return Promise.all(
    prompts.map(async (prompt) => {
      const { id, data } = prompt;
      const { headings } = await render(prompt);
      const entry = {
        href: promptHref(id),
        title: data.title,
        ...(data.tags && { tags: data.tags }),
        lang: data.lang,
        detail: data.description,
        date: data.updatedAt ?? data.publishedAt,
      };
      return {
        summary: {
          ...entry,
          category: promptPath(id).category,
          // Each H2 introduces one template, including any translated versions.
          count: headings.filter(({ depth }) => depth === 2).length,
        },
        search: {
          ...entry,
          sections: headings
            .filter(({ depth }) => depth === 2 || depth === 3)
            .map(({ text, slug }) => ({ title: text, slug })),
        },
      };
    }),
  );
}

export type PromptSummary = Awaited<
  ReturnType<typeof promptCatalog>
>[number]['summary'];
