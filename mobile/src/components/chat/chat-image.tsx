import { Image, type ImageProps } from "expo-image";
import { useEffect, useState } from "react";

// A sent image is processed in a queue, so its URL can answer 404 for a while (hours when
// the queue is being repaired). Same policy as the web's CHAT_IMAGE_RETRY_POLICY.
const FIRST_DELAY_MS = 2_000;
const MAX_DELAY_MS = 60_000;
const MAX_RETRIES = 20 * 60 + 6;

/** A chat attachment that keeps trying until it exists. */
export function ChatImage({
  url,
  ...props
}: { url: string } & Omit<ImageProps, "source" | "onError">) {
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!failed || retry >= MAX_RETRIES) return;
    const timer = setTimeout(
      () => {
        setFailed(false);
        setRetry(retry + 1);
      },
      Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** retry),
    );
    return () => clearTimeout(timer);
  }, [failed, retry]);

  return (
    <Image
      {...props}
      // Another URL each time, so nothing answers from a cached 404.
      source={retry === 0 ? url : `${url}?retry=${retry}`}
      onError={() => setFailed(true)}
    />
  );
}
