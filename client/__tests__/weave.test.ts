import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  draftRole,
  isWeaveDependentKey,
  mirroredSourceUrl,
  openMirroredSource,
  weaveKey,
} from "@/lib/weave";

describe("mirroredSourceUrl", () => {
  it("sends a Mirrored Post's Weave button to its Facebook Source Post", () => {
    const url =
      "https://www.facebook.com/groups/1596603907320118/posts/4592163771097435/";
    assert.equal(mirroredSourceUrl({ source_url: url }), url);
  });

  it("keeps the Weave request for other posts and ignores non-Facebook URLs", () => {
    assert.equal(mirroredSourceUrl({}), null);
    assert.equal(mirroredSourceUrl({ source_url: null }), null);
    assert.equal(
      mirroredSourceUrl({ source_url: "javascript:alert(1)" }),
      null,
    );
  });
});

describe("isWeaveDependentKey", () => {
  const matches = isWeaveDependentKey(7);

  it("accepts the weave itself, the me page and every weave list", () => {
    assert.equal(matches(weaveKey(7)), true);
    assert.equal(matches("/api/me"), true);
    assert.equal(matches("/api/weaves"), true);
    assert.equal(matches("/api/weaves?postId=3&status=approved"), true);
  });

  it("rejects other weaves, other resources and non-string keys", () => {
    assert.equal(matches(weaveKey(70)), false);
    assert.equal(matches("/api/weaves/acting-units?postId=3"), false);
    assert.equal(matches("/api/messages/conversations"), false);
    assert.equal(matches(["tuple"]), false);
  });
});

describe("draftRole", () => {
  it("makes the Post Author the Giver on a Share or Commons and the Receiver on a Wish (ADR 0001)", () => {
    assert.equal(draftRole("share", true), "giver");
    assert.equal(draftRole("share", false), "receiver");
    assert.equal(draftRole("commons", true), "giver");
    assert.equal(draftRole("wish", true), "receiver");
    assert.equal(draftRole("wish", false), "giver");
  });
});

describe("openMirroredSource", () => {
  it("opens the Source Post and stops the Weave entry point for a Mirrored Post", () => {
    const opened: string[] = [];
    const url = "https://www.facebook.com/groups/1/posts/2/";
    assert.equal(
      openMirroredSource({ source_url: url }, (u) => opened.push(u)),
      true,
    );
    assert.deepEqual(opened, [url]);
  });

  it("lets the Weave entry point continue for other posts", () => {
    const opened: string[] = [];
    assert.equal(
      openMirroredSource({ source_url: null }, (u) => opened.push(u)),
      false,
    );
    assert.deepEqual(opened, []);
  });
});
