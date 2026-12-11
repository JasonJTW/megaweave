//* Title and content of a Mirrored Post, derived from the Source Post text by rule (ADR 0015):
//* the title is the first line, the content is the rest, both truncated, never rewritten.
//* Lengths are UTF-16 code units, which is what the API's limits count; truncation never
//* splits a surrogate pair.

export const TITLE_MIN = 5;
export const TITLE_MAX = 60;
export const CONTENT_MAX = 1000;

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
 * TITLE_MIN characters. The content is the lines after the title (all lines when the title
 * had to be cut, so nothing of the first line is lost), followed by the Source Post link,
 * with room left for the Source Closed note.
 */
export function mirrorText(sourceText: string, sourceUrl: string): MirrorText | null {
  const lines = sourceLines(sourceText);
  if (lines.length === 0) return null;

  let title = lines[0];
  let used = 1;
  while (codePointLength(title) < TITLE_MIN && used < lines.length) {
    title += ` ${lines[used]}`;
    used++;
  }
  if (codePointLength(title) < TITLE_MIN) return null;

  const cutTitle = truncate(title, TITLE_MAX);
  const bodyLines = cutTitle === title ? lines.slice(used) : lines;
  const body = bodyLines.length > 0 ? bodyLines.join("\n") : title;

  const footer = `\n\n原文：${sourceUrl}`;
  const room = CONTENT_MAX - SOURCE_CLOSED_NOTE_LENGTH - footer.length;
  return { title: cutTitle, content: truncate(body, room) + footer };
}
