import { useMemo, useRef, useState } from "react";
import {
  type FlatList,
  KeyboardAvoidingView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSWRConfig } from "swr";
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
import { PostInfoCard } from "@/components/chat/post-info-card";
import { WeaveBanner } from "@/components/chat/system-message";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage, useDisplayName } from "@/i18n/display";
import { useAuth } from "@/lib/auth";
import { useMessages, type Message } from "@/lib/chat";
import { bannerRole } from "@/lib/chat-message";
import type { Post } from "@/lib/post";
import { invalidateWeave, requestWeave } from "@/lib/weave";
import {
  createDraft,
  messageIntent,
  requestItems,
  selectedItems,
  type WeaveDraft,
} from "@/lib/weave-draft";

export function ChatWindow({
  conversationId,
  highlightWeaveId,
  weaving,
  bottomInset,
  onBack,
  onOpenConversation,
}: {
  conversationId: number;
  highlightWeaveId?: string;
  /** The post the user came from to ask for something, and what they tapped there. */
  weaving?: { post: Post; itemId: number | "all" };
  /** What covers the bottom of the screen: the tab bar, or the home indicator. */
  bottomInset: number;
  onBack: () => void;
  onOpenConversation: (id: number) => void;
}) {
  const t = useTranslations("Chat");
  const auth = useAuth();
  const displayName = useDisplayName();
  const apiErrorMessage = useApiErrorMessage();
  const toast = useToast();
  const { mutate } = useSWRConfig();
  const chat = useMessages(conversationId);
  const { conversation, messages } = chat;
  // Kept until the request, or a message about it, is sent.
  const [draft, setDraft] = useState<WeaveDraft | null>(() =>
    weaving ? createDraft(weaving.post, weaving.itemId) : null,
  );
  const [isSending, setIsSending] = useState(false);
  const listRef = useRef<FlatList<MessageRow>>(null);
  const [viewer, setViewer] = useState<{
    urls: string[];
    initialIndex: number;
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

  async function send(content: string) {
    const intent = draft && messageIntent(draft);
    const sent = chat.send(
      content,
      intent && weaving ? { ...intent, post_id: weaving.post.id } : undefined,
    );
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    if (!intent) return sent;
    setIsSending(true);
    try {
      await sent;
      setDraft(null);
    } finally {
      setIsSending(false);
    }
  }

  async function request(actingUnitId: number | null | undefined) {
    if (!weaving || !draft) return;
    try {
      const { weaveId } = await requestWeave({
        postId: weaving.post.id,
        items: requestItems(draft),
        actingUnitId,
      });
      setDraft(null);
      toast(t("requestSent"));
      void chat.refresh();
      void invalidateWeave(mutate, weaveId);
    } catch (error) {
      toast(apiErrorMessage(error, t("unexpectedError")), "error");
    }
  }

  const banner =
    weaving && draft && !isSending ? (
      <DraftBanner
        draft={draft}
        role={bannerRole(
          weaving.post.type,
          auth.status === "signedIn" &&
            weaving.post.author_public_id === auth.user.public_id,
        )}
      />
    ) : undefined;

  return (
    <KeyboardAvoidingView
      behavior="padding"
      // The composer's own padding at the bottom is under the keyboard as well.
      keyboardVerticalOffset={-bottomInset}
      style={styles.screen}
    >
      <ChatHeader partner={partner} onBack={onBack} />
      {weaving && draft && (
        <PostInfoCard
          post={weaving.post}
          draft={draft}
          onChange={setDraft}
          onSubmit={request}
        />
      )}
      <View style={styles.messages}>
        {messages.length > 0 && auth.status === "signedIn" ? (
          <MessageList
            listRef={listRef}
            chat={chat}
            myPublicId={auth.user.public_id}
            partner={partner}
            highlightWeaveId={highlightWeaveId}
            onOpenImage={(url) => {
              const urls = imageUrls(messages);
              setViewer({ urls, initialIndex: Math.max(0, urls.indexOf(url)) });
            }}
            onOpenConversation={onOpenConversation}
            footer={banner}
          />
        ) : chat.error ? (
          <LoadError error={chat.error} onRetry={() => void chat.refresh()} />
        ) : chat.isLoading ? (
          <Text style={styles.loading}>{t("loadingMessages")}</Text>
        ) : (
          <>
            <EmptyChat partner={partner} />
            <View style={styles.emptyBanner}>{banner}</View>
          </>
        )}
      </View>
      <Composer disabled={!partner} onSend={send} bottomInset={bottomInset} />
      {viewer && <ImageViewer {...viewer} onClose={() => setViewer(null)} />}
    </KeyboardAvoidingView>
  );
}

/** What the first message will start: the server replaces it with its own line. */
function DraftBanner({
  draft,
  role,
}: {
  draft: WeaveDraft;
  role: ReturnType<typeof bannerRole>;
}) {
  const t = useTranslations("Chat");
  const items = draft.mode === "custom" ? selectedItems(draft) : [];
  const itemTitle =
    items.length === 0
      ? null
      : items.length === 1
        ? items[0].title
        : t("itemCount", { count: items.length });
  return <WeaveBanner banner={{ role, itemTitle }} />;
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
  emptyBanner: {
    paddingHorizontal: 16,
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
