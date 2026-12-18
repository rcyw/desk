import { readBlogPages } from '../../lib/blog';

export async function GET() {
  const { catalog } = await readBlogPages();
  return Response.json(catalog);
}
