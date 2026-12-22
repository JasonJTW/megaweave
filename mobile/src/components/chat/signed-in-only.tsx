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

/** A screen, or a prompt to sign in; signed out, `children` never mount. */
export function SignedInOnly({
  children,
  hint,
  header,
}: {
  children: ReactNode;
  /** Why to sign in; by default, to read messages. */
  hint?: string;
  /** Shown above the prompt, on a page that needs its own way back. */
  header?: ReactNode;
}) {
  const auth = useAuth();
  if (auth.status === "signedIn") return children;
  return (
    <View style={styles.screen}>
      {header}
      <View style={styles.prompt}>
        {auth.status === "loading" ? (
          <ActivityIndicator color={Brand.primary} />
        ) : (
          <SignInPrompt hint={hint} />
        )}
      </View>
    </View>
  );
}

function SignInPrompt({ hint }: { hint?: string }) {
  const t = useTranslations("App");
  const tAuth = useTranslations("Auth");
  return (
    <>
      <Text accessibilityRole="header" style={styles.title}>
        {t("signInRequired")}
      </Text>
      <Text style={styles.hint}>{hint ?? t("chat.signInHint")}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push("/sign-in")}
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
    backgroundColor: Brand.white,
  },
  prompt: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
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
