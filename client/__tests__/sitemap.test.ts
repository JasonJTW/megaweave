import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
  PROTECTED_ROUTES,
  GUEST_ONLY_ROUTES,
  ADMIN_ROUTES,
  PUBLIC_ROUTES,
  matchesAnyRoute,
} from "../middleware";

const SITE_URL = "https://megaweaving.test";
// sitemap and seo read the site URL lazily, so setting it here is enough
process.env.NEXT_PUBLIC_SITE_URL = SITE_URL;

import {
  buildSitemapShards,
  buildSitemapIndex,
  buildSitemapXml,
  loadSitemapShards,
} from "../lib/sitemap";
import { localeAlternates } from "../lib/seo";
import robots from "../app/robots";
import { GET as getSitemapShard } from "../app/sitemap/[id]/route";
const sitemap = () => buildSitemapShards([], []).flat();
import {
  DYNAMIC_PUBLIC_PATHS,
  STATIC_PUBLIC_PATHS,
  UNTRANSLATED_PATHS,
} from "@/lib/seo";

describe("sitemap", () => {
  it("lists every public page in both languages", () => {
    const urls = sitemap().map((entry) => entry.url);
    for (const path of [
      "",
      "/about",
      "/support",
      "/install",
      "/earthday",
      "/promote",
      "/tinder",
    ]) {
      assert.ok(
        urls.includes(`${SITE_URL}${path}`),
        `missing zh-TW ${path || "/"}`,
      );
      assert.ok(
        urls.includes(`${SITE_URL}/en${path}`),
        `missing en ${path || "/"}`,
      );
    }
  });

  it("gives every entry zh-TW, en and x-default alternates", () => {
    for (const entry of sitemap()) {
      assert.deepEqual(
        Object.keys(entry.alternates?.languages ?? {}).sort(),
        ["en", "x-default", "zh-TW"],
        `missing alternates for ${entry.url}`,
      );
    }
  });

  it("leaves out protected, guest-only and admin pages", () => {
    const offLimits = [
      ...PROTECTED_ROUTES,
      ...GUEST_ONLY_ROUTES,
      ...ADMIN_ROUTES,
    ];
    for (const entry of sitemap()) {
      const path = new URL(entry.url).pathname.replace(/^\/en/, "") || "/";
      assert.ok(
        !matchesAnyRoute(path, offLimits),
        `${entry.url} must not be in the sitemap`,
      );
    }
  });

  it("leaves out pages that are not translated", () => {
    for (const entry of sitemap()) {
      const path = new URL(entry.url).pathname.replace(/^\/en/, "") || "/";
      assert.ok(
        !matchesAnyRoute(path, UNTRANSLATED_PATHS),
        `${entry.url} is untranslated and must not be in the sitemap`,
      );
    }
  });

  it("has no duplicate URLs", () => {
    const urls = sitemap().map((entry) => entry.url);
    assert.equal(new Set(urls).size, urls.length);
  });

  it("covers every public route, as a static page or a dynamic one", () => {
    assert.deepEqual(
      [...PUBLIC_ROUTES].sort(),
      [...STATIC_PUBLIC_PATHS, ...DYNAMIC_PUBLIC_PATHS].sort(),
    );
  });
});

describe("dynamic sitemap shards", () => {
  it("pairs every Post UUID and member user_id with both locales and Post lastmod", () => {
    const updated_at = "2026-03-04T05:06:07.000Z";
    const shards = buildSitemapShards(
      [{ public_id: "123e4567-e89b-42d3-a456-426614174000", updated_at }],
      [{ user_id: 42 }],
    );
    const entries = shards.flat();
    for (const path of [
      "/item/123e4567-e89b-42d3-a456-426614174000",
      "/members/42",
    ]) {
      for (const [locale, prefix] of [
        ["zh-TW", ""],
        ["en", "/en"],
      ] as const) {
        const entry = entries.find(
          (entry) => entry.url === `${SITE_URL}${prefix}${path}`,
        );
        assert.ok(entry);
        assert.deepEqual(
          entry.alternates?.languages,
          localeAlternates(locale, path).languages,
        );
        if (path.startsWith("/item/"))
          assert.equal(entry.lastModified, updated_at);
      }
    }
    assert.ok(entries.every((entry) => !entry.url.includes("/profile/")));
  });

  it("keeps every shard within 20,000 URLs and lists every shard in the index", () => {
    const posts = Array.from({ length: 20001 }, (_, i) => ({
      public_id: `post-${i}`,
      updated_at: "2026-01-01T00:00:00.000Z",
    }));
    const shards = buildSitemapShards(posts, []);
    assert.equal(shards.length, 3);
    assert.ok(
      shards.every((shard) => shard.length > 0 && shard.length <= 20000),
    );
    const postUrls = shards
      .flat()
      .filter((entry) => entry.url.includes("/item/"));
    assert.equal(postUrls.length, 40002);
    assert.equal(new Set(postUrls.map((entry) => entry.url)).size, 40002);
    const index = buildSitemapIndex(shards);
    assert.ok(
      index.includes(
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ),
    );
    for (let i = 0; i < shards.length; i++)
      assert.ok(index.includes(`<loc>${SITE_URL}/sitemap/${i}.xml</loc>`));
    assert.equal((index.match(/<sitemap>/g) ?? []).length, shards.length);
    assert.equal(robots().sitemap, `${SITE_URL}/sitemap.xml`);
  });
});

