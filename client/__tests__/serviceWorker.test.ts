import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(
  new URL("../public/sw.js", import.meta.url),
  "utf8",
);
const ORIGIN = "https://megaweaving.net";

type Listener = (event: Record<string, unknown>) => void;

interface FakeWindow {
  url: string;
  focused: boolean;
  controlled: boolean;
  messages: unknown[];
  postMessage(message: unknown): void;
  focus(): Promise<FakeWindow>;
  navigate(url: string): Promise<FakeWindow>;
}

/** The Badging API on the worker's navigator; null where the browser has none */
interface FakeBadge {
  set: Array<number | undefined>;
  cleared: number;
  fail?: boolean;
}

function fakeBadge(fail = false): FakeBadge {
  return { set: [], cleared: 0, fail };
}

/** Runs public/sw.js against a fake ServiceWorkerGlobalScope */
function loadWorker(
  windows: FakeWindow[] = [],
  badge: FakeBadge | null = null,
) {
  const listeners = new Map<string, Listener>();
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const opened: string[] = [];
  const navigator = badge
    ? {
        setAppBadge: async (count?: number) => {
          if (badge.fail) throw new Error("badge refused");
          badge.set.push(count);
        },
        clearAppBadge: async () => {
          if (badge.fail) throw new Error("badge refused");
          badge.cleared += 1;
        },
      }
    : {};
  const self = {
    navigator,
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, listener),
    skipWaiting: () => Promise.resolve(),
    registration: {
      showNotification: async (
        title: string,
        options: Record<string, unknown>,
      ) => {
        shown.push({ title, options });
      },
    },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: async () => windows,
      openWindow: async (url: string) => {
        opened.push(url);
      },
    },
  };
  vm.runInNewContext(source, { self, URL, navigator });

  async function dispatch(type: string, event: Record<string, unknown>) {
    const pending: Promise<unknown>[] = [];
    listeners.get(type)!({
      ...event,
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    });
    await Promise.all(pending);
  }

  return { listeners, shown, opened, dispatch };
}

// The worker runs in its own realm: read fields instead of deep-comparing its objects
function dataUrl(shown: { options: Record<string, unknown> }): unknown {
  return (shown.options.data as { url?: unknown }).url;
}

function pushEvent(data: unknown) {
  return {
    data:
      data === undefined
        ? null
        : {
            json: () =>
              typeof data === "string" ? JSON.parse(data) : (data as object),
          },
  };
}

function fakeWindow(url: string, controlled = true): FakeWindow {
  const win: FakeWindow = {
    url,
    focused: false,
    controlled,
    messages: [],
    postMessage: (message: unknown) => {
      win.messages.push(message);
    },
    focus: async () => {
      win.focused = true;
      return win;
    },
    navigate: async (next: string) => {
      if (!win.controlled) throw new TypeError("not controlled");
      win.url = next;
      return win;
    },
  };
  return win;
}

