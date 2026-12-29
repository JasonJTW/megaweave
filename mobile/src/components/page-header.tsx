import { router } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";

/** Leaves a page shown over the tabs, back to where it was opened from. */
export function goBack() {
  if (router.canGoBack()) router.back();
  // Opened by a link, with nothing below it.
  else router.replace("/");
}

/** The top of a page shown over the tabs: a back button, then `children`. */
export function PageHeader({ children }: { children?: ReactNode }) {
  const t = useTranslations("App.chat");
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("back")}
        onPress={goBack}
        style={({ pressed }) => [styles.back, pressed && { opacity: 0.5 }]}
      >
        <WebIcon name="arrowLeft" color="#000000" width={28} />
      </Pressable>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingBottom: 4,
  },
  back: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
});
