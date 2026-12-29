import { Pressable, StyleSheet, Text, View } from "react-native";

import { Brand, DDin } from "@/constants/brand";

type Props = { message: string; action: string; onPress: () => void };

/** A centred sentence and the one button that gets the user past it. */
export function MessageWithAction({ message, action, onPress }: Props) {
  return (
    <View style={styles.container}>
      <Text style={styles.message}>{message}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Text style={styles.label}>{action}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    gap: 20,
    paddingHorizontal: 32,
  },
  message: {
    textAlign: "center",
    fontFamily: DDin.medium,
    fontSize: 16,
    lineHeight: 24,
    color: Brand.forest,
  },
  button: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 32,
    borderRadius: 24,
    backgroundColor: Brand.primary,
  },
  pressed: {
    opacity: 0.7,
  },
  label: {
    fontFamily: DDin.semibold,
    fontSize: 18,
    lineHeight: 24,
    color: Brand.white,
  },
});
