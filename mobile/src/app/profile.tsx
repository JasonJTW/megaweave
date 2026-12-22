import { ActivityIndicator, Pressable, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { SignInScreen } from "@/components/auth/sign-in-screen";
import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { UpdateVersion } from "@/components/update-version";
import { BottomTabInset, Spacing } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";
import { useAuth, type SessionUser } from "@/lib/auth";

export default function ProfileScreen() {
  const auth = useAuth();

  if (auth.status === "signedOut") return <SignInScreen />;
  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        {auth.status === "loading" && <ActivityIndicator />}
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
      <UpdateVersion />
    </>
  );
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
  button: {
    alignItems: "center",
    padding: Spacing.three,
    borderRadius: Spacing.two,
    alignSelf: "stretch",
  },
});
