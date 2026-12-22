import { router } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { LoadError } from "@/components/chat/load-error";
import { WebIcon } from "@/components/icons/web-icon";
import { CommentInput } from "@/components/item/comment-input";
import { CommentItem } from "@/components/item/comment-item";
import { LINE } from "@/components/profile/card";
import { useToast } from "@/components/toast";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage, useDisplayName } from "@/i18n/display";
import { useAuth } from "@/lib/auth";
import { startConversation } from "@/lib/chat";
import {
  useCommentCounts,
  useComments,
  useThreadOf,
  type ThreadKey,
} from "@/lib/comments";
import { mirroredSourceUrl, type Post } from "@/lib/post";

type Thread = {
  key: ThreadKey;
  title: string;
  /** Undefined on the row about the whole post. */
  quantity?: number;
};

/**
 * The post's items, each with its comments and the button that starts a Weave about it,
 * after a row about the whole post. One is open at a time.
 */
export function CommentSection({
  post,
  commentId,
  onCommentFound,
}: {
  post: Post;
  /** Opens this comment's thread and reports where the comment is. */
  commentId?: string;
  onCommentFound: (windowY: number) => void;
}) {
  const t = useTranslations("Comments");
  const countOf = useCommentCounts(post.id);
  const linkedThread = useThreadOf(commentId);
  const { open: openWeave, opening } = useOpenWeave(post);
  const [open, setOpen] = useState<ThreadKey | null>(null);
  const [followedLink, setFollowedLink] = useState<string>();
  if (linkedThread !== undefined && followedLink !== commentId) {
    setFollowedLink(commentId);
    setOpen(linkedThread);
  }

  const threads: Thread[] = [
    { key: "all", title: t("all") },
    ...(post.items ?? []).map((item) => ({
      key: item.id,
      title: item.title,
      quantity: item.quantity,
    })),
  ];

  return (
    <View style={styles.section}>
      {threads.map((thread) => (
        <View key={thread.key}>
          <ThreadHeader
            thread={thread}
            count={countOf(thread.key)}
            isOpen={open === thread.key}
            onToggle={() => setOpen(open === thread.key ? null : thread.key)}
            onWeave={() => void openWeave(thread.key)}
            disabled={opening}
          />
          {open === thread.key && (
            <OpenThread
              postId={post.id}
              thread={thread}
              commentId={commentId}
              onCommentFound={onCommentFound}
            />
          )}
        </View>
      ))}
    </View>
  );
}

/** Opens the chat with the post's author, with an item picked to ask for. */
function useOpenWeave(post: Post) {
  const t = useTranslations("Comments");
  const auth = useAuth();
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const displayName = useDisplayName();
  const [opening, setOpening] = useState(false);

  async function open(item: ThreadKey) {
    // A Mirrored Post takes no Weaves: the exchange happens on its Source Post.
    const source = mirroredSourceUrl(post);
    if (source) {
      void Linking.openURL(source);
      return;
    }
    if (auth.status !== "signedIn") {
      toast(t("signInToMessage"), "error");
      router.push("/sign-in");
      return;
    }
    if (auth.user.userId === post.user_id) {
      toast(t("cannotMessageSelf"), "error");
      return;
    }
    setOpening(true);
    try {
      const id = await startConversation(post.author_public_id);
      router.push(`/chat/${id}?post=${post.public_id}&item=${item}`);
    } catch (error) {
      const username = displayName(post.username);
      toast(apiErrorMessage(error, t("messageFailed", { username })), "error");
    } finally {
      setOpening(false);
    }
  }

  return { open, opening };
}

function ThreadHeader({
  thread,
  count,
  isOpen,
  onToggle,
  onWeave,
  disabled,
}: {
  thread: Thread;
  count: number;
  isOpen: boolean;
  onToggle: () => void;
  onWeave: () => void;
  disabled: boolean;
}) {
  const t = useTranslations("Comments");
  const tApp = useTranslations("App.post");
  const formatter = useFormatter();
  const { title, quantity } = thread;
  return (
    <View style={[styles.header, isOpen && styles.headerOpen]}>
      {/* The button at the end is the one for screen readers. */}
      <Pressable accessible={false} onPress={onToggle} style={styles.heading}>
        <Text style={styles.headerTitle}>{title}</Text>
        {quantity !== undefined && (
          <Text style={styles.quantity}>
            {t("quantityLeft", {
              quantity: formatter.number(quantity, {
                minimumIntegerDigits: 2,
              }),
            })}
          </Text>
        )}
      </Pressable>
      {(quantity === undefined || quantity > 0) && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tApp("weaveAbout", { title })}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onWeave}
          style={({ pressed }) => [
            styles.weave,
            (pressed || disabled) && { opacity: 0.5 },
          ]}
        >
          <WebIcon name="weaving" color={Brand.forestDark} width={21} />
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[title, t("commentCount", { count })].join(", ")}
        accessibilityHint={t("toggle")}
        accessibilityState={{ expanded: isOpen }}
        onPress={onToggle}
        style={styles.toggle}
      >
        <WebIcon name="message" color={Brand.forestDark} width={19} />
        {count > 0 && (
          <Text style={styles.countText}>{formatter.number(count)}</Text>
        )}
        <View
          style={[
            styles.chevron,
            !isOpen && { transform: [{ rotate: "180deg" }] },
          ]}
        >
          <WebIcon
            name={isOpen ? "expanded" : "expand"}
            color={Brand.forestDark}
            height={19}
          />
        </View>
      </Pressable>
    </View>
  );
}

function OpenThread({
  postId,
  thread,
  commentId,
  onCommentFound,
}: {
  postId: number;
  thread: Thread;
  commentId?: string;
  onCommentFound: (windowY: number) => void;
}) {
  const t = useTranslations("Comments");
  const { comments, error, refresh } = useComments(postId, thread.key);
  return (
    <View style={styles.thread}>
      <CommentInput
        postId={postId}
        thread={thread.key}
        placeholder={
          thread.key === "all"
            ? t("writeComment")
            : t("commentOnItem", { title: thread.title })
        }
      />
      {error ? (
        <LoadError error={error} onRetry={() => void refresh()} />
      ) : !comments ? (
        <ActivityIndicator color={Brand.primary} style={styles.status} />
      ) : comments.length === 0 ? (
        <Text style={[styles.status, styles.empty]}>{t("empty")}</Text>
      ) : (
        <View style={styles.comments}>
          {comments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              postId={postId}
              thread={thread.key}
              highlightId={commentId}
              onHighlightLayout={onCommentFound}
            />
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 10,
  },
  header: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 18,
    paddingRight: 8,
    backgroundColor: Brand.primary5,
  },
  headerOpen: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  heading: {
    flex: 1,
    minHeight: 48,
    paddingLeft: 16,
    paddingVertical: 6,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    alignContent: "center",
    columnGap: 12,
    rowGap: 4,
  },
  headerTitle: {
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 19,
    lineHeight: 24,
    color: "#111827",
  },
  quantity: {
    overflow: "hidden",
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: LINE,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 13,
    color: "#1A1A1A",
  },
  toggle: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
  },
  chevron: {
    width: 20,
    marginLeft: 6,
    alignItems: "center",
  },
  countText: {
    fontFamily: DDin.regular,
    fontSize: 14,
    color: Brand.forestDark,
  },
  weave: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  thread: {
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    padding: 16,
    backgroundColor: Brand.primary5,
  },
  status: {
    paddingVertical: 24,
  },
  empty: {
    fontFamily: DDin.regular,
    fontSize: 14,
    textAlign: "center",
    color: "#6B7280",
  },
  comments: {
    marginTop: 8,
  },
});
