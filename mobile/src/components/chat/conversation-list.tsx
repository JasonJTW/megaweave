import { useState } from "react";
import { FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNow, useTranslations } from "use-intl";

import { ConversationRow } from "@/components/chat/conversation-row";
import { LoadError } from "@/components/chat/load-error";
import { useTabBarInset } from "@/components/chat/tab-bar-inset";
import { Brand, DDin } from "@/constants/brand";
import { useConversations } from "@/lib/chat";

const MINUTE_MS = 60_000;

export function ConversationList() {
  const t = useTranslations("Chat");
  const insets = useSafeAreaInsets();
  const tabBarInset = useTabBarInset();
  const now = useNow({ updateInterval: MINUTE_MS });
  const { conversations, isLoading, error, refresh } = useConversations();
  const [pulling, setPulling] = useState(false);

  async function pull() {
    setPulling(true);
    try {
      await refresh();
    } finally {
      setPulling(false);
    }
  }

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
        <Text accessibilityRole="header" style={styles.title}>
          {t("title")}
        </Text>
      </View>
      <FlatList
        testID="conversations"
        data={conversations}
        extraData={now}
        keyExtractor={(conversation) => String(conversation.id)}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ paddingBottom: tabBarInset }}
        scrollIndicatorInsets={{ bottom: tabBarInset }}
        refreshControl={
          <RefreshControl refreshing={pulling} onRefresh={() => void pull()} />
        }
        renderItem={({ item }) => (
          <ConversationRow conversation={item} now={now} />
        )}
        ListEmptyComponent={
          error ? (
            <LoadError error={error} onRetry={() => void refresh()} />
          ) : (
            <Text style={styles.status}>
              {t(isLoading ? "loadingConversations" : "noConversations")}
            </Text>
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.white,
  },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
  },
  title: {
    fontFamily: DDin.bold,
    fontSize: 20,
    lineHeight: 28,
    color: Brand.gray800,
  },
  status: {
    padding: 16,
    fontFamily: DDin.regular,
    fontSize: 16,
    textAlign: "center",
    color: "#6B7280",
  },
});
