import { useIsFocused } from "expo-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import useSWR, { useSWRConfig } from "swr";

import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useSocket } from "@/lib/socket";
import { invalidateAllWeaves, invalidateWeave } from "@/lib/weave";

// Conversations and their messages, live (the web's hooks/useChat.ts). `ChatLive`, mounted
// once, keeps every cached list and chat current; `useMessages` opens one chat and marks it
// read while the user is looking at it.

// Shapes from server/openapi.yaml (Conversation, Message, MessageAttachment)
export type Conversation = {
  id: number;
  last_message_at: string | null;
  other_public_id: string;
  other_username: string;
  other_avatar_url?: string | null;
  last_message_content?: string | null;
  last_message_attachment_count?: number;
  last_message_id?: number | null;
  unread_count: number;
};

export type Attachment = {
  id: number;
  file_url: string;
  file_type: "image" | "video" | "file";
};

export type Message = {
  /** `temp-<time>` while an optimistic message is on its way. */
  id: number | string;
  conversation_id: number;
  sender_public_id: string;
  content: string;
  is_read: boolean;
  message_type?: string;
  metadata?: Record<string, unknown> | string | null;
  created_at: string;
  attachments?: Attachment[];
};

type ConversationList = { conversations: Conversation[] };
type MessagePage = {
  /** Newest first. */
  messages: Message[];
  hasMore: boolean;
  conversation?: Conversation | null;
  /**
   * The newest message of the last fetch: from the oldest one here up to it, none is missing.
   * Newer ones came over the socket or were sent from here, perhaps with some missed between.
   */
  completeTo?: number;
};

const LIST_KEY = "/api/messages/conversations";
const chatKey = (id: number) => `${LIST_KEY}/${id}`;

function useMe() {
  const auth = useAuth();
  return auth.status === "signedIn" ? auth.user : null;
}

export function useConversations() {
  const signedIn = useMe() !== null;
  const { data, error, isLoading, mutate } = useSWR<ConversationList>(
    signedIn ? LIST_KEY : null,
  );
  return {
    conversations: data?.conversations ?? [],
    isLoading,
    /** Set only while there is nothing to show; a failed refresh keeps the old list. */
    error: data ? undefined : error,
    refresh: useCallback(() => mutate(), [mutate]),
  };
}

/** Unread messages in all conversations; 0 when signed out. */
export function useUnreadMessages(): number {
  const { conversations } = useConversations();
  return conversations.reduce((sum, c) => sum + Number(c.unread_count || 0), 0);
}

/** The id of the conversation with a person or an organisation's contact, new or not. */
export async function startConversation(
  recipientPublicId: string,
): Promise<number> {
  const { conversationId } = await apiPost<{ conversationId: number }>(
    "/api/messages/start",
    { recipient_public_id: recipientPublicId },
  );
  return conversationId;
}

/** The items a message is about: the server puts a "start weaving" message before it. */
export type WeaveIntent = {
  post_id: number;
  item_id: string;
  item_title: string;
};

// The chat on screen, so ChatLive does not count its new messages as unread.
let viewedConversationId: number | null = null;
const isAppActive = () => AppState.currentState === "active";

type MessagesRead = { conversation_id: number; reader_public_id: string };

/**
 * Applies the socket's events to the cached conversation list, chats and Weaves, and
 * refetches them on "connect" (events sent while the socket was away are lost). Mount it
 * once, for the whole app.
 */
export function ChatLive() {
  const me = useMe()?.public_id;
  const socket = useSocket();
  const { mutate } = useSWRConfig();
  const updateCached = useUpdateCached();
  // Holds the list in the cache whichever tab is open.
  useConversations();

  useEffect(() => {
    if (!socket || !me) return;

    const onNewMessage = (message: Message) => {
      const id = Number(message.conversation_id);
      // Sending reads everything before it, as on the server.
      const isRead =
        message.sender_public_id === me ||
        (viewedConversationId === id && isAppActive());
      updateCached(chatKey(id), addMessage(message));
      updateCached(LIST_KEY, moveToTop(message, isRead));
    };
    const onMessagesRead = (event: MessagesRead) => {
      const id = Number(event.conversation_id);
      // The reader is the other side, or me here or on another device.
      const iRead = event.reader_public_id === me;
      updateCached<MessagePage>(chatKey(id), (current) => ({
        ...current,
        messages: current.messages.map((m) =>
          (m.sender_public_id === me) !== iRead ? { ...m, is_read: true } : m,
        ),
      }));
      if (iRead) updateCached(LIST_KEY, clearUnread(id));
    };
    // E.g. a "start weaving" message gaining its weave_id.
    const onUpdateMessage = (message: Message) =>
      updateCached<MessagePage>(
        chatKey(Number(message.conversation_id)),
        (current) => ({
          ...current,
          messages: current.messages.map((m) =>
            Number(m.id) === Number(message.id) ? { ...m, ...message } : m,
          ),
        }),
      );
    const onWeaveStatus = ({ weaveId }: { weaveId: number }) =>
      void invalidateWeave(mutate, weaveId);
    const onConnect = () => {
      void mutate((key) => typeof key === "string" && key.startsWith(LIST_KEY));
      void invalidateAllWeaves(mutate);
    };

    socket.on("connect", onConnect);
    socket.on("new_message", onNewMessage);
    socket.on("messages_read", onMessagesRead);
    socket.on("update_message", onUpdateMessage);
    socket.on("weave_status_updated", onWeaveStatus);
    return () => {
      socket.off("connect", onConnect);
      socket.off("new_message", onNewMessage);
      socket.off("messages_read", onMessagesRead);
      socket.off("update_message", onUpdateMessage);
      socket.off("weave_status_updated", onWeaveStatus);
    };
  }, [socket, me, mutate, updateCached]);

  return null;
}

