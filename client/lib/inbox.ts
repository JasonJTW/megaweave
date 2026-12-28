//* The signed-in user's Inbox: conversations, their messages, and Notifications. How each
//* live event changes what SWR has cached is written here as pure functions; hooks/useChat,
//* NotificationContext and SocketContext connect them to the socket and the API.
//* The app follows the same rules: mobile/src/lib/chat.tsx, mobile/src/lib/notifications.ts
import type { Cache, ScopedMutator } from "swr";
import type { Conversation, Message } from "@/app/types/schema";
import type { NotificationType } from "@/utils/notificationText";
import type { ApiPath } from "./api";

export interface NotificationItem {
  id: number;
  type: NotificationType;
  title: string;
  content: string;
  params?: Record<string, unknown> | null;
  link?: string;
  is_read: boolean;
  created_at: string;
  sender_name?: string;
  sender_avatar?: string;
}

export interface ConversationList {
  conversations: Conversation[];
}

export interface MessagePage {
  /** Newest first. */
  messages: Message[];
  hasMore: boolean;
  conversation?: Conversation;
  /**
   * The newest message of the last fetch: from the oldest one here up to it, none is missing.
   * Newer ones came over the socket or were sent from here, perhaps with some missed between.
   */
  completeTo?: number;
}

export interface NotificationList {
  notifications: NotificationItem[];
  unreadCount: number;
}

export const CONVERSATIONS_KEY = "/api/messages/conversations" as const;
export const NOTIFICATIONS_KEY = "/api/notifications" as const;
export const chatKey = (conversationId: number): ApiPath =>
  `${CONVERSATIONS_KEY}/${conversationId}`;

/**
 * The keys the socket keeps current. Events sent while it was away are lost, so a reconnect
 * fetches these again.
 */
export function isLiveKey(key: unknown): boolean {
  return (
    typeof key === "string" &&
    /^\/api\/(messages\/conversations|notifications|weaves|me)([/?]|$)/.test(
      key,
    )
  );
}

/**
 * Changes a cached response in place. SWR drops a request in flight when its key is mutated,
 * so when one is running (or nothing is cached yet, or `change` returns null) the key is
 * fetched again instead of losing what that request would have brought.
 */
export function updateCached<T>(
  { cache, mutate }: { cache: Cache; mutate: ScopedMutator },
  key: string,
  change: (current: T) => T | null,
): void {
  const state = cache.get(key);
  const current = state?.data as T | undefined;
  const next = current === undefined ? null : change(current);
  if (next === null) void mutate(key);
  else void mutate(key, next, { revalidate: Boolean(state?.isValidating) });
}

/** Null for a conversation someone just started: only the server knows who it is with. */
export const withLatestMessage =
  (message: Message, isRead: boolean) =>
  ({ conversations }: ConversationList): ConversationList | null => {
    const known = conversations.find(
      (c) => Number(c.id) === Number(message.conversation_id),
    );
    if (!known) return null;
    // A list fetched just before this event came already counts the message
    if (Number(message.id) <= Number(known.last_message_id ?? 0)) {
      return { conversations };
    }
    const updated: Conversation = {
      ...known,
      last_message_id: Number(message.id),
      last_message_content: message.content,
      last_message_attachment_count: message.attachments?.length ?? 0,
      last_message_at: message.created_at,
      unread_count: isRead ? 0 : Number(known.unread_count || 0) + 1,
    };
    return {
      conversations: [updated, ...conversations.filter((c) => c !== known)],
    };
  };

export const withConversationRead =
  (conversationId: number) =>
  ({ conversations }: ConversationList): ConversationList => ({
    conversations: conversations.map((c) =>
      Number(c.id) === Number(conversationId) ? { ...c, unread_count: 0 } : c,
    ),
  });

const isTemp = (message: Message) => String(message.id).startsWith("temp-");

/** Newest first, messages on their way on top, each id once (the first one given wins). */
function sorted(messages: Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (const message of messages) {
    const id = String(message.id);
    if (!byId.has(id)) byId.set(id, message);
  }
  const rank = (m: Message) =>
    isTemp(m) ? Number.MAX_SAFE_INTEGER : Number(m.id);
  return [...byId.values()].sort((a, b) => rank(b) - rank(a));
}

/**
 * Puts one message in its place, unless the page already has it. One older than everything here
 * (its request was slow, and a refetch replaced the history meanwhile) belongs to a page not
 * loaded yet: it comes with that page, and adding it now would skip what is in between.
 */
function withAdded(page: MessagePage, message: Message): MessagePage {
  const oldestId = page.hasMore ? oldestMessageId(page) : undefined;
  return oldestId !== undefined && Number(message.id) < Number(oldestId)
    ? page
    : { ...page, messages: sorted([...page.messages, message]) };
}

