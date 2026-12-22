import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import {
  ProfileAvatar,
  type ChatPartner,
} from "@/components/chat/profile-avatar";
import { DDin } from "@/constants/brand";

export function ChatHeader({ partner }: { partner: ChatPartner | undefined }) {
  const t = useTranslations("Chat");
  const tApp = useTranslations("App.chat");
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tApp("back")}
        hitSlop={12}
        // Always the list, as on the web, also after a chat opened from another chat.
        onPress={() => router.dismissTo("/messages")}
      >
        <WebIcon name="arrowLeft" color="#000000" width={24} />
      </Pressable>
      {partner && <ProfileAvatar partner={partner} size={40} initials={2} />}
      <Text accessibilityRole="header" style={styles.name} numberOfLines={1}>
        {partner?.name || t("chatFallback")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
    backgroundColor: "#FFFFFF",
  },
  name: {
    flex: 1,
    fontFamily: DDin.bold,
    fontWeight: "700",
    fontSize: 16,
    color: "#000000",
  },
});
