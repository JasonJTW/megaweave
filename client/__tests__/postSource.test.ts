import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { postSource } from "@/lib/postSource";

const URL =
  "https://www.facebook.com/groups/1596603907320118/posts/4592163771097435/";

describe("postSource", () => {
  it("shows a Mirrored Post's link, author and disclaimer from its source record", () => {
    assert.deepEqual(
      postSource({
        content: "贈送 書櫃\n板橋自取",
        source_url: URL,
        source_author: "王小明",
      }),
      {
        body: "贈送 書櫃\n板橋自取",
        author: "王小明",
        originalUrl: URL,
        hasDisclaimer: true,
      },
    );
  });

  it("shows the card without an author when none was read", () => {
    const source = postSource({
      content: "贈送 書櫃",
      source_url: URL,
      source_author: null,
    });
    assert.equal(source.author, undefined);
    assert.equal(source.originalUrl, URL);
  });

  it("still reads the footer of posts created by the old seed script", () => {
    const content = `贈送 書櫃\n\n---\nAuthor: 王小明\nOriginal Post: ${URL}\nThis content is reposted from Facebook by @megaweaving. In case of any discrepancies, the original Facebook post shall prevail.`;
    assert.deepEqual(postSource({ content }), {
      body: "贈送 書櫃",
      author: "王小明",
      originalUrl: URL,
      hasDisclaimer: true,
    });
  });

  it("shows no card for an ordinary post", () => {
    assert.deepEqual(postSource({ content: "自己的貼文" }), {
      body: "自己的貼文",
      hasDisclaimer: false,
    });
  });
});
