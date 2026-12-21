import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bindPushDeviceToUser,
  enablePush,
  savePushPreferences,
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

describe("savePushPreferences", () => {
  it("sends a change only after the previous one finished, so the last click wins", async () => {
    // The server applies whatever arrives last: a quick off-then-on must not reach it reversed
    const started: string[] = [];
    const finishers: Array<() => void> = [];
    stubGlobal("fetch", (_url: string, init: RequestInit) => {
      started.push(String(init.body));
      return new Promise<Response>((resolve) => {
        finishers.push(() =>
          resolve(jsonResponse(200, JSON.parse(String(init.body)))),
        );
      });
    });

    const off = savePushPreferences({ likes: false });
    const on = savePushPreferences({ likes: true });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(started, ['{"likes":false}']);

    finishers[0]();
    assert.deepEqual(await off, { likes: false });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(started, ['{"likes":false}', '{"likes":true}']);

    finishers[1]();
    assert.deepEqual(await on, { likes: true });
  });

  it("still sends the next change when the previous one failed", async () => {
    const started: string[] = [];
    stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      started.push(String(init.body));
      return started.length === 1
        ? jsonResponse(500, { code: "INTERNAL_ERROR" })
        : jsonResponse(200, JSON.parse(String(init.body)));
    });

    const failed = savePushPreferences({ likes: false });
    const next = savePushPreferences({ likes: true });
    await assert.rejects(failed);
    assert.deepEqual(await next, { likes: true });
    assert.equal(started.length, 2);
  });
});
