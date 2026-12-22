import { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";

import { WebIcon } from "@/components/icons/web-icon";
import { UpdateVersion } from "@/components/update-version";
import { Brand, DDin } from "@/constants/brand";
import { BottomTabInset } from "@/constants/theme";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  ProviderNotSetUpError,
  type SocialProvider,
} from "@/lib/social-sign-in";

type Mode = "login" | "register";

// Sign in or register, laid out like the web's mobile /signin page: the logo, a big
// title, the login/register switch, Google and Facebook, then the email form.
export function SignInScreen() {
  const { signIn, signUp, signInWith } = useAuth();
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The disabled button doesn't stop the keyboard's return key; a ref (unlike state)
  // blocks a second submit even before the next render.
  const inFlight = useRef(false);

  const formReady =
    email.trim() !== "" &&
    password !== "" &&
    (mode === "login" || username.trim() !== "");

  async function run(action: () => Promise<unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(signInErrorMessage(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function submit() {
    if (!formReady) return;
    void run(() =>
      mode === "login"
        ? signIn(email.trim(), password)
        : signUp(username.trim(), email.trim(), password),
    );
  }

  function socialSignIn(provider: SocialProvider) {
    void run(() => signInWith(provider));
  }

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <WebIcon name="weaving" color={Brand.forest} width={150} />
          <Text style={styles.title} accessibilityRole="header">
            {mode === "register" ? "註冊" : "登入"}
          </Text>

          <ModeSwitch
            mode={mode}
            onChange={(next) => {
              setMode(next);
              setError(null);
            }}
          />
          <View style={styles.divider} />

          <View style={styles.group}>
            <OutlineButton
              icon="google"
              label="使用 Google 帳戶登入"
              onPress={() => socialSignIn("google")}
              disabled={busy}
            />
            <OutlineButton
              icon="facebook"
              label="使用 Facebook 帳戶登入"
              onPress={() => socialSignIn("facebook")}
              disabled={busy}
            />
          </View>
          <Text style={styles.or}>或</Text>

          <View style={styles.group}>
            {mode === "register" && (
              <Field label="使用者名稱">
                <TextInput
                  style={styles.input}
                  value={username}
                  onChangeText={setUsername}
                  placeholder="請輸入您的使用者名稱"
                  placeholderTextColor={Brand.primary75}
                  autoCapitalize="none"
                  autoComplete="username-new"
                  textContentType="nickname"
                />
              </Field>
            )}
            <Field label="電子郵件">
              <TextInput
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                placeholder="請輸入您的電子郵件"
                placeholderTextColor={Brand.primary75}
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                textContentType="username"
              />
            </Field>
            <Field label="密碼">
              <View>
                <TextInput
                  style={[styles.input, styles.passwordInput]}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="請輸入您的密碼"
                  placeholderTextColor={Brand.primary75}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                  textContentType={
                    mode === "login" ? "password" : "newPassword"
                  }
                  onSubmitEditing={submit}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? "隱藏密碼" : "顯示密碼"}
                  onPress={() => setShowPassword((shown) => !shown)}
                  hitSlop={8}
                  style={styles.eye}
                >
                  <WebIcon
                    name={showPassword ? "eyeClosed" : "eye"}
                    color="#9CA3AF"
                    width={20}
                  />
                </Pressable>
              </View>
            </Field>

            {error && <Text style={styles.error}>{error}</Text>}

            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !formReady || busy }}
              disabled={!formReady || busy}
              onPress={submit}
              style={({ pressed }) => [
                styles.submit,
                (!formReady || busy) && styles.submitDisabled,
                pressed && { opacity: 0.8 },
              ]}
            >
              <Text style={styles.submitLabel}>
                {mode === "login"
                  ? busy
                    ? "登入中⋯"
                    : "登入"
                  : busy
                    ? "註冊中⋯"
                    : "註冊"}
              </Text>
            </Pressable>
          </View>
          <UpdateVersion color={Brand.forestDark} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// The login / register pill switch; the green pill slides under the chosen side.
function ModeSwitch({
  mode,
  onChange,
}: {
  mode: Mode;
  onChange: (mode: Mode) => void;
}) {
  const [half, setHalf] = useState(0);
  const offset = useSharedValue(0);
  useEffect(() => {
    offset.value = withSpring(mode === "login" ? 0 : half, {
      damping: 20,
      stiffness: 220,
    });
  }, [half, mode, offset]);
  const pill = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.value }],
  }));

  return (
    <View
      style={styles.switch}
      accessibilityRole="tablist"
      onLayout={(e: LayoutChangeEvent) =>
        setHalf((e.nativeEvent.layout.width - 8) / 2)
      }
    >
      <Animated.View style={[styles.switchPill, { width: half }, pill]} />
      {(["login", "register"] as const).map((option) => (
        <Pressable
          key={option}
          accessibilityRole="tab"
          accessibilityState={{ selected: mode === option }}
          onPress={() => onChange(option)}
          style={styles.switchOption}
        >
          <Text
            style={[
              styles.switchLabel,
              { color: mode === option ? Brand.white : Brand.forestDark },
            ]}
          >
            {option === "login" ? "登入" : "註冊"}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function OutlineButton({
  icon,
  label,
  onPress,
  disabled,
}: {
  icon: "google" | "facebook";
  label: string;
  onPress: () => void;
  disabled: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.outline,
        (pressed || disabled) && { opacity: 0.6 },
      ]}
    >
      <WebIcon name={icon} color={Brand.forestDark} width={20} />
      <Text style={styles.outlineLabel}>{label}</Text>
    </Pressable>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

// The server's error codes (server/src/utils/errorCodes.ts), worded like the web's Errors
// translations; never errorMessage.
export function signInErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    if (error instanceof ProviderNotSetUpError) {
      return "這個版本還沒設定好這個登入方式";
    }
    return "連不到 server，請稍後再試";
  }
  switch (error.code) {
    case "INVALID_CREDENTIALS":
      return "Email 或密碼錯誤。";
    case "VALIDATION_FAILED":
      return "輸入的資料格式不正確：使用者名稱至少 3 個字，密碼至少 8 個字元。";
    case "ACCOUNT_EXISTS":
      return "這個 Email 已經註冊過了，請直接登入。";
    case "USE_SOCIAL_SIGNIN":
      return "這個 Email 是用 Google 或 Facebook 註冊的，請改用那個方式登入。";
    case "INVALID_SOCIAL_TOKEN":
      return "社群帳號驗證失敗，請重新登入。";
    case "SERVICE_UNAVAILABLE":
      return "服務暫時無法使用，請稍後再試。";
    case "RATE_LIMITED":
      return "操作太頻繁，請稍後再試。";
    default:
      return `登入失敗（${error.code ?? error.status}）`;
  }
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.secondary,
  },
  content: {
    alignItems: "center",
    paddingHorizontal: 32,
    paddingTop: 32,
    paddingBottom: BottomTabInset + 48,
    gap: 24,
  },
  title: {
    fontFamily: DDin.bold,
    fontSize: 48,
    color: Brand.forestDark,
  },
  switch: {
    alignSelf: "stretch",
    height: 50,
    borderRadius: 25,
    padding: 4,
    flexDirection: "row",
  },
  switchPill: {
    position: "absolute",
    top: 4,
    bottom: 4,
    left: 4,
    borderRadius: 21,
    backgroundColor: Brand.forest,
  },
  switchOption: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  switchLabel: {
    fontFamily: DDin.semibold,
    fontSize: 18,
  },
  divider: {
    alignSelf: "stretch",
    height: 1,
    backgroundColor: "rgba(178,169,134,0.2)",
  },
  group: {
    alignSelf: "stretch",
    paddingHorizontal: 8,
    gap: 16,
  },
  outline: {
    height: 52,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: "#C4D0C2",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  outlineLabel: {
    fontFamily: DDin.semibold,
    fontSize: 18,
    color: Brand.forestDark,
  },
  or: {
    fontFamily: DDin.semibold,
    fontSize: 16,
    color: Brand.forestDark,
  },
  field: {
    gap: 8,
  },
  label: {
    paddingHorizontal: 4,
    fontFamily: DDin.medium,
    fontSize: 16,
    color: Brand.forestDark,
  },
  input: {
    height: 50,
    borderRadius: 25,
    borderWidth: 1,
    borderColor: "#C4D0C2",
    paddingHorizontal: 20,
    fontFamily: DDin.regular,
    fontSize: 18,
    color: Brand.primary,
  },
  passwordInput: {
    paddingRight: 52,
  },
  eye: {
    position: "absolute",
    right: 20,
    top: 15,
  },
  error: {
    color: "#C0392B",
    fontFamily: DDin.medium,
    fontSize: 15,
  },
  submit: {
    height: 52,
    borderRadius: 26,
    backgroundColor: Brand.primary75,
    alignItems: "center",
    justifyContent: "center",
  },
  submitDisabled: {
    opacity: 0.6,
  },
  submitLabel: {
    fontFamily: DDin.bold,
    fontSize: 20,
    color: Brand.white,
  },
});
