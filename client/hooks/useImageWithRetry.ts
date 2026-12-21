import { useCallback, useEffect, useLayoutEffect, useReducer } from "react";
import {
  imageRetryReducer,
  initialImageRetry,
  isWaitingToRetry,
  retryDelayMs,
  MAX_RETRIES,
  type ImageRetryPolicy,
} from "@/utils/imageRetry";

/**
 * Shows a resized image that may not exist yet: retries primarySrc with
 * exponential backoff, then falls back to fallbackSrc (see utils/imageRetry).
 * The default budget is for thumbnails; queued uploads can supply a longer policy.
 * Wire onError/onLoad to the <img> or next/image.
 */
export function useImageWithRetry(
  primarySrc: string | undefined,
  fallbackSrc: string | undefined,
  policy?: ImageRetryPolicy,
) {
  const maxRetries = policy?.maxRetries ?? MAX_RETRIES;
  const maxDelayMs = policy?.maxDelayMs ?? Infinity;
  const [state, dispatch] = useReducer(
    imageRetryReducer,
    initialImageRetry(primarySrc, fallbackSrc, { maxRetries, maxDelayMs }),
  );

  // 當 primarySrc 變更（例如切換貼文）時，重置所有狀態
  useEffect(() => {
    dispatch({
      type: "reset",
      primarySrc,
      fallbackSrc,
      policy: { maxRetries, maxDelayMs },
    });
  }, [primarySrc, fallbackSrc, maxRetries, maxDelayMs]);

  // 等待退避時間後重試縮圖；unmount 或狀態改變時清除計時器
  // A layout effect arms the timer in the same commit that renders
  // status "retrying", so the DOM never shows a retry with no timer behind it.
  const waiting = isWaitingToRetry(state);
  const delay = retryDelayMs(state);
  useLayoutEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => dispatch({ type: "retry" }), delay);
    return () => clearTimeout(timer);
  }, [waiting, delay]);

  const onError = useCallback(() => dispatch({ type: "error" }), []);
  const onLoad = useCallback(() => dispatch({ type: "load" }), []);

  return { src: state.src, status: state.status, onError, onLoad };
}
