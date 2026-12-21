import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  closePushInvitation,
  dismissPushInvitation,
  invitePush,
  onPushInvitation,
  type PushInvitation,
} from "../lib/pushInvitation";

// lib/pushInvitation.ts against stand-in browser APIs: localStorage, navigator,
// window.matchMedia, Notification, PushManager and fetch (the VAPID public key).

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

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

interface Device {
  ios?: boolean;
  standalone?: boolean;
  permission?: NotificationPermission;
  subscribed?: boolean;
  /** A browser without Web Push (no PushManager) */
  noPush?: boolean;
  /** Holds the Push state check until it resolves */
  gate?: Promise<void>;
}

/** This device as readPushState sees it */
function device({
  ios = false,
  standalone = false,
  permission = "default",
  subscribed = false,
  noPush = false,
  gate,
}: Device = {}) {
  stubGlobal("navigator", {
    userAgent: ios ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" : "Chrome",
    platform: ios ? "iPhone" : "Linux",
    maxTouchPoints: 0,
    serviceWorker: {
      getRegistration: async () => ({
        pushManager: {
          getSubscription: async () => {
            await gate;
            return subscribed ? {} : null;
          },
        },
      }),
    },
  });
  stubGlobal("window", {
    matchMedia: () => ({ matches: standalone }),
  });
  stubGlobal("Notification", { permission });
  if (noPush) stubGlobal("PushManager", undefined);
  else stubGlobal("PushManager", function PushManager() {});
  stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ publicKey: "BEl62iUYgUivxIkv69yViEuiBIa" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
  );
}

let shown: PushInvitation[];
let unsubscribe: () => void;

beforeEach(() => {
  shown = [];
  unsubscribe = onPushInvitation((invitation) => shown.push(invitation));
});

afterEach(() => unsubscribe());

describe("invitePush", () => {
  beforeEach(() => stubGlobal("localStorage", memoryStorage()));

  it("invites once after the first weave request and once after the first message", async () => {
    device();
    await invitePush("weaveRequest");
    await invitePush("weaveRequest");
    assert.deepEqual(shown, ["enable"]);

    await invitePush("message");
    await invitePush("message");
    assert.deepEqual(shown, ["enable", "enable"]);
  });

  it("points iOS outside the home-screen app to the install page", async () => {
    device({ ios: true, noPush: true });
    await invitePush("message");
    assert.deepEqual(shown, ["install"]);
  });

  it("invites inside the iOS home-screen app to turn Push on", async () => {
    device({ ios: true, standalone: true });
    await invitePush("message");
    assert.deepEqual(shown, ["enable"]);
  });

  it("stays hidden when Push is already on", async () => {
    device({ permission: "granted", subscribed: true });
    await invitePush("weaveRequest");
    assert.deepEqual(shown, []);
  });

  it("stays hidden when this browser can't push or the user refused permission", async () => {
    device({ noPush: true });
    await invitePush("weaveRequest");
    device({ permission: "denied" });
    await invitePush("message");
    assert.deepEqual(shown, []);
  });

  it("counts a moment as passed even when it didn't invite", async () => {
    device({ permission: "granted", subscribed: true });
    await invitePush("message");
    device(); // Push turned off again later
    await invitePush("message");
    assert.deepEqual(shown, []);
  });

  it("never invites again once dismissed", async () => {
    device();
    await invitePush("weaveRequest");
    dismissPushInvitation();
    await invitePush("message");
    assert.deepEqual(shown, ["enable"]);
  });

  function deferred() {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    return { gate, open };
  }

  it("doesn't reopen when the user dismissed while the check was running", async () => {
    device();
    await invitePush("weaveRequest");
    const { gate, open } = deferred();
    device({ gate });
    const pending = invitePush("message");
    dismissPushInvitation();
    open();
    await pending;
    assert.deepEqual(shown, ["enable"]);
  });

  it("doesn't reopen when the user acted on the card while the check was running", async () => {
    device();
    await invitePush("weaveRequest");
    const { gate, open } = deferred();
    device({ gate });
    const pending = invitePush("message");
    closePushInvitation(); // "Turn on" or the install link
    open();
    await pending;
    assert.deepEqual(shown, ["enable"]);
  });

  it("remembers across page loads (the record lives in localStorage)", async () => {
    device();
    await invitePush("weaveRequest");
    dismissPushInvitation();
    const stored = localStorage.getItem("megaweave_push_invitation");
    stubGlobal("localStorage", memoryStorage());
    localStorage.setItem("megaweave_push_invitation", stored!);
    await invitePush("message");
    assert.deepEqual(shown, ["enable"]);
  });
});

describe("invitePush without usable storage", () => {
  it("never invites, since it couldn't remember a dismissal", async () => {
    device();
    stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    await invitePush("weaveRequest");
    assert.deepEqual(shown, []);
  });
});
