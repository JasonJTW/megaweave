import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findPendingWeave, type WeaveItemCheck } from "@/utils/weaveGuard";

describe("findPendingWeave", () => {
  const currentPostId = 42;

  it("returns the item with post_id === currentPostId and status === 'approved'", () => {
    const weaves: WeaveItemCheck[] = [
      { post_id: 42, status: "approved" },
      { post_id: 99, status: "completed" },
    ];
    assert.equal(findPendingWeave(weaves, currentPostId), weaves[0]);
  });

  it("returns nothing when weaves is empty, null, or undefined", () => {
    assert.equal(findPendingWeave([], currentPostId), undefined);
    assert.equal(findPendingWeave(null, currentPostId), undefined);
    assert.equal(findPendingWeave(undefined, currentPostId), undefined);
  });

  it("returns nothing when post_id matches but status is not approved (e.g. requested, completed, cancelled, declined)", () => {
    const weaves: WeaveItemCheck[] = [
      { post_id: 42, status: "requested" },
      { post_id: 42, status: "completed" },
      { post_id: 42, status: "cancelled" },
      { post_id: 42, status: "declined" },
    ];
    assert.equal(findPendingWeave(weaves, currentPostId), undefined);
  });

  it("returns nothing when status is approved but for a different post_id", () => {
    const weaves: WeaveItemCheck[] = [
      { post_id: 100, status: "approved" },
      { post_id: 101, status: "approved" },
    ];
    assert.equal(findPendingWeave(weaves, currentPostId), undefined);
  });
});
