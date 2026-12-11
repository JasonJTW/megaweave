//* The 大量交織 Facebook group, read through the user's signed-in Chrome.
import { extractScript, sleep, type Tab } from "./cdp.ts";

export const GROUP_ID = "1596603907320118";

/** Newest first. Without CHRONOLOGICAL, Facebook sorts by relevance and the stop rule breaks. */
export const FEED_URL = `https://www.facebook.com/groups/${GROUP_ID}/?sorting_setting=CHRONOLOGICAL`;

/** The group itself and its pinned announcements, which are never Source Posts */
export const IGNORED_IDS = [GROUP_ID, "4174731869507296", "3393392127641278", "4316114672035681"];

/** Upper bound on the text handed to the agent per Source Post */
export const AGENT_TEXT_MAX = 3000;

export function sourceUrl(sourceId: string): string {
  return `https://www.facebook.com/groups/${GROUP_ID}/posts/${sourceId}/`;
}

export class LoginRequiredError extends Error {
  constructor() {
    super("Facebook asks to sign in: sign in to Facebook in the Chrome on the debugging port, then run again");
  }
}

export interface FeedPost {
  sourceId: string;
  text: string;
  seeMore: boolean;
  images: string[];
}

export type PostRead =
  | { available: true; text: string; seeMore: boolean; images: string[] }
  | { available: false };

const LOGIN = `location.pathname.startsWith("/login")`;

/**
 * New Source Posts in feed order (newest first). The feed is scrolled until `stopAfterSeen`
 * already-seen Source Posts appear in a row ("seen"), `scanLimit` new ones are read, or 60 scrolls.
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
    seenIds,
    ignoredIds: IGNORED_IDS,
    stopAfterSeen,
    scanLimit,
    maxScrolls: 60,
  });
  if (result.loginRequired) throw new LoginRequiredError();
  return { stoppedBy: result.stoppedBy, posts: result.posts };
}

/** Opens a Source Post at its permalink and reads it, expanding its text */
export async function readPost(tab: Tab, sourceId: string): Promise<PostRead> {
  //* A post without text never shows a message block: after the timeout it is read anyway
  await tab.navigate(
    sourceUrl(sourceId),
    `document.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]') || ${LOGIN}`,
    15_000,
  );
  await sleep(1500);
  const result = await tab.run<PostRead & { loginRequired?: true }>(extractScript, { mode: "post" });
  if (result.loginRequired) throw new LoginRequiredError();
  return result;
}
