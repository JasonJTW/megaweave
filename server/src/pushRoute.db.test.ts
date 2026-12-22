/**
 * /api/push: this device's Push subscription for the logged-in user (store, re-bind, remove)
 * the VAPID public key browsers subscribe with, and a test Push to this device.
 */
import express from "express";
import type { RowDataPacket } from "mysql2/promise";
import { request } from "./testUtils/testApi";
import pushRouter from "./push";
import dbPool from "./utils/db";
import { errorMiddleware } from "./utils/errorHandler";
import { getUserFromRequest } from "./session";
import { closeDatabase, resetDb } from "./testUtils/db/reset";
import { createUser, type TestUser } from "./testUtils/db/fixtures";
import { enqueuePushDelivery } from "./queue/queues";

jest.mock("./session", () =>
  jest.requireActual("./testUtils/mockSessionModule").mockSessionModule(),
);
jest.mock("./queue/queues", () => ({ enqueuePushDelivery: jest.fn() }));

const VAPID = {
  VAPID_PUBLIC_KEY:
    "BHD5mppnbExZi_i0GTg-MjJTh0O6qNKgoJInvdIakE067YO7NN8krR-CbgMA3oXvhQkOHhFy6DYysuAY00FfCHA",
  VAPID_PRIVATE_KEY: "K9Wj0qNNlBG7sZgxav306MxwABTWGlLaZ3l2noEzATM",
  VAPID_SUBJECT: "mailto:push@megaweave.test",
};
const savedEnv = { ...process.env };

beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, VAPID);
  jest.mocked(getUserFromRequest).mockResolvedValue(null);
  jest.mocked(enqueuePushDelivery).mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  delete process.env.ENABLE_RATE_LIMIT_TEST;
  for (const key of Object.keys(VAPID)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});
afterAll(closeDatabase);

function app() {
  const server = express();
  server.use(express.json());
  server.use("/api/push", pushRouter);
  server.use(errorMiddleware);
  return server;
}

function signIn(user: TestUser) {
  jest.mocked(getUserFromRequest).mockResolvedValue({
    userId: user.id,
    public_id: user.publicId,
    username: user.name,
    email: `${user.name}@test.local`,
    role: "user",
    joined_at: new Date("2026-01-01T00:00:00Z"),
  });
}

const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc:def",
  expirationTime: null,
  keys: {
    p256dh: Buffer.alloc(65, 4).toString("base64url"),
    auth: Buffer.alloc(16, 1).toString("base64url"),
  },
};

async function devices() {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT user_id, endpoint, p256dh, auth, user_agent FROM push_devices ORDER BY id",
  );
  return rows;
}

describe("GET /api/push/public-key", () => {
  it("returns the VAPID public key to anyone", async () => {
    const res = await request(app()).get("/api/push/public-key");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ publicKey: VAPID.VAPID_PUBLIC_KEY });
  });

  it("returns null when Push is not configured", async () => {
    delete process.env.VAPID_PUBLIC_KEY;

    const res = await request(app()).get("/api/push/public-key");

    expect(res.body).toEqual({ publicKey: null });
  });
});

