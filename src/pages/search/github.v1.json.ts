import { projectHref, readGitHub } from '../../lib/github';
import { topicHref } from '../../lib/topics';
export async function GET() {
  const { projects, topics } = await readGitHub();
  return Response.json({
    topics: topics.map(({ topic }) => ({
      id: topic.id,
      title: topic.data.title,
      href: topicHref(topic),
      lang: topic.data.lang,
    })),
    entries: projects.map(({ id, data }) => ({
      href: projectHref(id),
      title: data.title,
      lang: data.lang,
      detail: data.description,
      date: data.publishedAt,
      topicIds: data.topics.map(({ id }) => id),
    })),
  });
}
