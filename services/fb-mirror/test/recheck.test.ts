import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MirrorApi } from "../src/api.ts";
import type { Tab } from "../src/cdp.ts";
import { applyRecheck, recheck } from "../src/recheck.ts";
import { readJson, readJsonl, runDir, runFiles } from "../src/runs.ts";
import { fakeFetch, tempDir, type Call } from "./helpers.ts";

const BASE = "https://megaweaving.test";

const postUrl = (id: string) => `https://www.facebook.com/groups/1596603907320118/posts/${id}/`;

/** A tab whose pages are keyed by Source Post id */
function fakeTab(pages: Record<string, unknown>) {
  let current = "";
  const visited: string[] = [];
  const tab = {
    navigate: async (url: string) => {
      current = url.match(/posts\/(\d+)/)![1];
      visited.push(current);
      return true;
    },
    //* The tab shows the requested post's URL unless a page says otherwise
    run: async () => ({ url: postUrl(current), ...(pages[current] as object) }),
    close: async () => undefined,
  };
  return { tab: tab as unknown as Tab, visited };
}

function api(due: string[], patches: Call[] = []) {
  const { fetch } = fakeFetch({
    "GET /api/mirror/posts": () => ({ json: { sources: due.map((sourceId) => ({ sourceId })) } }),
    "PATCH *": (call) => {
      patches.push(call);
      return { json: { source: {} } };
    },
  });
  return new MirrorApi({ baseUrl: BASE, token: "secret", fetch });
}

test("recheck reads each due Source Post and hands the readable ones to the agent", async () => {
  const dir = runDir(tempDir());
  const { tab, visited } = fakeTab({
    "11111": { available: true, text: "【已結案】贈送 書櫃", seeMore: false, images: [] },
    "22222": { available: false },
  });
  const result = await recheck(dir, { api: api(["11111", "22222"]), openTab: async () => tab, pauseMs: [0, 0] });

  assert.deepEqual(visited, ["11111", "22222"]);
  assert.deepEqual(result.unavailable, ["22222"]);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.recheck)), [{ sourceId: "11111", text: "【已結案】贈送 書櫃" }]);
});

test("recheck stops when Facebook asks to sign in", async () => {
  const dir = runDir(tempDir());
  const { tab } = fakeTab({ "11111": { loginRequired: true } });
  await assert.rejects(recheck(dir, { api: api(["11111"]), openTab: async () => tab, pauseMs: [0, 0] }), /sign in/);
});

test("recheck-apply records each judgement, and unjudged Source Posts as still open", async () => {
  const dir = runDir(tempDir());
  const { tab } = fakeTab({
    "11111": { available: true, text: "已送出", seeMore: false, images: [] },
    "22222": { available: true, text: "還有", seeMore: false, images: [] },
    "33333": { available: false },
  });
  await recheck(dir, { api: api(["11111", "22222", "33333"]), openTab: async () => tab, pauseMs: [0, 0] });
  writeFileSync(
    path.join(dir, runFiles.recheckJudgements),
    '{"sourceId":"11111","sourceStatus":"closed"}\n{"sourceId":"22222","sourceStatus":"open"}\n',
  );

  const patches: Call[] = [];
  const result = await applyRecheck(dir, { api: api([], patches) });
  assert.deepEqual(result.closed, ["11111"]);
  assert.deepEqual(result.open, ["22222"]);
  assert.deepEqual(result.unjudged, ["33333"]);
  assert.deepEqual(
    patches.map((c) => [c.url.split("/").pop(), c.body]),
    [
      ["11111", { sourceStatus: "closed" }],
      ["22222", { sourceStatus: "open" }],
      ["33333", { sourceStatus: "open" }],
    ],
  );
  assert.deepEqual(readJson(path.join(dir, runFiles.recheckApplyReport)), result);
});

