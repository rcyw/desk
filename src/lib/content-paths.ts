const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function topicId(entry: string): string {
  const id = entry.slice(0, -3);
  if (!entry.endsWith('.md') || !slugPattern.test(id)) {
    throw new Error(
      `Expected a topic at <slug>.md with a lowercase, hyphenated name. Found ${entry}`,
    );
  }
  return id;
}

export function postId(entry: string): string {
  const parts = entry.split('/');
  const filename = parts.at(-1) ?? '';
  const id = filename.slice(0, -3);
  const category = parts[0];
  if (id === 'topics' || id === 'page')
    throw new Error(`Blog reserves the slug "${id}" for navigation.`);
  if (
    !filename.endsWith('.md') ||
    !slugPattern.test(id) ||
    id === 'index' ||
    parts.length > 2 ||
    (parts.length === 2 &&
      (category === 'assets' ||
        category === 'topics' ||
        !slugPattern.test(category)))
  ) {
    throw new Error(
      `Expected a Blog post at <slug>.md or <category>/<slug>.md. Found ${entry}`,
    );
  }
  return id;
}

export function libraryId(
  entry: string,
  collection: 'papers' | 'prompts' | 'github' | 'research',
): string {
  const id = entry.slice(0, -3);
  if (collection === 'github' && id === 'topics') {
    throw new Error('GitHub reserves the slug "topics" for its topic index.');
  }
  if (collection === 'research' && id === 'page') {
    throw new Error('Research reserves the slug "page" for pagination.');
  }
  if (!entry.endsWith('.md') || !slugPattern.test(id) || id === 'index') {
    const label = {
      papers: 'paper note',
      prompts: 'prompt collection',
      github: 'GitHub project reference',
      research: 'research note',
    }[collection];
    throw new Error(
      `Expected a ${label} at <slug>.md with a lowercase, hyphenated name. Found ${entry}`,
    );
  }
  return id;
}

export function briefId(entry: string): string {
  const [, year, month, date] =
    /^(\d{4})\/(\d{2})\/(\d{4}-\d{2}-\d{2})\.md$/.exec(entry) ?? [];
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (
    !date ||
    !date.startsWith(`${year}-${month}-`) ||
    Number.isNaN(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== date
  ) {
    throw new Error(
      `Expected an AI Brief at YYYY/MM/YYYY-MM-DD.md with a matching calendar date. Found ${entry}`,
    );
  }
  return date;
}

export const promptCategories = {
  engineering: 'Engineering',
  creative: 'Creative',
  learning: 'Learning',
  productivity: 'Productivity',
} as const;
export type PromptCategory = keyof typeof promptCategories;

export function promptPath(entry: string) {
  const parts = entry.split('/');
  const [category, filename] = parts;
  if (!Object.hasOwn(promptCategories, category) || parts.length !== 2)
    throw new Error(
      `Expected a prompt at <category>/<slug>.md. Found ${entry}`,
    );
  return {
    category: category as PromptCategory,
    slug: libraryId(filename, 'prompts'),
  };
}

/** Public keys omit the deployment base and the original article's category. */
export function akernelId(entry: string) {
  if (entry === 'overview.yaml') return 'overview';
  const parts = /^(events|notes)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/.exec(entry);
  if (
    !parts ||
    [
      'index',
      'assets',
      'overview',
      'work',
      'timeline',
      'notes',
      'events',
    ].includes(parts[2])
  )
    throw new Error(
      `Expected AKernel overview.yaml or (events|notes)/<slug>.md. Found ${entry}`,
    );
  return entry.slice(0, -3);
}
