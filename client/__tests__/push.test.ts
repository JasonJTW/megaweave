import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  appBadgeCount,
  appBadgeFrom,
  clearAppBadge,
  followSession,
  resumeAppBadge,
  trackUnreadChange,
  bindPushDeviceToUser,
  releasePushDevice,
  showAppBadge,
  onAppBadgeSet,
  reconcileAppBadge,
  enablePush,
  disablePush,
  onPushStateChange,
  changePushPreferences,
  sendTestPush,
  type LoadUnread,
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
  // The badge's module state: back to signed in, nothing held
  afterEach(() => followSession("signed-in"));

  function badgingNavigator(fail = false) {
    const calls: string[] = [];
    stubGlobal("navigator", {
      setAppBadge: async (count: number) => {
        if (fail) throw new Error("refused");
        calls.push(`set ${count}`);
      },
      clearAppBadge: async () => {
        if (fail) throw new Error("refused");
        calls.push("clear");
      },
    });
    return calls;
  }

  it("counts unread Notifications plus conversations with unread messages", () => {
    assert.equal(
      appBadgeCount(2, [
        { unread_count: 5 },
        { unread_count: 0 },
        { unread_count: 1 },
      ]),
      4,
    );
    assert.equal(appBadgeCount(0, []), 0);
  });

  it("shows the count, and clears the badge when nothing is unread", async () => {
    const calls = badgingNavigator();

    await showAppBadge(4);
    await showAppBadge(0);

    assert.deepEqual(calls, ["set 4", "clear"]);
  });

  it("does nothing where the Badging API is missing or fails", async () => {
    stubGlobal("navigator", {});
    await showAppBadge(3);

    badgingNavigator(true);
    await showAppBadge(3);
  });

  it("reports each badge the service worker set, until unsubscribed", () => {
    const target = new EventTarget();
    stubGlobal("navigator", { serviceWorker: target });
    let calls = 0;

    const unsubscribe = onAppBadgeSet(() => {
      calls += 1;
    });
    target.dispatchEvent(
      new MessageEvent("message", { data: { type: "app-badge-set" } }),
    );
    target.dispatchEvent(
      new MessageEvent("message", { data: { type: "something-else" } }),
    );
    target.dispatchEvent(new MessageEvent("message", { data: null }));
    unsubscribe();
    target.dispatchEvent(
      new MessageEvent("message", { data: { type: "app-badge-set" } }),
    );

    assert.equal(calls, 1);
  });

  it("puts back the freshly loaded count after the service worker set the badge", async () => {
    // e.g. the Push's conversation is new, so the cached list doesn't have it yet
    const calls = badgingNavigator();

    await reconcileAppBadge(async () => ({
      unreadNotifications: 1,
      conversations: [{ unread_count: 1 }],
    }));

    assert.deepEqual(calls, ["set 2"]);
  });

  it("has no badge number until both unread sources loaded", () => {
    // A failed first load leaves 0 / [] in the hooks: that is not "nothing unread"
    assert.equal(appBadgeFrom(undefined, [{ unread_count: 1 }]), null);
    assert.equal(appBadgeFrom(2, undefined), null);
    assert.equal(appBadgeFrom(2, [{ unread_count: 1 }]), 3);
    assert.equal(appBadgeFrom(0, []), 0);
  });

  function deferredLoad() {
    let resolve!: (value: Awaited<ReturnType<LoadUnread>>) => void;
    const load: LoadUnread = () =>
      new Promise((done) => {
        resolve = done;
      });
    return {
      load,
      resolve: (v: Awaited<ReturnType<LoadUnread>>) => resolve(v),
    };
  }

  it("drops a reload that finishes after the window showed a newer count", async () => {
    // e.g. a Notification read while the conversations were still loading
    const calls = badgingNavigator();
    const { load, resolve } = deferredLoad();

    const pending = reconcileAppBadge(load);
    await showAppBadge(1);
    resolve({ unreadNotifications: 1, conversations: [{ unread_count: 1 }] });
    await pending;

    assert.deepEqual(calls, ["set 1"]);
  });

  it("drops a reload that finishes after logout cleared the badge", async () => {
    const calls = badgingNavigator();
    const { load, resolve } = deferredLoad();

    const pending = reconcileAppBadge(load);
    await releasePushDevice();
    resolve({ unreadNotifications: 2, conversations: [] });
    await pending;

    assert.deepEqual(calls, ["clear"]);
  });

  it("an unread update during logout doesn't bring the badge back", async () => {
    const calls = badgingNavigator();
    let found: (() => void) | undefined;
    (navigator as unknown as Record<string, unknown>).serviceWorker = {
      getRegistration: () =>
        new Promise((resolve) => {
          found = () => resolve(undefined);
        }),
    };

    const logout = releasePushDevice();
    while (!found) await new Promise((resolve) => setImmediate(resolve));
    await showAppBadge(3); // a Notification arrives while the device is released
    found();
    await logout;

    assert.deepEqual(calls, ["clear"]);
  });

  it("a Push during logout has its badge cleared, never reconciled", async () => {
    const calls = badgingNavigator();
    await releasePushDevice();
    let loads = 0;

    await reconcileAppBadge(async () => {
      loads += 1;
      return { unreadNotifications: 2, conversations: [] };
    });

    assert.equal(loads, 0);
    assert.deepEqual(calls, ["clear", "clear"]);
  });

  it("a reload still running when logout starts doesn't set the badge", async () => {
    const calls = badgingNavigator();
    const { load, resolve } = deferredLoad();

    const pending = reconcileAppBadge(load);
    await releasePushDevice();
    // Logout failed and resumed with nothing requested: the old reload stays dropped
    resolve({ unreadNotifications: 2, conversations: [] });
    await pending;

    assert.deepEqual(calls, ["clear"]);
  });

  it("follows the session: clears once signed out is known, resumes when signed in", async () => {
    // e.g. the app reopens with an expired session: no sign-in ever happens here
    const calls = badgingNavigator();

    followSession("unknown");
    assert.deepEqual(calls, []);
    followSession("signed-out");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["clear"]);

    await releasePushDevice();
    await showAppBadge(3);
    followSession("signed-in");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["clear", "clear", "set 3"]);
  });

  it("keeps the badge while the session is unknown (the session check failed)", async () => {
    const calls = badgingNavigator();
    followSession("unknown");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, []);
  });

  it("clears a Push's badge while signed out, with nothing to reload", async () => {
    // An expired session can leave the subscription receiving Pushes
    const calls = badgingNavigator();
    followSession("signed-out");
    await new Promise((resolve) => setImmediate(resolve));

    await reconcileAppBadge(null, async () => true);

    assert.deepEqual(calls, ["clear", "clear"]);
  });

  it("keeps a Push's badge when a signed-out window finds it is signed in after all", async () => {
    // A tab left signed out while the user signed in through another window
    const calls = badgingNavigator();
    followSession("signed-out");
    await new Promise((resolve) => setImmediate(resolve));

    await reconcileAppBadge(null, async () => false);
    await reconcileAppBadge(null, async () => {
      throw new Error("offline"); // can't tell: leave it
    });

    assert.deepEqual(calls, ["clear"]);
  });

  it("does nothing for a Push while signed in but the counts aren't loaded yet", async () => {
    const calls = badgingNavigator();
    followSession("signed-in");
    await reconcileAppBadge(null, async () => assert.fail("not asked"));
    assert.deepEqual(calls, []);
  });

  it("a failed logout shows the latest count again", async () => {
    const calls = badgingNavigator();

    await releasePushDevice();
    await showAppBadge(2);
    resumeAppBadge();
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(calls, ["clear", "set 2"]);
  });

  it("clears the badge once signed out, even mid-logout", async () => {
    const calls = badgingNavigator();

    await releasePushDevice();
    await showAppBadge(4);
    await clearAppBadge();

    assert.deepEqual(calls, ["clear", "clear"]);
  });

  // Another open window of the app, on the channel lib/push.ts shares the badge on
  function otherWindow() {
    const channel = new BroadcastChannel("megaweave-app-badge");
    const received: unknown[] = [];
    channel.onmessage = (event) => received.push(event.data);
    return { channel, received };
  }
  const delivered = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("a newer Push makes an older reload stale, even when the newer reload fails", async () => {
    // Pushes set 1 then 2; the first reload answers late, the second fails
    const calls = badgingNavigator();
    const first = deferredLoad();

    const older = reconcileAppBadge(first.load);
    await reconcileAppBadge(async () => {
      throw new Error("offline");
    });
    first.resolve({ unreadNotifications: 1, conversations: [] });
    await older;

    assert.deepEqual(calls, []);
  });

  it("waits for a read still on its way to the server before reloading", async () => {
    // The Notification was read (optimistically 0) and its request is pending
    const calls = badgingNavigator();
    let finishRead!: () => void;
    trackUnreadChange(new Promise<void>((resolve) => (finishRead = resolve)));
    let readDone = false;

    const pending = reconcileAppBadge(async () => {
      assert.equal(readDone, true, "loaded before the read finished");
      return { unreadNotifications: 0, conversations: [] };
    });
    await delivered();
    readDone = true;
    finishRead();
    await pending;

    assert.deepEqual(calls, ["clear"]);
  });

  it("drops a reload when a read starts while it loads", async () => {
    const calls = badgingNavigator();
    const { load, resolve } = deferredLoad();

    const pending = reconcileAppBadge(load);
    await delivered();
    const read = trackUnreadChange(Promise.resolve());
    resolve({ unreadNotifications: 1, conversations: [] });
    await Promise.all([pending, read]);

    assert.deepEqual(calls, []);
  });

  it("doesn't set the badge when logout started while it waited for a read", async () => {
    const calls = badgingNavigator();
    let finishRead!: () => void;
    trackUnreadChange(new Promise<void>((resolve) => (finishRead = resolve)));
    let loaded = false;

    const pending = reconcileAppBadge(async () => {
      loaded = true;
      return { unreadNotifications: 2, conversations: [] };
    });
    await releasePushDevice();
    finishRead();
    await pending;

    assert.equal(loaded, false);
    assert.deepEqual(calls, ["clear"]);
  });

  it("waits for a read in another window before reloading", async () => {
    const calls = badgingNavigator();
    const b = otherWindow();
    try {
      onAppBadgeSet(() => {})(); // this window listens, as the Navbar does
      b.channel.postMessage({ type: "read-start", id: "b-1" });
      await delivered();
      let readDone = false;

      const pending = reconcileAppBadge(async () => {
        assert.equal(readDone, true, "loaded before the other window's read");
        return { unreadNotifications: 0, conversations: [] };
      });
      await delivered();
      readDone = true;
      b.channel.postMessage({ type: "read-end", id: "b-1" });
      await pending;

      assert.deepEqual(calls, ["clear"]);
    } finally {
      b.channel.close();
    }
  });

  it("tells the other windows when its reads start and end", async () => {
    badgingNavigator();
    const b = otherWindow();
    try {
      await trackUnreadChange(Promise.resolve());
      await delivered();

      assert.deepEqual(
        b.received.map((m) => (m as { type: string }).type),
        ["read-start", "read-end"],
      );
    } finally {
      b.channel.close();
    }
  });

  it("drops a reload that finishes after another window wrote the badge", async () => {
    // Window B read the Notification and cleared the badge while A was reloading
    const calls = badgingNavigator();
    const b = otherWindow();
    try {
      const { load, resolve } = deferredLoad();
      const pending = reconcileAppBadge(load);
      b.channel.postMessage({ type: "written" });
      await delivered();
      resolve({ unreadNotifications: 1, conversations: [] });
      await pending;

      assert.deepEqual(calls, []);
    } finally {
      b.channel.close();
    }
  });

  it("tells the other windows about each badge it writes", async () => {
    badgingNavigator();
    const b = otherWindow();
    try {
      await showAppBadge(2);
      await reconcileAppBadge(async () => ({
        unreadNotifications: 1,
        conversations: [],
      }));
      await delivered();

      assert.equal(b.received.length, 2);
    } finally {
      b.channel.close();
    }
  });

  it("leaves the service worker's badge when the unread counts can't be loaded", async () => {
    const calls = badgingNavigator();

    await reconcileAppBadge(async () => null);
    await reconcileAppBadge(async () => {
      throw new Error("offline");
    });

    assert.deepEqual(calls, []);
  });

  it("listens to nothing where the service worker container can't post messages", () => {
    stubGlobal("navigator", { serviceWorker: {} });
    onAppBadgeSet(() => assert.fail("never called"))();
  });

  it("listens to nothing without service workers", () => {
    stubGlobal("navigator", {});
    const unsubscribe = onAppBadgeSet(() => assert.fail("never called"));
    unsubscribe();
  });

  it("clears the badge when this device is released at logout", async () => {
    const calls: string[] = [];
    stubGlobal("navigator", {
      clearAppBadge: async () => calls.push("clear"),
      setAppBadge: async () => calls.push("set"),
    });

    await releasePushDevice();

    assert.deepEqual(calls, ["clear"]);
  });
});
