//* The 大量交織 Facebook group, read through the user's signed-in Chrome.
import { extractScript, sleep, type Tab } from "./cdp.ts";

export const GROUP_ID = "1596603907320118";

/** Newest first. Without CHRONOLOGICAL, Facebook sorts by relevance and the stop rule breaks. */
export const FEED_URL = `https://www.facebook.com/groups/${GROUP_ID}/?sorting_setting=CHRONOLOGICAL`;

/** The group itself and its pinned announcements, which are never Source Posts */
export const IGNORED_IDS = [GROUP_ID, "4174731869507296", "3393392127641278", "4316114672035681"];

/**
 * Pause before each permalink page load, [min, max] ms. ADR 0015 sets 8 to 20 seconds for
 * re-checks; every other permalink read (truncated posts, retries, refetch) uses the same.
 */
export const PERMALINK_PAUSE_MS: [number, number] = [8000, 20_000];

/** Mirrored Posts expire after 14 days; a month back covers every one the feed can still show */
export const KNOWN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The block holding a post's own text, without its author, reactions or comments. Facebook has
 * marked it in several ways over time; story_message is the current one.
 */
export const MESSAGE_SELECTOR = '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]';

export function sourceUrl(sourceId: string): string {
  return `https://www.facebook.com/groups/${GROUP_ID}/posts/${sourceId}/`;
}

/** The Source Post id in a group post URL, or null. Also run in the page, so self-contained. */
export function postIdInUrl(url: string): string | null {
  const match =
    url.split(/[?#]/)[0].match(/\/(?:posts|permalink)\/(\d+)/) ?? url.match(/[?&]multi_permalinks=(\d+)/);
  return match ? match[1] : null;
}

export class LoginRequiredError extends Error {
  constructor() {
    super("Facebook asks to sign in: sign in to Facebook in the Chrome on the debugging port, then run again");
  }
}

export interface FeedPost {
  sourceId: string;
  /** The author's name as shown on the post, or null when none was found */
  author: string | null;
  text: string;
  seeMore: boolean;
  images: string[];
}

export type PostRead =
  | { available: true; author: string | null; text: string; seeMore: boolean; images: string[] }
  /** `gone`: Facebook said the content is unavailable (deleted, or hidden from this account) */
  | { available: false; gone?: true };

const LOGIN = `location.pathname.startsWith("/login")`;

/**
 * New Source Posts in feed order (newest first). The feed is scrolled until `stopAfterSeen`
 * already-seen Source Posts appear in a row ("seen"), `scanLimit` new ones are read, or 400 scrolls (each less than a screen, so no card is skipped).
 */
export async function readFeed(
  tab: Tab,
  { seenIds, scanLimit, stopAfterSeen = 5 }: { seenIds: string[]; scanLimit: number; stopAfterSeen?: number },
): Promise<{ stoppedBy: string; posts: FeedPost[] }> {
  const ready = await tab.navigate(FEED_URL, `document.querySelector('[role="feed"] [role="article"]') || ${LOGIN}`, 30_000);
  if (!ready) throw new Error("The group feed did not load within 30 seconds");
  //* Facebook fills the first cards lazily after the feed element appears
  await sleep(3000);
  const result = await tab.run<{ loginRequired?: true; stoppedBy: string; posts: FeedPost[] }>(extractScript, {
    mode: "feed",
    messageSelector: MESSAGE_SELECTOR,
    seenIds,
    ignoredIds: IGNORED_IDS,
    stopAfterSeen,
    scanLimit,
    maxScrolls: 400,
  });
  if (result.loginRequired) throw new LoginRequiredError();
  return { stoppedBy: result.stoppedBy, posts: result.posts };
}

/**
 * Reads a Source Post at its permalink, reporting a failed page load as unavailable so one bad
 * page does not end the run. Signing in is the exception: nothing else will load either.
 */
export async function tryReadPost(tab: Tab, sourceId: string): Promise<PostRead> {
  try {
    return await readPost(tab, sourceId);
  } catch (error) {
    if (error instanceof LoginRequiredError) throw error;
    return { available: false };
  }
}

/** Opens a Source Post at its permalink and reads it, expanding its text */
export async function readPost(tab: Tab, sourceId: string): Promise<PostRead> {
  //* A post without text never shows a message block: after the timeout it is read anyway
  //* Ready only once the tab shows this post's URL: right after a navigation, or after one that
  //* failed, the previous post can still be on screen with its own message block
  const onThisPost = `(${postIdInUrl.toString()})(location.href) === ${JSON.stringify(sourceId)}`;
  await tab.navigate(
    sourceUrl(sourceId),
    `(${onThisPost} && document.querySelector(${JSON.stringify(MESSAGE_SELECTOR)})) || ${LOGIN}`,
    15_000,
  );
  await sleep(1500);
  const { url, ...result } = await tab.run<PostRead & { loginRequired?: true; url?: string }>(extractScript, { mode: "post", messageSelector: MESSAGE_SELECTOR, sourceId });
  if (result.loginRequired) throw new LoginRequiredError();
  //* Never attribute another page's text to this Source Post: a re-check could close the wrong one
  if (!url || postIdInUrl(url) !== sourceId) throw new Error(`Expected Source Post ${sourceId}, but the tab shows ${url ?? "an unknown page"}`);
  return result;
}
