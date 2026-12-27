import { defineCollection, reference } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import {
  akernelId,
  briefId,
  libraryId,
  postId,
  promptPath,
  topicId,
} from './lib/content-paths';

import { actions, components, workTypes } from './lib/akernel-model';

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const text = z.string().trim().min(1);
const webUrl = z.url({ protocol: /^https?$/ });
const source = z.object({
  id: slug.optional(),
  label: text,
  url: webUrl.optional(),
  revision: text.optional(),
});
const markdownEntries = ['**/*.[mM][dD]', '!**/assets/**'];
const articleEntries = [...markdownEntries, '!topics/**'];
const blogTopicReferences = z.array(reference('blogTopics')).min(1);

const publication = z
  .object({
    title: text,
    description: text,
    lang: z.enum(['zh-CN', 'en']),
    publishedAt: z.iso.date(),
    updatedAt: z.iso.date().optional(),
    // Reject legacy draft flags before content can enter a build.
    draft: z
      .never({
        error:
          'Remove the draft field from publishable Markdown. Keep unfinished drafts outside the content collections.',
      })
      .optional(),
    sources: z.array(source).optional(),
  })
  .refine((entry) => !entry.updatedAt || entry.updatedAt >= entry.publishedAt, {
    path: ['updatedAt'],
    message: 'updatedAt must be on or after publishedAt',
  });

const unique = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .min(1)
    .refine(
      (values) => new Set(values).size === values.length,
      'Duplicate AKernel reference',
    );
const documentKey = z
  .string()
  .regex(
    /^(blog|research|github|papers|akernel\/notes)\/[a-z0-9]+(?:-[a-z0-9]+)*$/,
  );
const facets = {
  workType: z.enum(workTypes),
  repositories: unique(slug).optional(),
  components: unique(z.enum(components)).optional(),
  related: unique(documentKey).optional(),
};
const association = z
  .strictObject(facets)
  .refine(
    (data) => !!(data.repositories || data.components),
    'Specify at least one AKernel repository or component.',
  );
const projects = z.strictObject({ akernel: association }).optional();

const indexFields = { title: text, lang: publication.shape.lang };
const evidence = z
  .array(source.extend({ url: webUrl }))
  .min(1)
  .refine(
    (values) => new Set(values.map((item) => item.url)).size === values.length,
    'Duplicate AKernel source URL',
  );
const repository = z.strictObject({
  id: slug,
  title: text,
  url: webUrl,
});
const overview = z.strictObject({
  ...indexFields,
  kind: z.literal('overview'),
  description: text,
  repositories: z.array(repository),
});
const actor = z.string().regex(/^[a-zA-Z0-9-]+$/);
const event = z
  .strictObject({
    ...indexFields,
    ...facets,
    kind: z.literal('event'),
    action: z.enum(
      Object.keys(actions) as [
        keyof typeof actions,
        ...(keyof typeof actions)[],
      ],
    ),
    eventAt: z.union([
      z.iso.date(),
      z.iso
        .datetime({ offset: true })
        .refine((v) => Number.isFinite(Date.parse(v))),
    ]),
    author: actor.optional(),
    mergedBy: actor.optional(),
    sources: evidence.optional(),
    sourceRef: text.optional(),
  })
  .refine(
    (data) => !!(data.repositories || data.components),
    'Specify a repository or component.',
  )
  .refine(
    (data) => !!data.sources !== !!data.sourceRef,
    'Provide either sources or sourceRef.',
  );
const note = publication
  .safeExtend({
    ...facets,
    kind: z.literal('note').default('note'),
    workType: facets.workType.default('engineering'),
    latest: z.boolean().default(false),
  })
  .strict()
  .refine(
    (data) => !!(data.repositories || data.components),
    'Specify a repository or component.',
  );

// A single loader also works when there are no independently published Notes.
const akernel = defineCollection({
  loader: glob({
    base: './content/akernel',
    pattern: ['overview.yaml', ...markdownEntries],
    generateId: ({ entry, data }) => {
      const id = akernelId(entry);
      const expected =
        id === 'overview'
          ? 'overview'
          : id.startsWith('events/')
            ? 'event'
            : 'note';
      if ((data.kind ?? 'note') !== expected)
        throw new Error(`${entry} must be an AKernel ${expected}`);
      return id;
    },
  }),
  schema: z.union([overview, event, note]),
});

function defineTopics(base: string) {
  return defineCollection({
    loader: glob({
      base,
      pattern: markdownEntries,
      generateId: ({ entry }) => topicId(entry),
    }),
    schema: z.object({
      title: text,
      description: text,
      lang: z.enum(['zh-CN', 'en']).default('en'),
      order: z.number().int().nonnegative(),
    }),
  });
}

const blogTopics = defineTopics('./content/blog/topics');
const githubTopics = defineTopics('./content/github/topics');

const posts = defineCollection({
  loader: glob({
    base: './content/blog',
    pattern: articleEntries,
    generateId: ({ entry }) => {
      postId(entry);
      return entry;
    },
  }),
  schema: publication.safeExtend({
    projects,
    kind: z.enum(['article', 'note']),
    topics: blogTopicReferences,
  }),
});

const github = defineCollection({
  loader: glob({
    base: './content/github',
    pattern: articleEntries,
    generateId: ({ entry }) => libraryId(entry, 'github'),
  }),
  schema: publication.safeExtend({
    projects,
    topics: z.array(reference('githubTopics')).min(1),
    sources: z
      .array(source)
      .refine(
        (sources) => sources.some(({ url, revision }) => url && revision),
        'Include a repository URL and its revision together in sources.',
      ),
  }),
});

const briefs = defineCollection({
  loader: glob({
    base: './content/briefs',
    pattern: markdownEntries,
    generateId: ({ entry }) => briefId(entry),
  }),
  schema: publication.safeExtend({ highlights: z.array(text).optional() }),
});

const papers = defineCollection({
  loader: glob({
    base: './content/papers',
    pattern: markdownEntries,
    generateId: ({ entry }) => libraryId(entry, 'papers'),
  }),
  schema: publication.safeExtend({
    projects,
    topics: blogTopicReferences,
    paper: z.object({
      title: text,
      source: text,
      url: webUrl,
      version: text,
    }),
  }),
});

const prompts = defineCollection({
  loader: glob({
    base: './content/prompts',
    pattern: markdownEntries,
    generateId: ({ entry }) => {
      promptPath(entry);
      return entry;
    },
  }),
  schema: publication.safeExtend({
    tags: z
      .array(text)
      .min(1)
      .refine(
        (tags) =>
          new Set(tags.map((tag) => tag.toLowerCase())).size === tags.length,
        'Duplicate prompt tag',
      )
      .optional(),
  }),
});

const research = defineCollection({
  loader: glob({
    base: './content/research',
    pattern: markdownEntries,
    generateId: ({ entry }) => libraryId(entry, 'research'),
  }),
  schema: publication.safeExtend({
    projects,
    archiveDate: z.iso.date(),
    sourceDate: z.iso.date().optional(),
    sources: z.array(source.extend({ url: webUrl })).min(1),
  }),
});

export const collections = {
  akernel,
  posts,
  github,
  githubTopics,
  blogTopics,
  briefs,
  papers,
  prompts,
  research,
};
