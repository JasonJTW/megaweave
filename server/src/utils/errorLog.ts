//* errorLog.ts
//* Every error becomes one JSON line with a fingerprint: the same value each time the same thing
//* goes wrong, so that Loki can count an error and tell a new one from an old one.
//* Never logged: email addresses, the values that errors of MySQL, JSON.parse and Lalamove quote,
//* and the other fields of an error object (an HTTP client's error carries its request, with the
//* credentials).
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

//* A visitor can send a long text that gets logged, so this must stay fast: the lengths are
//* bounded, and whatever is cut off here would not fit in the line either
export function withoutEmails(text: string): string {
  return text
    .slice(0, 10_000)
    .replace(
      /[^\s'"<>(),;:@/]{1,64}@[^\s'"<>(),;:@/]{1,190}\.[a-z]{2,}/gi,
      "[email]",
    );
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

//* What Lalamove's SDK says in its own words. Everything else it throws is Lalamove's answer
const LALAMOVE_SDK_MESSAGES = new Set([
  "Please verify if you have made the request with the right credentials.",
  "You need to calm down. You hit the rate limit.",
  "Please check your wallet balance.",
  "Driver not found.",
  "Order not found.",
  "Quotation not found.",
  "Unknown error",
]);

/** The error's message, without the values that some errors quote in it. */
function safeMessage(error: Error): string {
  const message = String(error.message).slice(0, 10_000);
  //* JSON.parse quotes the text it was given
  if (error instanceof SyntaxError) return "(message withheld)";
  if (codeOf(error)?.startsWith("ER_")) {
    //* MySQL quotes the rejected value, then names the key or column: only the name stays
    return withoutEmails(
      message
        .replace(
          /\b(entry|value:?|near) '[^]*'(?= for (?:key|column) '| at line \d)/,
          "$1 (withheld)",
        )
        .replace(/\b(value:?) '[^]*'$/, "$1 (withheld)"),
    );
  }
  //* Lalamove's answer can repeat the name, phone or address that it refused
  if (error.stack?.includes("/@lalamove/lalamove-js/")) {
    if (LALAMOVE_SDK_MESSAGES.has(message)) return message;
    const field = /^Problem with ([\w/]+) because/.exec(message)?.[1];
    return field
      ? `Lalamove refused ${field}`
      : "Lalamove refused (message withheld)";
  }
  return withoutEmails(message);
}

/**
 * A logged value as text. An object is reduced to the names of its fields, because it may be a
 * provider's whole answer. Values worth logging go into the message or into `reportFailure`.
 */
function textOf(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${safeMessage(value)}`;
  if (typeof value !== "object" || value === null) return String(value);
  if (Array.isArray(value)) return `(list of ${value.length})`;
  return `(object with ${Object.keys(value).sort().join(", ") || "no fields"})`;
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
  const message = String(error.message);
  const start = stack.indexOf(`${message}\n    at `);
  if (start >= 0) return stack.slice(start + message.length);
  //* The message was changed after the error was made
  return /(?:\n {4}at .*)+$/.exec(stack)?.[0] ?? "";
}

//* These only pass an error on; the place is whoever called them
const REPORTERS = /\/utils\/(?:errorLog|failureReporter)\.[jt]s:/;

/** The innermost line of our own code, e.g. "queue/jobs/email.js processSendEmail". */
function placeOf(frames: string): string | undefined {
  for (const line of frames.split("\n")) {
    if (line.includes("/node_modules/") || REPORTERS.test(line)) continue;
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
      //* Part by part: /recipients/0/phone and /recipients/0/name are two errors
      //* An HTTP status stays: a refusal (400) and an outage (503) are two errors as well
      .replace(/(?:\bHTTP )?[^\s/]*\d[^\s/]*/g, (part) =>
        /^HTTP \d{3}\b/.test(part) ? part : "?",
      )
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
  const message = isError ? safeMessage(error) : withoutEmails(textOf(error));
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

function messageOf(args: unknown[]): string {
  const texts = args.map((arg) =>
    typeof arg === "object" ? textOf(arg) : arg,
  );
  return clip(withoutEmails(format(...texts)), MAX_MESSAGE_BYTES);
}

function logConsoleError(level: "error" | "warn", args: unknown[]): void {
  const at = args.findIndex((arg) => arg instanceof Error);
  const message = messageOf(args.filter((_, index) => index !== at));
  logger[level]({
    event: "console",
    message,
    ...(at >= 0
      ? describeError("console", args[at], message)
      : { ...describeError("console", message), error: undefined }),
  });
}

/**
 * Call once, before anything else runs. In production the console then writes one JSON line per
 * call: ours, those of libraries, and those that somebody adds next year. A line break in a value
 * that a visitor sent is escaped in it, so nobody can forge a line. An error that ends the process
 * is written the same way. In development all of this stays readable.
 */
export function installProductionLog(): void {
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
  console.error = (...args: unknown[]) => logConsoleError("error", args);
  console.warn = (...args: unknown[]) => logConsoleError("warn", args);
  const log = (...args: unknown[]) =>
    logger.info({ event: "console", message: messageOf(args) });
  Object.assign(console, { log, info: log, debug: log, dir: log });
}
