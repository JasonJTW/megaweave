//* sync: validate the agent's judgements and create the Mirrored Posts it approved.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Category, MirrorApi, MirroredPostLocation } from "./api.ts";
import { KNOWN_WINDOW_MS, sourceUrl } from "./facebook.ts";
import { sniffImageType } from "./images.ts";
import { validatePostJudgements, type SkipReason } from "./judgement.ts";
import { appendLedger, readJson, readJsonl, runFiles, writeJson } from "./runs.ts";
import type { Candidate } from "./scrape.ts";
import { imageDir } from "./scrape.ts";
import { AUTHOR_MAX, mirrorText, truncate } from "./text.ts";

export interface SyncDeps {
  api: MirrorApi;
  /** null when no Google Maps key is configured */
  resolveLocation: ((query: string) => Promise<MirroredPostLocation | null>) | null;
}

export interface SyncReport {
  round: number;
  created: string[];
  existed: string[];
  skipped: { sourceId: string; skipReason: SkipReason }[];
  refetch: string[];
  failed: { sourceId: string; error: string }[];
  invalid: string[];
  warnings: string[];
}

async function uploadImages(api: MirrorApi, dir: string, sourceId: string): Promise<string[]> {
  const folder = imageDir(dir, sourceId);
  if (!existsSync(folder)) return [];
  const files = readdirSync(folder)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .flatMap((name) => {
      const bytes = new Uint8Array(readFileSync(path.join(folder, name)));
      const contentType = sniffImageType(bytes);
      return contentType ? [{ name, bytes, contentType }] : [];
    });
  if (files.length === 0) return [];

  const uploads = await api.createImageUploads(files.map(({ name, contentType }) => ({ filename: name, contentType })));
  await Promise.all(uploads.map((upload, i) => api.upload(upload.presignedUrl, files[i].bytes, files[i].contentType)));
  return uploads.map((upload) => upload.stagingKey);
}

export async function sync(dir: string, round: number, { api, resolveLocation }: SyncDeps): Promise<SyncReport> {
  const judgementsFile = path.join(dir, runFiles.judgements(round));
  if (!existsSync(judgementsFile)) throw new Error(`${judgementsFile} does not exist: write the judgements first`);

  const candidates = readJsonl<Candidate>(path.join(dir, runFiles.candidates(round)));
  const categories = readJson<Category[]>(path.join(dir, runFiles.categories));
  const { valid, errors } = validatePostJudgements(
    readFileSync(judgementsFile, "utf8"),
    candidates.map((c) => c.sourceId),
    new Set(categories.map((c) => c.id)),
    { allowRefetch: round === 1 },
  );

  const report: SyncReport = { round, created: [], existed: [], skipped: [], refetch: [], failed: [], invalid: errors, warnings: [] };
  const judgements = new Map(valid.map((j) => [j.sourceId, j]));
  //* A re-run after a partial failure must not upload images again for posts already created
  const mirrored = new Set((await api.listMirroredSince(new Date(Date.now() - KNOWN_WINDOW_MS))).map((s) => s.sourceId));

  for (const candidate of candidates) {
    const judgement = judgements.get(candidate.sourceId);
    if (!judgement) continue;
    const { sourceId } = candidate;
    if (judgement.decision === "skip") {
      report.skipped.push({ sourceId, skipReason: judgement.skipReason });
      continue;
    }
    if (judgement.decision === "refetch") {
      report.refetch.push(sourceId);
      continue;
    }
    if (mirrored.has(sourceId)) {
      report.existed.push(sourceId);
      continue;
    }

    try {
      const url = sourceUrl(sourceId);
      const text = mirrorText(candidate.text);
      if (!text) throw new Error("the Source Post has too little text for a title");

      let location: MirroredPostLocation | null = null;
      if (judgement.locationQuery && resolveLocation) {
        try {
          location = await resolveLocation(judgement.locationQuery);
          if (!location) report.warnings.push(`${sourceId}: no place found for "${judgement.locationQuery}"`);
        } catch (error) {
          report.warnings.push(`${sourceId}: location "${judgement.locationQuery}" not resolved: ${(error as Error).message}`);
        }
      }

      const stagingKeys = await uploadImages(api, dir, sourceId);
      const { created } = await api.mirror(sourceId, {
        sourceUrl: url,
        ...(candidate.author && { sourceAuthor: truncate(candidate.author, AUTHOR_MAX) }),
        title: text.title,
        content: text.content,
        type: judgement.type,
        categoryId: judgement.categoryId,
        conditionLevel: judgement.conditionLevel,
        ...(stagingKeys.length > 0 && { stagingKeys }),
        ...(location && { location }),
      });
      (created ? report.created : report.existed).push(sourceId);
    } catch (error) {
      report.failed.push({ sourceId, error: (error as Error).message });
    }
  }

  writeJson(path.join(dir, runFiles.syncReport(round)), report);
  appendLedger(dir, [
    ...[...report.created, ...report.existed].map((sourceId) => ({ sourceId, event: "mirrored" as const })),
    ...report.skipped.map(({ sourceId, skipReason }) => ({ sourceId, event: "skipped" as const, skipReason })),
  ]);
  return report;
}
