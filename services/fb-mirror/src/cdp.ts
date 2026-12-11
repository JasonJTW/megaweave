//* A minimal Chrome DevTools Protocol client: one tab of the user's own Chrome, which is
//* signed in to Facebook and started with --remote-debugging-port.
import { readFileSync } from "node:fs";
import path from "node:path";

interface TargetInfo {
  id: string;
  webSocketDebuggerUrl: string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** The page-side extractor (browser/extract.js), run with Tab.run */
export const extractScript = readFileSync(path.join(import.meta.dirname, "browser", "extract.js"), "utf8");

export class Tab {
  #ws: WebSocket;
  #port: number;
  #targetId: string;
  #nextId = 1;
  #pending = new Map<number, Pending>();

  private constructor(ws: WebSocket, port: number, targetId: string) {
    this.#ws = ws;
    this.#port = port;
    this.#targetId = targetId;
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (message.id === undefined) return;
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
    ws.addEventListener("close", () => {
      for (const pending of this.#pending.values()) pending.reject(new Error("Chrome closed the DevTools connection"));
      this.#pending.clear();
    });
  }

  /** Opens a new blank tab; the caller closes it when done */
  static async open(port: number): Promise<Tab> {
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
    } catch {
      throw new Error(
        `Chrome is not reachable on port ${port}. Start it signed in to Facebook with --remote-debugging-port=${port}.`,
      );
    }
    if (!response.ok) throw new Error(`Chrome refused to open a tab: HTTP ${response.status}`);
    const target = (await response.json()) as TargetInfo;
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("Could not connect to the Chrome tab")), { once: true });
    });
    return new Tab(ws, port, target.id);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluates an expression in the page and returns its JSON value; page exceptions throw */
  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.send<{
      result: { value?: T };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      const { text, exception } = result.exceptionDetails;
      throw new Error(`Page script failed: ${exception?.description ?? text}`);
    }
    return result.result.value as T;
  }

  /** Runs a browser/ script, which is an async function taking one JSON argument */
  run<T>(script: string, argument: unknown): Promise<T> {
    return this.evaluate<T>(`(${script})(${JSON.stringify(argument)})`);
  }

  /**
   * Navigates and waits until `readyExpression` is truthy in the page; false on timeout. A
   * navigation Chrome reports as failed throws: the previous page may still be showing.
   */
  async navigate(url: string, readyExpression: string, timeoutMs = 20_000): Promise<boolean> {
    const { errorText } = await this.send<{ errorText?: string }>("Page.navigate", { url });
    if (errorText) throw new Error(`Navigation to ${url} failed: ${errorText}`);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(500);
      try {
        if (await this.evaluate<boolean>(`Boolean(${readyExpression})`)) return true;
      } catch {
        //* The document is being replaced; try again
      }
    }
    return false;
  }

  async close(): Promise<void> {
    this.#ws.close();
    await fetch(`http://127.0.0.1:${this.#port}/json/close/${this.#targetId}`).catch(() => undefined);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A random pause between `minMs` and `maxMs`, so page loads do not arrive on a fixed beat */
export function pause(minMs: number, maxMs: number, random: () => number = Math.random): Promise<void> {
  return sleep(minMs + Math.floor(random() * (maxMs - minMs + 1)));
}