describe("PUT /api/push/devices", () => {
  it("requires sign-in", async () => {
    const res = await request(app())
      .put("/api/push/devices")
      .send(subscription);

    expect(res.status).toBe(401);
    expect(await devices()).toEqual([]);
  });

  it("stores this device for the signed-in user", async () => {
    const alice = await createUser("alice");
    signIn(alice);

    const res = await request(app())
      .put("/api/push/devices")
      .set("User-Agent", "Mozilla/5.0 (iPhone)")
      .send(subscription);

    expect(res.status).toBe(200);
    expect(await devices()).toEqual([
      {
        user_id: alice.id,
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        user_agent: "Mozilla/5.0 (iPhone)",
      },
    ]);
  });

  it("re-binds a device another account subscribed to the signed-in user", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    signIn(alice);
    await request(app()).put("/api/push/devices").send(subscription);

    signIn(bob);
    const renewed = {
      ...subscription,
      keys: {
        ...subscription.keys,
        auth: Buffer.alloc(16, 2).toString("base64url"),
      },
    };
    const res = await request(app()).put("/api/push/devices").send(renewed);

    expect(res.status).toBe(200);
    expect(await devices()).toEqual([
      expect.objectContaining({
        user_id: bob.id,
        endpoint: subscription.endpoint,
        auth: renewed.keys.auth,
      }),
    ]);
  });

  it.each([
    ["no keys", { endpoint: subscription.endpoint }],
    [
      "a short p256dh key",
      { ...subscription, keys: { ...subscription.keys, p256dh: "AAAA" } },
    ],
    [
      "a plain-HTTP endpoint",
      { ...subscription, endpoint: "http://fcm.googleapis.com/fcm/send/abc" },
    ],
    [
      "an endpoint outside the push services",
      { ...subscription, endpoint: "https://10.0.0.1/push" },
    ],
    [
      "a look-alike push service host",
      { ...subscription, endpoint: "https://fcm.googleapis.com.evil.test/x" },
    ],
    [
      "an endpoint with a port",
      { ...subscription, endpoint: "https://fcm.googleapis.com:8443/x" },
    ],
  ])(
    "rejects a subscription with %s as INVALID_REQUEST",
    async (_case, body) => {
      signIn(await createUser("alice"));

      const res = await request(app()).put("/api/push/devices").send(body);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_REQUEST");
      expect(await devices()).toEqual([]);
    },
  );

  it.each([
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/QGx",
    "https://jmt17.google.com/fcm/send/abc:def",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ])("accepts the push service endpoint %s", async (endpoint) => {
    signIn(await createUser("alice"));

    const res = await request(app())
      .put("/api/push/devices")
      .send({ ...subscription, endpoint });

    expect(res.status).toBe(200);
  });

  it("refuses with SERVICE_UNAVAILABLE when Push is not configured", async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    signIn(await createUser("alice"));

    const res = await request(app())
      .put("/api/push/devices")
      .send(subscription);

    expect(res.status).toBe(503);
    expect(res.body.code).toBe("SERVICE_UNAVAILABLE");
    expect(await devices()).toEqual([]);
  });
});

describe("DELETE /api/push/devices", () => {
  it("requires sign-in", async () => {
    const res = await request(app())
      .delete("/api/push/devices")
      .send({ endpoint: subscription.endpoint });

    expect(res.status).toBe(401);
  });

  it("removes this device only", async () => {
    const alice = await createUser("alice");
    signIn(alice);
    const laptop = {
      ...subscription,
      endpoint: `${subscription.endpoint}-laptop`,
    };
    await request(app()).put("/api/push/devices").send(subscription);
    await request(app()).put("/api/push/devices").send(laptop);

    const res = await request(app())
      .delete("/api/push/devices")
      .send({ endpoint: subscription.endpoint });

    expect(res.status).toBe(200);
    expect((await devices()).map((d) => d.endpoint)).toEqual([laptop.endpoint]);
  });

  it("leaves a device bound to another account alone", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    signIn(alice);
    await request(app()).put("/api/push/devices").send(subscription);

    signIn(bob);
    const res = await request(app())
      .delete("/api/push/devices")
      .send({ endpoint: subscription.endpoint });

    expect(res.status).toBe(200);
    expect(await devices()).toEqual([
      expect.objectContaining({ user_id: alice.id }),
    ]);
  });

  it("rejects a request without an endpoint as INVALID_REQUEST", async () => {
    signIn(await createUser("alice"));

    const res = await request(app()).delete("/api/push/devices").send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
  });
});

describe("/api/push/preferences", () => {
  const defaults = {
    messages: true,
    weaves: true,
    comments: true,
    likes: false,
    orders: true,
    organisation: true,
  };

  it("requires sign-in", async () => {
    expect((await request(app()).get("/api/push/preferences")).status).toBe(
      401,
    );
    const res = await request(app())
      .patch("/api/push/preferences")
      .send({ likes: true });
    expect(res.status).toBe(401);
  });

  it("returns the defaults when nothing is stored, even with Push not configured", async () => {
    for (const key of Object.keys(VAPID)) delete process.env[key];
    signIn(await createUser("alice"));

    const res = await request(app()).get("/api/push/preferences");

    expect(res.status).toBe(200);
    expect(res.body).toEqual(defaults);
  });

  it("changes only the categories sent, for the signed-in account", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    signIn(alice);

    const res = await request(app())
      .patch("/api/push/preferences")
      .send({ likes: true, weaves: false });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...defaults, likes: true, weaves: false });
    await request(app())
      .patch("/api/push/preferences")
      .send({ comments: false });
    expect((await request(app()).get("/api/push/preferences")).body).toEqual({
      ...defaults,
      likes: true,
      weaves: false,
      comments: false,
    });
    signIn(bob);
    expect((await request(app()).get("/api/push/preferences")).body).toEqual(
      defaults,
    );
  });

  it.each([
    ["an empty change", {}],
    ["system announcements", { system: false }],
    ["an unknown category", { likes: true, sms: true }],
    ["a non-boolean", { likes: "yes" }],
  ])("refuses %s with INVALID_REQUEST", async (_case, body) => {
    signIn(await createUser("alice"));

    const res = await request(app()).patch("/api/push/preferences").send(body);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
    expect((await request(app()).get("/api/push/preferences")).body).toEqual(
      defaults,
    );
  });
});

