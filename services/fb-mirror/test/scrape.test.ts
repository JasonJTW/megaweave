import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MirrorApi } from "../src/api.ts";
import type { Tab } from "../src/cdp.ts";
import { refetch, scrape } from "../src/scrape.ts";
import { appendLedger, readJson, readJsonl, runDir, runFiles, taipeiDate, unresolvedSourceIds, writeJson } from "../src/runs.ts";
import { fakeFetch, JPEG, tempDir } from "./helpers.ts";

const postUrl = (id: string) => `https://www.facebook.com/groups/1596603907320118/posts/${id}/`;

/** A tab serving the feed (newest first) and permalink pages keyed by Source Post id */
function fakeTab(feed: unknown[], pages: Record<string, unknown> = {}, stoppedBy = "seen") {
  let current = "feed";
  const feedOptions: Record<string, unknown>[] = [];
  const visited: string[] = [];
  const tab = {
    navigate: async (url: string) => {
      current = url.match(/posts\/(\d+)/)?.[1] ?? "feed";
      visited.push(current);
      return true;
    },
    run: async (_script: string, options: Record<string, unknown>) => {
      if (options.mode === "feed") {
        feedOptions.push(options);
        return { stoppedBy, posts: feed };
      }
      return { url: postUrl(current), ...(pages[current] as object) };
    },
    close: async () => undefined,
  };
  return { tab: tab as unknown as Tab, feedOptions, visited };
}

const api = (mirrored: string[]) =>
  new MirrorApi({
    baseUrl: "https://megaweaving.test",
    token: "secret",
    fetch: fakeFetch({
      "GET /api/mirror/posts": () => ({ json: { sources: mirrored.map((sourceId) => ({ sourceId })) } }),
      "GET /api/categories": () => ({ json: { categories: [{ id: 4, name_en: "Others", description: null, status: "active" }] } }),
    }).fetch,
  });

const daysAgo = (days: number) => taipeiDate(new Date(Date.now() - days * 24 * 60 * 60 * 1000));

const downloadImage = async () => ({ bytes: JPEG, contentType: "image/jpeg" as const });

test("scrape stops at Source Posts already mirrored or skipped, and re-reads truncated ones", async () => {
  const dataDir = tempDir();
  appendLedger(runDir(dataDir, daysAgo(10)), [{ sourceId: "90001", event: "skipped", skipReason: "closed" }]);
  const dir = runDir(dataDir, daysAgo(0));
  const { tab, feedOptions, visited } = fakeTab(
    [
      { sourceId: "30003", author: "王小明", text: "最新 贈送書桌", seeMore: false, images: ["https://scontent/x.jpg"] },
      //* The feed card showed no author; the permalink does
      { sourceId: "20002", author: null, text: "贈送 衣櫃\n八成新…", seeMore: true, images: [] },
      { sourceId: "10001", text: "徵求 紙箱…", seeMore: true, images: [] },
      { sourceId: "40004", text: "", seeMore: false, images: [] },
    ],
    {
      "20002": { available: true, author: "李小華", text: "贈送 衣櫃\n八成新，板橋自取", seeMore: false, images: ["https://scontent/y.jpg"] },
      "10001": { available: true, text: "徵求 紙箱…", seeMore: true, images: [] },
    },
  );

  const result = await scrape(dataDir, dir, { maxPosts: 40 }, {
    api: api(["80008"]),
    openTab: async () => tab,
    downloadImage,
    pauseMs: [0, 0],
  });

  assert.deepEqual((feedOptions[0].seenIds as string[]).sort(), ["80008", "90001"]);
  assert.deepEqual(visited, ["feed", "20002", "10001"]);
  assert.deepEqual(result.incomplete, ["10001"]);
  assert.deepEqual(result.empty, ["40004"]);
  //* Oldest first, with the permalink's full text and images
  assert.deepEqual(readJsonl(path.join(dir, runFiles.candidates(1))), [
    { sourceId: "20002", author: "李小華", text: "贈送 衣櫃\n八成新，板橋自取", imageCount: 1 },
    { sourceId: "30003", author: "王小明", text: "最新 贈送書桌", imageCount: 1 },
  ]);
  assert.deepEqual(readdirSync(path.join(dir, runFiles.images, "30003")), ["1.jpg"]);
  assert.deepEqual(readJson(path.join(dir, runFiles.categories)), [{ id: 4, name_en: "Others", description: null }]);
});

