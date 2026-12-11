//* The agent's judgements, read from JSONL it writes and validated before anything is synced.
//* An invalid line is reported, never guessed at: its Source Post is left for the next run.

export const SKIP_REASONS = ["closed", "incomplete", "not_offer", "other"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export type PostJudgement =
  | {
      sourceId: string;
      decision: "mirror";
      type: "share" | "wish";
      categoryId: number;
      conditionLevel: number;
      locationQuery: string | null;
    }
  | { sourceId: string; decision: "skip"; skipReason: SkipReason }
  | { sourceId: string; decision: "refetch" };

export interface RecheckJudgement {
  sourceId: string;
  sourceStatus: "open" | "closed";
}

export interface Validated<T> {
  valid: T[];
  errors: string[];
}

type Raw = Record<string, unknown>;

const SOURCE_ID = /^\d{5,32}$/;
const LOCATION_QUERY_MAX = 100;

function parseLines(jsonl: string): { line: number; value: unknown; error?: string }[] {
  return jsonl
    .split("\n")
    .map((text, index) => ({ text: text.trim(), line: index + 1 }))
    .filter(({ text }) => text.length > 0)
    .map(({ text, line }) => {
      try {
        return { line, value: JSON.parse(text) as unknown };
      } catch {
        return { line, value: null, error: "not valid JSON" };
      }
    });
}

function unknownKeys(raw: Raw, allowed: string[]): string[] {
  return Object.keys(raw).filter((key) => !allowed.includes(key));
}

function checkPost(raw: Raw, categoryIds: Set<number>, allowRefetch: boolean): string | PostJudgement {
  const { sourceId, decision } = raw;
  if (typeof sourceId !== "string" || !SOURCE_ID.test(sourceId)) return "sourceId must be a digit string";

  if (decision === "mirror") {
    const extra = unknownKeys(raw, ["sourceId", "decision", "type", "categoryId", "conditionLevel", "locationQuery"]);
    if (extra.length > 0) return `unknown fields: ${extra.join(", ")}`;
    const { type, categoryId, conditionLevel } = raw;
    const locationQuery = raw.locationQuery ?? null;
    if (type !== "share" && type !== "wish") return "type must be share or wish";
    if (typeof categoryId !== "number" || !categoryIds.has(categoryId)) return "categoryId must be an id from categories.json";
    if (typeof conditionLevel !== "number" || !Number.isInteger(conditionLevel) || conditionLevel < 1 || conditionLevel > 5) {
      return "conditionLevel must be an integer from 1 to 5";
    }
    if (locationQuery !== null && (typeof locationQuery !== "string" || locationQuery.trim() === "" || locationQuery.length > LOCATION_QUERY_MAX)) {
      return `locationQuery must be null or a non-empty string of at most ${LOCATION_QUERY_MAX} characters`;
    }
    return {
      sourceId,
      decision,
      type,
      categoryId,
      conditionLevel,
      locationQuery: locationQuery === null ? null : locationQuery.trim(),
    };
  }

  if (decision === "skip") {
    const extra = unknownKeys(raw, ["sourceId", "decision", "skipReason"]);
    if (extra.length > 0) return `unknown fields: ${extra.join(", ")}`;
    const { skipReason } = raw;
    if (!SKIP_REASONS.includes(skipReason as SkipReason)) return `skipReason must be one of ${SKIP_REASONS.join(", ")}`;
    return { sourceId, decision, skipReason: skipReason as SkipReason };
  }

  if (decision === "refetch") {
    if (!allowRefetch) return "refetch is not allowed for a Source Post that was already re-fetched";
    const extra = unknownKeys(raw, ["sourceId", "decision"]);
    if (extra.length > 0) return `unknown fields: ${extra.join(", ")}`;
    return { sourceId, decision };
  }

  return "decision must be mirror, skip or refetch";
}

/**
 * Validates the agent's post judgements against the candidates it was given. Every candidate
 * needs exactly one judgement; a missing, duplicate or invalid one is an error.
 */
export function validatePostJudgements(
  jsonl: string,
  candidateIds: string[],
  categoryIds: Set<number>,
  { allowRefetch }: { allowRefetch: boolean },
): Validated<PostJudgement> {
  const candidates = new Set(candidateIds);
  const seen = new Set<string>();
  const rejected = new Set<string>();
  const valid: PostJudgement[] = [];
  const errors: string[] = [];

  for (const { line, value, error } of parseLines(jsonl)) {
    if (error || typeof value !== "object" || value === null || Array.isArray(value)) {
      errors.push(`line ${line}: ${error ?? "must be a JSON object"}`);
      continue;
    }
    const checked = checkPost(value as Raw, categoryIds, allowRefetch);
    if (typeof checked === "string") {
      const { sourceId } = value as Raw;
      if (typeof sourceId === "string") rejected.add(sourceId);
      errors.push(`line ${line}: ${checked}`);
      continue;
    }
    if (!candidates.has(checked.sourceId)) {
      errors.push(`line ${line}: ${checked.sourceId} is not a candidate`);
      continue;
    }
    if (seen.has(checked.sourceId)) {
      rejected.add(checked.sourceId);
      errors.push(`line ${line}: ${checked.sourceId} is judged more than once`);
      continue;
    }
    seen.add(checked.sourceId);
    valid.push(checked);
  }

  for (const id of candidateIds) {
    if (!seen.has(id) && !rejected.has(id)) errors.push(`${id}: no judgement`);
  }
  //* A Source Post with any invalid line is left out entirely rather than half-trusted
  return { valid: valid.filter((j) => !rejected.has(j.sourceId)), errors };
}

/**
 * Validates the agent's re-check judgements against the Source Posts it was shown. As with
 * post judgements, a Source Post with an invalid or duplicate line is left out.
 */
export function validateRecheckJudgements(jsonl: string, checkedIds: string[]): Validated<RecheckJudgement> {
  const checked = new Set(checkedIds);
  const seen = new Set<string>();
  const rejected = new Set<string>();
  const valid: RecheckJudgement[] = [];
  const errors: string[] = [];

  for (const { line, value, error } of parseLines(jsonl)) {
    const raw = value as Raw | null;
    if (error || typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      errors.push(`line ${line}: ${error ?? "must be a JSON object"}`);
      continue;
    }
    const { sourceId, sourceStatus } = raw;
    const extra = unknownKeys(raw, ["sourceId", "sourceStatus"]);
    let problem: string | null = null;
    if (typeof sourceId !== "string" || !checked.has(sourceId)) problem = "sourceId is not a re-checked Source Post";
    else if (extra.length > 0) problem = `unknown fields: ${extra.join(", ")}`;
    else if (sourceStatus !== "open" && sourceStatus !== "closed") problem = "sourceStatus must be open or closed";
    else if (seen.has(sourceId)) problem = `${sourceId} is judged more than once`;

    if (problem) {
      if (typeof sourceId === "string") rejected.add(sourceId);
      errors.push(`line ${line}: ${problem}`);
      continue;
    }
    seen.add(sourceId as string);
    valid.push({ sourceId: sourceId as string, sourceStatus: sourceStatus as "open" | "closed" });
  }
  for (const id of checkedIds) {
    if (!seen.has(id) && !rejected.has(id)) errors.push(`${id}: no judgement`);
  }
  return { valid: valid.filter((j) => !rejected.has(j.sourceId)), errors };
}
