import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { Avatar } from "@/components/avatar";
import { Brand, DDin } from "@/constants/brand";
import { useDisplayName } from "@/i18n/display";
import type { Conversation } from "@/lib/chat";
import { parseDate } from "@/lib/chat-message";

export function ConversationRow({
  conversation,
  now,
}: {
  conversation: Conversation;
  now: Date;
}) {
  const t = useTranslations("Chat");
  const tApp = useTranslations("App.chat");
  const formatter = useFormatter();
  const name = useDisplayName()(conversation.other_username);
  const unread = conversation.unread_count;
  const sentAt =
    conversation.last_message_at && parseDate(conversation.last_message_at);
  // `now` ticks once a minute, so a message that just arrived can be later than it.
  const time =
    sentAt && formatter.relativeTime(sentAt, sentAt > now ? sentAt : now);
  const preview =
    conversation.last_message_content ||
    t(
      Number(conversation.last_message_attachment_count) > 0
        ? "imagePreview"
        : "startConversation",
    );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        name,
        unread > 0 && tApp("unread", { count: unread }),
        preview,
        time,
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={() => router.push(`/messages/${conversation.id}`)}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: "#F9FAFB" },
      ]}
    >
      <Avatar
        name={name}
        url={conversation.other_avatar_url}
        size={48}
        initials={2}
      />
      <View style={styles.body}>
        <View style={styles.line}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          {time && <Text style={styles.time}>{time}</Text>}
        </View>
        <View style={styles.line}>
          <Text
            style={[styles.preview, unread > 0 && styles.previewUnread]}
            numberOfLines={1}
          >
            {preview}
          </Text>
          {unread > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>
                {unread > 99 ? "99+" : unread}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
  },
  body: {
    flex: 1,
    gap: 4,
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  name: {
    flexShrink: 1,
    fontFamily: DDin.semibold,
    fontWeight: "600",
    fontSize: 16,
    lineHeight: 24,
    color: "#000000",
  },
  time: {
    fontFamily: DDin.regular,
    fontSize: 12,
    color: "#6B7280",
  },
  preview: {
    flexShrink: 1,
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: "#6B7280",
  },
  previewUnread: {
    fontFamily: DDin.bold,
    fontWeight: "700",
    color: "#000000",
  },
  badge: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 4,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#3B82F6",
  },
  badgeText: {
    fontFamily: DDin.bold,
    fontSize: 12,
    color: Brand.white,
  },
});
