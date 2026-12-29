import * as Haptics from "expo-haptics";
import { NativeTabs } from "expo-router/native-tabs";
import { useColorScheme } from "react-native";
import { useTranslations } from "use-intl";

import { Colors } from "@/constants/theme";
import { useUnreadMessages } from "@/lib/chat";
import { useUnreadNotifications } from "@/lib/notifications";

const badge = (count: number) => (count > 99 ? "99+" : String(count));

export default function AppTabs() {
  const t = useTranslations("App.tabs");
  const unreadMessages = useUnreadMessages();
  const unreadNotifications = useUnreadNotifications();
  const scheme = useColorScheme();
  const colors = Colors[scheme === "dark" ? "dark" : "light"];

  return (
    <NativeTabs
      backgroundColor={colors.background}
      indicatorColor={colors.backgroundElement}
      labelStyle={{ selected: { color: colors.text } }}
      screenListeners={{
        tabPress: ({ data }) => {
          // A disabled tab emits tabPress but does not navigate, so skip the buzz.
          if (!data.isPrevented) Haptics.impactAsync();
        },
      }}
      iconColor={{ default: colors.textSecondary, selected: colors.text }}
    >
      {/* `name` must match a file in src/app/ (index.tsx, messages/, ...). */}
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label hidden>{t("home")}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: "house", selected: "house.fill" }}
          md="home"
        />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="messages">
        <NativeTabs.Trigger.Label hidden>
          {t("messages")}
        </NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{
            default: "bubble.left.and.bubble.right",
            selected: "bubble.left.and.bubble.right.fill",
          }}
          md="chat"
        />
        {unreadMessages > 0 && (
          <NativeTabs.Trigger.Badge>
            {badge(unreadMessages)}
          </NativeTabs.Trigger.Badge>
        )}
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="notifications">
        <NativeTabs.Trigger.Label hidden>
          {t("notifications")}
        </NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: "bell", selected: "bell.fill" }}
          md="notifications"
        />
        {unreadNotifications > 0 && (
          <NativeTabs.Trigger.Badge>
            {badge(unreadNotifications)}
          </NativeTabs.Trigger.Badge>
        )}
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="profile">
        <NativeTabs.Trigger.Label hidden>
          {t("profile")}
        </NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: "person", selected: "person.fill" }}
          md="person"
        />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
