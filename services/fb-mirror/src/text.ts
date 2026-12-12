//* Title and content of a Mirrored Post, derived from the Source Post text by rule (ADR 0015):
//* the title is the first line, the content is the Source Post text, both truncated, never rewritten.
//* Lengths are UTF-16 code units, which is what the API's limits count; truncation never
//* splits a surrogate pair.

export const TITLE_MIN = 5;
export const TITLE_MAX = 60;
export const CONTENT_MAX = 1000;

/** post_sources.source_author's column width */
export const AUTHOR_MAX = 100;

/** What the platform appends to the content on Source Closed: "\n\n【原文已結案】" */
export const SOURCE_CLOSED_NOTE_LENGTH = "\n\n【原文已結案】".length;

const ELLIPSIS = "…";

export function sourceLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function codePointLength(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/**
 * Cuts `text` to at most `max` UTF-16 code units, ending with "…" when it cut, and never in
 * the middle of a surrogate pair.
 */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let kept = "";
  for (const char of text) {
    if (kept.length + char.length > max - ELLIPSIS.length) break;
    kept += char;
  }
  return kept.trimEnd() + ELLIPSIS;
}

export interface MirrorText {
  title: string;
  content: string;
}

/**
 * The Mirrored Post's title and content, or null when the Source Post has too little text.
 * The title is the first line, joined with the following lines while it is shorter than
 * TITLE_MIN characters. The content is the whole Source Post text, with room left for the
 * Source Closed note. The Source Post's link and author are shown from post_sources, not here.
 */
export function mirrorText(sourceText: string): MirrorText | null {
  const lines = sourceLines(sourceText);
  if (lines.length === 0) return null;

  let title = lines[0];
  for (let next = 1; codePointLength(title) < TITLE_MIN && next < lines.length; next++) {
    title += ` ${lines[next]}`;
  }
  if (codePointLength(title) < TITLE_MIN) return null;

  return { title: truncate(title, TITLE_MAX), content: truncate(lines.join("\n"), CONTENT_MAX - SOURCE_CLOSED_NOTE_LENGTH) };
}