test("recheck opens at most 60 Source Posts a day across runs", async () => {
  const dir = runDir(tempDir());
  const due = Array.from({ length: 60 }, (_, i) => String(10000 + i));
  const limits: string[] = [];
  const { fetch } = fakeFetch({
    "GET /api/mirror/posts": (call) => {
      const limit = Number(new URL(call.url).searchParams.get("limit"));
      limits.push(String(limit));
      return { json: { sources: due.slice(0, limit).map((sourceId) => ({ sourceId })) } };
    },
  });
  const limitedApi = new MirrorApi({ baseUrl: BASE, token: "secret", fetch });
  const pages = Object.fromEntries(due.map((id) => [id, { available: false }]));
  writeFileSync(path.join(dir, runFiles.recheckReport), JSON.stringify({ openedToday: 58 }));

  const { tab, visited } = fakeTab(pages);
  const second = await recheck(dir, { api: limitedApi, openTab: async () => tab, pauseMs: [0, 0] });
  assert.deepEqual(limits, ["2"]);
  assert.equal(visited.length, 2);
  assert.equal(second.openedToday, 60);

  //* The batch must be applied before the day can go on; with the limit reached, nothing is opened
  await assert.rejects(recheck(dir, { api: limitedApi, openTab: async () => tab, pauseMs: [0, 0] }), /not applied yet/);
  await applyRecheck(dir, { api: api([]) });
  const third = await recheck(dir, { api: limitedApi, openTab: async () => tab, pauseMs: [0, 0] });
  assert.equal(third.limitReached, true);
  assert.deepEqual(limits, ["2"]);
  assert.equal(visited.length, 2);
  //* The applied batch's results are left in place
  assert.deepEqual(readJson<{ unavailable: string[] }>(path.join(dir, runFiles.recheckReport)).unavailable, ["10000", "10001"]);
});

test("a new re-check batch on the same day starts once the previous one is applied", async () => {
  const dir = runDir(tempDir());
  const { tab } = fakeTab({ "11111": { available: true, text: "還有", seeMore: false, images: [] } });
  await recheck(dir, { api: api(["11111"]), openTab: async () => tab, pauseMs: [0, 0] });
  await assert.rejects(recheck(dir, { api: api(["11111"]), openTab: async () => tab, pauseMs: [0, 0] }), /not applied yet/);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.recheck)), [{ sourceId: "11111", text: "還有" }]);

  writeFileSync(path.join(dir, runFiles.recheckJudgements), '{"sourceId":"11111","sourceStatus":"open"}\n');
  await applyRecheck(dir, { api: api([]) });
  const next = await recheck(dir, { api: api([]), openTab: async () => tab, pauseMs: [0, 0] });
  assert.equal(next.openedToday, 1);
  assert.equal(existsSync(path.join(dir, runFiles.recheckJudgements)), false);
});

test("a re-check that is truncated or fails to load is never judged, only recorded as open", async () => {
  const dir = runDir(tempDir());
  const { tab } = fakeTab({ "11111": { available: true, text: "贈送 書櫃 已送出一半…", seeMore: true, images: [] } });
  (tab as unknown as { run: () => Promise<unknown> }).run = (() => {
    const run = (tab as unknown as { run: () => Promise<unknown> }).run;
    let calls = 0;
    return async () => (++calls === 2 ? Promise.reject(new Error("Page script failed: crashed")) : run());
  })();
  const result = await recheck(dir, { api: api(["11111", "22222"]), openTab: async () => tab, pauseMs: [0, 0] });
  assert.deepEqual(result.failed, [
    { sourceId: "11111", error: "text still truncated after expanding" },
    { sourceId: "22222", error: "Page script failed: crashed" },
  ]);
  assert.deepEqual(readJsonl(path.join(dir, runFiles.recheck)), []);

  //* Nothing for the agent to judge, so no judgements file is needed
  const patches: Call[] = [];
  const applied = await applyRecheck(dir, { api: api([], patches) });
  assert.deepEqual(applied.unjudged, ["11111", "22222"]);
  assert.deepEqual(patches.map((c) => c.body), [{ sourceStatus: "open" }, { sourceStatus: "open" }]);
});

