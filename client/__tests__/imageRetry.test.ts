import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RETRIES,
  CHAT_IMAGE_RETRY_POLICY,
  imageRetryReducer,
  initialImageRetry,
  isWaitingToRetry,
  retryDelayMs,
  type ImageRetryEvent,
  type ImageRetryState,
} from "@/utils/imageRetry";

const thumb = "https://cdn.test/thumbnails/posts/medium/a.webp";
const original = "https://cdn.test/posts/a.webp";

function run(
  events: ImageRetryEvent["type"][],
  fallback: string | null = original,
) {
  return events.reduce<ImageRetryState>(
    (state, type) => imageRetryReducer(state, { type } as ImageRetryEvent),
    initialImageRetry(thumb, fallback ?? undefined),
  );
}

/** Every thumbnail attempt fails: the first load plus MAX_RETRIES retries */
const thumbnailNeverExists: ImageRetryEvent["type"][] = [
  "error",
  ...Array.from(
    { length: MAX_RETRIES },
    () => ["retry", "error"] as const,
  ).flat(),
];

describe("imageRetry", () => {
  it("shows the thumbnail without the shimmer when it loads", () => {
    const state = run(["load"]);
    assert.equal(state.src, thumb);
    assert.equal(state.status, "idle");
  });

  it("retries a missing thumbnail with a new URL after 2s, 4s, 8s and 16s", () => {
    let state = initialImageRetry(thumb, original);
    const delays: number[] = [];
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      state = imageRetryReducer(state, { type: "error" });
      assert.equal(state.status, "retrying");
      assert.ok(isWaitingToRetry(state));
      delays.push(retryDelayMs(state));
      state = imageRetryReducer(state, { type: "retry" });
      assert.equal(state.src, `${thumb}?retry=${attempt}`);
      assert.equal(state.status, "idle");
    }
    assert.deepEqual(delays, [2000, 4000, 8000, 16000]);
  });

  it("falls back to the original once the retries run out", () => {
    const state = run(thumbnailNeverExists);
    assert.equal(state.src, original);
    assert.equal(state.status, "retrying");
    assert.equal(isWaitingToRetry(state), false);
  });

  it("stops the shimmer once the original loads", () => {
    const state = run([...thumbnailNeverExists, "load"]);
    assert.equal(state.src, original);
    assert.equal(state.status, "idle");
  });

  it("shows the placeholder when the original fails too", () => {
    assert.equal(run([...thumbnailNeverExists, "error"]).status, "failed");
  });

  it("shows the placeholder when the retries run out and there is no original", () => {
    assert.equal(run(thumbnailNeverExists, null).status, "failed");
  });

  it("keeps an early failure when the mount-time reset repeats the same image", () => {
    // A fast 404 can fire before the hook's reset effect runs on mount
    const failed = imageRetryReducer(initialImageRetry(thumb, original), {
      type: "error",
    });
    const state = imageRetryReducer(failed, {
      type: "reset",
      primarySrc: thumb,
      fallbackSrc: original,
      policy: { maxRetries: MAX_RETRIES, maxDelayMs: Infinity },
    });
    assert.equal(state, failed);
    assert.ok(isWaitingToRetry(state));
  });

  it("starts over when the post's image changes", () => {
    const state = imageRetryReducer(run(thumbnailNeverExists), {
      type: "reset",
      primarySrc: "https://cdn.test/thumbnails/posts/medium/b.webp",
      fallbackSrc: "https://cdn.test/posts/b.webp",
    });
    assert.deepEqual(
      state,
      initialImageRetry(
        "https://cdn.test/thumbnails/posts/medium/b.webp",
        "https://cdn.test/posts/b.webp",
      ),
    );
  });
});

it("keeps pending chat images retrying beyond a recovery pass with one-minute capped backoff", () => {
  let state = initialImageRetry(original, undefined, CHAT_IMAGE_RETRY_POLICY);
  let elapsed = 0;
  while (elapsed < 16 * 60_000) {
    state = imageRetryReducer(state, { type: "error" });
    assert.equal(state.status, "retrying");
    const delay = retryDelayMs(state);
    assert.ok(delay <= 60_000);
    elapsed += delay;
    state = imageRetryReducer(state, { type: "retry" });
  }
  assert.ok(state.retries > MAX_RETRIES);
  assert.equal(retryDelayMs(state), 60_000);
  state = imageRetryReducer(state, { type: "load" });
  assert.equal(isWaitingToRetry(state), false);
  assert.equal(state.status, "idle");
});
it("bounds the chat retry budget beyond the full repair window", () => {
  let state = initialImageRetry(original, undefined, CHAT_IMAGE_RETRY_POLICY);
  let elapsed = 0;
  for (let i = 0; i < CHAT_IMAGE_RETRY_POLICY.maxRetries; i++) {
    state = imageRetryReducer(state, { type: "error" });
    elapsed += retryDelayMs(state);
    state = imageRetryReducer(state, { type: "retry" });
  }
  assert.ok(elapsed >= 20 * 60 * 60_000);
  state = imageRetryReducer(state, { type: "error" });
  assert.equal(state.status, "failed");
  assert.equal(isWaitingToRetry(state), false);
});
