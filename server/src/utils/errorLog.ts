//* errorLog.ts
//* Every error becomes one JSON line with a fingerprint: the same value each time the same thing
//* goes wrong, so that Loki can count an error and tell a new one from an old one.
//* Never logged: email addresses, values that a database or JSON error quotes, and the other
//* fields of an error object (an HTTP client's error carries its request, with the credentials).
import { createHash } from "crypto";
import { format } from "util";
import pino from "pino";

const SERVICE = process.env.APP_ROLE ?? "api";
//* Docker splits a line at 16 KB, and half a line is not JSON
const MAX_MESSAGE_BYTES = 4_000;
const MAX_ERROR_BYTES = 8_000;

export const logger = pino(
  {
    level: process.env.NODE_ENV === "test" ? "silent" : "info",
    base: { service: SERVICE },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
  },
  //* Warnings and errors go to stderr, which the journal marks as errors. Synchronous, so that
  //* the last line of a crash is written
  pino.multistream(
    [
      { level: "info", stream: pino.destination({ dest: 1, sync: true }) },
      { level: "warn", stream: pino.destination({ dest: 2, sync: true }) },
    ],
    { dedupe: true },
  ),
);

//* Database errors quote the values they reject
export function withoutEmails(text: string): string {
  return text.replace(/[^\s'"<>(),;:@]+@[^\s'"<>(),;:@]+/g, "[email]");
}

/** Cuts a text to the bytes it takes up in the log line, where Chinese and escapes need several. */
function clip(text: string, maxBytes: number): string {
  let clipped = text.slice(0, maxBytes);
  for (;;) {
    const bytes = Buffer.byteLength(JSON.stringify(clipped));
    if (bytes <= maxBytes) return clipped;
    clipped = clipped.slice(0, Math.floor((clipped.length * maxBytes) / bytes));
  }
}

/** The error's message, without the values of a user that some errors quote in it. */
function safeMessage(error: Error): string {
  //* JSON.parse quotes the text it was given
  if (error instanceof SyntaxError) return "(message withheld)";
  if (codeOf(error) === "ER_DUP_ENTRY") {
    return `Duplicate entry for key ${/for key '([^']*)'$/.exec(error.message)?.[1]}`;
  }
  return withoutEmails(error.message);
}

/**
 * A logged value as text. An error, on its own or inside an object, is its name and message:
 * what else it carries stays out of the log.
 */
function textOf(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${safeMessage(value)}`;
  if (typeof value !== "object" || value === null) return String(value);
  try {
    //* `this` still has the error; `inner` may already be what its toJSON() returned
    return JSON.stringify(value, function (this: object, key, inner: unknown) {
      const original = (this as Record<string, unknown>)[key];
      return original instanceof Error ? textOf(original) : inner;
    });
  } catch {
    return "(object that can't be written as JSON)";
  }
}

/** Something other than an Error that was thrown: its fields may be a provider's whole answer. */
function thrownText(value: unknown): string {
  if (typeof value !== "object" || value === null) return textOf(value);
  return `(thrown object with ${Object.keys(value).sort().join(", ") || "no fields"})`;
}

function codeOf(error: Error): string | undefined {
  const { code } = error as { code?: unknown };
  return typeof code === "string" || typeof code === "number"
    ? String(code)
    : undefined;
}

/**
 * The stack lines alone. The message comes before them and may contain any text, also what looks
 * like a stack line. Before an uncaught error's message Node puts the source line that threw it.
 */
function framesOf(error: Error): string {
  const stack = error.stack ?? "";
  const start = stack.indexOf(`${error.message}\n    at `);
  if (start >= 0) return stack.slice(start + error.message.length);
  //* The message was changed after the error was made
  return /(?:\n {4}at .*)+$/.exec(stack)?.[0] ?? "";
}

/** The innermost line of our own code, e.g. "queue/jobs/email.js processSendEmail". */
function placeOf(frames: string): string | undefined {
  for (const line of frames.split("\n")) {
    if (line.includes("/node_modules/") || line.includes(__filename)) continue;
    const file = /\/(?:dist|src)\/([\w./-]+\.[jt]s):\d+:\d+\)?$/.exec(
      line,
    )?.[1];
    if (!file) continue;
    const caller = /^\s+at (?:async )?(?:new )?([\w$.]+) .*\(/.exec(line)?.[1];
    return caller ? `${file} ${caller}` : file;
  }
  return undefined;
}

/** What stays the same when the message names another id, date or value. */
function templateOf(message: string): string {
  return (
    message
      .slice(0, 1_000)
      //* A quoted value may hold an apostrophe, so its end is a quote with no letter after it
      .replace(/(?<!\w)(["'`])[^]*?\1(?!\w)/g, "?")
      .replace(/\S*\d\S*/g, "?")
      .slice(0, 200)
  );
}

export interface ErrorDescription {
  error: string;
  errorName?: string;
  /** The code of a system, database or library error */
  systemCode?: string;
  where?: string;
  fingerprint: string;
}

/** `event` and `note` say what the program was doing. */
export function describeError(
  event: string,
  error: unknown,
  note = "",
): ErrorDescription {
  const isError = error instanceof Error;
  const message = isError
    ? safeMessage(error)
    : withoutEmails(thrownText(error));
  const name = isError ? error.name : undefined;
  //* fetch() says only "fetch failed"; what happened is in the cause
  const cause = isError ? (error as { cause?: unknown }).cause : undefined;
  const code = isError
    ? (codeOf(error) ?? (cause instanceof Error ? codeOf(cause) : undefined))
    : undefined;
  const frames = isError ? framesOf(error) : "";
  //* A socket error has no line of ours in its stack; the line that logs it is the next best
  const where = placeOf(frames) ?? placeOf(new Error().stack ?? "");
  const causedBy =
    cause instanceof Error ? `\nCaused by: ${textOf(cause)}` : "";
  const parts = [event, templateOf(note), name, code, templateOf(message)];
  return {
    error:
      clip(
        `${isError ? `${name}: ` : ""}${message}${frames}`,
        MAX_ERROR_BYTES,
      ) + clip(causedBy, 1_000),
    errorName: name,
    systemCode: code,
    where,
    fingerprint: createHash("sha256")
      .update(JSON.stringify([SERVICE, ...parts, where]))
      .digest("hex")
      .slice(0, 12),
  };
}

function logConsoleCall(level: "error" | "warn", args: unknown[]): void {
  const error = args.find((arg) => arg instanceof Error);
  const texts = args
    .filter((arg) => arg !== error)
    .map((arg) => (typeof arg === "object" ? textOf(arg) : arg));
  const message = clip(withoutEmails(format(...texts)), MAX_MESSAGE_BYTES);
  logger[level]({
    event: "console",
    message,
    ...(error
      ? describeError("console", error, message)
      : { ...describeError("console", message), error: undefined }),
  });
}

/**
 * Call once, before anything else runs. In production `console.error` and `console.warn` write
 * the same kind of line: ours, those of libraries, and those that somebody adds next year. So
 * does an error that ends the process. In development all of them stay readable.
 */
export function installErrorLog(): void {
  if (process.env.NODE_ENV !== "production") return;
  //* Also gets unhandled rejections. Node's own report would print every field of the error
  process.on("uncaughtException", (error, origin) => {
    logger.error({
      event: "process.crashed",
      origin,
      ...describeError("process.crashed", error),
    });
    process.exit(1);
  });
  console.error = (...args: unknown[]) => logConsoleCall("error", args);
  console.warn = (...args: unknown[]) => logConsoleCall("warn", args);
}