describe("service worker", () => {
  let worker: ReturnType<typeof loadWorker>;
  beforeEach(() => {
    worker = loadWorker();
  });

  it("shows the Push title and body and keeps its page for the tap", async () => {
    await worker.dispatch(
      "push",
      pushEvent({
        title: "新的交織請求",
        body: "Alice 送出交織請求",
        url: "/item/abc",
      }),
    );

    assert.equal(worker.shown.length, 1);
    assert.equal(worker.shown[0].title, "新的交織請求");
    assert.equal(worker.shown[0].options.body, "Alice 送出交織請求");
    assert.equal(dataUrl(worker.shown[0]), `${ORIGIN}/item/abc`);
    assert.equal(worker.shown[0].options.tag, undefined);
  });

  for (const [name, event] of [
    ["no data", pushEvent(undefined)],
    ["data that is not JSON", pushEvent("not json")],
    ["JSON without a title", pushEvent({ body: 42 })],
  ] as const) {
    it(`still shows a notification for a push with ${name}`, async () => {
      await worker.dispatch("push", event);

      assert.equal(worker.shown.length, 1);
      assert.equal(worker.shown[0].title, "MegaWeaving");
      assert.equal(worker.shown[0].options.body, "");
    });
  }

  it("never links outside the site", async () => {
    await worker.dispatch(
      "push",
      pushEvent({ title: "t", url: "https://evil.test/phish" }),
    );

    assert.equal(dataUrl(worker.shown[0]), `${ORIGIN}/`);
  });

  it("does no caching: no fetch handler and no Cache Storage", () => {
    assert.deepEqual([...worker.listeners.keys()].sort(), [
      "activate",
      "install",
      "notificationclick",
      "push",
    ]);
    assert.doesNotMatch(source, /\bcaches\b/);
  });

  it("focuses an open window and navigates it to the Push's page", async () => {
    const open = fakeWindow(`${ORIGIN}/`);
    worker = loadWorker([open]);
    let closed = false;

    await worker.dispatch("notificationclick", {
      notification: {
        close: () => (closed = true),
        data: { url: `${ORIGIN}/en/item/abc` },
      },
    });

    assert.equal(closed, true);
    assert.equal(open.url, `${ORIGIN}/en/item/abc`);
    assert.equal(open.focused, true);
    assert.deepEqual(worker.opened, []);
  });

  it("opens a window at the Push's page when none can be reused", async () => {
    worker = loadWorker([fakeWindow(`${ORIGIN}/`, false)]);

    await worker.dispatch("notificationclick", {
      notification: { close() {}, data: { url: `${ORIGIN}/notifications` } },
    });

    assert.deepEqual(worker.opened, [`${ORIGIN}/notifications`]);
  });

  it("sets the app badge to the Push's unread count", async () => {
    const badge = fakeBadge();
    worker = loadWorker([], badge);

    await worker.dispatch("push", pushEvent({ title: "t", badge: 3 }));

    assert.deepEqual(badge.set, [3]);
    assert.equal(worker.shown.length, 1);
  });

  it("tells open windows it set the badge, so they put back their own count", async () => {
    // A Push counted before the user read the conversation can arrive after it
    const badge = fakeBadge();
    const open = fakeWindow(`${ORIGIN}/messages`);
    worker = loadWorker([open], badge);

    await worker.dispatch("push", pushEvent({ title: "t", badge: 1 }));

    assert.deepEqual(badge.set, [1]);
    assert.deepEqual(
      open.messages.map((m) => (m as { type?: unknown }).type),
      ["app-badge-set"],
    );
  });

  it("tells no window when the Push set no badge", async () => {
    const open = fakeWindow(`${ORIGIN}/messages`);
    worker = loadWorker([open], fakeBadge());

    await worker.dispatch("push", pushEvent({ title: "t" }));

    assert.deepEqual(open.messages, []);
  });

  it("clears the app badge when nothing is unread", async () => {
    const badge = fakeBadge();
    worker = loadWorker([], badge);

    await worker.dispatch("push", pushEvent({ title: "t", badge: 0 }));

    assert.deepEqual(badge.set, []);
    assert.equal(badge.cleared, 1);
  });

  for (const [name, value] of [
    ["no badge", undefined],
    ["a badge that is not a count", "3"],
    ["a negative badge", -1],
    ["a fractional badge", 1.5],
  ] as const) {
    it(`leaves the app badge alone for a push with ${name}`, async () => {
      const badge = fakeBadge();
      worker = loadWorker([], badge);

      await worker.dispatch("push", pushEvent({ title: "t", badge: value }));

      assert.deepEqual(badge.set, []);
      assert.equal(badge.cleared, 0);
      assert.equal(worker.shown.length, 1);
    });
  }

  it("still shows the Push where the Badging API is missing or fails", async () => {
    worker = loadWorker([], null);
    await worker.dispatch("push", pushEvent({ title: "t", badge: 2 }));
    assert.equal(worker.shown.length, 1);

    worker = loadWorker([], fakeBadge(true));
    await worker.dispatch("push", pushEvent({ title: "t", badge: 2 }));
    assert.equal(worker.shown.length, 1);
  });
});
