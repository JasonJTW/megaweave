import { router } from "expo-router";
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useTranslations } from "use-intl";

import { Brand, DDin } from "@/constants/brand";
import { useAuth } from "@/lib/auth";

/** The messages screens, or a prompt to sign in; signed out, `children` never mount. */
export function SignedInOnly({ children }: { children: ReactNode }) {
  const auth = useAuth();
  if (auth.status === "signedIn") return children;
  return (
    <View style={styles.screen}>
      {auth.status === "loading" ? (
        <ActivityIndicator color={Brand.primary} />
      ) : (
        <SignInPrompt />
      )}
    </View>
  );
}

function SignInPrompt() {
  const t = useTranslations("App");
  const tAuth = useTranslations("Auth");
  return (
    <>
      <Text accessibilityRole="header" style={styles.title}>
        {t("signInRequired")}
      </Text>
      <Text style={styles.hint}>{t("chat.signInHint")}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.navigate("/profile")}
        style={({ pressed }) => [styles.button, pressed && { opacity: 0.7 }]}
      >
        <Text style={styles.buttonLabel}>{tAuth("signIn")}</Text>
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
    backgroundColor: Brand.white,
  },
  title: {
    fontFamily: DDin.bold,
    fontSize: 20,
    color: Brand.gray800,
  },
  hint: {
    fontFamily: DDin.regular,
    fontSize: 16,
    textAlign: "center",
    color: "#6B7280",
  },
  button: {
    marginTop: 8,
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: Brand.primary,
  },
  buttonLabel: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    color: Brand.white,
  },
});
