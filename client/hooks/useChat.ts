import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { Conversation, Message } from "@/app/types/schema";
import type { getDraftSendPayload } from "@/app/types/weaveDraft";
import { useUser } from "@/app/contexts/UserContext";
import { useSocket } from "./useSocket";
import { api } from "@/lib/api";
import {
  chatKey,
  CONVERSATIONS_KEY,
  isOtherChatKey,
  keepOlder,
  oldestMessageId,
  updateCached,
  withConversationRead,
  withLatestMessage,
  withMessage,
  withMessageChanged,
  withMessagesRead,
  withOlderMessages,
  withSent,
  type ConversationList,
  type MessagePage,
} from "@/lib/inbox";
import { syncAppBadge, unreadChanged } from "@/lib/push";
import { uploadImagesToS3Staging } from "@/services/imageUploadService";
import { safeCompressImage } from "@/utils/imageProcessor";

//* The signed-in user's conversations and chats, live. `useChatLive`, mounted once, applies
//* the socket's events to every cached list and chat (lib/inbox holds the rules);
//* `useMessages` opens one chat and marks it read while the user is looking at it.
//* SocketContext fetches it all again after a reconnect.

const NO_CONVERSATIONS: Conversation[] = [];
const NO_MESSAGES: Message[] = [];

function useUpdateCached() {
  const { cache, mutate } = useSWRConfig();
  return useCallback(
    <T>(key: string, change: (current: T) => T | null) =>
      updateCached({ cache, mutate }, key, change),
    [cache, mutate],
  );
}

export const useConversations = () => {
  const { user } = useUser();
  const { data, error, isLoading, mutate } = useSWR<ConversationList>(
    user ? CONVERSATIONS_KEY : null,
  );

  return {
    conversations: data?.conversations ?? NO_CONVERSATIONS,
    isLoading,
    isError: error,
    mutate,
  };
};

// The chat on screen, so useChatLive does not count its new messages as unread
let viewedConversationId: number | null = null;
const isWindowActive = () => document.hasFocus();

