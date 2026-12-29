//* requestLog.ts
//* One JSON line per event, about a request that failed or signed someone in. Each request gets
//* a short id that error responses carry and the client shows, so a user's screenshot leads to
//* the line that explains it.
//* Never logged: tokens, passwords, cookies, email addresses, query strings (links from our
//* emails carry a token there), path segments that may be a secret and the raw user agent.
import { randomInt } from "crypto";
import type { NextFunction, Request, Response } from "express";
import pino from "pino";

const logger = pino({
  level: process.env.NODE_ENV === "test" ? "silent" : "info",
  base: { service: process.env.APP_ROLE ?? "api" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) },
});

//* No 0/O or 1/I/L: people read these ids out of screenshots
const ID_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const ID_LENGTH = 6;

export function assignRequestId(
  _req: Request,
  res: Response,
  next: NextFunction,
) {
  res.locals.requestId = Array.from(
    { length: ID_LENGTH },
    () => ID_ALPHABET[randomInt(ID_ALPHABET.length)],
  ).join("");
  next();
}

/** Undefined when `assignRequestId` did not run. */
export function requestIdOf(res: Response): string | undefined {
  return res.locals.requestId as string | undefined;
}

//* First match wins: an app's built-in browser also names the engine it is based on
const BROWSERS: [RegExp, string][] = [
  [/\bLine\//i, "LINE"],
  [/\bInstagram\b/, "Instagram"],
  [/\bFBA[NV]\b/, "Facebook"],
  [/\bThreads\b|\bBarcelona\b/, "Threads"],
  [/\bMicroMessenger\//, "WeChat"],
  [/\bEdg(A|iOS)?\//, "Edge"],
  [/\bSamsungBrowser\//, "Samsung"],
  [/\bFxiOS\/|\bFirefox\//, "Firefox"],
  [/;\s*wv\)/, "webview"],
  [/\bCriOS\/|\bChrome\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
  //* iOS says neither for a page inside an app or one opened from the home screen
  [/\b(iPhone|iPad)\b.*AppleWebKit/, "webview or home screen"],
];

const SYSTEMS: [RegExp, string][] = [
  [/\b(iPhone|iPad|iPod)\b/, "iOS"],
  [/\bAndroid\b/, "Android"],
  [/\bWindows\b/, "Windows"],
  [/\bMacintosh\b/, "macOS"],
  [/\bLinux\b|\bCrOS\b/, "Linux"],
];

/** Which kind of browser this is, e.g. "iOS / LINE". */
export function describeClient(userAgent: string | undefined): string {
  const name = (table: [RegExp, string][]) =>
    table.find(([pattern]) => pattern.test(userAgent ?? ""))?.[1] ?? "other";
  return `${name(SYSTEMS)} / ${name(BROWSERS)}`;
}

//* Keeps what names a route, and numeric ids. Anything else in a path can be a secret, like the
//* token of /api/payments/pay/:token. Not the route's own template: a request that is refused
//* before routing has none
function safePath(originalUrl: string): string {
  return originalUrl
    .split("?")[0]
    .split("/")
    .map((segment) =>
      /^([a-zA-Z][a-zA-Z-]{0,24}|\d{1,12})?$/.test(segment)
        ? segment
        : ":value",
    )
    .join("/");
}

//* Database errors quote the values they reject
function withoutEmails(value: unknown): unknown {
  return typeof value === "string"
    ? value.replace(/[^\s'"<>(),;:@]+@[^\s'"<>(),;:@]+/g, "[email]")
    : value;
}

export function logRequest(
  level: "info" | "warn" | "error",
  event: string,
  req: Request,
  res: Response,
  fields: Record<string, unknown> = {},
): void {
  logger[level]({
    event,
    requestId: requestIdOf(res),
    method: req.method,
    path: safePath(req.originalUrl),
    client: describeClient(req.get("user-agent")),
    ...Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, withoutEmails(value)]),
    ),
  });
}
