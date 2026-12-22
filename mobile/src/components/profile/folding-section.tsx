import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { WebIcon } from "@/components/icons/web-icon";
import { LINE } from "@/components/profile/card";
import { Brand, DDin } from "@/constants/brand";

/** A titled part of a profile that folds (the web's Drawer). */
export function FoldingSection({
  title,
  expanded,
  onToggle,
  children,
}: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={styles.header}
      >
        <Text style={styles.title}>{title}</Text>
        <View style={expanded && { transform: [{ rotate: "180deg" }] }}>
          <WebIcon name="chevronDown" color={Brand.forestDark} width={20} />
        </View>
      </Pressable>
      {expanded && children}
    </View>
  );
}

export function SectionEmpty({ children }: { children: string }) {
  return <Text style={styles.empty}>{children}</Text>;
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    marginVertical: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  title: {
    fontFamily: DDin.bold,
    fontSize: 28,
    lineHeight: 42,
    color: Brand.forestDark,
  },
  empty: {
    paddingVertical: 32,
    textAlign: "center",
    fontFamily: DDin.regular,
    fontSize: 16,
    color: "#6B7280",
  },
});
