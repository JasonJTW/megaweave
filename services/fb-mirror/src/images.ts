//* Source Post images from Facebook's CDN. The CDN checks browser-like headers, and rejects
//* some resize parameters (`cstp=`) outside Facebook, so a failed download retries without them.
import type { ImageContentType } from "./api.ts";

export const IMAGE_LIMIT = 5;
const MIN_IMAGE_BYTES = 300;

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: "https://www.facebook.com/",
  Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  "Accept-Language": "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7",
};

export const EXTENSION: Record<ImageContentType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** The image type from its first bytes; null for anything the platform does not accept */
export function sniffImageType(bytes: Uint8Array): ImageContentType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

function withoutResizeParam(url: string): string | null {
  const stripped = url.replace(/([?&])cstp=[^&]*&?/, "$1").replace(/[?&]$/, "");
  return stripped === url ? null : stripped;
}

export async function downloadImage(
  url: string,
  { fetch: fetchImpl = fetch, attempts = 3 }: { fetch?: typeof fetch; attempts?: number } = {},
): Promise<{ bytes: Uint8Array; contentType: ImageContentType }> {
  const urls = [url, withoutResizeParam(url)].filter((u): u is string => u !== null);
  let lastError: unknown = new Error("no attempt made");
  for (let attempt = 0; attempt < attempts; attempt++) {
    for (const candidate of urls) {
      try {
        const response = await fetchImpl(candidate, { headers: HEADERS, signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const contentType = sniffImageType(bytes);
        if (bytes.length < MIN_IMAGE_BYTES || !contentType) throw new Error("not a JPEG, PNG or WebP image");
        return { bytes, contentType };
      } catch (error) {
        lastError = error;
      }
    }
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  throw lastError;
}