test("refetch re-reads only the Source Posts sync accepted as refetch", async () => {
  const dir = tempDir();
  //* 66666 was written by the agent but rejected by sync, so it is not in the report
  writeJson(path.join(dir, runFiles.syncReport(1)), { refetch: ["55555", "77777"] });
  const { tab, visited } = fakeTab([], {
    "55555": { available: true, author: "陳大文", text: "贈送 沙發\n三人座，完整內容", seeMore: false, images: [] },
    "77777": { available: false },
  });

  const result = await refetch(dir, { openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(visited, ["55555", "77777"]);
  assert.deepEqual(result.incomplete, []);
  assert.deepEqual(result.unreadable, ["77777"]);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.candidates(2))), [
    { sourceId: "55555", author: "陳大文", text: "贈送 沙發\n三人座，完整內容", imageCount: 0 },
  ]);
});

test("refetch refuses to run before round 1 is synced", async () => {
  const { tab, visited } = fakeTab([]);
  await assert.rejects(refetch(tempDir(), { openTab: async () => tab }), /run sync first/);
  assert.deepEqual(visited, []);
});

test("scrape re-reads earlier unresolved Source Posts that the feed stop leaves out", async () => {
  const dataDir = tempDir();
  //* Read yesterday, never resolved (a failed sync, a missing judgement, a mirror since)
  appendLedger(runDir(dataDir, daysAgo(1)), ["50005", "60006", "70007"].map((sourceId) => ({ sourceId, event: "read" as const })));
  const dir = runDir(dataDir, daysAgo(0));
  const { tab, visited } = fakeTab([{ sourceId: "30003", author: "王小明", text: "最新 贈送書桌", seeMore: false, images: [] }], {
    "50005": { available: true, author: "林小美", text: "贈送 舊沙發\n板橋", seeMore: false, images: [] },
    "60006": { available: true, text: "贈送 舊椅子…", seeMore: true, images: [] },
  });

  //* 70007 was mirrored meanwhile
  const result = await scrape(dataDir, dir, { maxPosts: 40 }, { api: api(["70007"]), openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(visited, ["feed", "50005", "60006"]);
  assert.deepEqual(result.retried, ["50005"]);
  assert.deepEqual(result.incomplete, ["60006"]);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.candidates(1))), [
    { sourceId: "50005", author: "林小美", text: "贈送 舊沙發\n板橋", imageCount: 0 },
    { sourceId: "30003", author: "王小明", text: "最新 贈送書桌", imageCount: 0 },
  ]);
});

