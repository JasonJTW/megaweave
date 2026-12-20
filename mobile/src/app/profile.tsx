import { useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { BottomTabInset, Spacing } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";
import { ApiError } from "@/lib/api";
import { useAuth, type SessionUser } from "@/lib/auth";

export default function ProfileScreen() {
  const auth = useAuth();

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        {auth.status === "loading" && <ActivityIndicator />}
        {auth.status === "signedOut" && <SignInForm />}
        {auth.status === "signedIn" && <SignedIn user={auth.user} />}
      </SafeAreaView>
    </ThemedView>
  );
}

function SignedIn({ user }: { user: SessionUser }) {
  const { signOut } = useAuth();

  return (
    <>
      <ThemedText type="subtitle">{user.username}</ThemedText>
      <ThemedText themeColor="textSecondary">{user.email}</ThemedText>
      <Button label="登出" onPress={signOut} />
    </>
  );
}

function SignInForm() {
  const { signIn } = useAuth();
  const theme = useTheme();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The disabled button doesn't stop the keyboard's return key; a ref (unlike state)
  // blocks a second submit even before the next render.
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current || !email || !password) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await signIn(email.trim(), password);
    } catch (e) {
      setError(signInErrorMessage(e));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  const inputStyle = [
    styles.input,
    { color: theme.text, backgroundColor: theme.backgroundElement },
  ];

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.form}
    >
      <ThemedText type="subtitle">登入</ThemedText>
      <TextInput
        style={inputStyle}
        placeholder="Email"
        placeholderTextColor={theme.textSecondary}
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
      />
      <TextInput
        style={inputStyle}
        placeholder="密碼"
        placeholderTextColor={theme.textSecondary}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
        textContentType="password"
        onSubmitEditing={submit}
      />
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      <Button
        label={submitting ? "登入中…" : "登入"}
        onPress={submit}
        disabled={submitting || !email || !password}
      />
    </KeyboardAvoidingView>
  );
}

// The server's error codes (server/src/utils/errorCodes.ts); never show errorMessage.
function signInErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "連不到 server，請稍後再試";
  switch (error.code) {
    case "INVALID_CREDENTIALS":
      return "Email 或密碼錯誤";
    case "VALIDATION_FAILED":
      return "請檢查 Email 格式，密碼至少 8 個字元";
    case "USE_SOCIAL_SIGNIN":
      return "這個帳號是用 Google 或 Facebook 註冊的，App 目前還不支援";
    case "RATE_LIMITED":
      return "嘗試太多次，請稍後再試";
    default:
      return `登入失敗（${error.code ?? error.status}）`;
  }
}

function Button({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: theme.text,
          opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
        },
      ]}
    >
      <ThemedText type="smallBold" style={{ color: theme.background }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingBottom: BottomTabInset,
  },
  form: {
    alignSelf: "stretch",
    gap: Spacing.three,
  },
  input: {
    padding: Spacing.three,
    borderRadius: Spacing.two,
    fontSize: 16,
  },
  error: {
    color: "#E5484D",
  },
  button: {
    alignItems: "center",
    padding: Spacing.three,
    borderRadius: Spacing.two,
    alignSelf: "stretch",
  },
});
