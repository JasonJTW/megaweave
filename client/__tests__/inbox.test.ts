import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isLiveKey,
  keepOlder,
  updateCached,
  withAllNotificationsRead,
  withConversationRead,
  withLatestMessage,
  withMessage,
  withMessageChanged,
  withMessagesRead,
  withNotification,
  withNotificationRead,
  withOlderMessages,
  withSent,
  type ConversationList,
  type MessagePage,
  type NotificationItem,
  type NotificationList,
} from "../lib/inbox";
import type { Conversation, Message } from "../app/types/schema";

const ME = "me";
const BEA = "bea";

const message = (
  id: Message["id"],
  sender = BEA,
  extra: Partial<Message> = {},
): Message => ({
  id,
  conversation_id: 1,
  sender_public_id: sender,
  content: `message ${id}`,
  is_read: false,
  created_at: "2026-12-24T01:00:00.000Z",
  ...extra,
});

const conversation = (id: number, extra: Partial<Conversation> = {}) =>
  ({
    id,
    other_public_id: BEA,
    other_username: "Bea",
    last_message_id: 10,
    unread_count: 0,
    ...extra,
  }) as Conversation;

const page = (messages: Message[], hasMore = false): MessagePage => ({
  messages,
  hasMore,
});
const ids = (p: MessagePage) => p.messages.map((m) => m.id);

describe("updateCached", () => {
  //* SWR's cache and `mutate`, recording what would be fetched again
  function swr(state?: { data?: unknown; isValidating?: boolean }) {
    const calls: { data: unknown; refetches: boolean }[] = [];
    return {
      calls,
      cache: { get: () => state } as never,
      mutate: ((...args: [string, unknown?, { revalidate?: boolean }?]) => {
        calls.push({
          data: args[1],
          refetches: args.length === 1 || args[2]?.revalidate === true,
        });
        return Promise.resolve();
      }) as never,
    };
  }

  it("changes what is cached without a request", () => {
    const cached = swr({ data: 1 });
    updateCached<number>(cached, "/key", (n) => n + 1);
    assert.deepEqual(cached.calls, [{ data: 2, refetches: false }]);
  });

  it("fetches again when the change interrupts a request", () => {
    const cached = swr({ data: 1, isValidating: true });
    updateCached<number>(cached, "/key", (n) => n + 1);
    assert.deepEqual(cached.calls, [{ data: 2, refetches: true }]);
  });

  it("makes nothing up when nothing is cached", () => {
    for (const cached of [swr(), swr({ isValidating: true })]) {
      updateCached<number>(cached, "/key", () => assert.fail("no data"));
      assert.deepEqual(cached.calls, [{ data: undefined, refetches: true }]);
    }
  });

  it("fetches again when the change needs the server", () => {
    const cached = swr({ data: 1 });
    updateCached<number>(cached, "/key", () => null);
    assert.deepEqual(cached.calls, [{ data: undefined, refetches: true }]);
  });
});

describe("a new message in the conversation list", () => {
  const list: ConversationList = {
    conversations: [
      conversation(2),
      conversation(1, { unread_count: 1 }),
      conversation(3),
    ],
  };

  it("moves its conversation to the top and counts it", () => {
    const next = withLatestMessage(message(11), false)(list)!;

    assert.deepEqual(
      next.conversations.map((c) => c.id),
      [1, 2, 3],
    );
    assert.equal(next.conversations[0].unread_count, 2);
    assert.equal(next.conversations[0].last_message_content, "message 11");
  });

  it("clears the count when the user is reading it", () => {
    const next = withLatestMessage(message(11), true)(list)!;
    assert.equal(next.conversations[0].unread_count, 0);
  });

  it("is not counted twice when the list was fetched after it was sent", () => {
    assert.deepEqual(withLatestMessage(message(10), false)(list), list);
  });

  it("asks the server about a conversation it does not know", () => {
    const stranger = message(11, "stranger", { conversation_id: 9 });
    assert.equal(withLatestMessage(stranger, false)(list), null);
  });

  it("clears only the conversation that was read", () => {
    const next = withConversationRead(1)({
      conversations: [
        conversation(1, { unread_count: 2 }),
        conversation(2, { unread_count: 3 }),
      ],
    });
    assert.deepEqual(
      next.conversations.map((c) => c.unread_count),
      [0, 3],
    );
  });
});