test("over maxPosts, the oldest are taken below a stop point and the newest without one", async () => {
  const feed = ["50005", "40004", "30003", "20002", "10001"].map((sourceId) => ({ sourceId, text: `贈送 物品${sourceId}`, seeMore: false, images: [] }));
  const ids = (dir: string) => readJsonl<{ sourceId: string }>(path.join(dir, runFiles.candidates(1))).map((c) => c.sourceId);

  const below = fakeTab(feed);
  const stopped = tempDir();
  const result = await scrape(tempDir(), stopped, { maxPosts: 2 }, { api: api([]), openTab: async () => below.tab, downloadImage, pauseMs: [0, 0] });
  assert.equal(result.deferred, 3);
  assert.deepEqual(ids(stopped), ["10001", "20002"]);

  const noStop = fakeTab(feed, {}, "scanLimit");
  const first = tempDir();
  await scrape(tempDir(), first, { maxPosts: 2 }, { api: api([]), openTab: async () => noStop.tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(ids(first), ["40004", "50005"]);
});

test("deferred Source Posts are recorded, and retried by permalink on the next run", async () => {
  const dataDir = tempDir();
  const feed = ["50005", "40004", "30003"].map((sourceId) => ({ sourceId, text: `贈送 物品${sourceId}`, seeMore: false, images: [] }));
  const first = fakeTab(feed, {}, "scanLimit");
  await scrape(dataDir, runDir(dataDir, daysAgo(1)), { maxPosts: 1 }, { api: api([]), openTab: async () => first.tab, downloadImage, pauseMs: [0, 0] });

  //* Next day the feed stops at the mirrored 50005; the deferred older two are below the stop point
  const pages = Object.fromEntries(feed.map((p) => [p.sourceId, { available: true, text: p.text, seeMore: false, images: [] }]));
  const next = fakeTab([], pages);
  const dir = runDir(dataDir, daysAgo(0));
  const result = await scrape(dataDir, dir, { maxPosts: 40 }, { api: api(["50005"]), openTab: async () => next.tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(result.retried.sort(), ["30003", "40004"]);
});

test("a permalink that fails to load is reported unreadable and the run goes on", async () => {
  const dataDir = tempDir();
  const dir = runDir(dataDir, daysAgo(0));
  const { tab } = fakeTab([
    { sourceId: "20002", text: "贈送 衣櫃…", seeMore: true, images: [] },
    { sourceId: "10001", text: "贈送 書桌", seeMore: false, images: [] },
  ]);
  const run = tab.run.bind(tab);
  (tab as unknown as { run: typeof run }).run = async (script, options) => {
    if ((options as { mode: string }).mode === "post") throw new Error("Page script failed: crashed");
    return run(script, options);
  };
  const result = await scrape(dataDir, dir, { maxPosts: 40 }, { api: api([]), openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(result.incomplete, []);
  assert.deepEqual(result.unreadable, ["20002"]);
  //* Retried on a later run like an incomplete one
  assert.ok(unresolvedSourceIds(dataDir).includes("20002"));
  assert.deepEqual(readJsonl<{ sourceId: string }>(path.join(dir, runFiles.candidates(1))).map((c) => c.sourceId), ["10001"]);
});

test("a same-day scrape starts a new batch: the earlier batch's judgements and reports are cleared", async () => {
  const dataDir = tempDir();
  const dir = runDir(dataDir, daysAgo(0));
  for (const file of [runFiles.judgements(1), runFiles.syncReport(1), runFiles.candidates(2), runFiles.judgements(2)]) {
    writeJson(path.join(dir, file), {});
  }
  const { tab } = fakeTab([]);
  await scrape(dataDir, dir, { maxPosts: 40 }, { api: api([]), openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(readdirSync(dir).filter((f) => /judgements|sync-report|candidates\.2/.test(f)), []);
});

test("a permalink read that lands on another post is reported unreadable", async () => {
  const dataDir = tempDir();
  const dir = runDir(dataDir, daysAgo(0));
  const { tab } = fakeTab([{ sourceId: "20002", text: "贈送 衣櫃…", seeMore: true, images: [] }], {
    "20002": { available: true, text: "別篇貼文的內容", seeMore: false, images: [], url: postUrl("99999") },
  });
  const result = await scrape(dataDir, dir, { maxPosts: 40 }, { api: api([]), openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(result.unreadable, ["20002"]);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.candidates(1))), []);
});

test("a retried post read without text is recorded, so it rotates behind the others", async () => {
  const dataDir = tempDir();
  appendLedger(runDir(dataDir, daysAgo(1)), ["50005", "60006"].map((sourceId) => ({ sourceId, event: "read" as const })));
  const { tab } = fakeTab([], {
    "50005": { available: true, text: "", seeMore: false, images: [] },
    "60006": { available: true, text: "贈送 椅子", seeMore: false, images: [] },
  });
  const result = await scrape(dataDir, runDir(dataDir, daysAgo(0)), { maxPosts: 40 }, { api: api([]), openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(result.empty, ["50005"]);
  //* 60006 is now a candidate (read today); 50005 failed again and goes behind it
  assert.deepEqual(unresolvedSourceIds(dataDir), ["60006", "50005"]);
});
