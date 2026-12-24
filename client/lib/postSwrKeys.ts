//* The SWR keys that show personal Posts. After a Post is created, edited or deleted these
//* are fetched again; everything else, the session above all, stays.
import { useCallback } from "react";
import { useSWRConfig } from "swr";

const POST_KEY =
  /^\/api\/(me$|(posts|weaves|user\/stats\/public|orgs\/[^/]+\/(posts|items))([/?]|$))/;
//* useSWRInfinite keeps a list under this prefix and the key of its first page
const INFINITE = "$inf$";

export function isPostKey(key: unknown): boolean {
  return (
    typeof key === "string" &&
    POST_KEY.test(key.startsWith(INFINITE) ? key.slice(INFINITE.length) : key)
  );
}

/** Call it after a Post was created, edited or deleted. */
export function usePostsChanged() {
  const { cache, mutate } = useSWRConfig();
  return useCallback(() => {
    //* The data is dropped, not only refetched: a screen that opens later must not start
    //* with a deleted Post
    void mutate(isPostKey, undefined, { revalidate: true });
    //* A matcher skips paged lists, so they go one by one, after their pages
    for (const key of [...cache.keys()]) {
      if (key.startsWith(INFINITE) && isPostKey(key)) {
        void mutate(key, undefined, { revalidate: true });
      }
    }
  }, [cache, mutate]);
}
