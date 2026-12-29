import { useLocalSearchParams } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { SignInScreen } from "@/components/auth/sign-in-screen";
import { SignedInProfile } from "@/components/profile/signed-in-profile";
import { Brand } from "@/constants/brand";
import { useAuth } from "@/lib/auth";

export default function ProfileScreen() {
  const auth = useAuth();
  const params = useLocalSearchParams<{ highlightWeaveId?: string }>();

  if (auth.status === "signedOut") return <SignInScreen />;
  if (auth.status === "signedIn") {
    // The key drops half-typed edits when another account signs in.
    return (
      <SignedInProfile
        key={auth.user.userId}
        user={auth.user}
        highlightWeaveId={Number(params.highlightWeaveId) || undefined}
      />
    );
  }
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={Brand.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Brand.primary5,
  },
});
