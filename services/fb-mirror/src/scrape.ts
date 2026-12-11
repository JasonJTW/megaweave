//* scrape: read new Source Posts from the feed and hand them to the agent as candidates.
//* refetch: re-read the Source Posts the agent judged incomplete, as round 2 candidates.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MirrorApi } from "./api.ts";
import { pause, Tab } from "./cdp.ts";
import type { Config } from "./config.ts";
import { AGENT_TEXT_MAX, type FeedPost, readFeed, readPost } from "./facebook.ts";
import { downloadImage, EXTENSION, IMAGE_LIMIT } from "./images.ts";
import type { PostJudgement } from "./judgement.ts";
import { previouslySkipped, pruneRuns, readJsonl, runFiles, writeJson, writeJsonl } from "./runs.ts";

/** One line of candidates.jsonl: what the agent judges */
export interface Candidate {
  sourceId: string;
  text: string;
  imageCount: number;
}

/** Mirrored Posts expire after 14 days; a month back covers every one the feed can still show */
const KNOWN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function imageDir(dir: string, sourceId: string): string {
  return path.join(dir, runFiles.images, sourceId);
}

async function saveImages(dir: string, sourceId: string, urls: string[]): Promise<{ count: number; errors: string[] }> {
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

function toCandidate(sourceId: string, text: string, imageCount: number): Candidate {
  return { sourceId, text: text.slice(0, AGENT_TEXT_MAX), imageCount };
}

export async function scrape(config: Config, dir: string, { maxPosts }: { maxPosts: number }) {
  const pruned = pruneRuns(config.dataDir);
  const api = new MirrorApi({ baseUrl: config.apiBaseUrl, token: config.apiToken });

  const mirrored = await api.listMirroredSince(new Date(Date.now() - KNOWN_WINDOW_MS));
  const seenIds = [...new Set([...mirrored.map((s) => s.sourceId), ...previouslySkipped(config.dataDir)])];
  const categories = await api.listCategories();
  writeJson(path.join(dir, runFiles.categories), categories);

  const tab = await Tab.open(config.cdpPort);
  const incomplete: string[] = [];
  const empty: string[] = [];
  let stoppedBy: string;
  let posts: FeedPost[];
  try {
    ({ stoppedBy, posts } = await readFeed(tab, { seenIds, maxPosts }));
    //* Layer one of the completeness check: an expand link left in the text (browser/extract.js)
    for (const post of posts.filter((p) => p.seeMore)) {
      await pause(3000, 8000);
      const read = await readPost(tab, post.sourceId);
      if (read.available && !read.seeMore) {
        post.text = read.text;
        post.seeMore = false;
        if (read.images.length > post.images.length) post.images = read.images;
      } else {
        incomplete.push(post.sourceId);
      }
    }
  } finally {
    await tab.close();
  }

  const candidates: Candidate[] = [];
  const imageErrors: string[] = [];
  //* Oldest first, so Mirrored Posts are created in the order they were posted
  for (const post of [...posts].reverse()) {
    if (incomplete.includes(post.sourceId)) continue;
    if (!post.text.trim()) {
      empty.push(post.sourceId);
      continue;
    }
    const { count, errors } = await saveImages(dir, post.sourceId, post.images);
    imageErrors.push(...errors);
    candidates.push(toCandidate(post.sourceId, post.text, count));
  }
  writeJsonl(path.join(dir, runFiles.candidates(1)), candidates);

  const report = { stoppedBy, seen: seenIds.length, read: posts.length, candidates: candidates.length, incomplete, empty, imageErrors, pruned };
  writeJson(path.join(dir, runFiles.scrapeReport), report);
  return { dir, ...report };
}

/**
 * Re-reads, at their permalinks, the Source Posts the agent judged `refetch` in round 1, and
 * writes the complete ones as round 2 candidates. One that is still incomplete is reported.
 */
export async function refetch(config: Config, dir: string) {
  const ids = readJsonl<PostJudgement>(path.join(dir, runFiles.judgements(1)))
    .filter((j) => j.decision === "refetch")
    .map((j) => j.sourceId);

  const candidates: Candidate[] = [];
  const incomplete: string[] = [];
  const imageErrors: string[] = [];
  if (ids.length > 0) {
    const tab = await Tab.open(config.cdpPort);
    try {
      for (const [index, sourceId] of ids.entries()) {
        if (index > 0) await pause(8000, 20_000);
        const read = await readPost(tab, sourceId);
        if (!read.available || read.seeMore || !read.text.trim()) {
          incomplete.push(sourceId);
          continue;
        }
        const { count, errors } = await saveImages(dir, sourceId, read.images);
        imageErrors.push(...errors);
        candidates.push(toCandidate(sourceId, read.text, count));
      }
    } finally {
      await tab.close();
    }
  }
  writeJsonl(path.join(dir, runFiles.candidates(2)), candidates);
  return { dir, refetched: ids.length, candidates: candidates.length, incomplete, imageErrors };
}