function subscribeToFocus(onChange: () => void) {
  window.addEventListener("focus", onChange);
  window.addEventListener("blur", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    window.removeEventListener("blur", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

/** Applies the socket's chat events to the cache. Mount it once, for the whole site. */
export function useChatLive() {
  const { user } = useUser();
  const { socket } = useSocket();
  const { mutate } = useSWRConfig();
  const update = useUpdateCached();
  const me = user?.public_id;

  useEffect(() => {
    if (!socket || !me) return;

    const onNewMessage = (message: Message) => {
      const id = Number(message.conversation_id);
      const isMine = message.sender_public_id === me;
      // The app icon badge counts a conversation with a message from someone else (#365)
      if (!isMine) void syncAppBadge();
      // Sending reads everything before it, as on the server
      const isRead =
        isMine || (viewedConversationId === id && isWindowActive());
      update(chatKey(id), withMessage(message));
      update(CONVERSATIONS_KEY, withLatestMessage(message, isRead));
    };
    const onMessagesRead = (event: {
      conversation_id: number;
      reader_public_id: string;
    }) => {
      const id = Number(event.conversation_id);
      update(chatKey(id), withMessagesRead(event.reader_public_id, me));
      if (event.reader_public_id === me) {
        // Read on another device too: the app icon badge follows (#365)
        void syncAppBadge();
        update(CONVERSATIONS_KEY, withConversationRead(id));
      }
    };
    const onUpdateMessage = (message: Message) =>
      update(
        chatKey(Number(message.conversation_id)),
        withMessageChanged(message),
      );

    // SocketContext fetches the chat on screen again
    const onConnect = () =>
      void mutate(isOtherChatKey(viewedConversationId), undefined, {
        revalidate: true,
      });

    socket.on("connect", onConnect);
    socket.on("new_message", onNewMessage);
    socket.on("messages_read", onMessagesRead);
    socket.on("update_message", onUpdateMessage);
    return () => {
      socket.off("connect", onConnect);
      socket.off("new_message", onNewMessage);
      socket.off("messages_read", onMessagesRead);
      socket.off("update_message", onUpdateMessage);
    };
  }, [socket, me, mutate, update]);
}

export interface OutgoingMessage {
  recipientPublicId: string;
  content: string;
  /** Photos with their blob URLs, which the message shows while it is on its way. */
  images: { file: File; url: string }[];
  /** The items the message is about: the server puts a "start weaving" message before it. */
  weave?: NonNullable<ReturnType<typeof getDraftSendPayload>> & {
    post_id?: number;
  };
}

/** One open chat: its messages, newest first, with older pages on demand. */
export const useMessages = (conversationId: number) => {
  const { user } = useUser();
  const me = user?.public_id;
  const { cache } = useSWRConfig();
  const update = useUpdateCached();
  const key = chatKey(conversationId);
  const { data, error, isLoading, mutate } = useSWR<MessagePage>(
    conversationId ? key : null,
    async (path: typeof key) =>
      keepOlder(
        await api<MessagePage>(path),
        cache.get(path)?.data as MessagePage | undefined,
      ),
    // The socket brings new messages, and a reconnect what it missed
    { revalidateOnFocus: false },
  );
  const messages = data?.messages ?? NO_MESSAGES;

  const latestReceivedId = useMemo(
    () => messages.find((m) => m.sender_public_id !== me)?.id,
    [messages, me],
  );
  useMarkRead(conversationId, latestReceivedId);

  const fetchMore = async () => {
    const oldestId = data?.hasMore ? oldestMessageId(data) : undefined;
    if (oldestId === undefined) return;
    try {
      const older = await api<MessagePage>(`${key}?before_id=${oldestId}`);
      update(key, withOlderMessages(older));
    } catch (err) {
      console.error("fetchMore error:", err);
    }
  };

  /**
   * Shows the message at once and sends it. When that fails it takes the message back and
   * rejects; the images' blob URLs then still work, otherwise they are released.
   */
  const send = async (outgoing: OutgoingMessage): Promise<void> => {
    const { recipientPublicId, content, images, weave } = outgoing;
    const now = new Date();
    const temp: Message = {
      id: `temp-${now.getTime()}`,
      conversation_id: conversationId,
      sender_public_id: me ?? "",
      content,
      is_read: false,
      created_at: now.toISOString(),
      attachments: images.map(({ url }, i) => ({
        id: -1 - i,
        message_id: 0,
        file_url: url,
        file_type: "image",
        created_at: now.toISOString(),
      })),
    };
    update(key, withSent(temp.id, temp));
    try {
      const stagingKeys = await uploadImagesToS3Staging(
        await Promise.all(
          images.map(async ({ file }) => {
            const { blob } = await safeCompressImage(file, 1200, 1200, 0.85);
            return { blob, filename: file.name };
          }),
        ),
        "messages",
      );
      const { message } = await api<{ message: Message }>("/api/messages", {
        method: "POST",
        body: {
          recipient_public_id: recipientPublicId,
          content,
          stagingKeys,
          ...weave,
        },
      });
      update(key, withSent(temp.id, message));
    } catch (failure) {
      update(key, withSent(temp.id));
      throw failure;
    }
    images.forEach(({ url }) => URL.revokeObjectURL(url));
    // The "start weaving" message comes over the socket, which may be away
    if (weave) void mutate();
  };

  return {
    messages,
    conversation: data?.conversation,
    hasMore: data?.hasMore,
    isLoading,
    isError: error,
    fetchMore,
    send,
  };
};

/** Marks the chat read when it is opened, when a message arrives and when the user returns. */
function useMarkRead(
  conversationId: number,
  latestReceivedId: Message["id"] | undefined,
) {
  const update = useUpdateCached();
  const isActive = useSyncExternalStore(
    subscribeToFocus,
    isWindowActive,
    () => false,
  );

  useEffect(() => {
    viewedConversationId = conversationId;
    return () => {
      // Another chat may already have taken over
      if (viewedConversationId === conversationId) viewedConversationId = null;
    };
  }, [conversationId]);

  useEffect(() => {
    if (!isActive || !conversationId || latestReceivedId === undefined) return;
    api(`${chatKey(conversationId)}/read` as const, { method: "PATCH" })
      .then(() => {
        update(CONVERSATIONS_KEY, withConversationRead(conversationId));
        unreadChanged(); // The app icon badge and other windows follow (lib/push.ts)
      })
      .catch((error) => console.error("Failed to mark as read", error));
  }, [conversationId, isActive, latestReceivedId, update]);
}
