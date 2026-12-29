import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslations } from "use-intl";

import { NotificationRow } from "@/components/notifications/notification-row";
import { Brand, DDin } from "@/constants/brand";
import { BottomTabInset } from "@/constants/theme";
import type { NotificationItem } from "@/lib/notifications";

type Props = {
  notifications: NotificationItem[];
  /** Shown above the card when the list could not be refreshed. */
  notice?: string;
  onPressItem: (item: NotificationItem) => void;
  onMarkAllRead: () => void;
  onRefresh: () => Promise<void>;
};

// The page title and the web's card. The card is drawn in slices (header, rows, bottom
// edge) so that the whole page scrolls and the rows stay virtualised.
export function NotificationList({
  notifications,
  notice,
  onPressItem,
  onMarkAllRead,
  onRefresh,
}: Props) {
  const t = useTranslations("Notifications");
  const insets = useSafeAreaInsets();
  // Only a pull shows the spinner, not a refetch in the background.
  const [pulling, setPulling] = useState(false);

  return (
    <FlatList
      testID="notifications"
      data={notifications}
      keyExtractor={(item) => String(item.id)}
      renderItem={({ item }) => (
        <View style={styles.slice}>
          <NotificationRow item={item} onPress={onPressItem} />
        </View>
      )}
      ItemSeparatorComponent={Divider}
      ListHeaderComponent={
        <>
          <Text accessibilityRole="header" style={styles.pageTitle}>
            {t("title")}
          </Text>
          {notice !== undefined && <Text style={styles.notice}>{notice}</Text>}
          <CardHeader onMarkAllRead={onMarkAllRead} />
        </>
      }
      ListEmptyComponent={
        <View style={[styles.slice, styles.empty]}>
          <Text style={styles.emptyText}>{t("empty")}</Text>
        </View>
      }
      ListFooterComponent={<View style={[styles.slice, styles.cardBottom]} />}
      contentInsetAdjustmentBehavior="never"
      progressViewOffset={insets.top}
      contentContainerStyle={{
        paddingTop: insets.top + 32,
        paddingHorizontal: 16,
        paddingBottom: insets.bottom + BottomTabInset + 48,
      }}
      refreshing={pulling}
      onRefresh={async () => {
        setPulling(true);
        await onRefresh();
        setPulling(false);
      }}
    />
  );
}

function CardHeader({ onMarkAllRead }: { onMarkAllRead: () => void }) {
  const t = useTranslations("Notifications");
  return (
    <LinearGradient
      colors={["#FDFCE8", Brand.white]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 0 }}
      style={styles.cardHeader}
    >
      <Text style={styles.cardTitle}>{t("title")}</Text>
      <Pressable
        accessibilityRole="button"
        hitSlop={12}
        onPress={onMarkAllRead}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Text style={styles.markAll}>{t("markAllRead")}</Text>
      </Pressable>
    </LinearGradient>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

const CARD_RADIUS = 16;
// Stands in for the web card's faint shadow, which the slices could not share.
const CARD_EDGE = {
  borderColor: Brand.gray100,
  borderLeftWidth: 1,
  borderRightWidth: 1,
};

const styles = StyleSheet.create({
  pageTitle: {
    marginBottom: 52,
    textAlign: "center",
    fontFamily: DDin.bold,
    fontSize: 24,
    lineHeight: 36,
    color: Brand.forestDark,
  },
  notice: {
    marginTop: -36,
    marginBottom: 16,
    textAlign: "center",
    fontFamily: DDin.medium,
    fontSize: 14,
    lineHeight: 20,
    color: Brand.gray700,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: 24,
    ...CARD_EDGE,
    borderTopWidth: 1,
    borderTopLeftRadius: CARD_RADIUS,
    borderTopRightRadius: CARD_RADIUS,
    borderBottomWidth: 1,
    borderBottomColor: "#EFE6D6",
  },
  cardTitle: {
    flexShrink: 1,
    fontFamily: DDin.bold,
    fontSize: 24,
    lineHeight: 32,
    color: Brand.forestDark,
  },
  markAll: {
    fontFamily: DDin.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Brand.gray800,
  },
  pressed: {
    opacity: 0.5,
  },
  slice: {
    ...CARD_EDGE,
    backgroundColor: "#FBFCFC",
  },
  divider: {
    height: 1,
    backgroundColor: Brand.gray100,
  },
  empty: {
    alignItems: "center",
    paddingVertical: 80,
  },
  emptyText: {
    fontFamily: DDin.regular,
    fontSize: 16,
    lineHeight: 24,
    color: "#9CA3AF",
  },
  cardBottom: {
    height: CARD_RADIUS,
    borderBottomWidth: 1,
    borderBottomLeftRadius: CARD_RADIUS,
    borderBottomRightRadius: CARD_RADIUS,
  },
});
