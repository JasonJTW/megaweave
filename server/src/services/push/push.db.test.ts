/**
 * The Push module through its interface, against real MySQL (ADR 0011), with a
 * recording sender in place of the push services.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import dbPool from "../../utils/db";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import { createUser, type TestUser } from "../../testUtils/db/fixtures";
import { messageService } from "../../utils/messageService";
import {
  appBadgeCount,
  deliverPush,
  ownsPushDevice,
  PUSH_CATEGORIES,
  pushPreferences,
  PushSendError,
  registerPushDevice,
  updatePushPreferences,
  removePushDevice,
  type PushSender,
  type PushSource,
  type PushSubscriptionKeys,
} from ".";

beforeEach(async () => {
  await resetDb();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

interface Sent {
  endpoint: string;
  keys: PushSubscriptionKeys["keys"];
  payload: { title: string; body: string; url: string; badge: number };
}

/** Records what would reach each device; `fail` maps an endpoint to the push service's answer */
function recordingSender(fail: Record<string, number | null> = {}) {
  const sent: Sent[] = [];
  const sender: PushSender = {
    async send(subscription, payload) {
      if (subscription.endpoint in fail) {
        throw new PushSendError("refused", fail[subscription.endpoint]);
      }
      sent.push({ ...subscription, payload: JSON.parse(payload) });
    },
  };
  return { sender, sent };
}