describe("an open chat", () => {
  it("adds a message once, newest first", () => {
    const once = withMessage(message(12))(page([message(11), message(10)]));
    assert.deepEqual(ids(once), [12, 11, 10]);
    assert.deepEqual(ids(withMessage(message(12))(once)), [12, 11, 10]);
  });

  it("puts my message in the place of the one shown while it was sent", () => {
    const temp = message("temp-1", ME, { content: "hi" });
    const sent = message(12, ME, { content: "hi" });
    const shown = withSent(temp.id, temp)(page([message(11)]));
    assert.deepEqual(ids(shown), ["temp-1", 11]);

    // Whichever comes first, the socket or the response, it is there once
    assert.deepEqual(ids(withSent(temp.id, sent)(shown)), [12, 11]);
    const bySocket = withMessage({ ...sent, is_read: true })(shown);
    const both = withSent(temp.id, sent)(bySocket);
    assert.deepEqual(ids(both), [12, 11]);
    assert.equal(both.messages[0].is_read, true);
  });

  it("takes back a message that could not be sent", () => {
    const temp = message("temp-1", ME);
    assert.deepEqual(ids(withSent(temp.id)(page([temp, message(11)]))), [11]);
  });

  it("marks the right side read", () => {
    const chat = page([message(12, ME), message(11, BEA)]);
    const readBy = (reader: string) =>
      withMessagesRead(reader, ME)(chat).messages.map((m) => m.is_read);

    assert.deepEqual(readBy(BEA), [true, false]);
    assert.deepEqual(readBy(ME), [false, true]);
  });

  it("changes a message in place", () => {
    const next = withMessageChanged(
      message(11, BEA, { metadata: { weave_id: 5 } }),
    )(page([message(12), message(11)]));
    assert.deepEqual(next.messages[1].metadata, { weave_id: 5 });
    assert.deepEqual(ids(next), [12, 11]);
  });

  it("appends older pages", () => {
    const next = withOlderMessages(
      10,
      page([message(9)], true),
    )(page([message(11), message(10)], true));
    assert.deepEqual(ids(next), [11, 10, 9]);
    assert.equal(next.hasMore, true);
  });

  // Consecutive messages, newest first, as one fetch brings them
  const range = (newest: number, oldest: number) =>
    Array.from({ length: newest - oldest + 1 }, (_, i) => message(newest - i));
  const fetched = (newest: number, oldest: number, hasMore: boolean) =>
    page(range(newest, oldest), hasMore);

  it("keeps the older pages and messages on their way over a refetch", () => {
    const first = keepOlder(fetched(30, 11, true), undefined);
    const scrolled = withOlderMessages(11, fetched(10, 1, false))(first);
    const temp = message("temp-1", ME);
    const live = withMessage(message(31))(withSent(temp.id, temp)(scrolled));

    const next = keepOlder(fetched(31, 12, true), live);

    assert.deepEqual(ids(next), ["temp-1", ...ids(page(range(31, 1)))]);
    assert.equal(next.hasMore, false);
  });

  it("drops the older pages when messages may be missing before the new one", () => {
    // 20 to 1 are all there was. 21 to 31 were missed while the socket was away; whether
    // the newer ones then came live or were sent from here, they say nothing about those
    const first = keepOlder(fetched(20, 1, false), undefined);
    const inOrder = range(51, 32).reverse();
    const live = inOrder.reduce((p, m) => withMessage(m)(p), first);
    const sent = inOrder.reduce(
      (p, m) => withSent("temp-1", { ...m, sender_public_id: ME })(p),
      first,
    );

    for (const cached of [first, live, sent, withMessage(message(51))(first)]) {
      const next = keepOlder(fetched(51, 32, true), cached);
      assert.deepEqual(ids(next), ids(page(range(51, 32))));
      assert.equal(next.hasMore, true);
      // And the next refetch does not bring the hole back
      const again = keepOlder(fetched(52, 33, true), next);
      assert.deepEqual(ids(again), ids(page(range(52, 32))));
      assert.equal(again.hasMore, true);
    }
  });

  it("ignores an older page that arrives after a refetch replaced the history", () => {
    // Asked for what comes before 21; meanwhile a reconnect brought 61 to 42
    const first = keepOlder(fetched(40, 21, true), undefined);
    const refetched = keepOlder(fetched(61, 42, true), first);

    const next = withOlderMessages(21, fetched(20, 1, false))(refetched);

    assert.deepEqual(ids(next), ids(page(range(61, 42))));
    assert.equal(next.hasMore, true);
  });

  it("leaves a late message to the older page it belongs to", () => {
    // Message 3 was sent before a reconnect brought 24 to 5; its answer comes only now
    const temp = message("temp-1", ME);
    const refetched = keepOlder(
      fetched(24, 5, true),
      withSent(temp.id, temp)(page([message(2)])),
    );
    const late = message(3, ME);

    for (const next of [
      withSent(temp.id, late)(refetched),
      withMessage({ ...late, content: temp.content })(refetched),
    ]) {
      assert.deepEqual(ids(next), ids(page(range(24, 5))));
      const scrolled = withOlderMessages(5, fetched(4, 1, false))(next);
      assert.deepEqual(ids(scrolled), ids(page(range(24, 1))));
    }
  });

  it("handles a chat without messages", () => {
    const temp = message("temp-1", ME);
    const empty = keepOlder(page([]), undefined);
    assert.deepEqual(ids(empty), []);
    const sending = withSent(temp.id, temp)(empty);
    assert.deepEqual(ids(keepOlder(page([]), sending)), ["temp-1"]);
    assert.deepEqual(ids(keepOlder(fetched(2, 1, false), empty)), [2, 1]);
  });
});

