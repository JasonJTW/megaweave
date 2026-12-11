import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { downloadImage, sniffImageType } from "../src/images.ts";
import { postIdInUrl } from "../src/facebook.ts";
import { toLocation } from "../src/places.ts";
import { appendLedger, previouslySkipped, pruneRuns, runDir, unresolvedSourceIds, runFiles, taipeiDate, writeJson, writeJsonl } from "../src/runs.ts";
import { fakeFetch, JPEG, PNG, tempDir } from "./helpers.ts";

test("run folders are named by the Taipei date", () => {
  assert.equal(taipeiDate(new Date("2026-12-10T16:30:00Z")), "2026-12-11");
  assert.equal(taipeiDate(new Date("2026-12-10T15:30:00Z")), "2026-12-10");
});

test("pruning deletes run folders older than 30 days", () => {
  const dataDir = tempDir();
  for (const date of ["2026-11-10", "2026-11-11", "2026-12-11"]) runDir(dataDir, date);
  mkdirSync(path.join(dataDir, "runs", "notes"));
  assert.deepEqual(pruneRuns(dataDir, new Date("2026-12-11T04:00:00Z")), ["2026-11-10"]);
  assert.deepEqual(readdirSync(path.join(dataDir, "runs")).sort(), ["2026-11-11", "2026-12-11", "notes"]);
  assert.deepEqual(pruneRuns(tempDir()), []);
});

test("Source Posts sync skipped for a lasting reason are remembered; incomplete ones are retried", () => {
  const dataDir = tempDir();
  appendLedger(runDir(dataDir, "2026-12-10"), [
    { sourceId: "11111", event: "skipped", skipReason: "closed" },
    { sourceId: "22222", event: "skipped", skipReason: "incomplete" },
  ]);
  appendLedger(runDir(dataDir, "2026-12-11"), [{ sourceId: "44444", event: "skipped", skipReason: "not_offer" }]);
  //* The agent's raw judgements are not trusted: sync may have rejected them
  writeJsonl(path.join(runDir(dataDir, "2026-12-11"), runFiles.judgements(1)), [{ sourceId: "55555", decision: "skip" }]);
  assert.deepEqual([...previouslySkipped(dataDir)].sort(), ["11111", "44444"]);
  assert.equal(previouslySkipped(tempDir()).size, 0);
});

test("image types are recognised from their bytes", () => {
  assert.equal(sniffImageType(JPEG), "image/jpeg");
  assert.equal(sniffImageType(PNG), "image/png");
  assert.equal(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(sniffImageType(new TextEncoder().encode("<html>")), null);
});

test("an image the CDN refuses with its resize parameter is fetched without it", async () => {
  const { fetch, calls } = fakeFetch({
    "GET /photo.jpg": (call) => (call.url.includes("cstp=") ? { status: 400 } : new Response(JPEG)),
  });
  const result = await downloadImage("https://scontent.test/photo.jpg?stp=dst-jpg&cstp=mx960&ccb=1", { fetch, attempts: 1 });
  assert.equal(result.contentType, "image/jpeg");
  assert.deepEqual(
    calls.map((c) => c.url),
    ["https://scontent.test/photo.jpg?stp=dst-jpg&cstp=mx960&ccb=1", "https://scontent.test/photo.jpg?stp=dst-jpg&ccb=1"],
  );
});

test("a non-image response is not saved", async () => {
  const { fetch } = fakeFetch({ "GET /photo.jpg": () => new Response("<html>login</html>".repeat(40)) });
  await assert.rejects(downloadImage("https://scontent.test/photo.jpg", { fetch, attempts: 1 }), /not a JPEG/);
});

test("a Places result becomes a location within the API's limits", () => {
  const location = toLocation({
    places: [
      {
        id: "ChIJabc",
        displayName: { text: "板橋車站" },
        formattedAddress: "220新北市板橋區縣民大道二段7號",
        googleMapsUri: "https://maps.google.com/?cid=1",
        location: { latitude: 25.014, longitude: 121.463 },
        addressComponents: [
          { longText: "新北市", types: ["administrative_area_level_1", "political"] },
          { longText: "板橋區", types: ["administrative_area_level_2", "political"] },
          { longText: "縣民大道二段", types: ["route"] },
          { longText: "220-12345678", types: ["postal_code"] },
        ],
      },
    ],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    placeId: "ChIJabc",
    fullAddress: "220新北市板橋區縣民大道二段7號",
    lat: 25.014,
    lng: 121.463,
    name: "板橋車站",
    url: "https://maps.google.com/?cid=1",
    province: "新北市",
    city: "板橋區",
    route: "縣民大道二段",
  });
  assert.equal(toLocation({ places: [] }), null);
  assert.equal(toLocation({}), null);
});

test("Source Posts met in the last 7 days that no sync resolved are retried", () => {
  const dataDir = tempDir();
  appendLedger(runDir(dataDir, "2026-12-01"), [{ sourceId: "00001", event: "read" }]);
  const day1 = runDir(dataDir, "2026-12-09");
  appendLedger(day1, [
    ...["10001", "10002", "10003", "10004", "10005"].map((sourceId) => ({ sourceId, event: "read" as const })),
    { sourceId: "10006", event: "deferred" },
    { sourceId: "10007", event: "incomplete" },
  ]);
  //* A same-day re-run replaced the candidates and reports; the ledger keeps both batches
  appendLedger(day1, [
    { sourceId: "10001", event: "mirrored" },
    { sourceId: "10003", event: "skipped", skipReason: "closed" },
    { sourceId: "10004", event: "skipped", skipReason: "incomplete" },
    { sourceId: "20001", event: "read" },
  ]);
  appendLedger(runDir(dataDir, "2026-12-10"), [{ sourceId: "10002", event: "mirrored" }, { sourceId: "20002", event: "incomplete" }]);

  //* 10004 skipped as incomplete, 10005 never synced, 10006 deferred, 10007 and 20002 incomplete,
  //* 20001 from the second batch; 00001 is older than 7 days
  assert.deepEqual(unresolvedSourceIds(dataDir, new Date("2026-12-11T04:00:00Z")), [
    "10004",
    "10005",
    "10006",
    "10007",
    "20001",
    "20002",
  ]);
});

test("retries rotate: a Source Post that failed again goes to the back of the queue", () => {
  const dataDir = tempDir();
  appendLedger(runDir(dataDir, "2026-12-09"), ["11111", "22222", "33333"].map((sourceId) => ({ sourceId, event: "read" as const })));
  appendLedger(runDir(dataDir, "2026-12-10"), [{ sourceId: "11111", event: "incomplete" }]);
  assert.deepEqual(unresolvedSourceIds(dataDir, new Date("2026-12-11T04:00:00Z")), ["22222", "33333", "11111"]);
});

test("the Source Post id is read from each permalink shape, and nothing else", () => {
  assert.equal(postIdInUrl("https://www.facebook.com/groups/1596603907320118/posts/123456/?comment_id=9"), "123456");
  assert.equal(postIdInUrl("https://www.facebook.com/groups/1596603907320118/permalink/123456/"), "123456");
  assert.equal(postIdInUrl("https://www.facebook.com/groups/1596603907320118/?multi_permalinks=123456"), "123456");
  assert.equal(postIdInUrl("https://www.facebook.com/groups/1596603907320118/"), null);
  assert.equal(postIdInUrl("about:blank"), null);
});
