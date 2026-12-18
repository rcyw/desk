import { highlightMatches, TopicLinks, type BlogListing } from './ListSearch';
import type { BlogCatalog } from '../lib/blog';

export function matchingPosts(
  { posts, offset, size }: BlogListing,
  needle: string,
) {
  return needle
    ? posts.filter((post) => post.title.toLowerCase().includes(needle))
    : posts.slice(offset, offset + size);
}

export function BlogPosts({
  posts,
  topics,
  needle,
}: BlogCatalog & { needle: string }) {
  return (
    <>
      <h1 className="visually-hidden">Posts</h1>
      {posts.length ? (
        <ol className="post-list" role="list">
          {posts.map((post) => (
            <li className="blog-post-row" key={post.href}>
              <h2 className="post-preview-title" lang={post.lang}>
                <a
                  className="blog-post-title"
                  href={post.href}
                  data-astro-reload=""
                >
                  {highlightMatches(post.title, needle)}
                </a>
              </h2>
              <div className="blog-post-meta">
                <TopicLinks
                  topics={topics.filter((topic) =>
                    post.topics.includes(topic.id),
                  )}
                />
                <time dateTime={post.date}>{post.date}</time>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="blog-empty">
          {needle ? 'No matching titles. Try another search.' : 'No posts yet.'}
        </p>
      )}
    </>
  );
}
