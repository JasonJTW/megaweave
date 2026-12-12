import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(400).fill(1)]);
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(400).fill(1)]);

export function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "fb-mirror-test-"));
}

export interface Call {
  method: string;
  url: string;
  body: unknown;
}

/**
 * A fetch that answers from `routes` ("METHOD /path" → handler) and records every call.
 * Paths are matched without their query string.
 */
export function fakeFetch(routes: Record<string, (call: Call) => { status?: number; json?: unknown } | Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const call = { method, url, body };
    calls.push(call);
    const pathname = new URL(url).pathname;
    const handler = routes[`${method} ${pathname}`] ?? routes[`${method} *`];
    if (!handler) return new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 });
    const result = handler(call);
    if (result instanceof Response) return result;
    return new Response(result.json === undefined ? "" : JSON.stringify(result.json), { status: result.status ?? 200 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}
