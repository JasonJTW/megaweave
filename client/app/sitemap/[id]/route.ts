import { z } from "zod";
import {
  buildSitemapShards,
  buildSitemapXml,
  loadSitemapShards,
} from "@/lib/sitemap";

export const revalidate = 3600;
export const dynamic = "force-static";

const shardIdSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)\.xml$/)
  .transform((id) => Number(id.slice(0, -4)))
  .pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER));

export async function generateStaticParams() {
  return (await loadSitemapShards()).map((_, id) => ({ id: `${id}.xml` }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const id = shardIdSchema.safeParse((await params).id);
  if (!id.success) return new Response(null, { status: 404 });
  const shards = await loadSitemapShards();
  const shard = shards[id.data] ?? buildSitemapShards([], [])[0];
  return new Response(buildSitemapXml(shard), {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
}
