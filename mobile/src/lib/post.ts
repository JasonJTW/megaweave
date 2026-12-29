import { useEffect, useEffectEvent } from "react";
import useSWR, { useSWRConfig } from "swr";

import { useAuth } from "@/lib/auth";
import type { ReservableItem } from "@/lib/weave-draft";

// One post and what the web derives from it (client/lib/postSource.ts, lib/seo.ts,
// utils/locationUtils.ts, lib/weave.ts).

type PostLocation = {
  province?: string | null;
  city?: string | null;
  route?: string | null;
  location_name?: string | null;
  full_address?: string | null;
  place_id?: string | null;
  zip_code?: string | null;
};

export type PostItem = ReservableItem & { quantity: number };

/** GET /api/posts/:id. On an organisation's post the server masks who posted it (ADR 0004). */
export type Post = PostLocation & {
  id: number;
  public_id: string;
  title: string;
  content: string;
  type: "share" | "wish" | "commons";
  status: "active" | "inactive";
  /** Null for an organisation's contact, except to that contact. */
  user_id: number | null;
  /** A person's public id, or an organisation's contact token (profilePublicId). */
  author_public_id: string;
  username?: string | null;
  avatar_url?: string | null;
  org_id?: number | null;
  audience_tier?: string | null;
  category_id: number;
  category_name_en?: string | null;
  condition_level: number;
  condition_name?: string | null;
  tags?: string | null;
  expires_at: string | null;
  view_count: number;
  likes_count: number;
  location_url?: string | null;
  lat?: number | string | null;
  lng?: number | string | null;
  s3_keys?: string[] | string | null;
  images?: { id: number; s3_key: string | null }[];
  items?: PostItem[];
  source_url?: string | null;
  source_author?: string | null;
};

export const postKey = (publicId: string) => `/api/posts/${publicId}`;

/**
 * One post. Fetching it is what puts it in the viewing history, so it waits until it is
 * known who is looking. `cached` takes a copy another screen already loaded.
 */
export function usePost(
  publicId: string | undefined,
  { cached = false }: { cached?: boolean } = {},
) {
  const { status } = useAuth();
  const { data, error, mutate } = useSWR<{ post: Post }>(
    publicId && status !== "loading" ? postKey(publicId) : null,
    // Every fetch counts as interest in the post on the server.
    { revalidateOnFocus: false, revalidateIfStale: !cached },
  );
  return {
    post: data?.post,
    /** Set only while there is nothing to show. */
    error: data ? undefined : (error as unknown),
    refresh: () => mutate(),
  };
}

const listeners = new Set<() => void>();

/** Runs `refresh` when one of the user's posts was edited or deleted, for paged lists. */
export function useOnPostsChanged(refresh: () => unknown) {
  const onChange = useEffectEvent(() => void refresh());
  useEffect(() => {
    const listener = () => onChange();
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
}

/** Call it after editing or deleting a post: refetches the screens that show it. */
export function usePostsChanged() {
  const { mutate } = useSWRConfig();
  return ({ deleted }: { deleted?: string } = {}) => {
    for (const listener of listeners) listener();
    return mutate(
      (key) =>
        typeof key === "string" &&
        // A deleted post would only answer 404 to the screen that is closing.
        !(deleted && key.startsWith(postKey(deleted))) &&
        (key === "/api/me" ||
          /^\/api\/(posts|weaves|user\/stats\/public)\//.test(key)),
    );
  };
}

/** Internal and Members posts have no public page to share (ADR 0003). */
export function isPublicPost(post: Post): boolean {
  return post.org_id == null || post.audience_tier === "public";
}

/**
 * Mirrored Posts take no Weaves: the exchange happens on the Source Post on Facebook.
 * Returns its URL, or null for a post that takes requests.
 */
export function mirroredSourceUrl(
  post: Pick<Post, "source_url">,
): string | null {
  const url = post.source_url;
  return url?.startsWith("https://www.facebook.com/") ? url : null;
}

export type PostSource = {
  /** The text to show. */
  body: string;
  author?: string;
  originalUrl?: string;
  hasDisclaimer: boolean;
};

/** Where a post came from. Early seeded posts carry it in a footer of their text. */
export function postSource(
  post: Pick<Post, "content" | "source_url" | "source_author">,
): PostSource {
  const originalUrl = mirroredSourceUrl(post);
  if (originalUrl) {
    return {
      body: post.content,
      author: post.source_author ?? undefined,
      originalUrl,
      hasDisclaimer: true,
    };
  }
  const separator = "\n\n---\n";
  const at = post.content.indexOf(separator);
  if (at === -1) return { body: post.content, hasDisclaimer: false };
  const footer = post.content.slice(at + separator.length);
  return {
    body: post.content.slice(0, at),
    author: footer.match(/^Author:\s*(.+)$/m)?.[1]?.trim(),
    originalUrl: footer
      .match(/^Original Post:\s*(https?:\/\/\S+)$/m)?.[1]
      ?.trim(),
    hasDisclaimer: footer.includes("reposted from Facebook"),
  };
}

export type LocationPart = {
  field: "province" | "city" | "route" | "location_name";
  value: string;
};

/** Province, city, then the place name (or the street). */
export function locationParts(post: PostLocation): LocationPart[] {
  const parts: LocationPart[] = [];
  const add = (field: LocationPart["field"]) => {
    const value = post[field];
    if (!value || parts.some((part) => part.value === value)) return false;
    parts.push({ field, value });
    return true;
  };
  add("province");
  add("city");
  if (!add("location_name")) add("route");
  return parts;
}

export function locationText(post: PostLocation): string {
  return (
    locationParts(post)
      .map(({ value }) => value)
      .join("") ||
    (post.full_address ?? "")
  );
}

/** The comma-separated tags. */
export function postTags(post: Pick<Post, "tags">): string[] {
  return (post.tags ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}
