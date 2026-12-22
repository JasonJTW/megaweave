import useSWR, { useSWRConfig } from "swr";

import { apiPost } from "@/lib/api";

// Comments under a post, kept per item (the web's services/commentService.ts).

/** Which of the post's threads: an item's, or the one about the whole post. */
export type ThreadKey = "all" | number;

export type Comment = {
  id: number;
  item_id: number | null;
  /** A person's public id, or an organisation's contact token (profilePublicId). */
  public_id: string;
  username?: string | null;
  avatar_url?: string | null;
  content: string;
  like_count: number;
  reply_count: number;
  created_at: string;
  is_private?: boolean;
  children: Comment[];
};

export const COMMENT_MAX_LENGTH = 200;

/** How the server names a thread in its responses. */
const responseKey = (thread: ThreadKey) =>
  thread === "all" ? "all" : `item_${thread}`;

/** The number of comments of each thread, replies included. */
export function useCommentCounts(postId: number) {
  const { data } = useSWR<{ counts: Record<string, number> }>(
    `/api/comments/counts?post_id=${postId}`,
  );
  return (thread: ThreadKey) => data?.counts[responseKey(thread)] ?? 0;
}

export function useComments(postId: number, thread: ThreadKey) {
  const { data, error, mutate } = useSWR<{
    comments: Record<string, Comment[]>;
  }>(`/api/comments?post_id=${postId}&item_id=${thread}`);
  return {
    comments: data && (data.comments[responseKey(thread)] ?? []),
    error: data ? undefined : (error as unknown),
    refresh: () => mutate(),
  };
}

/** The thread a comment is in, for a link that leads to it; undefined until known. */
export function useThreadOf(
  commentId: string | undefined,
): ThreadKey | undefined {
  const { data } = useSWR<{ comment: { item_id: number | null } }>(
    commentId ? `/api/comments/${commentId}` : null,
  );
  return data && (data.comment.item_id ?? "all");
}

/** Refetches a post's comments and their counts. */
export function useRefreshComments(postId: number) {
  const { mutate } = useSWRConfig();
  return () =>
    mutate(
      (key) =>
        typeof key === "string" &&
        /^\/api\/comments(\/counts)?\?/.test(key) &&
        new URLSearchParams(key.split("?")[1]).get("post_id") ===
          String(postId),
    );
}

/** Resolves once the new comment is on screen; rejects with ApiError. */
export function useAddComment(postId: number) {
  const refresh = useRefreshComments(postId);
  return async (comment: {
    thread: ThreadKey;
    parentId: number | null;
    content: string;
  }) => {
    await apiPost("/api/comments", {
      post_id: postId,
      item_id: comment.thread === "all" ? null : comment.thread,
      parent_id: comment.parentId,
      content: comment.content,
    });
    await refresh();
  };
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** "5 minutes ago" for a week, then the date. Null for an unreadable time. */
export function commentTime(createdAt: string, now: Date) {
  const time = new Date(createdAt).getTime();
  if (Number.isNaN(time)) return null;
  // A server clock ahead of the phone's must not read "in 3 minutes".
  const value = new Date(Math.min(time, now.getTime()));
  return { value, isRecent: now.getTime() - time < WEEK_MS };
}
