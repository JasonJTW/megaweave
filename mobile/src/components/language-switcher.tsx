import { Pressable, StyleSheet, Text } from "react-native";
import { useLocale, useTranslations } from "use-intl";

import { Brand, DDin } from "@/constants/brand";
import { LOCALES, useSetLocale } from "@/i18n";
import { apiPut } from "@/lib/api";
import { useAuth } from "@/lib/auth";

// Switches to the other language, labelled in that language (the web's LanguageSwitcher).
// A signed-in user's choice is also saved as the account language, which emails and
// Pushes use.
export function LanguageSwitcher() {
  const t = useTranslations("LanguageSwitcher");
  const current = useLocale();
  const setLocale = useSetLocale();
  const { status } = useAuth();
  const target = LOCALES.find((locale) => locale !== current) ?? current;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("label")}: ${t(target)}`}
      hitSlop={8}
      onPress={() => {
        setLocale(target);
        if (status !== "signedIn") return;
        apiPut("/api/me/locale", { locale: target }).catch((error) =>
          console.warn("Could not save the account language", error),
        );
      }}
      style={({ pressed }) => [styles.button, pressed && { opacity: 0.6 }]}
    >
      <Text style={styles.label}>{t(target)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#C4D0C2",
  },
  label: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    color: Brand.forestDark,
  },
});
