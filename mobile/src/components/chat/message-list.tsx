import {
  useEffect,
  useMemo,
  useRef,
  type ReactElement,
  type RefObject,
} from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { DayLabel } from "@/components/chat/day-label";
import { MessageBubble } from "@/components/chat/message-bubble";
import type { ChatPartner } from "@/components/chat/profile-avatar";
import {
  HandoverMessage,
  WeaveStartMessage,
} from "@/components/chat/system-message";
import { DDin } from "@/constants/brand";
import type { Message, useMessages } from "@/lib/chat";
import {
  handoverNotice,
  isSameChatDay,
  parseDate,
  weaveStart,
} from "@/lib/chat-message";

export type MessageRow = {
  message: Message;
  startsDay: boolean;
  isLastRead: boolean;
};

/** The messages, newest at the bottom, older ones loading as the user scrolls up. */
export function MessageList({
  listRef,
  chat,
  myPublicId,
  partner,
  highlightWeaveId,
  onOpenImage,
  onOpenConversation,
  footer,
}: {
  listRef: RefObject<FlatList<MessageRow> | null>;
  chat: Pick<
    ReturnType<typeof useMessages>,
    "messages" | "hasMore" | "isLoadingOlder" | "loadOlder"
  >;
  myPublicId: string;
  partner: ChatPartner | undefined;
  /** Scrolls to this Weave's card, loading older messages until it is found. */
  highlightWeaveId?: string;
  onOpenImage: (url: string) => void;
  onOpenConversation: (id: number) => void;
  /** Shown under the newest message. */
  footer?: ReactElement;
}) {
  const t = useTranslations("Chat");
  const { messages, hasMore, isLoadingOlder, loadOlder } = chat;
  const rows = useMemo(
    () => toRows(messages, hasMore, myPublicId),
    [messages, hasMore, myPublicId],
  );
  useScrollToWeave(listRef, chat, highlightWeaveId);

  return (
    <FlatList
      ref={listRef}
      testID="messages"
      inverted
      data={rows}
      keyExtractor={({ message }) => String(message.id)}
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={styles.content}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      // At the bottom a new message scrolls into view; further up, the view stays put.
      maintainVisibleContentPosition={{
        minIndexForVisible: 0,
        autoscrollToTopThreshold: 100,
      }}
      onEndReachedThreshold={0.5}
      onEndReached={() => void loadOlder()}
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        // The card is not laid out yet: go near it, then try again.
        listRef.current?.scrollToOffset({
          offset: index * averageItemLength,
          animated: false,
        });
        setTimeout(() => {
          listRef.current?.scrollToIndex({ index, viewPosition: 0.5 });
        }, 150);
      }}
      // The list is upside down: its header is at the bottom.
      ListHeaderComponent={footer}
      ListFooterComponent={
        isLoadingOlder ? (
          <Text style={styles.loadingOlder}>{t("loadingOlder")}</Text>
        ) : undefined
      }
      renderItem={({ item: { message, startsDay, isLastRead } }) => (
        <View>
          {startsDay && <DayLabel date={parseDate(message.created_at)} />}
          <MessageContent
            message={message}
            myPublicId={myPublicId}
            isLastRead={isLastRead}
            partner={partner}
            highlightWeaveId={highlightWeaveId}
            onOpenImage={onOpenImage}
            onOpenConversation={onOpenConversation}
          />
        </View>
      )}
    />
  );
}

function MessageContent({
  message,
  myPublicId,
  highlightWeaveId,
  onOpenConversation,
  ...bubble
}: {
  message: Message;
  myPublicId: string;
  highlightWeaveId?: string;
  isLastRead: boolean;
  partner: ChatPartner | undefined;
  onOpenImage: (url: string) => void;
  onOpenConversation: (id: number) => void;
}) {
  const notice = handoverNotice(message, myPublicId);
  if (notice) {
    return (
      <HandoverMessage
        notice={notice}
        onOpenConversation={onOpenConversation}
      />
    );
  }
  const start = weaveStart(message, myPublicId);
  if (start) {
    return (
      <WeaveStartMessage start={start} highlightWeaveId={highlightWeaveId} />
    );
  }
  return (
    <MessageBubble
      {...bubble}
      message={message}
      isMine={message.sender_public_id === myPublicId}
    />
  );
}

/** `messages` are newest first, so the next one is the one above. */
function toRows(
  messages: Message[],
  hasMore: boolean,
  myPublicId: string,
): MessageRow[] {
  const lastRead = messages.find(
    (m) => m.sender_public_id === myPublicId && m.is_read,
  );
  return messages.map((message, index) => {
    const older = messages[index + 1];
    return {
      message,
      // Without an older message the day may have started on a page not loaded yet.
      startsDay: older
        ? !isSameChatDay(
            parseDate(message.created_at),
            parseDate(older.created_at),
          )
        : !hasMore,
      isLastRead: message === lastRead,
    };
  });
}

const MAX_PAGES_SEARCHED = 30;

function useScrollToWeave(
  listRef: RefObject<FlatList<MessageRow> | null>,
  {
    messages,
    hasMore,
    isLoadingOlder,
    loadOlder,
  }: Parameters<typeof MessageList>[0]["chat"],
  weaveId: string | undefined,
) {
  // The Weave already searched for; another link may bring this open chat a new one.
  const done = useRef<string>(undefined);
  const pagesSearched = useRef(0);

  useEffect(() => {
    if (!weaveId || done.current === weaveId || isLoadingOlder) return;
    const index = messages.findIndex(
      (m) => String(weaveStart(m, "")?.weaveId) === weaveId,
    );
    if (index >= 0) {
      done.current = weaveId;
      listRef.current?.scrollToIndex({ index, viewPosition: 0.5 });
    } else if (hasMore && pagesSearched.current < MAX_PAGES_SEARCHED) {
      pagesSearched.current += 1;
      void loadOlder().then((loaded) => {
        if (!loaded) done.current = weaveId;
      });
    }
  }, [listRef, weaveId, messages, hasMore, isLoadingOlder, loadOlder]);
}

const styles = StyleSheet.create({
  content: {
    padding: 16,
    gap: 16,
  },
  loadingOlder: {
    paddingVertical: 16,
    fontFamily: DDin.regular,
    fontSize: 12,
    textAlign: "center",
    color: "#9CA3AF",
  },
});
