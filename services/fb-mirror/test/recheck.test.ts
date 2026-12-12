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
