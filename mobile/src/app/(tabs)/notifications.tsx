import { router } from "expo-router";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { MessageWithAction } from "@/components/notifications/message-with-action";
import { NotificationList } from "@/components/notifications/notification-list";
import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";
import { useOpenAppLink } from "@/lib/app-link";
import { useAuth } from "@/lib/auth";
import { useNotifications, type NotificationItem } from "@/lib/notifications";

export default function NotificationsScreen() {
  const auth = useAuth();
  const t = useTranslations("Notifications");
  const tAuth = useTranslations("Auth");

  if (auth.status === "signedOut") {
    return (
      <View style={[styles.screen, styles.centered]}>
        <MessageWithAction
          message={t("signInToView")}
          action={tAuth("signIn")}
          onPress={() => router.navigate("/profile")}
        />
      </View>
    );
  }
  return <Inbox />;
}

function Inbox() {
  const t = useTranslations("Notifications");
  const tApp = useTranslations("App");
  const errorMessage = useApiErrorMessage();
  const openLink = useOpenAppLink();
  const { notifications, loading, error, refresh, markAsRead, markAllAsRead } =
    useNotifications();

  if (loading) {
    return (
      <View style={[styles.screen, styles.centered, styles.loadingScreen]}>
        <ActivityIndicator size="large" color={Brand.forest} />
        <Text style={styles.loading}>{t("loading")}</Text>
      </View>
    );
  }
  if (error && notifications.length === 0) {
    return (
      <View style={[styles.screen, styles.centered]}>
        <MessageWithAction
          message={errorMessage(error)}
          action={tApp("retry")}
          onPress={() => void refresh()}
        />
      </View>
    );
  }

  function openItem(item: NotificationItem) {
    if (!item.is_read) void markAsRead(item.id);
    openLink(item.link);
  }

  return (
    <View style={styles.screen}>
      <NotificationList
        notifications={notifications}
        notice={error ? errorMessage(error) : undefined}
        onPressItem={openItem}
        onMarkAllRead={() => void markAllAsRead()}
        onRefresh={refresh}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.white,
  },
  centered: {
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  loadingScreen: {
    backgroundColor: "#FDFCE8",
  },
  loading: {
    fontFamily: DDin.medium,
    fontSize: 16,
    lineHeight: 24,
    color: Brand.forest,
  },
});
