import { Image, type ImageProps } from "expo-image";
import { useState, type ReactNode } from "react";

/**
 * The first of `sources` that loads, else `placeholder`: a photo's thumbnail may not exist
 * yet (the resizer runs in a queue), but its original does.
 */
export function FallbackImage({
  sources,
  placeholder = null,
  ...props
}: {
  sources: (string | null)[];
  placeholder?: ReactNode;
} & Omit<ImageProps, "source" | "onError" | "placeholder">) {
  const [failed, setFailed] = useState<string[]>([]);
  const source = sources.find((url) => url && !failed.includes(url));
  if (!source) return placeholder;
  return (
    <Image
      {...props}
      source={source}
      onError={() => setFailed((urls) => [...urls, source])}
    />
  );
}
