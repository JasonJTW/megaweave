//* scrape: read new Source Posts from the feed and hand them to the agent as candidates.
//* refetch: re-read the Source Posts the agent judged incomplete, as round 2 candidates.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MirrorApi } from "./api.ts";
import { pause, type Tab } from "./cdp.ts";
import { type FeedPost, KNOWN_WINDOW_MS, PERMALINK_PAUSE_MS, readFeed, tryReadPost } from "./facebook.ts";
import { downloadImage as defaultDownloadImage, EXTENSION, IMAGE_LIMIT } from "./images.ts";
import { appendLedger, previouslySkipped, pruneRuns, unresolvedSourceIds, readJson, runFiles, writeJson, writeJsonl } from "./runs.ts";
import type { SyncReport } from "./sync.ts";

/** How many new Source Posts the feed is read for before giving up on finding a stop point */
const FEED_SCAN_LIMIT = 150;

/**
 * Earlier unresolved Source Posts re-read per scrape. Kept small, with the re-checks, to limit
 * permalink loads a day; the queue rotates, so every unresolved one gets its turn.
 */
const RETRY_LIMIT = 10;

export interface ScrapeDeps {
  api: MirrorApi;
  openTab: () => Promise<Tab>;
  downloadImage?: typeof defaultDownloadImage;
  /** Pause before each permalink read, [min, max] ms (default PERMALINK_PAUSE_MS) */
  pauseMs?: [number, number];
}

/** One line of candidates.jsonl: what the agent judges */
export interface Candidate {
  sourceId: string;
  /** Shown with the Mirrored Post's link; not for the agent to judge */
  author: string | null;
  text: string;
  imageCount: number;
}

export function imageDir(dir: string, sourceId: string): string {
  return path.join(dir, runFiles.images, sourceId);
}

async function saveImages(
  dir: string,
  sourceId: string,
  urls: string[],
  downloadImage: typeof defaultDownloadImage,
): Promise<{ count: number; errors: string[] }> {
  const target = imageDir(dir, sourceId);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  let count = 0;
  const errors: string[] = [];
  for (const url of urls.slice(0, IMAGE_LIMIT)) {
    try {
      const { bytes, contentType } = await downloadImage(url);
      count++;
      writeFileSync(path.join(target, `${count}.${EXTENSION[contentType]}`), bytes);
    } catch (error) {
      errors.push(`${sourceId}: image ${url.slice(0, 80)}…: ${(error as Error).message}`);
    }
  }
  return { count, errors };
}

/**
 * A new batch of candidates for `round`: the agent's judgements and sync's report of an earlier
 * batch that day belong to that batch alone (what happened to its Source Posts is in the ledger)
 */
function startBatch(dir: string, round: number): void {
  const files = [runFiles.judgements(round), runFiles.syncReport(round)];
  if (round === 1) files.push(runFiles.candidates(2), runFiles.judgements(2), runFiles.syncReport(2), runFiles.refetchReport);
  for (const file of files) rmSync(path.join(dir, file), { force: true });
}

