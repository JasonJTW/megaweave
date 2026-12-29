import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFormatter, useTranslations } from "use-intl";

import { TypeIcon } from "@/components/notifications/type-icon";
import { Brand, DDin } from "@/constants/brand";
import {
  useNotificationText,
  type NotificationItem,
} from "@/lib/notifications";

type Props = {
  item: NotificationItem;
  onPress: (item: NotificationItem) => void;
};

export function NotificationRow({ item, onPress }: Props) {
  const t = useTranslations("App.notifications");
  const format = useFormatter();
  const { title, content } = useNotificationText()(item);
  const date = format.dateTime(new Date(item.created_at));
  const read = Boolean(item.is_read);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[!read && t("unread"), title, content, date]
        .filter(Boolean)
        .join(", ")}
      onPress={() => onPress(item)}
      style={({ pressed }) => [
        styles.row,
        !read && styles.unreadRow,
        pressed && styles.pressed,
      ]}
    >
      <View style={[styles.body, read && styles.readBody]}>
        <TypeIcon type={item.type} />
        <View style={styles.text}>
          <View style={styles.heading}>
            <Text style={[styles.title, read && styles.readTitle]}>
              {title}
            </Text>
            <Text style={styles.date}>{date}</Text>
          </View>
          <Text
            numberOfLines={2}
            style={[styles.content, read && styles.readContent]}
          >
            {content}
          </Text>
        </View>
        {!read && <View testID="unread-dot" style={styles.dot} />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    padding: 16,
  },
  unreadRow: {
    backgroundColor: "rgba(239, 246, 255, 0.3)",
  },
  pressed: {
    backgroundColor: Brand.white,
  },
  body: {
    flexDirection: "row",
    gap: 16,
  },
  readBody: {
    opacity: 0.7,
  },
  text: {
    flex: 1,
  },
  heading: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
  },
  title: {
    flexShrink: 1,
    fontFamily: DDin.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: "#111827",
  },
  readTitle: {
    color: Brand.gray700,
  },
  date: {
    fontFamily: DDin.regular,
    fontSize: 12,
    lineHeight: 16,
    color: "#9CA3AF",
  },
  content: {
    marginTop: 4,
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Brand.gray800,
  },
  readContent: {
    color: "#6B7280",
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    alignSelf: "center",
    backgroundColor: "#EF4444",
  },
});
