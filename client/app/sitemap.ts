import type { MetadataRoute } from "next";
import { buildSitemapShards, loadSitemapShards } from "@/lib/sitemap";

export const revalidate = 3600;

export async function generateSitemaps() {
  const shards = await loadSitemapShards();
  return shards.map((_, id) => ({ id }));
}

export default async function sitemap({
  id,
}: {
  id: Promise<string>;
}): Promise<MetadataRoute.Sitemap> {
  const shards = await loadSitemapShards();
  // The data can change between Next checking this id and rendering the shard.
  return shards[Number(await id)] ?? buildSitemapShards([], [])[0];
}
