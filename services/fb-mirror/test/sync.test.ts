import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MirrorApi } from "../src/api.ts";
import { runFiles, writeJson, writeJsonl } from "../src/runs.ts";
import { sync } from "../src/sync.ts";
import { fakeFetch, JPEG, PNG, tempDir, type Call } from "./helpers.ts";

const BASE = "https://megaweaving.test";
const LOCATION = { placeId: "ChIJ1", fullAddress: "台北市中正區", lat: 25.02, lng: 121.52 };

function setUp(judgements: unknown[], { mirrored = [] as string[], putStatus = 201 } = {}) {
  const dir = tempDir();
  writeJson(path.join(dir, runFiles.categories), [
    { id: 4, name_en: "Others", description: null },
    { id: 5, name_en: "Books", description: null },
  ]);
  writeJsonl(path.join(dir, runFiles.candidates(1)), [
    { sourceId: "11111", author: "王小明", text: "贈送 繪本十本\n板橋自取", imageCount: 2 },
    { sourceId: "22222", text: "已送出 紙箱\n謝謝", imageCount: 0 },
    { sourceId: "33333", text: "徵求 嬰兒推車\n詳細內容在留言…", imageCount: 0 },
  ]);
  writeJsonl(path.join(dir, runFiles.judgements(1)), judgements);
  const images = path.join(dir, runFiles.images, "11111");
  mkdirSync(images, { recursive: true });
  writeFileSync(path.join(images, "1.jpg"), JPEG);
  writeFileSync(path.join(images, "2.png"), PNG);

  let uploads = 0;
  const { fetch, calls } = fakeFetch({
    "GET /api/mirror/posts": () => ({ json: { sources: mirrored.map((sourceId) => ({ sourceId })) } }),
    "POST /api/mirror/image-uploads": (call: Call) => ({
      status: 201,
      json: {
        uploads: (call.body as { files: unknown[] }).files.map(() => {
          uploads++;
          return { stagingKey: `staging/posts/mirror-${uploads}.jpg`, presignedUrl: `https://s3.test/upload/${uploads}` };
        }),
      },
    }),
    "PUT /upload/1": () => ({ status: 200 }),
    "PUT /upload/2": () => ({ status: 200 }),
    "PUT *": (call: Call) => ({ status: putStatus, json: { source: { sourceId: call.url.split("/").pop() } } }),
  });
  const api = new MirrorApi({ baseUrl: BASE, token: "secret", fetch });
  return { dir, api, calls };
}

const JUDGEMENTS = [
  { sourceId: "11111", decision: "mirror", type: "share", categoryId: 5, conditionLevel: 2, locationQuery: "板橋車站" },
  { sourceId: "22222", decision: "skip", skipReason: "closed" },
  { sourceId: "33333", decision: "refetch" },
];

test("sync uploads images and creates the approved Mirrored Post", async () => {
  const { dir, api, calls } = setUp(JUDGEMENTS);
  const queries: string[] = [];
  const report = await sync(dir, 1, {
    api,
    resolveLocation: async (query) => {
      queries.push(query);
      return LOCATION;
    },
  });

  assert.deepEqual(report.created, ["11111"]);
  assert.deepEqual(report.skipped, [{ sourceId: "22222", skipReason: "closed" }]);
  assert.deepEqual(report.refetch, ["33333"]);
  assert.deepEqual(report.failed, []);
  assert.deepEqual(queries, ["板橋車站"]);

  const uploadRequest = calls.find((c) => c.url.endsWith("/image-uploads"))!;
  assert.deepEqual(uploadRequest.body, {
    files: [
      { filename: "1.jpg", contentType: "image/jpeg" },
      { filename: "2.png", contentType: "image/png" },
    ],
  });
  assert.equal(calls.filter((c) => c.url.startsWith("https://s3.test/")).length, 2);

  const put = calls.find((c) => c.method === "PUT" && c.url === `${BASE}/api/mirror/posts/11111`)!;
  assert.deepEqual(put.body, {
    sourceUrl: "https://www.facebook.com/groups/1596603907320118/posts/11111/",
    sourceAuthor: "王小明",
    title: "贈送 繪本十本",
    content: "贈送 繪本十本\n板橋自取",
    type: "share",
    categoryId: 5,
    conditionLevel: 2,
    stagingKeys: ["staging/posts/mirror-1.jpg", "staging/posts/mirror-2.jpg"],
    location: LOCATION,
  });
});

