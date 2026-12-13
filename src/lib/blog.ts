import { deskApps } from './desk-apps';
import { paginateEntries } from './pagination';
import { sitePath } from './site-path';
import { getCollection } from 'astro:content';
import type { CollectionEntry } from 'astro:content';
import { postId } from './content-paths';
import { groupTopics, topicHref } from './topics';

export type BlogPost = CollectionEntry<'posts'>;

export const postHref = (entry: string) => sitePath(`/blog/${postId(entry)}/`);

export async function readBlog() {
  const [posts, topics] = await Promise.all([
    getCollection('posts'),
    getCollection('blogTopics'),
  ]);

  const filesBySlug = new Map<string, string>();
  for (const { id } of posts) {
    const slug = postId(id);
    const previousFile = filesBySlug.get(slug);
    if (previousFile) {
      throw new Error(
        `Duplicate Blog slug "${slug}" in ${previousFile} and ${id}`,
      );
    }
    filesBySlug.set(slug, id);
  }

  posts.sort(
    (a, b) =>
      b.data.publishedAt.localeCompare(a.data.publishedAt) ||
      postId(a.id).localeCompare(postId(b.id)),
  );
  return { posts, topics: groupTopics(topics, posts) };
}

export async function readBlogPages() {
  const { posts, topics } = await readBlog();
  // Ship only the fields displayed in search results, never the article bodies.
  const catalog = {
    posts: posts.map(({ id, data }) => ({
      href: postHref(id),
      title: data.title,
      lang: data.lang,
      date: data.publishedAt,
      topics: data.topics.map(({ id }) => id),
    })),
    topics: topics.map(({ topic }) => ({
      id: topic.id,
      href: topicHref(topic),
      title: topic.data.title,
      lang: topic.data.lang,
    })),
  };
  return {
    pages: paginateEntries(catalog.posts, deskApps.blog.entryPath),
    catalog,
  };
}

export type BlogCatalog = Awaited<ReturnType<typeof readBlogPages>>['catalog'];
