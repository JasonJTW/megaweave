import type { PostsResponse } from "../app/types/schema";

/**
 * What the deck does next: show its cards, wait for a page, request the next
 * page, or tell the user there is nothing left.
 */
export type DeckState = "cards" | "wait" | "load-more" | "caught-up";

export function deckState({
  cardsLeft,
  hasMore,
  isLoading,
  loadFailed,
}: {
  cardsLeft: number;
  hasMore: boolean;
  isLoading: boolean;
  /** The last request failed; SWR retries it with backoff. */
  loadFailed: boolean;
}): DeckState {
  if (cardsLeft > 0) return "cards";
  if (isLoading) return "wait";
  if (!hasMore) return "caught-up";
  // Requesting the page here again would bypass SWR's backoff.
  return loadFailed ? "wait" : "load-more";
}

/** An empty page ends the feed, even if the page count promises more. */
export function hasMorePages(lastPage: PostsResponse | undefined): boolean {
  if (!lastPage?.posts.length) return false;
  const { currentPage, totalPages } = lastPage.pagination;
  return currentPage < totalPages;
}
