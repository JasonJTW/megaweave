import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cancelLogout,
  followSession,
  syncAppBadge,
  unreadChanged,
  watchAppBadge,
  bindPushDeviceToUser,
  releasePushDevice,
  enablePush,
  disablePush,
  onPushStateChange,
  changePushPreferences,
  sendTestPush,
  type PushPreferences,
} from "../lib/push";

// lib/push.ts against stand-in browser APIs: navigator.serviceWorker, Notification
// and fetch (lib/api) are replaced per test.

const originals = new Map<string, PropertyDescriptor | undefined>();

function stubGlobal(name: string, value: unknown) {
  if (!originals.has(name)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  originals.clear();
});

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fakeSubscription() {
  let unsubscribed = 0;
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/device-1",
    toJSON: () => ({
      endpoint: "https://fcm.googleapis.com/fcm/send/device-1",
      keys: { p256dh: "p", auth: "a" },
    }),
    unsubscribe: async () => {
      unsubscribed += 1;
      return true;
    },
  };
  return { subscription, unsubscribed: () => unsubscribed };
}

describe("bindPushDeviceToUser", () => {
  function deviceWithSubscription(putStatus: number) {
    const fake = fakeSubscription();
    stubGlobal("Notification", { permission: "granted" });
    stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: { getSubscription: async () => fake.subscription },
        }),
      },
    });
    const calls: string[] = [];
    stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${new URL(url, "https://x").pathname}`);
      return putStatus === 204
        ? new Response(null, { status: 204 })
        : jsonResponse(putStatus, { code: "INTERNAL_ERROR" });
    });
    return { ...fake, calls };
  }

  it("binds a still-subscribed device to the signed-in account", async () => {
    const device = deviceWithSubscription(204);
    await bindPushDeviceToUser();
    assert.deepEqual(device.calls, ["PUT /api/push/devices"]);
    assert.equal(device.unsubscribed(), 0);
  });

  it("drops the subscription when binding fails, so the previous account's Pushes stop", async () => {
    const device = deviceWithSubscription(500);
    await bindPushDeviceToUser();
    assert.deepEqual(device.calls, ["PUT /api/push/devices"]);
    assert.equal(device.unsubscribed(), 1);
  });
});

describe("sendTestPush", () => {
  function device(subscription: unknown, status = 200) {
    stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: { getSubscription: async () => subscription },
        }),
      },
    });
    const calls: { request: string; body: unknown }[] = [];
    stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({
        request: `${init.method} ${new URL(url, "https://x").pathname}`,
        body: JSON.parse(String(init.body)),
      });
      return status === 200
        ? jsonResponse(200, { success: true })
        : jsonResponse(status, { code: "RATE_LIMITED" });
    });
    return calls;
  }

  it("asks for a test Push to this device's endpoint", async () => {
    const calls = device(fakeSubscription().subscription);
    await sendTestPush();
    assert.deepEqual(calls, [
      {
        request: "POST /api/push/devices/test",
        body: { endpoint: "https://fcm.googleapis.com/fcm/send/device-1" },
      },
    ]);
  });

  it("rejects with the server's error code when it refused", async () => {
    device(fakeSubscription().subscription, 429);
    await assert.rejects(
      sendTestPush(),
      (error: { body?: { code?: string } }) => {
        assert.equal(error.body?.code, "RATE_LIMITED");
        return true;
      },
    );
  });

  it("rejects without calling the server when this device is not subscribed", async () => {
    const calls = device(null);
    await assert.rejects(sendTestPush());
    assert.deepEqual(calls, []);
  });
});

describe("enablePush", () => {
  it("rejects when the service worker cannot be registered, instead of waiting forever", async () => {
    stubGlobal("Notification", {
      permission: "granted",
      requestPermission: async () => "granted",
    });
    stubGlobal("navigator", {
      serviceWorker: {
        register: async () => {
          throw new Error("blocked");
        },
        // Never settles without an active worker
        ready: new Promise(() => {}),
      },
    });
    stubGlobal("fetch", async () =>
      jsonResponse(200, { publicKey: "BEl62iUYgUivxIkv69yViEuiBIa" }),
    );
    const warn = console.warn;
    console.warn = () => {};
    try {
      await assert.rejects(enablePush(), /registration failed/);
    } finally {
      console.warn = warn;
    }
  });
});

describe("onPushStateChange", () => {
  /** A desktop browser that can subscribe; the server stores and removes devices */
  function subscribableDevice() {
    let current: ReturnType<typeof fakeSubscription>["subscription"] | null =
      null;
    const registration = {
      pushManager: {
        getSubscription: async () => current,
        subscribe: async () => {
          const fake = fakeSubscription();
          const unsubscribe = fake.subscription.unsubscribe;
          fake.subscription.unsubscribe = async () => {
            current = null;
            return unsubscribe();
          };
          current = fake.subscription;
          return fake.subscription;
        },
      },
    };
    stubGlobal("Notification", {
      permission: "granted",
      requestPermission: async () => "granted",
    });
    stubGlobal("PushManager", function PushManager() {});
    stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    stubGlobal("navigator", {
      userAgent: "Chrome",
      platform: "Linux",
      maxTouchPoints: 0,
      serviceWorker: {
        register: async () => registration,
        ready: Promise.resolve(registration),
        getRegistration: async () => registration,
      },
    });
    stubGlobal("fetch", async (url: string) =>
      new URL(url, "https://x").pathname === "/api/push/public-key"
        ? jsonResponse(200, { publicKey: "BEl62iUYgUivxIkv69yViEuiBIa" })
        : new Response(null, { status: 204 }),
    );
  }

  it("tells every listener the new state when Push is turned on or off anywhere", async () => {
    // e.g. the invitation card turns Push on while Settings is open
    subscribableDevice();
    const seen: string[] = [];
    const unsubscribe = onPushStateChange((state) => seen.push(state));
    try {
      assert.equal(await enablePush(), "enabled");
      assert.equal(await disablePush(), "available");
    } finally {
      unsubscribe();
    }
    await enablePush();

    assert.deepEqual(seen, ["enabled", "available"]);
  });
});

describe("changePushPreferences", () => {
  const stored: PushPreferences = {
    messages: true,
    weaves: true,
    comments: true,
    likes: false,
    orders: true,
    organisation: true,
  };

  // The Settings page's cache, reduced to what it shows
  function view() {
    let shown: PushPreferences = { ...stored };
    return {
      show: (update: (c: PushPreferences | undefined) => PushPreferences) => {
        shown = update(shown);
      },
      shown: () => shown,
    };
  }

  // A server that answers each request when the test says so, applying PATCHes in arrival order
  function server() {
    let state = { ...stored };
    const requests: Array<{
      method: string;
      body?: string;
      answer: (status?: number) => void;
    }> = [];
    stubGlobal("fetch", (_url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      return new Promise<Response>((resolve) => {
        requests.push({
          method,
          body: init.body ? String(init.body) : undefined,
          answer: (status = 200) => {
            if (status !== 200) {
              resolve(jsonResponse(status, { code: "INTERNAL_ERROR" }));
              return;
            }
            if (method === "PATCH") {
              state = { ...state, ...JSON.parse(String(init.body)) };
            }
            resolve(jsonResponse(200, state));
          },
        });
      });
    });
    return { requests, state: () => state };
  }

  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("sends a change only after the previous one was answered, so the last click wins", async () => {
    const api = server();
    const page = view();

    const off = changePushPreferences({ messages: false }, page);
    const on = changePushPreferences({ messages: true }, page);
    await tick();
    assert.deepEqual(
      api.requests.map((r) => r.body),
      ['{"messages":false}'],
    );
    assert.equal(page.shown().messages, true); // The newest click

    api.requests[0].answer();
    await off;
    assert.equal(page.shown().messages, true); // The older answer doesn't flip it back
    await tick();
    api.requests[1].answer();
    await on;
    assert.equal(api.state().messages, true);
    assert.equal(page.shown().messages, true);
  });

  it("shows what the server stored when the earlier save went through and the newest failed", async () => {
    const api = server();
    const page = view();

    const off = changePushPreferences({ messages: false }, page);
    const on = changePushPreferences({ messages: true }, page);
    await tick();
    api.requests[0].answer();
    await off;
    await tick();
    api.requests[1].answer(500);
    await tick();
    assert.equal(api.requests[2].method, "GET");
    api.requests[2].answer();
    await assert.rejects(on);

    assert.equal(api.state().messages, false);
    assert.equal(page.shown().messages, false);
  });

  it("lets a newer save settle the view when an earlier one failed", async () => {
    const api = server();
    const page = view();

    const off = changePushPreferences({ likes: true }, page);
    const on = changePushPreferences({ weaves: false }, page);
    await tick();
    api.requests[0].answer(500);
    await assert.rejects(off);
    await tick();
    assert.equal(api.requests[1].method, "PATCH"); // No re-read: the newer save answers
    api.requests[1].answer();
    await on;

    assert.deepEqual(page.shown(), api.state());
    assert.equal(page.shown().likes, false);
    assert.equal(page.shown().weaves, false);
  });
});

describe("the app icon badge", () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  // Another open window's message reaches this one on the next turns of the event loop
  const delivered = () => new Promise((resolve) => setTimeout(resolve, 20));

  // The badge's module state: back to signed in, with no request left behind
  afterEach(async () => {
    stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    followSession(true);
    await tick();
  });

  function badgingNavigator(extra: Record<string, unknown> = {}) {
    const calls: string[] = [];
    stubGlobal("navigator", {
      setAppBadge: async (count: number) => {
        calls.push(`set ${count}`);
      },
      clearAppBadge: async () => {
        calls.push("clear");
      },
      ...extra,
    });
    return calls;
  }

  /** GET /api/push/badge, answered by the test: a count, or an error status */
  function badgeServer() {
    const requests: Array<{
      path: string;
      answer: (badge: number) => Promise<void>;
      fail: (status: number) => Promise<void>;
    }> = [];
    stubGlobal("fetch", (url: string) => {
      return new Promise<Response>((resolve) => {
        const settle = async (response: Response) => {
          resolve(response);
          await delivered();
        };
        requests.push({
          path: new URL(url, "https://x").pathname,
          answer: (badge) => settle(jsonResponse(200, { badge })),
          fail: (status) => settle(jsonResponse(status, { code: "X" })),
        });
      });
    });
    return requests;
  }

  it("shows the server's count, and clears the badge when nothing is unread", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();

    const first = syncAppBadge();
    await tick();
    await server[0].answer(4);
    await first;
    const second = syncAppBadge();
    await tick();
    await server[1].answer(0);
    await second;

    assert.deepEqual(
      server.map((r) => r.path),
      ["/api/push/badge", "/api/push/badge"],
    );
    assert.deepEqual(calls, ["set 4", "clear"]);
  });

  it("clears the badge when the server says signed out, and keeps it on other failures", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();

    const offline = syncAppBadge();
    await tick();
    await server[0].fail(503);
    await offline;
    const expired = syncAppBadge();
    await tick();
    await server[1].fail(401);
    await expired;

    assert.deepEqual(calls, ["clear"]);
  });

  it("drops an answer that arrives after a newer sync started", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();

    const older = syncAppBadge();
    const newer = syncAppBadge();
    await tick();
    await server[1].answer(1);
    await server[0].answer(5);
    await Promise.all([older, newer]);

    assert.deepEqual(calls, ["set 1"]);
  });

  it("syncs after a read succeeded and tells the other windows", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();
    const peer = new BroadcastChannel("megaweave-app-badge");
    const received: unknown[] = [];
    peer.onmessage = (event) => received.push(event.data);
    try {
      unreadChanged();
      await tick();
      await server[0].answer(2);

      assert.deepEqual(calls, ["set 2"]);
      assert.deepEqual(received, [{ type: "changed" }]);
    } finally {
      peer.close();
    }
  });

  it("logout during a sync clears the badge, and nothing brings it back while logging out", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();

    const pending = syncAppBadge();
    await tick();
    await releasePushDevice();
    await server[0].answer(3);
    await pending;
    await syncAppBadge(); // e.g. focus, or a socket update, while logging out

    assert.equal(server.length, 1, "no request while logging out");
    assert.deepEqual(calls, ["clear"]);
  });

  it("clears a Push's badge at once while logging out, without asking the server", async () => {
    // The server still answers for the session until the signout request lands
    const worker = new EventTarget();
    const calls = badgingNavigator({ serviceWorker: worker });
    const server = badgeServer();
    const stop = watchAppBadge(() =>
      assert.fail("no reload while logging out"),
    );
    try {
      await releasePushDevice();
      worker.dispatchEvent(
        new MessageEvent("message", { data: { type: "app-badge-set" } }),
      );
      await tick();

      assert.equal(server.length, 0);
      assert.deepEqual(calls, ["clear", "clear"]);
    } finally {
      stop();
    }
  });

  it("a session known to be signed out clears the badge; signing in (or a failed logout) shows the count again", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();

    followSession(false);
    await tick();
    followSession(true);
    await tick();
    await server[0].answer(2);

    assert.equal(server.length, 1);
    assert.deepEqual(calls, ["clear", "set 2"]);
  });

  it("syncs and reloads the window's counts when another window read something", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();
    let reloads = 0;
    const stop = watchAppBadge(() => (reloads += 1));
    const peer = new BroadcastChannel("megaweave-app-badge");
    try {
      peer.postMessage({ type: "changed" });
      peer.postMessage({ type: "something-else" });
      await delivered();
      await server[0].answer(1);

      assert.equal(reloads, 1);
      assert.deepEqual(calls, ["set 1"]);

      stop();
      peer.postMessage({ type: "changed" });
      await delivered();
      assert.equal(reloads, 1, "stopped");
      assert.equal(server.length, 1);
    } finally {
      stop();
      peer.close();
    }
  });

  it("a window that thinks it is signed out clears a Push's badge only once the server confirms", async () => {
    // The user may have signed in through another window since this one signed out
    const worker = new EventTarget();
    const calls = badgingNavigator({ serviceWorker: worker });
    followSession(false);
    await tick();
    const server = badgeServer();
    const stop = watchAppBadge(() => assert.fail("no reload while signed out"));
    const push = () =>
      worker.dispatchEvent(
        new MessageEvent("message", { data: { type: "app-badge-set" } }),
      );
    try {
      push();
      await tick();
      await server[0].answer(4); // signed in elsewhere: the Push's badge stays
      push();
      await tick();
      await server[1].fail(401); // really signed out: cleared

      assert.deepEqual(calls, ["clear", "clear"]);
    } finally {
      stop();
    }
  });

  it("drops an answer on its way when another window starts logging out", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();
    const stop = watchAppBadge(() => {});
    const peer = new BroadcastChannel("megaweave-app-badge");
    try {
      const pending = syncAppBadge();
      await tick();
      peer.postMessage({ type: "signing-out" });
      await delivered();
      await server[0].answer(3);
      await pending;

      assert.deepEqual(calls, ["clear"]); // signed out here too; the 3 never shows
    } finally {
      stop();
      peer.close();
    }
  });

  it("holds the badge while another window logs out, until that logout is cancelled", async () => {
    const worker = new EventTarget();
    const calls = badgingNavigator({ serviceWorker: worker });
    const server = badgeServer();
    const stop = watchAppBadge(() =>
      assert.fail("no reload while logging out"),
    );
    const peer = new BroadcastChannel("megaweave-app-badge");
    try {
      peer.postMessage({ type: "signing-out" });
      await delivered();
      await syncAppBadge(); // started during the logout: does nothing
      worker.dispatchEvent(
        new MessageEvent("message", { data: { type: "app-badge-set" } }),
      );
      await tick();

      assert.equal(server.length, 0);
      assert.deepEqual(calls, ["clear", "clear"]);

      peer.postMessage({ type: "session", signedIn: true }); // the logout failed
      await delivered();
      await server[0].answer(2);

      assert.deepEqual(calls, ["clear", "clear", "set 2"]);
    } finally {
      stop();
      peer.close();
    }
  });

  it("follows another window signing back in after a logout", async () => {
    // Signed out everywhere, then the user signs in through another tab
    const calls = badgingNavigator();
    const server = badgeServer();
    const stop = watchAppBadge(() => {});
    const peer = new BroadcastChannel("megaweave-app-badge");
    try {
      peer.postMessage({ type: "session", signedIn: false });
      await delivered();
      await syncAppBadge(); // e.g. a socket update while signed out: leaves the badge
      peer.postMessage({ type: "session", signedIn: true });
      await delivered();
      await server[0].answer(4);

      assert.equal(server.length, 1);
      assert.deepEqual(calls, ["clear", "set 4"]);
    } finally {
      stop();
      peer.close();
    }
  });

  it("tells the other windows the session it learned, a cancelled logout included", async () => {
    badgingNavigator();
    badgeServer();
    const peer = new BroadcastChannel("megaweave-app-badge");
    const received: unknown[] = [];
    peer.onmessage = (event) => received.push(event.data);
    try {
      followSession(false);
      cancelLogout();
      await delivered();

      assert.deepEqual(received, [
        { type: "session", signedIn: false },
        { type: "session", signedIn: true },
      ]);
    } finally {
      peer.close();
    }
  });

  it("tells the other windows when it starts logging out", async () => {
    badgingNavigator();
    const peer = new BroadcastChannel("megaweave-app-badge");
    const received: unknown[] = [];
    peer.onmessage = (event) => received.push(event.data);
    try {
      await releasePushDevice();
      await delivered();

      assert.deepEqual(received, [{ type: "signing-out" }]);
    } finally {
      peer.close();
    }
  });

  it("puts back the server's count after the service worker set the badge from a Push", async () => {
    // The Push's count was taken when it was sent, maybe before a read here
    const worker = new EventTarget();
    const calls = badgingNavigator({ serviceWorker: worker });
    const server = badgeServer();
    let reloads = 0;
    const stop = watchAppBadge(() => (reloads += 1));
    try {
      worker.dispatchEvent(
        new MessageEvent("message", { data: { type: "app-badge-set" } }),
      );
      worker.dispatchEvent(new MessageEvent("message", { data: null }));
      await tick();
      await server[0].answer(0);

      assert.equal(reloads, 1);
      assert.equal(server.length, 1);
      assert.deepEqual(calls, ["clear"]);
    } finally {
      stop();
    }
  });

  it("syncs when the window comes back into view", async () => {
    const calls = badgingNavigator();
    const server = badgeServer();
    const page = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "hidden" });
    stubGlobal("window", page);
    stubGlobal("document", doc);
    const stop = watchAppBadge(() => assert.fail("not a change elsewhere"));
    try {
      doc.dispatchEvent(new Event("visibilitychange")); // hidden: nothing
      doc.visibilityState = "visible";
      page.dispatchEvent(new Event("focus"));
      await tick();
      await server[0].answer(3);

      assert.equal(server.length, 1);
      assert.deepEqual(calls, ["set 3"]);
    } finally {
      stop();
    }
  });

  it("a window that thinks it is signed out leaves the badge alone when it comes back into view", async () => {
    // Another window may have signed in and set a valid count since
    const calls = badgingNavigator();
    followSession(false);
    await tick();
    const server = badgeServer();
    const page = new EventTarget();
    stubGlobal("window", page);
    stubGlobal(
      "document",
      Object.assign(new EventTarget(), { visibilityState: "visible" }),
    );
    const stop = watchAppBadge(() => {});
    try {
      page.dispatchEvent(new Event("focus"));
      await tick();

      assert.equal(server.length, 0);
      assert.deepEqual(calls, ["clear"]); // only the clear when signed out was learned
    } finally {
      stop();
    }
  });

  it("does nothing where the Badging API is missing or fails", async () => {
    stubGlobal("navigator", {});
    const server = badgeServer();
    const missing = syncAppBadge();
    await tick();
    await server[0].answer(3);
    await missing;

    stubGlobal("navigator", {
      setAppBadge: async () => {
        throw new Error("refused");
      },
    });
    const refused = syncAppBadge();
    await tick();
    await server[1].answer(3);
    await refused;
  });

  it("listens to no service worker where there is none", () => {
    stubGlobal("navigator", {});
    watchAppBadge(() => assert.fail("never called"))();
    stubGlobal("navigator", { serviceWorker: {} });
    watchAppBadge(() => assert.fail("never called"))();
  });
});