test("re-check text reaches the agent whole, however long", async () => {
  const dir = runDir(tempDir());
  const text = `贈送 書櫃 已送出\n${"說明".repeat(2000)}\n更正：還有兩個，歡迎索取`;
  const { tab } = fakeTab({ "11111": { available: true, text, seeMore: false, images: [] } });
  await recheck(dir, { api: api(["11111"]), openTab: async () => tab, pauseMs: [0, 0] });
  assert.deepEqual(readJsonl(path.join(dir, runFiles.recheck)), [{ sourceId: "11111", text }]);
});

test("a page that is not the requested Source Post is never judged as it", async () => {
  const dir = runDir(tempDir());
  const { tab } = fakeTab({
    "11111": { available: true, text: "贈送 書櫃，還有", seeMore: false, images: [] },
    //* The navigation to 22222 failed and 11111's text, ready to be closed, is still on screen
    "22222": { available: true, text: "【已結案】贈送 書櫃", seeMore: false, images: [], url: postUrl("11111") },
  });
  const navigate = tab.navigate.bind(tab);
  (tab as unknown as { navigate: typeof navigate }).navigate = async (url, ready, timeout) => {
    if (url.includes("33333")) throw new Error("Navigation to 33333 failed: net::ERR_ABORTED");
    return navigate(url, ready, timeout);
  };
  const result = await recheck(dir, { api: api(["11111", "22222", "33333"]), openTab: async () => tab, pauseMs: [0, 0] });
  assert.deepEqual(readJsonl(path.join(dir, runFiles.recheck)), [{ sourceId: "11111", text: "贈送 書櫃，還有" }]);
  assert.deepEqual(result.failed.map((f) => f.sourceId), ["22222", "33333"]);
  assert.match(result.failed[0].error, /Expected Source Post 22222/);

  writeFileSync(path.join(dir, runFiles.recheckJudgements), '{"sourceId":"11111","sourceStatus":"open"}\n');
  const patches: Call[] = [];
  await applyRecheck(dir, { api: api([], patches) });
  //* Nothing is closed: the two unread Source Posts are only recorded as checked
  assert.deepEqual(patches.map((c) => c.body), [{ sourceStatus: "open" }, { sourceStatus: "open" }, { sourceStatus: "open" }]);
});

