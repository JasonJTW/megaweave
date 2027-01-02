import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findPendingWeaves, type WeaveItemCheck } from "@/utils/weaveGuard";

describe("findPendingWeaves", () => {
  const currentPostId = 42;

  it("returns the items with post_id === currentPostId and status === 'approved'", () => {
    const weaves: WeaveItemCheck[] = [
      { post_id: 42, status: "approved" },
      { post_id: 99, status: "completed" },
    ];
    assert.deepEqual(findPendingWeaves(weaves, currentPostId), [weaves[0]]);
  });

  it("returns nothing when weaves is empty, null, or undefined", () => {
    assert.deepEqual(findPendingWeaves([], currentPostId), []);
    assert.deepEqual(findPendingWeaves(null, currentPostId), []);
    assert.deepEqual(findPendingWeaves(undefined, currentPostId), []);
  });

  it("returns nothing when post_id matches but status is not approved (e.g. requested, completed, cancelled, declined)", () => {
    const weaves: WeaveItemCheck[] = [
      { post_id: 42, status: "requested" },
      { post_id: 42, status: "completed" },
      { post_id: 42, status: "cancelled" },
      { post_id: 42, status: "declined" },
    ];
    assert.deepEqual(findPendingWeaves(weaves, currentPostId), []);
  });

  it("returns nothing when status is approved but for a different post_id", () => {
    const weaves: WeaveItemCheck[] = [
      { post_id: 100, status: "approved" },
      { post_id: 101, status: "approved" },
    ];
    assert.deepEqual(findPendingWeaves(weaves, currentPostId), []);
  });
});