export async function scrape(
  dataDir: string,
  dir: string,
  { maxPosts }: { maxPosts: number },
  { api, openTab, downloadImage = defaultDownloadImage, pauseMs = PERMALINK_PAUSE_MS }: ScrapeDeps,
) {
  const pruned = pruneRuns(dataDir);
  startBatch(dir, 1);
  const mirrored = await api.listMirroredSince(new Date(Date.now() - KNOWN_WINDOW_MS));
  const skipped = previouslySkipped(dataDir);
  const seenIds = [...new Set([...mirrored.map((s) => s.sourceId), ...skipped])];
  const unresolved = unresolvedSourceIds(dataDir).filter((id) => !seenIds.includes(id));
  const categories = await api.listCategories();
  writeJson(path.join(dir, runFiles.categories), categories);

  const tab = await openTab();
  const incomplete: string[] = [];
  const unreadable: string[] = [];
  const empty: string[] = [];
  const retried: string[] = [];
  let deferred: string[] = [];
  let stoppedBy: string;
  let posts: FeedPost[];
  try {
    ({ stoppedBy, posts } = await readFeed(tab, { seenIds, scanLimit: FEED_SCAN_LIMIT }));
    //* More new Source Posts than one run takes. Below a stop point, the oldest are taken: the
    //* newer ones stay above it and are read on the next run. Without one (first run, or a
    //* backlog past the scan limit) there is nothing older to come back to: take the newest.
    const over = Math.max(0, posts.length - maxPosts);
    const taken = stoppedBy === "seen" ? posts.slice(over) : posts.slice(0, maxPosts);
    //* Recorded in the ledger, so the ones below a stop point are retried at their permalinks
    deferred = posts.filter((p) => !taken.includes(p)).map((p) => p.sourceId);
    posts = taken;
    //* Layer one of the completeness check: an expand link left in the text (browser/extract.js)
    for (const post of posts.filter((p) => p.seeMore)) {
      await pause(...pauseMs);
      const read = await tryReadPost(tab, post.sourceId);
      if (!read.available) unreadable.push(post.sourceId);
      else if (read.seeMore) incomplete.push(post.sourceId);
      else {
        post.text = read.text;
        post.seeMore = false;
        post.author ??= read.author;
        if (read.images.length > post.images.length) post.images = read.images;
      }
    }
    //* Source Posts read on an earlier day but never mirrored or skipped (incomplete, unreadable, failed,
    //* or judged invalidly) can sit below the feed's stop point: re-read them at their permalinks
    const feedIds = new Set(posts.map((p) => p.sourceId));
    for (const sourceId of unresolved.filter((id) => !feedIds.has(id) && !deferred.includes(id)).slice(0, RETRY_LIMIT)) {
      await pause(...pauseMs);
      const read = await tryReadPost(tab, sourceId);
      if (!read.available) unreadable.push(sourceId);
      else if (read.seeMore) incomplete.push(sourceId);
      else {
        //* Older than anything in the feed batch: last in newest-first order
        posts.push({ sourceId, author: read.author, text: read.text, seeMore: false, images: read.images });
        retried.push(sourceId);
      }
    }
  } finally {
    await tab.close();
  }

  const candidates: Candidate[] = [];
  const imageErrors: string[] = [];
  //* Oldest first, so Mirrored Posts are created in the order they were posted
  for (const post of [...posts].reverse()) {
    if (incomplete.includes(post.sourceId) || unreadable.includes(post.sourceId)) continue;
    if (!post.text.trim()) {
      empty.push(post.sourceId);
      continue;
    }
    const { count, errors } = await saveImages(dir, post.sourceId, post.images, downloadImage);
    imageErrors.push(...errors);
    candidates.push({ sourceId: post.sourceId, author: post.author, text: post.text, imageCount: count });
  }
  writeJsonl(path.join(dir, runFiles.candidates(1)), candidates);
  appendLedger(dir, [
    ...candidates.map((c) => ({ sourceId: c.sourceId, event: "read" as const })),
    ...deferred.map((sourceId) => ({ sourceId, event: "deferred" as const })),
    //* A post read without text, or not read at all, is retried like an incomplete one
    ...[...incomplete, ...unreadable, ...empty].map((sourceId) => ({ sourceId, event: "incomplete" as const })),
  ]);

  const report = { stoppedBy, seen: seenIds.length, read: posts.length, deferred: deferred.length, retried, candidates: candidates.length, incomplete, unreadable, empty, imageErrors, pruned };
  writeJson(path.join(dir, runFiles.scrapeReport), report);
  return { dir, ...report };
}

/**
 * Re-reads, at their permalinks, the Source Posts round 1's sync accepted as `refetch`, and
 * writes the complete ones as round 2 candidates. One that is still incomplete, or whose
 * permalink could not be read, is reported.
 * Only validated judgements count: the ids come from sync-report.json, not judgements.jsonl.
 */
export async function refetch(
  dir: string,
  { openTab, downloadImage = defaultDownloadImage, pauseMs = PERMALINK_PAUSE_MS }: Omit<ScrapeDeps, "api">,
) {
  const reportFile = path.join(dir, runFiles.syncReport(1));
  if (!existsSync(reportFile)) throw new Error(`${reportFile} does not exist: run sync first`);
  const ids = readJson<SyncReport>(reportFile).refetch;
  startBatch(dir, 2);

  const candidates: Candidate[] = [];
  const incomplete: string[] = [];
  const unreadable: string[] = [];
  const imageErrors: string[] = [];
  if (ids.length > 0) {
    const tab = await openTab();
    try {
      for (const [index, sourceId] of ids.entries()) {
        if (index > 0) await pause(...pauseMs);
        const read = await tryReadPost(tab, sourceId);
        if (!read.available) {
          unreadable.push(sourceId);
          continue;
        }
        if (read.seeMore || !read.text.trim()) {
          incomplete.push(sourceId);
          continue;
        }
        const { count, errors } = await saveImages(dir, sourceId, read.images, downloadImage);
        imageErrors.push(...errors);
        candidates.push({ sourceId, author: read.author, text: read.text, imageCount: count });
      }
    } finally {
      await tab.close();
    }
  }
  writeJsonl(path.join(dir, runFiles.candidates(2)), candidates);
  appendLedger(dir, [
    ...candidates.map((c) => ({ sourceId: c.sourceId, event: "read" as const })),
    ...[...incomplete, ...unreadable].map((sourceId) => ({ sourceId, event: "incomplete" as const })),
  ]);
  const report = { refetched: ids.length, candidates: candidates.length, incomplete, unreadable, imageErrors };
  writeJson(path.join(dir, runFiles.refetchReport), report);
  return { dir, ...report };
}