test("recheck refuses another date's run folder, which would grant another day's limit", async () => {
  const { tab, visited } = fakeTab({});
  const dir = runDir(tempDir(), "2026-12-01");
  await assert.rejects(recheck(dir, { api: api(["11111"]), openTab: async () => tab, pauseMs: [0, 0], today: "2026-12-11" }), /only in today's run folder/);
  assert.deepEqual(visited, []);
});

test("a Source Post gone on re-checks on two different days goes to the agent; once, the same day, or read in between does not", async () => {
  const dataDir = tempDir();
  const gone = { available: false, gone: true };
  const text = { available: true, text: "贈送 書櫃", seeMore: false, images: [] };
  //* 1 gone twice, 2 gone only on day two, 3 read on day two in between, 4 gone twice on day one
  const days: [string, Record<string, unknown>][] = [
    ["2026-12-14", { "1": gone, "3": gone, "4": gone }],
    ["2026-12-15", { "1": gone, "2": gone, "3": text }],
    ["2026-12-16", { "3": gone }],
  ];
  const seen = [];
  for (const [today, pages] of days) {
    const dir = runDir(dataDir, today);
    const ids = Object.keys(pages);
    const result = await recheck(dir, { api: api(ids), openTab: async () => fakeTab(pages).tab, pauseMs: [0, 0], today });
    const rows = readJsonl<{ sourceId: string; text: string; goneOn?: string[] }>(path.join(dir, runFiles.recheck));
    seen.push({ unavailable: result.unavailable, rows });
    //* The agent judges a gone row closed (withdrawn) and a readable one open
    writeFileSync(
      path.join(dir, runFiles.recheckJudgements),
      rows.map((r) => JSON.stringify({ sourceId: r.sourceId, sourceStatus: r.goneOn ? "closed" : "open" })).join("\n"),
    );
    const patches: Call[] = [];
    const applied = await applyRecheck(dir, { api: api([], patches) });
    if (today === "2026-12-15") assert.deepEqual([applied.closed, applied.open, applied.unjudged], [["1"], ["3"], ["2"]]);
    if (today === "2026-12-14") {
      //* A second batch the same day: gone again, but still the same day
      const again = await recheck(dir, { api: api(["4"]), openTab: async () => fakeTab({ "4": gone }).tab, pauseMs: [0, 0], today });
      assert.deepEqual([again.unavailable, readJsonl(path.join(dir, runFiles.recheck))], [["4"], []]);
    }
  }
  assert.deepEqual(seen[0], { unavailable: ["1", "3", "4"], rows: [] });
  assert.deepEqual(seen[1], {
    unavailable: ["2"],
    rows: [
      { sourceId: "1", text: "", goneOn: ["2026-12-14", "2026-12-15"] },
      { sourceId: "3", text: "贈送 書櫃" },
    ],
  });
  //* 3 was read on day two, so day three's gone is its first in a row
  assert.deepEqual(seen[2], { unavailable: ["3"], rows: [] });
});

test("a page that failed to show the post never counts as gone", async () => {
  const dataDir = tempDir();
  for (const today of ["2026-12-14", "2026-12-15"]) {
    const dir = runDir(dataDir, today);
    const result = await recheck(dir, { api: api(["1"]), openTab: async () => fakeTab({ "1": { available: false } }).tab, pauseMs: [0, 0], today });
    assert.deepEqual([result.unavailable, readJsonl(path.join(dir, runFiles.recheck))], [["1"], []]);
    await applyRecheck(dir, { api: api([]) });
  }
});

test("goneOn is handed over only when another re-check in the batch was readable", async () => {
  const dataDir = tempDir();
  const gone = { available: false, gone: true };
  //* As when the account is removed from the group: every page says the content is unavailable
  for (const today of ["2026-12-14", "2026-12-15"]) {
    const dir = runDir(dataDir, today);
    const result = await recheck(dir, { api: api(["1", "2"]), openTab: async () => fakeTab({ "1": gone, "2": gone }).tab, pauseMs: [0, 0], today });
    assert.deepEqual([result.unavailable, readJsonl(path.join(dir, runFiles.recheck))], [["1", "2"], []]);
    await applyRecheck(dir, { api: api([]) });
  }
});

test("a re-check that shows the post cut off still starts a gone streak over", async () => {
  const dataDir = tempDir();
  const gone = { available: false, gone: true };
  const days: [string, unknown][] = [
    ["2026-12-14", gone],
    ["2026-12-15", { available: true, text: "贈送 書櫃…", seeMore: true, images: [] }],
    ["2026-12-16", gone],
  ];
  for (const [today, page] of days) {
    const dir = runDir(dataDir, today);
    //* "2" is readable, so a goneOn line for "1" would be handed over
    const pages = { "1": page, "2": { available: true, text: "還有", seeMore: false, images: [] } };
    const result = await recheck(dir, { api: api(["1", "2"]), openTab: async () => fakeTab(pages).tab, pauseMs: [0, 0], today });
    assert.deepEqual(readJsonl<{ goneOn?: string[] }>(path.join(dir, runFiles.recheck)).filter((r) => r.goneOn), []);
    if (today === "2026-12-16") assert.deepEqual(result.unavailable, ["1"]);
    writeFileSync(path.join(dir, runFiles.recheckJudgements), '{"sourceId":"2","sourceStatus":"open"}\n');
    await applyRecheck(dir, { api: api([]) });
  }
});

