import {
  chatDayLabel,
  handoverNotice,
  isSameChatDay,
  parseDate,
  profilePublicId,
  weaveStart,
} from "@/lib/chat-message";

describe("days in Taipei", () => {
  // 00:30 on 22 December in Taipei, still the 21st in UTC.
  const now = new Date("2026-12-21T16:30:00Z");

  it.each([
    ["2026-12-21T16:05:00Z", "today"],
    ["2026-12-21T15:59:00Z", "yesterday"],
    ["2026-12-20T16:00:00Z", "yesterday"],
    ["2026-12-20T15:59:00Z", "date"],
  ])("%s is %s", (sent, label) => {
    expect(chatDayLabel(new Date(sent), now)).toBe(label);
  });

  it("separates messages at midnight, Taipei time", () => {
    const before = new Date("2026-12-21T15:59:00Z");
    expect(isSameChatDay(before, new Date("2026-12-21T16:00:00Z"))).toBe(false);
    expect(isSameChatDay(before, new Date("2026-12-20T16:00:00Z"))).toBe(true);
  });

  it("reads a timestamp without a zone as UTC", () => {
    expect(parseDate("2026-12-21T16:00:00").toISOString()).toBe(
      "2026-12-21T16:00:00.000Z",
    );
  });
});

describe("handoverNotice", () => {
  const message = {
    message_type: "system_handover",
    sender_public_id: "org-conv:2003",
    metadata: JSON.stringify({
      handover: "moved_out",
      item_title: "27 吋螢幕",
      other_conversation_id: 3007,
    }),
  };

  it("points the requester to the other conversation", () => {
    expect(handoverNotice(message, "me")).toEqual({
      kind: "movedOut",
      title: "27 吋螢幕",
      otherConversationId: 3007,
    });
  });

  it("gives the contact who wrote it no link", () => {
    expect(handoverNotice(message, "org-conv:2003")).toMatchObject({
      otherConversationId: null,
    });
  });

  it("ignores other messages and broken metadata", () => {
    expect(handoverNotice({ ...message, message_type: "text" }, "me")).toBe(
      null,
    );
    expect(handoverNotice({ ...message, metadata: "{" }, "me")).toBe(null);
  });
});

describe("weaveStart", () => {
  const start = (metadata: Record<string, unknown>, me = "me") =>
    weaveStart({ message_type: "system_start_weaving", metadata }, me);
  const lamp = { item_id: 7, item_title: "Lamp", post_author_public_id: "ann" };

  it.each([
    ["share", "ann", "give", "giver"],
    ["share", "bob", "request", "receiver"],
    ["commons", "ann", "give", "giver"],
    ["wish", "ann", "request", "receiver"],
    ["wish", "bob", "offer", "giver"],
  ])("on a %s, %s sees %s", (post_type, me, role, fallbackRole) => {
    expect(start({ ...lamp, post_type }, me)).toMatchObject({
      banner: { role, itemTitle: "Lamp" },
      fallbackRole,
    });
  });

  it("has no role for a message without a post type", () => {
    expect(start(lamp)).toMatchObject({
      banner: { role: "other" },
      fallbackRole: undefined,
    });
  });

  it.each([{ item_title: "All" }, { item_title: "" }, { item_id: "all" }])(
    "covers the whole post with %j",
    (item) => {
      expect(start({ ...lamp, ...item })?.banner.itemTitle).toBe(null);
    },
  );
});

it("opens no profile for an organisation's contact token", () => {
  expect(profilePublicId("org-conv:12")).toBe(null);
  expect(profilePublicId("abc")).toBe("abc");
});