describe("sitemap API loading", () => {
  it("follows post cursors and reads members by user_id", async () => {
    process.env.NEXT_PUBLIC_HOSTNAME = "https://api.megaweaving.test";
    const ids = [
      "123e4567-e89b-42d3-a456-426614174000",
      "123e4567-e89b-42d3-a456-426614174001",
    ];
    const calls: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/api/member/all"))
        return Response.json([{ user_id: 73 }]);
      const second = url.includes("cursor=");
      return Response.json({
        posts: [
          {
            public_id: ids[second ? 1 : 0],
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
        nextCursor: second ? null : ids[0],
      });
    };
    const sentry = { captureException: mock.fn() };
    const entries = (
      await loadSitemapShards(fetcher, sentry.captureException)
    ).flat();
    for (const id of ids)
      assert.ok(
        entries.some((entry) => entry.url === `${SITE_URL}/item/${id}`),
      );
    assert.ok(entries.some((entry) => entry.url === `${SITE_URL}/members/73`));
    assert.ok(
      calls.includes(
        `https://api.megaweaving.test/api/posts/sitemap?limit=10000&cursor=${ids[0]}`,
      ),
    );
    assert.equal(sentry.captureException.mock.callCount(), 0);
  });

  for (const failedPath of ["/api/posts/sitemap", "/api/member/all"]) {
    for (const failure of ["reject", "non-2xx", "invalid-json"]) {
      it(`falls back to all static pages and reports to Sentry when ${failedPath} ${failure}`, async () => {
        const fetcher: typeof fetch = async (input) => {
          const url = String(input);
          if (url.includes(failedPath)) {
            if (failure === "reject") throw new Error("API unreachable");
            if (failure === "non-2xx")
              return new Response("unavailable", { status: 503 });
            return Response.json({ malformed: true });
          }
          return Response.json(
            url.includes("/api/member/all")
              ? [{ user_id: 42 }]
              : { posts: [], nextCursor: null },
          );
        };
        const sentry = { captureException: mock.fn() };
        const shards = await loadSitemapShards(
          fetcher,
          sentry.captureException,
        );
        assert.deepEqual(shards, buildSitemapShards([], []));
        assert.equal(sentry.captureException.mock.callCount(), 1);
      });
    }
  }
});

describe("sitemap XML", () => {
  it("serializes escaped URLs, update dates and bilingual alternate links", () => {
    const xml = buildSitemapXml([
      {
        url: `${SITE_URL}/item/example?x=1&y=2`,
        lastModified: new Date("2026-01-02T03:04:05.000Z"),
        changeFrequency: "daily",
        priority: 0,
        alternates: {
          languages: {
            "zh-TW": `${SITE_URL}/item/example`,
            en: `${SITE_URL}/en/item/example`,
            "x-default": `${SITE_URL}/item/example`,
          },
        },
      },
    ]);
    assert.ok(
      xml.includes(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      ),
    );
    assert.ok(xml.includes(`<loc>${SITE_URL}/item/example?x=1&amp;y=2</loc>`));
    assert.ok(xml.includes("<lastmod>2026-01-02T03:04:05.000Z</lastmod>"));
    assert.ok(
      xml.includes("<changefreq>daily</changefreq><priority>0</priority>"),
    );
    for (const locale of ["zh-TW", "en", "x-default"])
      assert.ok(xml.includes(`hreflang="${locale}"`));
    assert.equal((xml.match(/<url>/g) ?? []).length, 1);
  });
});

describe("sitemap shard HTTP response", () => {
  it("returns 404 for a shard that is not in the sitemap index", async () => {
    const fetchMock = mock.method(globalThis, "fetch", async (input: unknown) =>
      Response.json(
        String(input).includes("/api/member/all")
          ? []
          : { posts: [], nextCursor: null },
      ),
    );
    try {
      const response = await getSitemapShard(
        new Request(`${SITE_URL}/sitemap/999.xml`),
        { params: Promise.resolve({ id: "999.xml" }) },
      );
      assert.equal(response.status, 404);
    } finally {
      fetchMock.mock.restore();
    }
  });
});
