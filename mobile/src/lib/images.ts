import { CDN_BASE_URL } from "@/lib/api";

export type ImageSize = "thumb" | "medium" | "original";

// Same layout as the web client's getImageUrl (client/utils/imageUtils.ts): the resizer
// Lambda writes thumbnails/<category>/<size>/<subdirs>/<name>.webp next to the original.
// A full URL (an imported post's image) is returned as is.
export function imageUrl(
  key: string | null | undefined,
  size: ImageSize = "original",
  base: string = CDN_BASE_URL,
): string | null {
  if (!key) return null;
  if (/^https?:\/\//.test(key)) return key;
  if (size === "original") return `${base}/${key}`;

  const [category, ...rest] = key.split("/");
  const filename = (rest.at(-1) ?? key).replace(/\.[^.]+$/, ".webp");
  return [
    base,
    "thumbnails",
    category,
    size,
    ...rest.slice(0, -1),
    filename,
  ].join("/");
}

/** post.s3_keys arrives as an array or a comma-separated string. */
export function postImageKeys(post: { s3_keys?: string[] | string | null }) {
  const raw = post.s3_keys;
  if (!raw) return [];
  return Array.isArray(raw) ? raw : raw.split(",").filter(Boolean);
}