describe("notifications", () => {
  const item = (id: number, is_read = false) =>
    ({ id, type: "LIKE", is_read }) as unknown as NotificationItem;
  const list: NotificationList = {
    notifications: [item(2), item(1, true)],
    unreadCount: 4,
  };

  it("puts a new one first and counts it, once", () => {
    const next = withNotification(item(3))(list);
    assert.deepEqual(
      next.notifications.map((n) => n.id),
      [3, 2, 1],
    );
    assert.equal(next.unreadCount, 5);
    assert.equal(withNotification(item(3))(next), next);
  });

  it("counts down only for one that was unread", () => {
    const next = withNotificationRead(2)(list);
    assert.equal(next.unreadCount, 3);
    assert.equal(withNotificationRead(2)(next).unreadCount, 3);
    assert.equal(withNotificationRead(1)(list).unreadCount, 4);
  });

  it("can all be read at once", () => {
    const next = withAllNotificationsRead(list);
    assert.equal(next.unreadCount, 0);
    assert.ok(next.notifications.every((n) => n.is_read));
  });
});

describe("the keys fetched again after a reconnect", () => {
  for (const key of [
    "/api/messages/conversations",
    "/api/messages/conversations/7",
    "/api/notifications",
    "/api/weaves/3",
    "/api/me",
  ]) {
    it(`include ${key}`, () => assert.ok(isLiveKey(key)));
  }
  for (const key of ["/api/currentUser", "/api/posts/feed?page=1", null]) {
    it(`leave out ${key}`, () => assert.ok(!isLiveKey(key)));
  }
});