test("sync leaves an already-mirrored Source Post alone, without uploading its images again", async () => {
  const { dir, api, calls } = setUp(JUDGEMENTS, { mirrored: ["11111"] });
  const report = await sync(dir, 1, { api, resolveLocation: null });
  assert.deepEqual(report.existed, ["11111"]);
  assert.equal(calls.filter((c) => c.method !== "GET").length, 0);
});

test("a PUT answered 200 (mirrored meanwhile) counts as existed", async () => {
  const { dir, api } = setUp(JUDGEMENTS, { putStatus: 200 });
  const report = await sync(dir, 1, { api, resolveLocation: null });
  assert.deepEqual(report.existed, ["11111"]);
  assert.deepEqual(report.created, []);
});

test("an unresolved location is a warning, and the post is created without one", async () => {
  const { dir, api, calls } = setUp(JUDGEMENTS);
  const report = await sync(dir, 1, { api, resolveLocation: async () => null });
  assert.deepEqual(report.created, ["11111"]);
  assert.match(report.warnings[0], /no place found/);
  const put = calls.find((c) => c.method === "PUT" && c.url.endsWith("/posts/11111"))!;
  assert.equal((put.body as { location?: unknown }).location, undefined);
});

test("a failed location lookup is one warning, and the post is created without one", async () => {
  const { dir, api } = setUp(JUDGEMENTS);
  const report = await sync(dir, 1, {
    api,
    resolveLocation: async () => {
      throw new Error("HTTP 403");
    },
  });
  assert.deepEqual(report.created, ["11111"]);
  assert.deepEqual(report.warnings, ['11111: location "板橋車站" not resolved: HTTP 403']);
});

test("invalid judgements are reported and their Source Posts not synced", async () => {
  const { dir, api, calls } = setUp([{ ...JUDGEMENTS[0], categoryId: 99 }, JUDGEMENTS[1]]);
  const report = await sync(dir, 1, { api, resolveLocation: null });
  assert.deepEqual(report.created, []);
  assert.deepEqual(report.invalid, ["line 1: categoryId must be an id from categories.json", "33333: no judgement"]);
  assert.equal(calls.filter((c) => c.method === "PUT").length, 0);
});

test("an API failure on one Source Post is reported and the rest continue", async () => {
  const { dir } = setUp(JUDGEMENTS);
  const { fetch } = fakeFetch({
    "GET /api/mirror/posts": () => ({ json: { sources: [] } }),
    "POST /api/mirror/image-uploads": () => ({ status: 500, json: { code: "INTERNAL_ERROR", errorMessage: "boom" } }),
  });
  const failing = new MirrorApi({ baseUrl: BASE, token: "secret", fetch });
  const report = await sync(dir, 1, { api: failing, resolveLocation: null });
  assert.equal(report.failed.length, 1);
  assert.match(report.failed[0].error, /500 INTERNAL_ERROR boom/);
  assert.equal(report.skipped.length, 1);
});

test("sync cuts a long author name to the column width and sends none when no author was read", async () => {
  const { dir, api, calls } = setUp([
    { sourceId: "11111", decision: "mirror", type: "share", categoryId: 5, conditionLevel: 2, locationQuery: null },
    { sourceId: "33333", decision: "mirror", type: "wish", categoryId: 4, conditionLevel: 3, locationQuery: null },
  ]);
  writeJsonl(path.join(dir, runFiles.candidates(1)), [
    { sourceId: "11111", author: "名".repeat(150), text: "贈送 繪本十本\n板橋自取", imageCount: 0 },
    { sourceId: "33333", author: null, text: "徵求 嬰兒推車\n台北", imageCount: 0 },
  ]);
  await sync(dir, 1, { api, resolveLocation: null });
  const body = (id: string) => calls.find((c) => c.method === "PUT" && c.url.endsWith(`/posts/${id}`))?.body as Record<string, unknown> | undefined;
  const author = body("11111")!.sourceAuthor as string;
  assert.equal(author.length, 100);
  assert.ok(author.endsWith("…"));
  assert.equal("sourceAuthor" in body("33333")!, false);
});
