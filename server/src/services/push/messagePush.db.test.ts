/**
 * Private messages as Push, through the delivery interface against real MySQL (ADR 0011),
 * with a recording sender in place of the push services.
 */
import dbPool from "../../utils/db";
import { messageService } from "../../utils/messageService";
import { closeDatabase, resetDb } from "../../testUtils/db/reset";
import {
  addMember,
  createOrg,
  createUser,
  type TestOrg,
  type TestUser,
} from "../../testUtils/db/fixtures";
import {
  deliverPush,
  registerPushDevice,
  updatePushPreferences,
  type PushSender,
  type PushSubscriptionKeys,
} from ".";

beforeEach(async () => {
  await resetDb();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(closeDatabase);

interface Payload {
  title: string;
  body: string;
  url: string;
  badge: number;
}

function recordingSender() {
  const sent: Array<{ endpoint: string; payload: Payload }> = [];
  const sender: PushSender = {
    async send(subscription, payload) {
      sent.push({
        endpoint: subscription.endpoint,
        payload: JSON.parse(payload),
      });
    },
  };
  return { sender, sent };
}

let deviceCount = 0;
function subscription(): PushSubscriptionKeys {
  deviceCount += 1;
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/message-device-${deviceCount}`,
    keys: {
      p256dh: Buffer.alloc(65, deviceCount).toString("base64url"),
      auth: Buffer.alloc(16, deviceCount).toString("base64url"),
    },
  };
}

async function user(name: string, locale: "zh-TW" | "en" = "zh-TW") {
  const created = await createUser(name);
  await dbPool.execute("UPDATE users SET locale = ? WHERE id = ?", [
    locale,
    created.id,
  ]);
  await registerPushDevice(created.id, subscription(), null);
  return created;
}

async function send(
  from: TestUser,
  to: TestUser,
  content: string,
  {
    org,
    images = 0,
    type = "text",
  }: {
    org?: { orgId: number; orgUserId: number };
    images?: number;
    type?: string;
  } = {},
) {
  const conversationId = await messageService.getConversationId(
    from.id,
    to.id,
    org,
  );
  const message = await messageService.createMessage(
    conversationId,
    from.id,
    content,
    Array.from({ length: images }, (_, i) => ({
      url: `messages/${i}.webp`,
      type: "image" as const,
    })),
    type,
  );
  return { conversationId, messageId: message.id };
}

async function pushOf(
  messageId: number,
  recipient: TestUser,
): Promise<Payload[]> {
  const { sender, sent } = recordingSender();
  await deliverPush(
    { kind: "message", messageId, recipientId: recipient.id },
    { sender },
  );
  return sent.map((s) => s.payload);
}

async function setDisplay(org: TestOrg, display: string) {
  await dbPool.execute(
    "UPDATE organizations SET publisher_display = ? WHERE id = ?",
    [display, org.id],
  );
}

describe("deliverPush for a private message", () => {
  it("shows the sender and the message, and opens the conversation", async () => {
    const alice = await user("alice");
    const bob = await user("bob");
    const { conversationId, messageId } = await send(alice, bob, "還在嗎？");

    expect(await pushOf(messageId, bob)).toEqual([
      {
        title: "新訊息",
        body: "alice：還在嗎？",
        url: `/messages/${conversationId}`,
        badge: 1,
      },
    ]);
  });

  it("renders in the recipient's language", async () => {
    const alice = await user("alice");
    const bob = await user("bob", "en");
    const { conversationId, messageId } = await send(
      alice,
      bob,
      "Still there?",
    );

    expect(await pushOf(messageId, bob)).toEqual([
      {
        title: "New Message",
        body: "alice: Still there?",
        url: `/en/messages/${conversationId}`,
        badge: 1,
      },
    ]);
  });

  it("uses the sender's custom name, as the conversation does", async () => {
    const alice = await user("alice");
    const bob = await user("bob");
    await dbPool.execute(
      "INSERT INTO user_profiles (user_id, custom_name) VALUES (?, ?)",
      [alice.id, "小愛"],
    );
    const { messageId } = await send(alice, bob, "hi");

    expect((await pushOf(messageId, bob))[0].body).toBe("小愛：hi");
  });

  it("truncates a long message", async () => {
    const alice = await user("alice", "en");
    const bob = await user("bob", "en");
    const { messageId } = await send(alice, bob, "a".repeat(300));

    const [push] = await pushOf(messageId, bob);
    expect(push.body).toBe(`alice: ${"a".repeat(100)}…`);
  });

  it("does not cut an emoji in half", async () => {
    const alice = await user("alice", "en");
    const bob = await user("bob", "en");
    const { messageId } = await send(alice, bob, "😀".repeat(150));

    const [push] = await pushOf(messageId, bob);
    expect(push.body).toBe(`alice: ${"😀".repeat(100)}…`);
  });

  it.each([
    ["zh-TW", "alice 傳送了一張圖片"],
    ["en", "alice sent an image"],
  ] as const)(
    "says an image-only message sent an image (%s)",
    async (locale, body) => {
      const alice = await user("alice");
      const bob = await user("bob", locale);
      const { messageId } = await send(alice, bob, "", { images: 2 });

      expect((await pushOf(messageId, bob))[0].body).toBe(body);
    },
  );

  it("does not call a blank message without images an image", async () => {
    const alice = await user("alice", "en");
    const bob = await user("bob", "en");
    const { messageId } = await send(alice, bob, "   ");

    expect((await pushOf(messageId, bob))[0].body).toBe("alice: ");
  });

  it("sends nothing for a system message", async () => {
    const alice = await user("alice");
    const bob = await user("bob");
    const { messageId } = await send(alice, bob, "Start Weaving", {
      type: "system_start_weaving",
    });

    expect(await pushOf(messageId, bob)).toEqual([]);
  });

  it("sends nothing to the sender, or to someone outside the conversation", async () => {
    const alice = await user("alice");
    const bob = await user("bob");
    const carol = await user("carol");
    const { messageId } = await send(alice, bob, "hi");

    expect(await pushOf(messageId, alice)).toEqual([]);
    expect(await pushOf(messageId, carol)).toEqual([]);
  });

  it("sends nothing for a deleted message", async () => {
    const bob = await user("bob");
    expect(await pushOf(999999, bob)).toEqual([]);
  });

  describe("an organisation's contact writing to the public", () => {
    let org: TestOrg;
    let contact: TestUser;
    beforeEach(async () => {
      org = await createOrg("綠色協會");
      contact = await user("contact");
      await addMember(org, contact, { admin: true });
    });

    it.each(["org", "org_unit"])(
      "shows the organisation's name for the %s setting",
      async (display) => {
        await setDisplay(org, display);
        const visitor = await user("visitor");
        const { messageId } = await send(contact, visitor, "可以來拿", {
          org: { orgId: org.id, orgUserId: contact.id },
        });

        expect((await pushOf(messageId, visitor))[0].body).toBe(
          "綠色協會：可以來拿",
        );
      },
    );

    it.each([
      ["zh-TW", "匿名：可以來拿"],
      ["en", "Anonymous: 可以來拿"],
    ] as const)(
      "shows Anonymous in the recipient's language when the organisation is anonymous (%s)",
      async (locale, body) => {
        await setDisplay(org, "anonymous");
        const visitor = await user("visitor", locale);
        const { messageId } = await send(contact, visitor, "可以來拿", {
          org: { orgId: org.id, orgUserId: contact.id },
        });

        expect((await pushOf(messageId, visitor))[0].body).toBe(body);
      },
    );

    it("shows the real name to a colleague in the same organisation", async () => {
      await setDisplay(org, "anonymous");
      const colleague = await user("colleague");
      await addMember(org, colleague);
      const { messageId } = await send(contact, colleague, "可以來拿", {
        org: { orgId: org.id, orgUserId: contact.id },
      });

      expect((await pushOf(messageId, colleague))[0].body).toBe(
        "contact：可以來拿",
      );
    });

    it("shows the visitor's own name to the contact", async () => {
      const visitor = await user("visitor");
      const { messageId } = await send(visitor, contact, "請問還有嗎", {
        org: { orgId: org.id, orgUserId: contact.id },
      });

      expect((await pushOf(messageId, contact))[0].body).toBe(
        "visitor：請問還有嗎",
      );
    });
  });
});

describe("deliverPush for a private message and Push Categories", () => {
  it("sends nothing when the recipient turned messages off", async () => {
    const alice = await user("alice");
    const bob = await user("bob");
    await updatePushPreferences(bob.id, { messages: false });
    const { messageId } = await send(alice, bob, "還在嗎？");

    expect(await pushOf(messageId, bob)).toEqual([]);
  });

  it("follows the recipient's choice, not the sender's", async () => {
    const alice = await user("alice");
    const bob = await user("bob");
    await updatePushPreferences(alice.id, { messages: false });
    const { messageId } = await send(alice, bob, "還在嗎？");

    expect(await pushOf(messageId, bob)).toHaveLength(1);
  });
});
