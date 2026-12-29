import { StyleSheet, View } from "react-native";

import { WebIcon } from "@/components/icons/web-icon";

const COMMENT = {
  icon: "message",
  color: "#3B82F6",
  background: "#DBEAFE",
} as const;
const LOOKS = {
  LIKE: { icon: "heart", color: "#EC4899", background: "#FCE7F3" },
  COMMENT,
  COMMENT_REPLY: COMMENT,
} as const;
const OTHER = {
  icon: "monitor",
  color: "#22C55E",
  background: "#DCFCE7",
} as const;

export function TypeIcon({ type }: { type: string }) {
  const { icon, color, background } =
    type in LOOKS ? LOOKS[type as keyof typeof LOOKS] : OTHER;
  return (
    <View style={[styles.circle, { backgroundColor: background }]}>
      <WebIcon name={icon} color={color} width={20} />
    </View>
  );
}

const styles = StyleSheet.create({
  circle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
