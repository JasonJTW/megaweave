import { DarkTheme, DefaultTheme, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useColorScheme } from "react-native";

import { AnimatedSplashOverlay } from "@/components/animated-icon";
import AppTabs from "@/components/app-tabs";
import { ToastProvider } from "@/components/toast";
import { I18nProvider } from "@/i18n";
import { AuthProvider } from "@/lib/auth";
import { ChatLive } from "@/lib/chat";
import { NotificationsLive } from "@/lib/notifications";
import { SocketProvider } from "@/lib/socket";
import { ApiSWRProvider } from "@/lib/swr";

SplashScreen.preventAutoHideAsync();

export default function TabLayout() {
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
                <AnimatedSplashOverlay />
                <AppTabs />
              </ThemeProvider>
            </SocketProvider>
          </ApiSWRProvider>
        </ToastProvider>
      </I18nProvider>
    </AuthProvider>
  );
}