/** A message from the socket. My own takes the place of the one shown while it was sent. */
export const withMessage =
  (message: Message) =>
  (page: MessagePage): MessagePage => {
    const temp = page.messages.find(
      (m) =>
        isTemp(m) &&
        m.content === message.content &&
        m.sender_public_id === message.sender_public_id,
    );
    return withAdded(
      { ...page, messages: page.messages.filter((m) => m !== temp) },
      message,
    );
  };

/** Swaps the message with `id` (one being sent) for `sent`, or takes it out. */
export const withSent =
  (id: Message["id"], sent?: Message) =>
  (page: MessagePage): MessagePage => {
    const rest = {
      ...page,
      messages: page.messages.filter((m) => m.id !== id),
    };
    // The socket may have brought it first, perhaps already read: that one stays
    return sent ? withAdded(rest, sent) : rest;
  };

/** E.g. a "start weaving" message gaining its weave_id. */
export const withMessageChanged =
  (message: Message) =>
  (page: MessagePage): MessagePage => ({
    ...page,
    messages: page.messages.map((m) =>
      Number(m.id) === Number(message.id) ? { ...m, ...message } : m,
    ),
  });

/** Someone read the chat: the other side read mine, or I read theirs (here or elsewhere). */
export const withMessagesRead =
  (readerPublicId: string, myPublicId: string) =>
  (page: MessagePage): MessagePage => {
    const iRead = readerPublicId === myPublicId;
    return {
      ...page,
      messages: page.messages.map((m) =>
        (m.sender_public_id === myPublicId) !== iRead
          ? { ...m, is_read: true }
          : m,
      ),
    };
  };

/** The id of the oldest message on the page, to ask for what comes before it. */
export function oldestMessageId(page: MessagePage): Message["id"] | undefined {
  const oldest = page.messages[page.messages.length - 1];
  return oldest && !isTemp(oldest) ? oldest.id : undefined;
}

/**
 * Adds the page that was asked for before the message `beforeId`. A refetch may have replaced
 * the history meanwhile; when that message is no longer the oldest, the page would leave a
 * hole and is ignored, so the next scroll asks again.
 */
export const withOlderMessages =
  (beforeId: Message["id"], older: MessagePage) =>
  (page: MessagePage): MessagePage =>
    oldestMessageId(page) === beforeId
      ? {
          ...page,
          messages: sorted([...page.messages, ...older.messages]),
          hasMore: older.hasMore,
        }
      : page;

/**
 * A refetch brings only the newest page. Keeps the messages being sent, and the older pages
 * the user scrolled to when the new page reaches back to what was fetched before. Anything in
 * between may have been missed while the socket was away, whatever live or sent messages the
 * cache holds by then, so otherwise the older pages go and are loaded again on demand.
 */
export function keepOlder(
  fresh: MessagePage,
  cached: MessagePage | undefined,
): MessagePage {
  const pending = cached?.messages.filter(isTemp) ?? [];
  const oldest = fresh.messages[fresh.messages.length - 1];
  if (!oldest) return { ...fresh, messages: pending };
  const page: MessagePage = {
    ...fresh,
    messages: [...pending, ...fresh.messages],
    completeTo: Number(fresh.messages[0].id),
  };
  if (!cached || Number(oldest.id) > (cached.completeTo ?? 0)) return page;

  // Reading covers everything before it too
  const readSenders = new Set(
    fresh.messages.filter((m) => m.is_read).map((m) => m.sender_public_id),
  );
  const older = cached.messages
    .filter((m) => !isTemp(m) && Number(m.id) < Number(oldest.id))
    .map((m) =>
      readSenders.has(m.sender_public_id) ? { ...m, is_read: true } : m,
    );
  return {
    ...page,
    messages: [...page.messages, ...older],
    hasMore: older.length > 0 ? cached.hasMore : fresh.hasMore,
  };
}

export const withNotification =
  (item: NotificationItem) =>
  (list: NotificationList): NotificationList =>
    list.notifications.some((n) => n.id === item.id)
      ? list
      : {
          notifications: [item, ...list.notifications],
          unreadCount: list.unreadCount + 1,
        };

export const withNotificationRead =
  (id: number) =>
  (list: NotificationList): NotificationList =>
    list.notifications.some((n) => n.id === id && !n.is_read)
      ? {
          notifications: list.notifications.map((n) =>
            n.id === id ? { ...n, is_read: true } : n,
          ),
          unreadCount: Math.max(0, list.unreadCount - 1),
        }
      : list;

export const withAllNotificationsRead = (
  list: NotificationList,
): NotificationList => ({
  notifications: list.notifications.map((n) => ({ ...n, is_read: true })),
  unreadCount: 0,
});
