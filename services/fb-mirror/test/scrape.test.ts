import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MirrorApi } from "../src/api.ts";
import type { Tab } from "../src/cdp.ts";
import { refetch, scrape } from "../src/scrape.ts";
import { readJson, readJsonl, runDir, runFiles, writeJson, writeJsonl } from "../src/runs.ts";
import { fakeFetch, JPEG, tempDir } from "./helpers.ts";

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
      return pages[current];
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

const downloadImage = async () => ({ bytes: JPEG, contentType: "image/jpeg" as const });

test("scrape stops at Source Posts already mirrored or skipped, and re-reads truncated ones", async () => {
  const dataDir = tempDir();
  writeJson(path.join(runDir(dataDir, "2026-12-01"), runFiles.syncReport(1)), {
    skipped: [{ sourceId: "90001", skipReason: "closed" }],
  });
  const dir = runDir(dataDir, "2026-12-11");
  const { tab, feedOptions, visited } = fakeTab(
    [
      { sourceId: "30003", text: "最新 贈送書桌", seeMore: false, images: ["https://scontent/x.jpg"] },
      { sourceId: "20002", text: "贈送 衣櫃\n八成新…", seeMore: true, images: [] },
      { sourceId: "10001", text: "徵求 紙箱…", seeMore: true, images: [] },
      { sourceId: "40004", text: "", seeMore: false, images: [] },
    ],
    {
      "20002": { available: true, text: "贈送 衣櫃\n八成新，板橋自取", seeMore: false, images: ["https://scontent/y.jpg"] },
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
    { sourceId: "20002", text: "贈送 衣櫃\n八成新，板橋自取", imageCount: 1 },
    { sourceId: "30003", text: "最新 贈送書桌", imageCount: 1 },
  ]);
  assert.deepEqual(readdirSync(path.join(dir, runFiles.images, "30003")), ["1.jpg"]);
  assert.deepEqual(readJson(path.join(dir, runFiles.categories)), [{ id: 4, name_en: "Others", description: null }]);
});

test("refetch re-reads only the Source Posts sync accepted as refetch", async () => {
  const dir = tempDir();
  //* 66666 was written by the agent but rejected by sync, so it is not in the report
  writeJson(path.join(dir, runFiles.syncReport(1)), { refetch: ["55555", "77777"] });
  const { tab, visited } = fakeTab([], {
    "55555": { available: true, text: "贈送 沙發\n三人座，完整內容", seeMore: false, images: [] },
    "77777": { available: false },
  });

  const result = await refetch(dir, { openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(visited, ["55555", "77777"]);
  assert.deepEqual(result.incomplete, ["77777"]);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.candidates(2))), [
    { sourceId: "55555", text: "贈送 沙發\n三人座，完整內容", imageCount: 0 },
  ]);
});

test("refetch refuses to run before round 1 is synced", async () => {
  const { tab, visited } = fakeTab([]);
  await assert.rejects(refetch(tempDir(), { openTab: async () => tab }), /run sync first/);
  assert.deepEqual(visited, []);
});

test("scrape re-reads earlier unresolved Source Posts that the feed stop leaves out", async () => {
  const dataDir = tempDir();
  const yesterday = runDir(dataDir, "2026-12-10");
  writeJsonl(path.join(yesterday, runFiles.candidates(1)), [{ sourceId: "50005" }, { sourceId: "60006" }, { sourceId: "70007" }]);
  writeJson(path.join(yesterday, runFiles.syncReport(1)), { failed: [{ sourceId: "50005", error: "500" }] });
  const dir = runDir(dataDir, "2026-12-11");
  const { tab, visited } = fakeTab([{ sourceId: "30003", text: "最新 贈送書桌", seeMore: false, images: [] }], {
    "50005": { available: true, text: "贈送 舊沙發\n板橋", seeMore: false, images: [] },
    "60006": { available: true, text: "贈送 舊椅子…", seeMore: true, images: [] },
  });

  //* 70007 was mirrored meanwhile
  const result = await scrape(dataDir, dir, { maxPosts: 40 }, { api: api(["70007"]), openTab: async () => tab, downloadImage, pauseMs: [0, 0] });
  assert.deepEqual(visited, ["feed", "50005", "60006"]);
  assert.deepEqual(result.retried, ["50005"]);
  assert.deepEqual(result.incomplete, ["60006"]);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.candidates(1))), [
    { sourceId: "50005", text: "贈送 舊沙發\n板橋", imageCount: 0 },
    { sourceId: "30003", text: "最新 贈送書桌", imageCount: 0 },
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
