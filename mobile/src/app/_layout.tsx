import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useColorScheme } from "react-native";

import { AnimatedSplashOverlay } from "@/components/animated-icon";
import { ToastProvider } from "@/components/toast";
import { I18nProvider } from "@/i18n";
import { AuthProvider } from "@/lib/auth";
import { ChatLive } from "@/lib/chat";
import { NotificationsLive } from "@/lib/notifications";
import { SocketProvider } from "@/lib/socket";
import { ApiSWRProvider } from "@/lib/swr";

SplashScreen.preventAutoHideAsync();

export const unstable_settings = {
  // A page opened by a link has the tabs below it.
  anchor: "(tabs)",
};

// The tabs, and the pages shown over them (a post, a profile, ...). Those pages stay out of
// the tabs' own stacks, so going back returns to the tab as it was left.
export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <AuthProvider>
      <I18nProvider>
        <ToastProvider>
          <ApiSWRProvider>
            <SocketProvider>
              <ChatLive />
              <NotificationsLive />
              <ThemeProvider
                value={colorScheme === "dark" ? DarkTheme : DefaultTheme}
              >
                {/* Every screen is light, also when the phone is in dark mode. */}
                <StatusBar style="dark" />
                <AnimatedSplashOverlay />
                <Stack screenOptions={{ headerShown: false }} />
              </ThemeProvider>
            </SocketProvider>
          </ApiSWRProvider>
        </ToastProvider>
      </I18nProvider>
    </AuthProvider>
  );
}
