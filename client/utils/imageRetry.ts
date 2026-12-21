/**
 * Loading state of an image whose upload or thumbnail may not exist yet (the resizer
 * Lambda creates it after upload): retry the thumbnail with exponential backoff,
 * then fall back to the original upload.
 */

export const MAX_RETRIES = 4;
const BASE_DELAY_MS = 2000;

export interface ImageRetryPolicy {
  readonly maxRetries: number;
  readonly maxDelayMs: number;
}

const DEFAULT_POLICY: ImageRetryPolicy = {
  maxRetries: MAX_RETRIES,
  maxDelayMs: Infinity,
};
// Cover the 20-hour image handoff repair window. Once backoff reaches a minute,
// keep checking at that rate; a successful load or unmount stops the timers.
export const CHAT_IMAGE_RETRY_POLICY: ImageRetryPolicy = {
  maxRetries: 20 * 60 + 6,
  maxDelayMs: 60_000,
};

export type ImageStatus = "idle" | "retrying" | "failed";

export interface ImageRetryState {
  primarySrc: string | undefined;
  fallbackSrc: string | undefined;
  /** What the <Image> shows */
  src: string | undefined;
  /** "retrying" shows the shimmer overlay, "failed" the empty placeholder */
  status: ImageStatus;
  retries: number;
  onFallback: boolean;
  policy: ImageRetryPolicy;
}

export type ImageRetryEvent =
  | {
      type: "reset";
      primarySrc: string | undefined;
      fallbackSrc: string | undefined;
      policy?: ImageRetryPolicy;
    }
  | { type: "error" }
  /** The backoff delay after an error has passed */
  | { type: "retry" }
  | { type: "load" };

export function initialImageRetry(
  primarySrc: string | undefined,
  fallbackSrc: string | undefined,
  policy: ImageRetryPolicy = DEFAULT_POLICY,
): ImageRetryState {
  return {
    primarySrc,
    fallbackSrc,
    src: primarySrc,
    status: "idle",
    retries: 0,
    onFallback: false,
    policy,
  };
}

/** Exponential backoff, bounded by the caller's delay cap. */
export function retryDelayMs(state: ImageRetryState): number {
  return Math.min(
    state.policy.maxDelayMs,
    BASE_DELAY_MS * Math.pow(2, state.retries - 1),
  );
}

/** Whether a "retry" event is due after retryDelayMs (no timer while loading the fallback) */
export function isWaitingToRetry(state: ImageRetryState): boolean {
  return state.status === "retrying" && !state.onFallback;
}

export function imageRetryReducer(
  state: ImageRetryState,
  event: ImageRetryEvent,
): ImageRetryState {
  switch (event.type) {
    case "reset": {
      // The hook also resets on mount, possibly after a fast 404 already
      // failed the first load; resetting then would drop the pending retry
      // while the <img> never errors again.
      const policy = event.policy ?? DEFAULT_POLICY;
      if (
        event.primarySrc === state.primarySrc &&
        event.fallbackSrc === state.fallbackSrc &&
        policy.maxRetries === state.policy.maxRetries &&
        policy.maxDelayMs === state.policy.maxDelayMs
      ) {
        return state;
      }
      return initialImageRetry(
        event.primarySrc,
        event.fallbackSrc,
        event.policy,
      );
    }
    case "error":
      if (state.onFallback) return { ...state, status: "failed" };
      if (state.retries < state.policy.maxRetries) {
        return { ...state, status: "retrying", retries: state.retries + 1 };
      }
      if (state.fallbackSrc) {
        return {
          ...state,
          src: state.fallbackSrc,
          onFallback: true,
          status: "retrying",
        };
      }
      return { ...state, status: "failed" };
    case "retry":
      if (!isWaitingToRetry(state)) return state;
      // A different URL makes next/image request it again
      return {
        ...state,
        src: `${state.primarySrc}?retry=${state.retries}`,
        status: "idle",
      };
    case "load":
      // Whatever is showing now loaded (in practice the original): drop the shimmer
      return state.status === "retrying" ? { ...state, status: "idle" } : state;
  }
}
