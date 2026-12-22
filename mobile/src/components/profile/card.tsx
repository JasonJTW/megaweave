import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { WebIcon } from "@/components/icons/web-icon";
import type { WebIconName } from "@/components/icons/web-icons";
import { Brand, DDin } from "@/constants/brand";

/** The web's `primary-30`: card borders and dividers. */
export const LINE = "#C4D0C2";

// A bordered card with an icon, a title and (usually) its EditControls.
export function Card({
  icon,
  title,
  titleSize = 18,
  tinted = false,
  controls,
  children,
}: {
  icon: WebIconName;
  title: string;
  titleSize?: number;
  tinted?: boolean;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={[styles.card, tinted && styles.tinted]}>
      <View style={styles.header}>
        <View style={styles.heading}>
          <WebIcon name={icon} color={Brand.forestDark} width={20} />
          <Text
            accessibilityRole="header"
            style={[styles.title, { fontSize: titleSize }]}
          >
            {title}
          </Text>
        </View>
        {controls}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: Brand.white,
    padding: 24,
  },
  tinted: {
    backgroundColor: Brand.primary15,
  },
  header: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  heading: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  title: {
    flexShrink: 1,
    fontFamily: DDin.bold,
    color: Brand.forestDark,
  },
});
