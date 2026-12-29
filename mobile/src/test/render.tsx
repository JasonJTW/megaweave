import { render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ToastProvider } from "@/components/toast";
import { I18nProvider } from "@/i18n";
import { AuthProvider } from "@/lib/auth";
import { ApiSWRProvider } from "@/lib/swr";

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, right: 0, bottom: 34, left: 0 },
};

const inProviders = (element: ReactElement) => (
  <SafeAreaProvider initialMetrics={METRICS}>
    <AuthProvider>
      <I18nProvider>
        <ToastProvider>
          <ApiSWRProvider>{element}</ApiSWRProvider>
        </ToastProvider>
      </I18nProvider>
    </AuthProvider>
  </SafeAreaProvider>
);

/** Renders a screen inside the root layout's providers (without the live socket). */
export const renderScreen = (element: ReactElement) =>
  render(inProviders(element));

/** Renders it again in place, keeping its state. */
export const rerenderScreen = (element: ReactElement) =>
  screen.rerender(inProviders(element));
