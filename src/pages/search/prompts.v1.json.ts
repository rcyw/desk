import { promptCatalog } from '../../lib/prompts';

export async function GET() {
  const entries = (await promptCatalog()).map(({ search }) => search);
  return Response.json({ entries });
}
