//* The agent's judgements, read from JSONL it writes and validated before anything is synced.
//* An invalid line is reported, never guessed at: its Source Post is left for the next run.
import { z } from "zod";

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

const LOCATION_QUERY_MAX = 100;
const CONDITION = "conditionLevel must be an integer from 1 to 5";
const LOCATION = `locationQuery must be null or a non-empty string of at most ${LOCATION_QUERY_MAX} characters`;

const SourceIdSchema = z.string().regex(/^\d{5,32}$/, "sourceId must be a digit string");

/** The agent's post judgement for one line; category ids come from the day's categories.json */
function postJudgementSchema(categoryIds: Set<number>) {
  return z.discriminatedUnion(
    "decision",
    [
      z.strictObject({
        sourceId: SourceIdSchema,
        decision: z.literal("mirror"),
        type: z.enum(["share", "wish"], { error: "type must be share or wish" }),
        categoryId: z.number().refine((id) => categoryIds.has(id), "categoryId must be an id from categories.json"),
        conditionLevel: z.number({ error: CONDITION }).int({ error: CONDITION }).min(1, { error: CONDITION }).max(5, { error: CONDITION }),
        locationQuery: z
          .string({ error: LOCATION })
          .trim()
          .min(1, { error: LOCATION })
          .max(LOCATION_QUERY_MAX, { error: LOCATION })
          .nullish()
          .transform((query) => query ?? null),
      }),
      z.strictObject({
        sourceId: SourceIdSchema,
        decision: z.literal("skip"),
        skipReason: z.enum(SKIP_REASONS, { error: `skipReason must be one of ${SKIP_REASONS.join(", ")}` }),
      }),
      z.strictObject({ sourceId: SourceIdSchema, decision: z.literal("refetch") }),
    ],
    { error: "decision must be mirror, skip or refetch" },
  );
}

const RecheckJudgementSchema = z.strictObject({
  sourceId: z.string(),
  sourceStatus: z.enum(["open", "closed"], { error: "sourceStatus must be open or closed" }),
});

/** One line's problem, worded for the agent: the first issue zod found */
function problem(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue.code === "unrecognized_keys" ? `unknown fields: ${issue.keys.join(", ")}` : issue.message;
}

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
  const schema = postJudgementSchema(categoryIds);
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
    const parsed = schema.safeParse(value);
    const failure = !parsed.success
      ? problem(parsed.error)
      : parsed.data.decision === "refetch" && !allowRefetch
        ? "refetch is not allowed for a Source Post that was already re-fetched"
        : null;
    if (!parsed.success || failure) {
      const { sourceId } = value as Raw;
      if (typeof sourceId === "string") rejected.add(sourceId);
      errors.push(`line ${line}: ${failure}`);
      continue;
    }
    const checked: PostJudgement = parsed.data;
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
    const { sourceId } = raw;
    const parsed = RecheckJudgementSchema.safeParse(raw);
    let failure: string | null = null;
    if (typeof sourceId !== "string" || !checked.has(sourceId)) failure = "sourceId is not a re-checked Source Post";
    else if (!parsed.success) failure = problem(parsed.error);
    else if (seen.has(sourceId)) failure = `${sourceId} is judged more than once`;

    if (failure || !parsed.success) {
      if (typeof sourceId === "string") rejected.add(sourceId);
      errors.push(`line ${line}: ${failure}`);
      continue;
    }
    seen.add(parsed.data.sourceId);
    valid.push(parsed.data);
  }
  for (const id of checkedIds) {
    if (!seen.has(id) && !rejected.has(id)) errors.push(`${id}: no judgement`);
  }
  return { valid: valid.filter((j) => !rejected.has(j.sourceId)), errors };
}