let deviceCount = 0;
function subscription(): PushSubscriptionKeys {
  deviceCount += 1;
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/device-${deviceCount}`,
    keys: {
      p256dh: Buffer.alloc(65, deviceCount).toString("base64url"),
      auth: Buffer.alloc(16, deviceCount).toString("base64url"),
    },
  };
}

async function setLocale(user: TestUser, locale: "zh-TW" | "en") {
  await dbPool.execute("UPDATE users SET locale = ? WHERE id = ?", [
    locale,
    user.id,
  ]);
}

async function notify(
  recipient: TestUser,
  {
    type,
    params = null,
    title = "stored title",
    content = "stored content",
    link = null,
  }: {
    type: string;
    params?: Record<string, string> | null;
    title?: string;
    content?: string;
    link?: string | null;
  },
): Promise<number> {
  const [result] = await dbPool.execute<ResultSetHeader>(
    "INSERT INTO notifications (recipient_id, type, title, content, params, link) VALUES (?, ?, ?, ?, ?, ?)",
    [
      recipient.id,
      type,
      title,
      content,
      params ? JSON.stringify(params) : null,
      link,
    ],
  );
  return result.insertId;
}

async function deviceEndpoints(user: TestUser): Promise<string[]> {
  const [rows] = await dbPool.execute<RowDataPacket[]>(
    "SELECT endpoint FROM push_devices WHERE user_id = ? ORDER BY id",
    [user.id],
  );
  return rows.map((row) => row.endpoint as string);
}

const weaveParams = { actorName: "Alice", postTitle: "舊椅子" };

describe("deliverPush", () => {
  it("sends the Notification to every device of the recipient and no one else's", async () => {
    const bob = await createUser("bob");
    const carol = await createUser("carol");
    const phone = subscription();
    const laptop = subscription();
    await registerPushDevice(bob.id, phone, "iPhone");
    await registerPushDevice(bob.id, laptop, "Chrome");
    await registerPushDevice(carol.id, subscription(), null);
    const id = await notify(bob, {
      type: "WEAVE_REQUESTED",
      params: weaveParams,
      link: "/item/abc",
    });
    const { sender, sent } = recordingSender();

    const result = await deliverPush(
      { kind: "notification", notificationId: id },
      { sender },
    );

    expect(result).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(sent.map((s) => s.endpoint).sort()).toEqual(
      [phone.endpoint, laptop.endpoint].sort(),
    );
    expect(sent.find((s) => s.endpoint === phone.endpoint)?.keys).toEqual(
      phone.keys,
    );
    for (const push of sent) {
      expect(push.payload).toEqual({
        title: "新的交織請求",
        body: "Alice 對「舊椅子」送出交織請求",
        url: "/item/abc",
        badge: 1,
      });
    }
  });

  it("renders the text and the link in the recipient's account language", async () => {
    const bob = await createUser("bob");
    await setLocale(bob, "en");
    await registerPushDevice(bob.id, subscription(), null);
    const id = await notify(bob, {
      type: "COMMENT",
      params: weaveParams,
      link: "/item/abc#comment-7",
    });
    const { sender, sent } = recordingSender();

    await deliverPush({ kind: "notification", notificationId: id }, { sender });

    expect(sent[0].payload).toEqual({
      title: "New Comment",
      body: 'Alice commented on your post "舊椅子"',
      url: "/en/item/abc#comment-7",
      badge: 1,
    });
  });

  it.each([
    [
      "zh-TW",
      "LIKE",
      weaveParams,
      "新的按讚",
      "Alice 對您的貼文「舊椅子」按讚",
    ],
    ["en", "LIKE", weaveParams, "New Like", 'Alice liked your post "舊椅子"'],
    ["zh-TW", "COMMENT_REPLY", weaveParams, "新的回覆", "Alice 回覆了您的留言"],
    [
      "en",
      "WEAVE_APPROVED",
      weaveParams,
      "Weave Request Approved",
      'Alice approved your weave request for "舊椅子"',
    ],
    [
      "zh-TW",
      "WEAVE_DECLINED",
      weaveParams,
      "交織請求已婉拒",
      "Alice 婉拒了您對「舊椅子」的交織請求",
    ],
    [
      "en",
      "WEAVE_WITHDRAWN",
      weaveParams,
      "Weave Request Withdrawn",
      'Alice withdrew their weave request for "舊椅子"',
    ],
    [
      "zh-TW",
      "WEAVE_CANCELLED",
      weaveParams,
      "交織已取消",
      "Alice 取消了「舊椅子」的交織",
    ],
    [
      "en",
      "WEAVE_CONFIRMED",
      weaveParams,
      "Weave Confirmed",
      'Alice confirmed the weave for "舊椅子". Waiting for your confirmation.',
    ],
    [
      "zh-TW",
      "WEAVE_COMPLETED",
      { postTitle: "舊椅子" },
      "交織成功",
      "「舊椅子」的交織成功了！",
    ],
    [
      "en",
      "ORG_HANDOVER",
      { unitName: "IT", itemCount: "3", weaveCount: "1" },
      "Items handed over to you",
      "You took over 3 items and 1 open requests of IT",
    ],
  ] as const)(
    "renders %s %s like the in-app Notification",
    async (locale, type, params, title, body) => {
      const bob = await createUser("bob");
      await setLocale(bob, locale);
      await registerPushDevice(bob.id, subscription(), null);
      await updatePushPreferences(bob.id, { likes: true }); // Off by default
      const id = await notify(bob, { type, params: { ...params } });
      const { sender, sent } = recordingSender();

      await deliverPush(
        { kind: "notification", notificationId: id },
        { sender },
      );

      expect(sent[0].payload).toMatchObject({ title, body });
    },
  );

  it("shows an anonymous organisation actor in the recipient's language", async () => {
    const bob = await createUser("bob");
    await registerPushDevice(bob.id, subscription(), null);
    const id = await notify(bob, {
      type: "WEAVE_APPROVED",
      params: { actorName: "org-anonymous", postTitle: "舊椅子" },
    });
    const { sender, sent } = recordingSender();

    await deliverPush({ kind: "notification", notificationId: id }, { sender });

    expect(sent[0].payload.body).toBe("匿名 同意了您對「舊椅子」的交織請求");
  });

  it.each([
    ["missing params", "LIKE", null],
    ["an incomplete param set", "LIKE", { actorName: "Alice" }],
    ["an empty param", "LIKE", { actorName: "", postTitle: "舊椅子" }],
    ["a text-only type", "ORDER_UPDATE", null],
    ["a system announcement", "SYSTEM", null],
  ] as const)(
    "falls back to the stored text for %s",
    async (_case, type, params) => {
      const bob = await createUser("bob");
      await setLocale(bob, "en");
      await registerPushDevice(bob.id, subscription(), null);
      await updatePushPreferences(bob.id, { likes: true }); // Off by default
      const id = await notify(bob, {
        type,
        params: params ? { ...params } : null,
        title: "叫車成功",
        content: "司機正在前往取件地點",
      });
      const { sender, sent } = recordingSender();

      await deliverPush(
        { kind: "notification", notificationId: id },
        { sender },
      );

      expect(sent[0].payload).toEqual({
        title: "叫車成功",
        body: "司機正在前往取件地點",
        url: "/en/notifications",
        badge: 1,
      });
    },
  );

  it("removes a device whose subscription is gone (404/410) and keeps one that failed otherwise", async () => {
    const bob = await createUser("bob");
    const expired = subscription();
    const unsubscribed = subscription();
    const flaky = subscription();
    const healthy = subscription();
    for (const device of [expired, unsubscribed, flaky, healthy]) {
      await registerPushDevice(bob.id, device, null);
    }
    const id = await notify(bob, { type: "SYSTEM" });
    const { sender, sent } = recordingSender({
      [expired.endpoint]: 404,
      [unsubscribed.endpoint]: 410,
      [flaky.endpoint]: 500,
    });

    const result = await deliverPush(
      { kind: "notification", notificationId: id },
      { sender },
    );

    expect(result).toEqual({ sent: 1, removed: 2, failed: 1 });
    expect(sent.map((s) => s.endpoint)).toEqual([healthy.endpoint]);
    expect(await deviceEndpoints(bob)).toEqual([
      flaky.endpoint,
      healthy.endpoint,
    ]);
  });

  it.each([
    ["404 Not Found", 404],
    ["410 Gone", 410],
  ])(
    "deletes the device the push service answers %s for and still delivers to the others",
    async (_answer, status) => {
      const bob = await createUser("bob");
      const expired = subscription();
      const healthy = subscription();
      await registerPushDevice(bob.id, expired, null);
      await registerPushDevice(bob.id, healthy, null);
      const id = await notify(bob, { type: "SYSTEM" });
      const { sender, sent } = recordingSender({ [expired.endpoint]: status });

      const result = await deliverPush(
        { kind: "notification", notificationId: id },
        { sender },
      );

      expect(result).toEqual({ sent: 1, removed: 1, failed: 0 });
      expect(sent.map((s) => s.endpoint)).toEqual([healthy.endpoint]);
      expect(await deviceEndpoints(bob)).toEqual([healthy.endpoint]);
    },
  );

  it.each([
    ["400 Bad Request", 400],
    ["413 Payload Too Large", 413],
    ["429 Too Many Requests", 429],
    ["500 Internal Server Error", 500],
    ["503 Service Unavailable", 503],
    ["a timeout or network error", null],
  ])(
    "keeps the device the push service failed with %s for, delivers to the others and sends to it next time",
    async (_answer, status) => {
      const bob = await createUser("bob");
      const flaky = subscription();
      const healthy = subscription();
      await registerPushDevice(bob.id, flaky, null);
      await registerPushDevice(bob.id, healthy, null);
      const first = await notify(bob, { type: "SYSTEM" });
      const failing = recordingSender({ [flaky.endpoint]: status });

      const result = await deliverPush(
        { kind: "notification", notificationId: first },
        { sender: failing.sender },
      );

      expect(result).toEqual({ sent: 1, removed: 0, failed: 1 });
      expect(failing.sent.map((s) => s.endpoint)).toEqual([healthy.endpoint]);
      expect(await deviceEndpoints(bob)).toEqual([
        flaky.endpoint,
        healthy.endpoint,
      ]);

      const next = await notify(bob, { type: "SYSTEM" });
      const recovered = recordingSender();
      await deliverPush(
        { kind: "notification", notificationId: next },
        { sender: recovered.sender },
      );
      expect(recovered.sent.map((s) => s.endpoint).sort()).toEqual(
        [flaky.endpoint, healthy.endpoint].sort(),
      );
    },
  );

  it("keeps a device when the sender fails with an unexpected error", async () => {
    const bob = await createUser("bob");
    const broken = subscription();
    const healthy = subscription();
    await registerPushDevice(bob.id, broken, null);
    await registerPushDevice(bob.id, healthy, null);
    const id = await notify(bob, { type: "SYSTEM" });
    const sent: string[] = [];
    const sender: PushSender = {
      async send(subscription) {
        if (subscription.endpoint === broken.endpoint) {
          throw new TypeError("unexpected");
        }
        sent.push(subscription.endpoint);
      },
    };

    const result = await deliverPush(
      { kind: "notification", notificationId: id },
      { sender },
    );

    expect(result).toEqual({ sent: 1, removed: 0, failed: 1 });
    expect(sent).toEqual([healthy.endpoint]);
    expect(await deviceEndpoints(bob)).toEqual([
      broken.endpoint,
      healthy.endpoint,
    ]);
  });

  it("does not retry the job when every device was gone", async () => {
    const bob = await createUser("bob");
    const expired = subscription();
    await registerPushDevice(bob.id, expired, null);
    const id = await notify(bob, { type: "SYSTEM" });
    const { sender } = recordingSender({ [expired.endpoint]: 410 });

    await expect(
      deliverPush({ kind: "notification", notificationId: id }, { sender }),
    ).resolves.toEqual({ sent: 0, removed: 1, failed: 0 });
    expect(await deviceEndpoints(bob)).toEqual([]);
  });

  it("throws so the job retries when no device accepted the Push", async () => {
    const bob = await createUser("bob");
    const down = subscription();
    await registerPushDevice(bob.id, down, null);
    const id = await notify(bob, { type: "SYSTEM" });
    const { sender } = recordingSender({ [down.endpoint]: null });

    await expect(
      deliverPush({ kind: "notification", notificationId: id }, { sender }),
    ).rejects.toThrow("every device");
    expect(await deviceEndpoints(bob)).toEqual([down.endpoint]);
  });

  it("sends nothing to a recipient without devices, or for a deleted Notification", async () => {
    const bob = await createUser("bob");
    const id = await notify(bob, { type: "SYSTEM" });
    const { sender, sent } = recordingSender();

    expect(
      await deliverPush(
        { kind: "notification", notificationId: id },
        { sender },
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(
      await deliverPush(
        { kind: "notification", notificationId: id + 1000 },
        { sender },
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sent).toEqual([]);
  });

  it("sends nothing when Push is not configured", async () => {
    const bob = await createUser("bob");
    await registerPushDevice(bob.id, subscription(), null);
    const id = await notify(bob, { type: "SYSTEM" });

    expect(
      await deliverPush(
        { kind: "notification", notificationId: id },
        { sender: null },
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 0 });
  });
});

describe("a test Push", () => {
  it("goes to this device only, in the user's language, opening Settings", async () => {
    const bob = await createUser("bob");
    const alice = await createUser("alice");
    const thisDevice = subscription();
    const otherDevice = subscription();
    const alicesDevice = subscription();
    await registerPushDevice(bob.id, thisDevice, null);
    await registerPushDevice(bob.id, otherDevice, null);
    await registerPushDevice(alice.id, alicesDevice, null);
    const { sender, sent } = recordingSender();

    const zh = await deliverPush(
      { kind: "test", userId: bob.id, endpoint: thisDevice.endpoint },
      { sender },
    );
    await setLocale(bob, "en");
    await deliverPush(
      { kind: "test", userId: bob.id, endpoint: thisDevice.endpoint },
      { sender },
    );

    expect(zh).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sent.map((s) => s.endpoint)).toEqual([
      thisDevice.endpoint,
      thisDevice.endpoint,
    ]);
    expect(sent[0].payload).toMatchObject({
      title: "測試通知",
      body: "這台裝置的推播運作正常",
      url: "/settings",
    });
    expect(sent[1].payload).toMatchObject({
      title: "Test notification",
      body: "Push is working on this device",
      url: "/en/settings",
    });
  });

  it("sends nothing to a device of another account", async () => {
    const bob = await createUser("bob");
    const alice = await createUser("alice");
    const alicesDevice = subscription();
    await registerPushDevice(alice.id, alicesDevice, null);
    const { sender, sent } = recordingSender();

    expect(
      await deliverPush(
        { kind: "test", userId: bob.id, endpoint: alicesDevice.endpoint },
        { sender },
      ),
    ).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sent).toEqual([]);
  });

  it("ignores Push Categories and writes no Notification", async () => {
    const bob = await createUser("bob");
    const device = subscription();
    await registerPushDevice(bob.id, device, null);
    await updatePushPreferences(
      bob.id,
      Object.fromEntries(PUSH_CATEGORIES.map((c) => [c, false])),
    );
    const { sender, sent } = recordingSender();

    await deliverPush(
      { kind: "test", userId: bob.id, endpoint: device.endpoint },
      { sender },
    );

    expect(sent).toHaveLength(1);
    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM notifications",
    );
    expect(Number(rows[0].n)).toBe(0);
  });

  it("removes the device when its subscription is gone", async () => {
    const bob = await createUser("bob");
    const gone = subscription();
    const other = subscription();
    await registerPushDevice(bob.id, gone, null);
    await registerPushDevice(bob.id, other, null);
    const { sender } = recordingSender({ [gone.endpoint]: 410 });

    expect(
      await deliverPush(
        { kind: "test", userId: bob.id, endpoint: gone.endpoint },
        { sender },
      ),
    ).toEqual({ sent: 0, removed: 1, failed: 0 });
    expect(await deviceEndpoints(bob)).toEqual([other.endpoint]);
  });
});

describe("ownsPushDevice", () => {
  it("is true only for a device of this account", async () => {
    const bob = await createUser("bob");
    const alice = await createUser("alice");
    const device = subscription();
    await registerPushDevice(alice.id, device, null);

    expect(await ownsPushDevice(alice.id, device.endpoint)).toBe(true);
    expect(await ownsPushDevice(bob.id, device.endpoint)).toBe(false);
    expect(await ownsPushDevice(alice.id, "https://fcm.googleapis.com/x")).toBe(
      false,
    );
  });
});

describe("the app icon badge in a Push", () => {
  async function message(from: TestUser, to: TestUser, content: string) {
    const conversationId = await messageService.getConversationId(
      from.id,
      to.id,
    );
    await messageService.createMessage(conversationId, from.id, content, []);
    return conversationId;
  }

  async function badgeOf(source: PushSource): Promise<unknown> {
    const { sender, sent } = recordingSender();
    await deliverPush(source, { sender });
    expect(sent).toHaveLength(1);
    return sent[0].payload.badge;
  }

  it("counts the recipient's unread Notifications plus unread conversations", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    const carol = await createUser("carol");
    const dave = await createUser("dave");
    await registerPushDevice(bob.id, subscription(), null);
    // Two unread Notifications and one read; carol's own does not count
    await notify(bob, { type: "SYSTEM" });
    await notify(bob, { type: "SYSTEM" });
    const read = await notify(bob, { type: "SYSTEM" });
    await dbPool.execute("UPDATE notifications SET is_read = 1 WHERE id = ?", [
      read,
    ]);
    await notify(carol, { type: "SYSTEM" });
    // One unread conversation however many messages it holds
    await message(alice, bob, "還在嗎？");
    await message(alice, bob, "我明天可以去拿");
    // A conversation bob read, and one where only bob wrote
    const withCarol = await message(carol, bob, "謝謝");
    await messageService.markConversationRead(withCarol, bob.id);
    await message(bob, dave, "你好");
    // The Notification being pushed is unread too
    const id = await notify(bob, { type: "SYSTEM" });

    expect(await badgeOf({ kind: "notification", notificationId: id })).toBe(
      3 + 1,
    );
    // The open app reads the same number
    expect(await appBadgeCount(bob.id)).toBe(3 + 1);
    expect(await appBadgeCount(dave.id)).toBe(1); // bob's message
    expect(await appBadgeCount(alice.id)).toBe(0); // only alice wrote
  });

  it("is counted when the Push is delivered, after what the user read", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    await registerPushDevice(bob.id, subscription(), null);
    const id = await notify(bob, { type: "SYSTEM" });
    await notify(bob, { type: "SYSTEM" });
    const conversationId = await message(alice, bob, "還在嗎？");
    expect(await badgeOf({ kind: "notification", notificationId: id })).toBe(3);

    await dbPool.execute(
      "UPDATE notifications SET is_read = 1 WHERE recipient_id = ?",
      [bob.id],
    );
    expect(await badgeOf({ kind: "notification", notificationId: id })).toBe(1);

    await messageService.markConversationRead(conversationId, bob.id);
    expect(await badgeOf({ kind: "notification", notificationId: id })).toBe(0);
  });

  it("counts the conversation of a message Push", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    await registerPushDevice(bob.id, subscription(), null);
    const conversationId = await messageService.getConversationId(
      alice.id,
      bob.id,
    );
    const sent = await messageService.createMessage(
      conversationId,
      alice.id,
      "還在嗎？",
      [],
    );

    expect(
      await badgeOf({
        kind: "message",
        messageId: sent.id,
        recipientId: bob.id,
      }),
    ).toBe(1);
  });
});

describe("Push Devices", () => {
  it("re-binds a device to the account that subscribes it last", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    const shared = subscription();
    await registerPushDevice(alice.id, shared, "shared phone");

    await registerPushDevice(bob.id, shared, "shared phone");

    expect(await deviceEndpoints(alice)).toEqual([]);
    expect(await deviceEndpoints(bob)).toEqual([shared.endpoint]);
    const aliceNotification = await notify(alice, { type: "SYSTEM" });
    const { sender, sent } = recordingSender();
    await deliverPush(
      { kind: "notification", notificationId: aliceNotification },
      { sender },
    );
    expect(sent).toEqual([]);
  });

  it("removes only this device, and only from the account that owns it", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");
    const phone = subscription();
    const laptop = subscription();
    await registerPushDevice(alice.id, phone, null);
    await registerPushDevice(alice.id, laptop, null);

    await removePushDevice(bob.id, phone.endpoint);
    expect(await deviceEndpoints(alice)).toEqual([
      phone.endpoint,
      laptop.endpoint,
    ]);

    await removePushDevice(alice.id, phone.endpoint);
    expect(await deviceEndpoints(alice)).toEqual([laptop.endpoint]);
  });
});

describe("Push Categories", () => {
  async function pushesFor(user: TestUser, type: string) {
    const id = await notify(user, { type, params: weaveParams });
    const { sender, sent } = recordingSender();
    await deliverPush({ kind: "notification", notificationId: id }, { sender });
    return sent.length;
  }

  async function notificationCount(user: TestUser): Promise<number> {
    const [rows] = await dbPool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM notifications WHERE recipient_id = ?",
      [user.id],
    );
    return Number(rows[0].n);
  }

  it("defaults to every category on except likes", async () => {
    const bob = await createUser("bob");

    expect(await pushPreferences(bob.id)).toEqual({
      messages: true,
      weaves: true,
      comments: true,
      likes: false,
      orders: true,
      organisation: true,
    });
  });

  it("sends no Push for likes by default and every other type", async () => {
    const bob = await createUser("bob");
    await registerPushDevice(bob.id, subscription(), null);

    expect(await pushesFor(bob, "LIKE")).toBe(0);
    for (const type of [
      "COMMENT",
      "COMMENT_REPLY",
      "WEAVE_REQUESTED",
      "WEAVE_COMPLETED",
      "ORDER_UPDATE",
      "ORG_HANDOVER",
      "SYSTEM",
    ]) {
      expect(await pushesFor(bob, type)).toBe(1);
    }
  });

  it("sends no Push for a category the user turned off, but keeps the Notification", async () => {
    const bob = await createUser("bob");
    await registerPushDevice(bob.id, subscription(), null);

    await updatePushPreferences(bob.id, {
      weaves: false,
      comments: false,
      orders: false,
      organisation: false,
      likes: true,
    });

    for (const type of [
      "WEAVE_REQUESTED",
      "WEAVE_DECLINED",
      "COMMENT",
      "COMMENT_REPLY",
      "ORDER_UPDATE",
      "ORG_HANDOVER",
    ]) {
      expect(await pushesFor(bob, type)).toBe(0);
    }
    expect(await pushesFor(bob, "LIKE")).toBe(1);
    expect(await notificationCount(bob)).toBe(7);
  });

  it("always sends system announcements", async () => {
    const bob = await createUser("bob");
    await registerPushDevice(bob.id, subscription(), null);
    await updatePushPreferences(bob.id, {
      messages: false,
      weaves: false,
      comments: false,
      likes: false,
      orders: false,
      organisation: false,
    });

    expect(await pushesFor(bob, "SYSTEM")).toBe(1);
  });

  it("keeps the categories a change leaves out, per account", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob");

    await updatePushPreferences(bob.id, { likes: true });
    expect(await updatePushPreferences(bob.id, { weaves: false })).toEqual({
      messages: true,
      weaves: false,
      comments: true,
      likes: true,
      orders: true,
      organisation: true,
    });
    expect(await pushPreferences(bob.id)).toMatchObject({
      likes: true,
      weaves: false,
    });
    expect(await pushPreferences(alice.id)).toMatchObject({
      likes: false,
      weaves: true,
    });
  });
});
