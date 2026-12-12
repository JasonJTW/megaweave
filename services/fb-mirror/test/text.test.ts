import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTENT_MAX, mirrorText, SOURCE_CLOSED_NOTE_LENGTH, TITLE_MAX, truncate } from "../src/text.ts";

const URL = "https://www.facebook.com/groups/1596603907320118/posts/1234567890/";
const FOOTER = `\n\n原文：${URL}`;

test("the title is the first line and the content the whole text, with the Source Post link", () => {
  assert.deepEqual(mirrorText("贈送 嬰兒床一張\n\n八成新，板橋自取\n私訊我", URL), {
    title: "贈送 嬰兒床一張",
    content: `贈送 嬰兒床一張\n八成新，板橋自取\n私訊我${FOOTER}`,
  });
});

test("a first line under 5 characters is joined with the next line", () => {
  assert.deepEqual(mirrorText("贈送\n書\n三本小說\n台北自取", URL), {
    title: "贈送 書 三本小說",
    content: `贈送\n書\n三本小說\n台北自取${FOOTER}`,
  });
});

test("a single-line post uses its line for both title and content", () => {
  assert.deepEqual(mirrorText("送紙箱十個", URL), { title: "送紙箱十個", content: `送紙箱十個${FOOTER}` });
});

test("a post with too little text for a title gets none", () => {
  assert.equal(mirrorText("送", URL), null);
  assert.equal(mirrorText("  \n ", URL), null);
});

test("a long first line is cut in the title and kept whole in the content", () => {
  const first = "贈".repeat(80);
  const result = mirrorText(`${first}\n第二行`, URL)!;
  assert.equal(result.title.length, TITLE_MAX);
  assert.ok(result.title.endsWith("…"));
  assert.equal(result.content, `${first}\n第二行${FOOTER}`);
});

test("long content is cut, leaving room for the Source Closed note", () => {
  const result = mirrorText(`標題標題標題\n${"內".repeat(2000)}`, URL)!;
  assert.ok(result.content.endsWith(FOOTER));
  assert.ok(result.content.includes("…"));
  assert.equal(result.content.length, CONTENT_MAX - SOURCE_CLOSED_NOTE_LENGTH);
});

test("truncation counts UTF-16 units and never splits a surrogate pair", () => {
  const emoji = "😀".repeat(40); // 80 UTF-16 units
  const cut = truncate(emoji, 10);
  assert.ok(cut.length <= 10);
  assert.equal(cut, "😀😀😀😀…");
  assert.equal(truncate("短", 10), "短");
});
