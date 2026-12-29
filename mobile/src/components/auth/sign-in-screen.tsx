import { useEffect, useRef, useState, type ReactNode } from "react";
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
import { useLocale, useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { LanguageSwitcher } from "@/components/language-switcher";
import { UpdateVersion } from "@/components/update-version";
import { Brand, DDin } from "@/constants/brand";
import { BottomTabInset } from "@/constants/theme";
import { useApiErrorMessage } from "@/i18n/display";
import { ApiError } from "@/lib/api";
import { USERNAME_MAX_LENGTH, useAuth } from "@/lib/auth";
import { openWeb } from "@/lib/open-web";
import {
  ProviderNotSetUpError,
  type SocialProvider,
} from "@/lib/social-sign-in";

type Mode = "login" | "register";

// Sign in or register, laid out like the web's mobile /signin page: the logo, a big
// title, the login/register switch, Google and Facebook, then the email form.
export function SignInScreen({
  header,
}: {
  /** The top of the screen, below the status bar, when it is a page of its own. */
  header?: ReactNode;
}) {
  const { signIn, signUp, signInWith } = useAuth();
  const t = useTranslations("Auth");
  const locale = useLocale();
  const errorMessage = useSignInErrorMessage();
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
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
      setError(e);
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
        : signUp(username.trim(), email.trim(), password, locale),
    );
  }

  function socialSignIn(provider: SocialProvider) {
    void run(() => signInWith(provider));
  }

  return (
    <SafeAreaView style={styles.screen} edges={header ? [] : ["top"]}>
      {header}
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.language}>
            <LanguageSwitcher />
          </View>
          <WebIcon name="weaving" color={Brand.forest} width={150} />
          <Text style={styles.title} accessibilityRole="header">
            {mode === "register" ? t("register") : t("logIn")}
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
              label={t("logInWithGoogle")}
              onPress={() => socialSignIn("google")}
              disabled={busy}
            />
            <OutlineButton
              icon="facebook"
              label={t("logInWithFacebook")}
              onPress={() => socialSignIn("facebook")}
              disabled={busy}
            />
          </View>
          <Text style={styles.or}>{t("or")}</Text>

          <View style={styles.group}>
            {mode === "register" && (
              <Field label={t("username")}>
                <TextInput
                  style={styles.input}
                  value={username}
                  onChangeText={setUsername}
                  maxLength={USERNAME_MAX_LENGTH}
                  placeholder={t("usernamePlaceholder")}
                  placeholderTextColor={Brand.primary75}
                  autoCapitalize="none"
                  autoComplete="username-new"
                  textContentType="nickname"
                />
              </Field>
            )}
            <Field label={t("email")}>
              <TextInput
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                placeholder={t("emailPlaceholder")}
                placeholderTextColor={Brand.primary75}
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                textContentType="username"
              />
            </Field>
            <Field label={t("password")}>
              <View>
                <TextInput
                  style={[styles.input, styles.passwordInput]}
                  value={password}
                  onChangeText={setPassword}
                  placeholder={t("passwordPlaceholder")}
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
                  accessibilityLabel={
                    showPassword ? t("hidePassword") : t("showPassword")
                  }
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

            {error != null && (
              <Text accessibilityRole="alert" style={styles.error}>
                {errorMessage(error, mode)}
              </Text>
            )}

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
                    ? t("loggingIn")
                    : t("logIn")
                  : busy
                    ? t("signingUp")
                    : t("signUp")}
              </Text>
            </Pressable>
            {mode === "login" && (
              <Pressable
                accessibilityRole="link"
                // The website sends the link, which opens in the browser too (ADR 0018)
                onPress={() => void openWeb("/forgot-password", locale)}
                hitSlop={8}
                style={styles.forgot}
              >
                <Text style={styles.forgotLabel}>{t("forgotPassword")}</Text>
              </Pressable>
            )}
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
  const t = useTranslations("Auth");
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
            {option === "login" ? t("logIn") : t("register")}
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

// What each failed way of signing in says, in the current language.
function useSignInErrorMessage() {
  const t = useTranslations("Auth");
  const tApp = useTranslations("App");
  const apiErrorMessage = useApiErrorMessage();

  return (error: unknown, mode: Mode): string => {
    if (error instanceof ProviderNotSetUpError) return tApp("providerNotSetUp");
    // The form can't mark the field, so say what the server requires of each.
    if (error instanceof ApiError && error.code === "VALIDATION_FAILED") {
      return tApp("profile.credentialRules");
    }
    return apiErrorMessage(
      error,
      mode === "login" ? t("signInFailed") : t("signUpFailed"),
    );
  };
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Brand.secondary,
  },
  content: {
    alignItems: "center",
    paddingHorizontal: 32,
    paddingTop: 16,
    paddingBottom: BottomTabInset + 48,
    gap: 24,
  },
  language: {
    alignSelf: "stretch",
    alignItems: "flex-end",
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
  forgot: {
    alignSelf: "center",
  },
  forgotLabel: {
    fontFamily: DDin.bold,
    fontSize: 16,
    color: Brand.forestDark,
  },
});
