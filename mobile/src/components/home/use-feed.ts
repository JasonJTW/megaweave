import { useEffect } from "react";
import useSWRInfinite from "swr/infinite";

import type { FeedPost } from "@/components/home/post-card";
import { apiGet } from "@/lib/api";
import { useAuth } from "@/lib/auth";

// Shape from server/openapi.yaml (#/components/schemas/PostPage)
type FeedPage = { posts: FeedPost[]; pagination: { totalPages: number } };
/** A page and the feed it was fetched for, to tell the previous filter's pages apart. */
type LoadedPage = FeedPage & { feed: string };

const PAGE_SIZE = 12;

const isExpired = (post: FeedPost, now: number) =>
  post.expires_at !== null && new Date(post.expires_at).getTime() < now;

const isLast = (page: FeedPage, index: number) =>
  page.posts.length === 0 || index + 1 >= page.pagination.totalPages;

/**
 * The home feed for a filter query (useFeedFilters). While a new filter loads, `posts`
 * still holds the previous list and `switching` is true.
 */
export function useFeed(query: string, hideOverdue: boolean) {
  const auth = useAuth();
  // The feed is personalised for a signed-in user, so it refetches when the user changes.
  const viewer = auth.status === "signedIn" ? auth.user.userId : null;
  const feed = JSON.stringify([viewer, query]);

  const { data, error, size, setSize, mutate } = useSWRInfinite<LoadedPage>(
    (index: number, previous: LoadedPage | null) => {
      if (previous && isLast(previous, index - 1)) return null;
      const path = `/api/posts/feed?page=${index + 1}&limit=${PAGE_SIZE}`;
      return [query ? `${path}&${query}` : path, feed];
    },
    async ([path, feed]: [string, string]) => ({
      ...(await apiGet<FeedPage>(path)),
      feed,
    }),
    // Loading another page must not refetch page 1 too (the web feed does the same).
    { revalidateFirstPage: false, keepPreviousData: true },
  );

  const outdated = data !== undefined && data[0]?.feed !== feed;
  // The previous filter's posts must not pass for the result of one that failed.
  const pages = outdated && error ? [] : (data ?? []);

  // A post can move between pages while they load (the feed re-ranks); show it once.
  const now = new Date().getTime();
  const seen = new Set<number>();
  const posts: FeedPost[] = [];
  let lastPageAdded = 0;
  for (const page of pages) {
    lastPageAdded = 0;
    for (const post of page.posts) {
      if (seen.has(post.id) || (hideOverdue && isExpired(post, now))) continue;
      seen.add(post.id);
      posts.push(post);
      lastPageAdded++;
    }
  }

  const lastPage = pages.at(-1);
  const hasMore =
    !outdated && lastPage !== undefined && !isLast(lastPage, pages.length - 1);
  // Every page asked for has arrived.
  const settled = !outdated && !error && size === pages.length;
  const canLoadMore = settled && hasMore;

  function loadMore() {
    if (canLoadMore) void setSize(pages.length + 1);
  }

  // The list asks for more when its content grows. A page that adds nothing (all overdue,
  // or repeats) doesn't grow it, so go on from here; the last page ends it.
  const skipPage = canLoadMore && lastPageAdded === 0;
  useEffect(() => {
    if (skipPage) void setSize(pages.length + 1);
  }, [skipPage, pages.length, setSize]);

  return {
    posts,
    error: error as unknown,
    switching: outdated && !error,
    /** More posts are on the way: the first page, or the ones after the last shown. */
    loading: !error && !outdated && (data === undefined || hasMore),
    loadMore,
    refresh: () => mutate(),
  };
}