describe("POST /api/push/devices/test", () => {
  it("requires sign-in", async () => {
    const res = await request(app())
      .post("/api/push/devices/test")
      .send({ endpoint: subscription.endpoint });

    expect(res.status).toBe(401);
    expect(enqueuePushDelivery).not.toHaveBeenCalled();
  });

  it("queues a test Push to this device only", async () => {
    const alice = await createUser("alice");
    signIn(alice);
    await request(app()).put("/api/push/devices").send(subscription);
    await request(app())
      .put("/api/push/devices")
      .send({ ...subscription, endpoint: `${subscription.endpoint}-laptop` });

    const res = await request(app())
      .post("/api/push/devices/test")
      .send({ endpoint: subscription.endpoint });

    expect(res.status).toBe(200);
    expect(jest.mocked(enqueuePushDelivery).mock.calls).toEqual([
      [{ kind: "test", userId: alice.id, endpoint: subscription.endpoint }],
    ]);
  });

  it("refuses a device of another account", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    signIn(alice);
    await request(app()).put("/api/push/devices").send(subscription);
    signIn(bob);

    const res = await request(app())
      .post("/api/push/devices/test")
      .send({ endpoint: subscription.endpoint });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("PUSH_DEVICE_NOT_FOUND");
    expect(enqueuePushDelivery).not.toHaveBeenCalled();
  });

  it("refuses a request without an endpoint", async () => {
    signIn(await createUser("alice"));

    const res = await request(app()).post("/api/push/devices/test").send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_REQUEST");
  });

  it("refuses with SERVICE_UNAVAILABLE when Push is not configured", async () => {
    const alice = await createUser("alice");
    signIn(alice);
    await request(app()).put("/api/push/devices").send(subscription);
    delete process.env.VAPID_PRIVATE_KEY;

    const res = await request(app())
      .post("/api/push/devices/test")
      .send({ endpoint: subscription.endpoint });

    expect(res.status).toBe(503);
    expect(enqueuePushDelivery).not.toHaveBeenCalled();
  });

  it("allows a few test Pushes a minute per account", async () => {
    // The limiter counts nothing while it is off, so the earlier tests left no hits
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    signIn(bob);
    await request(app()).put("/api/push/devices").send(subscription);
    signIn(alice);
    const aliceDevice = {
      ...subscription,
      endpoint: `${subscription.endpoint}-alice`,
    };
    await request(app()).put("/api/push/devices").send(aliceDevice);
    process.env.ENABLE_RATE_LIMIT_TEST = "true";
    const server = app();
    const send = (endpoint: string) =>
      request(server).post("/api/push/devices/test").send({ endpoint });

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await send(aliceDevice.endpoint)).status);
    }
    signIn(bob);
    const bobRes = await send(subscription.endpoint);

    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(bobRes.status).toBe(200);
    expect(enqueuePushDelivery).toHaveBeenCalledTimes(4);
  });
});

describe("GET /api/push/badge", () => {
  it("requires sign-in", async () => {
    const res = await request(app()).get("/api/push/badge");

    expect(res.status).toBe(401);
  });

  it("returns the signed-in user's unread Notifications plus unread conversations", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    for (const [recipient, isRead] of [
      [alice, 0],
      [alice, 0],
      [alice, 1],
      [bob, 0],
    ] as const) {
      await dbPool.execute(
        "INSERT INTO notifications (recipient_id, type, title, content, is_read) VALUES (?, 'SYSTEM', 't', 'c', ?)",
        [recipient.id, isRead],
      );
    }
    signIn(alice);

    const res = await request(app()).get("/api/push/badge");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ badge: 2 });
  });

  it("works when Push is not configured: the badge is the app's, not Push's", async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    signIn(await createUser("alice"));

    const res = await request(app()).get("/api/push/badge");

    expect(res.body).toEqual({ badge: 0 });
  });
});
