import { useMemo, useRef, useState } from "react";
import {
  type FlatList,
  KeyboardAvoidingView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useTranslations } from "use-intl";

import { ChatHeader } from "@/components/chat/chat-header";
import { Composer } from "@/components/chat/composer";
import { ImageViewer } from "@/components/chat/image-viewer";
import { LoadError } from "@/components/chat/load-error";
import { MessageList, type MessageRow } from "@/components/chat/message-list";
import {
  ProfileAvatar,
  type ChatPartner,
} from "@/components/chat/profile-avatar";
import { useTabBarInset } from "@/components/chat/tab-bar-inset";
import { Brand, DDin } from "@/constants/brand";
import { useDisplayName } from "@/i18n/display";
import { useAuth } from "@/lib/auth";
import { useMessages, type Message } from "@/lib/chat";

export function ChatWindow({
  conversationId,
  highlightWeaveId,
}: {
  conversationId: number;
  highlightWeaveId?: string;
}) {
  const t = useTranslations("Chat");
  const auth = useAuth();
  const displayName = useDisplayName();
  const tabBarInset = useTabBarInset();
  const chat = useMessages(conversationId);
  const { conversation, messages } = chat;
  const listRef = useRef<FlatList<MessageRow>>(null);
  const [viewer, setViewer] = useState<{
    urls: string[];
    initialUrl: string;
  } | null>(null);

  const partner = useMemo<ChatPartner | undefined>(
    () =>
      conversation && {
        publicId: conversation.other_public_id,
        name: displayName(conversation.other_username),
        avatarUrl: conversation.other_avatar_url,
      },
    [conversation, displayName],
  );

  function send(content: string) {
    const sent = chat.send(content);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    return sent;
  }

  return (
    <KeyboardAvoidingView
      behavior="padding"
      // The composer's own padding for the tab bar is under the keyboard as well.
      keyboardVerticalOffset={-tabBarInset}
      style={styles.screen}
    >
      <ChatHeader partner={partner} />
      <View style={styles.messages}>
        {messages.length > 0 && auth.status === "signedIn" ? (
          <MessageList
            listRef={listRef}
            chat={chat}
            myPublicId={auth.user.public_id}
            partner={partner}
            highlightWeaveId={highlightWeaveId}
            onOpenImage={(initialUrl) =>
              setViewer({ urls: imageUrls(messages), initialUrl })
            }
          />
        ) : chat.error ? (
          <LoadError error={chat.error} onRetry={() => void chat.refresh()} />
        ) : chat.isLoading ? (
          <Text style={styles.loading}>{t("loadingMessages")}</Text>
        ) : (
          <EmptyChat partner={partner} />
        )}
      </View>
      <Composer disabled={!partner} onSend={send} bottomInset={tabBarInset} />
      {viewer && <ImageViewer {...viewer} onClose={() => setViewer(null)} />}
    </KeyboardAvoidingView>
  );
}

function EmptyChat({ partner }: { partner: ChatPartner | undefined }) {
  const t = useTranslations("Chat");
  return (
    <View style={styles.empty}>
      {partner && <ProfileAvatar partner={partner} size={48} initials={2} />}
      <Text style={styles.emptyTitle}>{t("noMessages")}</Text>
      <Text style={styles.emptyHint}>
        {t("noMessagesHint", { username: partner?.name ?? "" })}
      </Text>
    </View>
  );
}

/** Oldest first, the order the viewer swipes through. */
function imageUrls(messages: Message[]): string[] {
  return [...messages]
    .reverse()
    .flatMap((message) => message.attachments ?? [])
    .filter((attachment) => attachment.file_type === "image")
    .map((attachment) => attachment.file_url);
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.white,
  },
  messages: {
    flex: 1,
    backgroundColor: Brand.secondary,
  },
  loading: {
    marginTop: 40,
    fontFamily: DDin.regular,
    fontSize: 16,
    textAlign: "center",
    color: "#9CA3AF",
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 16,
  },
  emptyTitle: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    color: Brand.gray700,
  },
  emptyHint: {
    fontFamily: DDin.regular,
    fontSize: 14,
    textAlign: "center",
    color: "#6B7280",
  },
});
