import { captureException } from "@sentry/nextjs";
import { z } from "zod";
import type { MetadataRoute } from "next";
import { routing, localizePath } from "@/i18n/routing";
import { INDEXABLE_PATHS, absoluteUrl, localeAlternates } from "@/lib/seo";

type SitemapPost = { public_id: string; updated_at: string };
type SitemapMember = { user_id: number };
const URLS_PER_SHARD = 20000;

/** Sitemap content and partitioning share one source for the index and shards. */
export function buildSitemapShards(
  posts: readonly SitemapPost[],
  members: readonly SitemapMember[],
): MetadataRoute.Sitemap[] {
  const entries: MetadataRoute.Sitemap = [];
  for (const path of INDEXABLE_PATHS) {
    for (const locale of routing.locales) {
      entries.push({
        url: absoluteUrl(localizePath(locale, path)),
        changeFrequency: path === "/" ? "daily" : "weekly",
        priority: path === "/" ? 1 : 0.7,
        alternates: { languages: localeAlternates(locale, path).languages },
      });
    }
  }
  for (const member of members) {
    const path = `/members/${member.user_id}`;
    for (const locale of routing.locales) {
      entries.push({
        url: absoluteUrl(localizePath(locale, path)),
        alternates: { languages: localeAlternates(locale, path).languages },
      });
    }
  }
  for (const post of posts) {
    const path = `/item/${post.public_id}`;
    for (const locale of routing.locales) {
      entries.push({
        url: absoluteUrl(localizePath(locale, path)),
        lastModified: post.updated_at,
        alternates: { languages: localeAlternates(locale, path).languages },
      });
    }
  }
  const shards: MetadataRoute.Sitemap[] = [];
  for (let start = 0; start < entries.length; start += URLS_PER_SHARD) {
    shards.push(entries.slice(start, start + URLS_PER_SHARD));
  }
  return shards;
}

function escapeXml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Serialize the shard at its public XML route without a metadata-file collision. */
export function buildSitemapXml(
  entries: Readonly<MetadataRoute.Sitemap>,
): string {
  const urls = entries.map((entry) => {
    const modified =
      entry.lastModified instanceof Date
        ? entry.lastModified.toISOString()
        : entry.lastModified;
    const alternates = Object.entries(entry.alternates?.languages ?? {})
      .map(
        ([locale, url]) =>
          `<xhtml:link rel="alternate" hreflang="${escapeXml(locale)}" href="${escapeXml(url)}"/>`,
      )
      .join("");
    return `<url><loc>${escapeXml(entry.url)}</loc>${modified === undefined ? "" : `<lastmod>${escapeXml(modified)}</lastmod>`}${entry.changeFrequency === undefined ? "" : `<changefreq>${escapeXml(entry.changeFrequency)}</changefreq>`}${entry.priority === undefined ? "" : `<priority>${escapeXml(entry.priority)}</priority>`}${alternates}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls.join("")}</urlset>`;
}

export function buildSitemapIndex(
  shards: readonly MetadataRoute.Sitemap[],
): string {
  const maps = shards.map((_, id) => {
    const url = escapeXml(absoluteUrl(`/sitemap/${id}.xml`));
    return `<sitemap><loc>${url}</loc></sitemap>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${maps.join("")}</sitemapindex>`;
}

const postPageSchema = z.object({
  posts: z.array(
    z.object({
      public_id: z.string().uuid(),
      updated_at: z.string().datetime(),
    }),
  ),
  nextCursor: z.string().uuid().nullable(),
});
const membersSchema = z.array(
  z.object({ user_id: z.number().int().positive() }),
);

/** API failure must leave a useful, legal static sitemap and a Sentry event. */
export async function loadSitemapShards(
  // eslint-disable-next-line no-restricted-globals -- Called only by server-side sitemap routes.
  fetcher: typeof fetch = fetch,
  reportError: (error: unknown) => void = captureException,
): Promise<MetadataRoute.Sitemap[]> {
  const host = process.env.NEXT_PUBLIC_HOSTNAME;
  async function getJson(path: string) {
    const response = await fetcher(`${host}${path}`, {
      next: { revalidate: 3600 },
    });
    if (!response.ok)
      throw new Error(`Sitemap API ${path} returned ${response.status}`);
    return response.json();
  }
  async function getPosts(): Promise<SitemapPost[]> {
    const posts: SitemapPost[] = [];
    let cursor: string | null = null;
    do {
      const page = postPageSchema.parse(
        await getJson(
          `/api/posts/sitemap?limit=10000${cursor ? `&cursor=${cursor}` : ""}`,
        ),
      );
      posts.push(...page.posts);
      if (page.nextCursor !== null && page.nextCursor === cursor)
        throw new Error("Sitemap cursor did not advance");
      cursor = page.nextCursor;
    } while (cursor !== null);
    return posts;
  }
  try {
    const [posts, members] = await Promise.all([
      getPosts(),
      getJson("/api/member/all").then((data) => membersSchema.parse(data)),
    ]);
    return buildSitemapShards(posts, members);
  } catch (error) {
    reportError(error);
    return buildSitemapShards([], []);
  }
}
