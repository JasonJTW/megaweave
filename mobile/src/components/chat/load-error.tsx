import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { Brand, DDin } from "@/constants/brand";
import { useApiErrorMessage } from "@/i18n/display";

/** What went wrong while loading, and a button to try again. */
export function LoadError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const t = useTranslations("App");
  const errorMessage = useApiErrorMessage();
  return (
    <View style={styles.container}>
      <Text accessibilityRole="alert" style={styles.message}>
        {errorMessage(error)}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onRetry}
        style={({ pressed }) => [styles.button, pressed && { opacity: 0.6 }]}
      >
        <Text style={styles.label}>{t("retry")}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    gap: 16,
    padding: 24,
  },
  message: {
    fontFamily: DDin.regular,
    fontSize: 16,
    textAlign: "center",
    color: "#6B7280",
  },
  button: {
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: Brand.primary,
  },
  label: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    color: Brand.primary,
  },
});
