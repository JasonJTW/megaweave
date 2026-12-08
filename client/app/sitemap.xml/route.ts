import { buildSitemapIndex, loadSitemapShards } from "@/lib/sitemap";

export const revalidate = 3600;
export const dynamic = "force-static";

export async function GET() {
  const shards = await loadSitemapShards();
  return new Response(buildSitemapIndex(shards), {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
}