/**
 * One open chat: its messages (newest first), kept live by ChatLive, with older pages on demand. While its
 * screen is focused and the app is in the foreground it is marked as read. `send` shows the
 * message at once and rejects, after taking it back, when the server refuses it.
 */
export function useMessages(conversationId: number) {
  const me = useMe()?.public_id;
  const { cache } = useSWRConfig();
  const updateCached = useUpdateCached();
  const { conversations } = useConversations();
  const key = chatKey(conversationId);
  const { data, error, isLoading, mutate } = useSWR<MessagePage>(
    me ? key : null,
    async (path: string) =>
      keepOlder(
        await apiGet<MessagePage>(path),
        cache.get(path)?.data as MessagePage | undefined,
      ),
    // The socket brings new messages, and "connect" what it missed.
    { revalidateOnFocus: false },
  );
  const messages = useMemo(() => data?.messages ?? [], [data]);
  const conversation =
    conversations.find((c) => Number(c.id) === conversationId) ??
    data?.conversation ??
    undefined;

  useMarkRead(
    conversationId,
    messages.find((m) => m.sender_public_id !== me)?.id,
  );

  const loadingOlder = useRef(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  /** Resolves false when the request failed; the next scroll to the top retries. */
  const loadOlder = async (): Promise<boolean> => {
    const oldestId = data?.hasMore ? oldestMessageId(data) : undefined;
    if (oldestId === undefined || loadingOlder.current) return true;
    loadingOlder.current = true;
    setIsLoadingOlder(true);
    try {
      const older = await apiGet<MessagePage>(`${key}?before_id=${oldestId}`);
      updateCached(key, addOlder(oldestId, older));
      return true;
    } catch (failure) {
      console.warn("Could not load older messages", failure);
      return false;
    } finally {
      loadingOlder.current = false;
      setIsLoadingOlder(false);
    }
  };

  const send = async (content: string, intent?: WeaveIntent) => {
    if (!me || !conversation) throw new Error("The chat is not loaded");
    const temp: Message = {
      id: `temp-${Date.now()}`,
      conversation_id: conversationId,
      sender_public_id: me,
      content,
      is_read: false,
      created_at: new Date().toISOString(),
    };
    const withoutTemp = (current: MessagePage): MessagePage => ({
      ...current,
      messages: current.messages.filter((m) => m.id !== temp.id),
    });
    updateCached<MessagePage>(key, (current) => withAdded(current, temp));
    try {
      const { message } = await apiPost<{ message: Message }>("/api/messages", {
        recipient_public_id: conversation.other_public_id,
        content,
        ...intent,
      });
      updateCached<MessagePage>(key, (current) =>
        // The socket may have brought it first, perhaps already read: that one stays.
        withAdded(withoutTemp(current), message),
      );
      // The "start weaving" message comes over the socket, which may be away.
      if (intent) await mutate();
    } catch (failure) {
      updateCached(key, withoutTemp);
      throw failure;
    }
  };

  return {
    messages,
    /** Who the chat is with; undefined until it or the conversation list is loaded. */
    conversation,
    hasMore: data?.hasMore ?? false,
    isLoading,
    error: data ? undefined : error,
    refresh: useCallback(() => mutate(), [mutate]),
    isLoadingOlder,
    loadOlder,
    send,
  };
}

function useMarkRead(
  conversationId: number,
  latestReceivedId: Message["id"] | undefined,
) {
  const updateCached = useUpdateCached();
  const isFocused = useIsFocused();
  const isActive = useSyncExternalStore(subscribeToAppState, isAppActive);

  useEffect(() => {
    if (!isFocused) return;
    viewedConversationId = conversationId;
    return () => {
      // A chat pushed on top of this one may already have taken over.
      if (viewedConversationId === conversationId) viewedConversationId = null;
    };
  }, [conversationId, isFocused]);

  useEffect(() => {
    if (!isFocused || !isActive || latestReceivedId === undefined) return;
    apiPatch(`${chatKey(conversationId)}/read`)
      .then(() =>
        updateCached<ConversationList>(LIST_KEY, clearUnread(conversationId)),
      )
      .catch((error) => console.warn("Could not mark the chat read", error));
  }, [conversationId, isFocused, isActive, latestReceivedId, updateCached]);
}

function subscribeToAppState(onChange: () => void) {
  const subscription = AppState.addEventListener("change", onChange);
  return () => subscription.remove();
}

/**
 * Changes a cached response in place. SWR drops a request in flight when its key is
 * mutated, so when one is running (or nothing is cached yet, or `change` returns null) the
 * key is fetched again instead of losing what that request would have brought.
 */
function useUpdateCached() {
  const { cache, mutate } = useSWRConfig();
  return useCallback(
    <T,>(key: string, change: (current: T) => T | null) => {
      const state = cache.get(key);
      const current = state?.data as T | undefined;
      const next = current === undefined ? null : change(current);
      if (next === null) void mutate(key);
      else void mutate(key, next, { revalidate: Boolean(state?.isValidating) });
    },
    [cache, mutate],
  );
}

/** Null for a conversation someone just started: only the server knows who it is with. */
const moveToTop =
  (message: Message, isRead: boolean) =>
  ({ conversations }: ConversationList): ConversationList | null => {
    const known = conversations.find(
      (c) => Number(c.id) === Number(message.conversation_id),
    );
    if (!known) return null;
    // A list fetched just before this event came already counts the message.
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

const addMessage =
  (message: Message) =>
  (current: MessagePage): MessagePage => {
    // My own message coming back takes the place of the optimistic one.
    const temp = current.messages.find(
      (m) =>
        isTemp(m) &&
        m.content === message.content &&
        m.sender_public_id === message.sender_public_id,
    );
    return withAdded(
      { ...current, messages: current.messages.filter((m) => m !== temp) },
      message,
    );
  };

const clearUnread =
  (conversationId: number) =>
  ({ conversations }: ConversationList): ConversationList => ({
    conversations: conversations.map((c) =>
      Number(c.id) === Number(conversationId) ? { ...c, unread_count: 0 } : c,
    ),
  });

const isTemp = (message: Message) => String(message.id).startsWith("temp-");

/** Newest first, optimistic messages on top, each id once (the first one given wins). */
function sorted(messages: Message[]): Message[] {
  const rank = (m: Message) =>
    isTemp(m) ? Number.MAX_SAFE_INTEGER : Number(m.id);
  const byId = new Map<string, Message>();
  for (const message of messages) {
    const id = String(message.id);
    if (!byId.has(id)) byId.set(id, message);
  }
  return [...byId.values()].sort((a, b) => rank(b) - rank(a));
}

/** The id of the oldest message on the page, to ask for what comes before it. */
const oldestMessageId = (page: MessagePage) =>
  page.messages.findLast((m) => !isTemp(m))?.id;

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

/**
 * Adds the page that was asked for before the message `beforeId`. A refetch may have replaced
 * the history meanwhile; when that message is no longer the oldest, the page would leave a
 * hole and is ignored, so the next scroll asks again.
 */
const addOlder =
  (beforeId: Message["id"], older: MessagePage) =>
  (current: MessagePage): MessagePage =>
    oldestMessageId(current) === beforeId
      ? {
          ...current,
          messages: sorted([...current.messages, ...older.messages]),
          hasMore: older.hasMore,
        }
      : current;

/**
 * A refetch brings only the newest page. Keeps the messages being sent, and the older pages
 * the user scrolled to when the new page reaches back to what was fetched before. Anything in
 * between may have been missed while the socket was away, whatever live or sent messages the
 * cache holds by then, so otherwise the older pages go and are loaded again on demand.
 */
function keepOlder(
  fresh: MessagePage,
  cached: MessagePage | undefined,
): MessagePage {
  const pending = cached?.messages.filter(isTemp) ?? [];
  const oldest = fresh.messages.at(-1);
  if (!oldest) return { ...fresh, messages: pending };
  const page: MessagePage = {
    ...fresh,
    messages: [...pending, ...fresh.messages],
    completeTo: Number(fresh.messages[0].id),
  };
  if (!cached || Number(oldest.id) > (cached.completeTo ?? 0)) return page;

  // Reading covers everything before it too.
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
