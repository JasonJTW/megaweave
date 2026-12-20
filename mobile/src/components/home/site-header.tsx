import { Pressable, StyleSheet, Text, View } from "react-native";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

// The web's mobile navbar: the wordmark, then the hot-picks flame and the profile icon.
// Its hamburger menu is left out; the tab bar does that job in the app.
export function SiteHeader({
  onFlamePress,
  onProfilePress,
}: {
  onFlamePress: () => void;
  onProfilePress: () => void;
}) {
  return (
    <View style={styles.bar}>
      <Text style={styles.wordmark} accessibilityRole="header">
        megaweaving
      </Text>
      <View style={styles.actions}>
        <IconButton label="熱門" onPress={onFlamePress}>
          <WebIcon name="flame" color="#F97316" width={20} />
        </IconButton>
        <IconButton label="我的" onPress={onProfilePress}>
          <WebIcon name="user" color={Brand.forestDark} width={19} />
        </IconButton>
      </View>
    </View>
  );
}

function IconButton({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => [styles.icon, pressed && { opacity: 0.5 }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    height: 64,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  wordmark: {
    fontFamily: DDin.bold,
    fontSize: 28,
    color: Brand.primary,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 20,
  },
  icon: {
    padding: 4,
  },
});
