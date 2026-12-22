import { render } from "@testing-library/react-native";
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

/** Renders a screen inside the root layout's providers (without the live socket). */
export function renderScreen(screen: ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AuthProvider>
        <I18nProvider>
          <ToastProvider>
            <ApiSWRProvider>{screen}</ApiSWRProvider>
          </ToastProvider>
        </I18nProvider>
      </AuthProvider>
    </SafeAreaProvider>,
  );
}
