import { useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { apiPut } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { postKey, type Post } from "@/lib/post";

/**
 * The user's like on a post, shown at once. Quick taps don't each send a request: it sends
 * the latest wish until the server agrees. `toggle` rejects, back at what the server has,
 * when that fails.
 */
export function useLike(post: Post) {
  const { mutate } = useSWRConfig();
  const signedIn = useAuth().status === "signedIn";
  const likeKey = `${postKey(post.public_id)}/like`;
  const { data, isLoading } = useSWR<{ liked: boolean }>(
    signedIn ? likeKey : null,
  );
  const saved = data?.liked ?? false;
  const [wish, setWish] = useState<boolean | null>(null);
  const latestWish = useRef(saved);
  const sending = useRef(false);

  const liked = wish ?? saved;
  const count = post.likes_count + Number(liked) - Number(saved);

  async function send(liked: boolean): Promise<boolean> {
    const result = await apiPut<{ liked: boolean; likesCount: number }>(
      likeKey,
      { liked },
    );
    await Promise.all([
      mutate(likeKey, { liked: result.liked }, { revalidate: false }),
      mutate<{ post: Post }>(
        postKey(post.public_id),
        (current) =>
          current && {
            post: { ...current.post, likes_count: result.likesCount },
          },
        { revalidate: false },
      ),
    ]);
    return result.liked;
  }

  async function toggle() {
    latestWish.current = !liked;
    setWish(!liked);
    if (sending.current) return;
    sending.current = true;
    try {
      let confirmed = saved;
      while (confirmed !== latestWish.current) {
        confirmed = await send(latestWish.current);
      }
    } finally {
      sending.current = false;
      setWish(null);
    }
  }

  return {
    liked,
    count,
    /** False until it is known whether the user already likes it. */
    ready: !isLoading,
    toggle,
  };
}
