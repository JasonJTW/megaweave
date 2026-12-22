import { router } from "expo-router";
import { useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type HostInstance,
} from "react-native";
import { useFormatter, useNow, useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { WebIcon } from "@/components/icons/web-icon";
import { CommentInput } from "@/components/item/comment-input";
import { Brand, DDin } from "@/constants/brand";
import { useDisplayName } from "@/i18n/display";
import { profilePublicId } from "@/lib/chat-message";
import { commentTime, type Comment, type ThreadKey } from "@/lib/comments";

/** Deeper replies stay at this indent, or a phone has no width left for them. */
const MAX_INDENT = 3;

/** A comment with the replies under it. */
export function CommentItem({
  comment,
  postId,
  thread,
  depth = 0,
  highlightId,
  onHighlightLayout,
}: {
  comment: Comment;
  postId: number;
  thread: ThreadKey;
  depth?: number;
  /** When it is this comment: outlined, and its place on screen reported once. */
  highlightId?: string;
  onHighlightLayout: (windowY: number) => void;
}) {
  const t = useTranslations("Comments");
  const formatter = useFormatter();
  const now = useNow();
  const displayName = useDisplayName();
  const [replying, setReplying] = useState(false);
  const ref = useRef<HostInstance>(null);
  const reported = useRef(false);

  const name =
    displayName(comment.username) ||
    t("userFallback", { publicId: comment.public_id });
  // An organisation's contact comments in its name, without a profile (ADR 0004).
  const profileId = profilePublicId(comment.public_id);
  const highlighted = String(comment.id) === highlightId;
  const time = commentTime(comment.created_at, now);

  function reportLayout() {
    if (!highlighted || reported.current) return;
    ref.current?.measureInWindow((_x, y) => {
      reported.current = true;
      onHighlightLayout(y);
    });
  }

  const avatar = <Avatar name={name} url={comment.avatar_url} size={36} />;
  const openProfile = () => router.push(`/profile/${profileId}`);

  return (
    <View style={styles.comment}>
      <View
        ref={ref}
        collapsable={false}
        testID={`comment-${comment.id}`}
        onLayout={reportLayout}
        style={styles.row}
      >
        {profileId ? (
          // The name beside it is the link for screen readers.
          <Pressable accessible={false} onPress={openProfile}>
            {avatar}
          </Pressable>
        ) : (
          avatar
        )}
        <View style={styles.main}>
          <Text
            accessibilityRole={profileId ? "link" : undefined}
            onPress={profileId ? openProfile : undefined}
            style={styles.name}
            numberOfLines={1}
          >
            {name}
          </Text>
          <View style={[styles.bubble, highlighted && styles.highlighted]}>
            <Text style={styles.content} selectable>
              {comment.content}
            </Text>
            {comment.is_private === undefined && (
              <WebIcon name="unlock" color="#9CA3AF" width={16} />
            )}
          </View>
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => setReplying(!replying)}
            >
              <Text style={styles.reply}>
                {replying ? t("cancelReply") : t("reply")}
              </Text>
            </Pressable>
            {time && (
              <Text style={styles.time}>
                {time.isRecent
                  ? formatter.relativeTime(time.value, now)
                  : formatter.dateTime(time.value, {
                      month: "short",
                      day: "numeric",
                    })}
              </Text>
            )}
            {comment.like_count > 0 && (
              <Text
                accessibilityLabel={t("likeCount", {
                  count: comment.like_count,
                })}
                style={styles.time}
              >
                ❤️ {formatter.number(comment.like_count)}
              </Text>
            )}
            {comment.reply_count > 0 && (
              <View
                accessible
                accessibilityLabel={t("replyCount", {
                  count: comment.reply_count,
                })}
                style={styles.replies}
              >
                <WebIcon name="message" color="#6B7280" width={14} />
                <Text style={styles.time}>
                  {formatter.number(comment.reply_count)}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
      {replying && (
        <View style={styles.replyBox}>
          <CommentInput
            postId={postId}
            thread={thread}
            parentId={comment.id}
            placeholder={t("replyTo", { username: name })}
            onSent={() => setReplying(false)}
            onCancel={() => setReplying(false)}
          />
        </View>
      )}
      {comment.children.length > 0 && (
        <View style={depth < MAX_INDENT && styles.children}>
          {comment.children.map((child) => (
            <CommentItem
              key={child.id}
              comment={child}
              postId={postId}
              thread={thread}
              depth={depth + 1}
              highlightId={highlightId}
              onHighlightLayout={onHighlightLayout}
            />
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  comment: {
    marginTop: 12,
  },
  row: {
    flexDirection: "row",
    gap: 8,
  },
  main: {
    flex: 1,
    gap: 4,
  },
  name: {
    alignSelf: "flex-start",
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 14,
    lineHeight: 20,
    color: "#111827",
  },
  bubble: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: Brand.white,
    paddingLeft: 14,
    paddingRight: 10,
    paddingVertical: 8,
    backgroundColor: Brand.white,
  },
  highlighted: {
    borderColor: Brand.gold,
    backgroundColor: "#FEFCE8",
  },
  content: {
    flex: 1,
    fontFamily: DDin.regular,
    fontSize: 15,
    lineHeight: 21,
    color: Brand.gray700,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    minHeight: 24,
  },
  reply: {
    fontFamily: DDin.medium,
    fontWeight: "500",
    fontSize: 13,
    color: "#4B5563",
  },
  time: {
    fontFamily: DDin.regular,
    fontSize: 12,
    color: "#6B7280",
  },
  replies: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  replyBox: {
    marginTop: 8,
    marginLeft: 32,
  },
  children: {
    marginLeft: 17,
    paddingLeft: 14,
    borderLeftWidth: 1,
    borderLeftColor: Brand.gray300,
  },
});
