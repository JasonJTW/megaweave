import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";
import { Brand, DDin } from "@/constants/brand";

type PostType = "wish" | "share";

// The "+ Wish" / "+ Share" pair that stays under the header while the feed scrolls, on
// frosted glass like the web's refractive bar. `children` go below, on the same glass.
export function CreatePostBar({
  onPress,
  children,
}: {
  onPress: (type: PostType) => void;
  children?: ReactNode;
}) {
  const t = useTranslations("HomeFeed");
  return (
    <GlassView
      style={[styles.bar, !isLiquidGlassAvailable() && styles.fallback]}
      glassEffectStyle="clear"
    >
      <View style={styles.row}>
        <PillButton
          label={t("wish")}
          icon="elf"
          background={Brand.redDark}
          border={Brand.redLight}
          tint="#EFD0C4"
          onPress={() => onPress("wish")}
        />
        <PillButton
          label={t("share")}
          icon="reuse"
          background={Brand.gold}
          border={Brand.goldLight}
          tint="#FBE7C6"
          onPress={() => onPress("share")}
        />
      </View>
      {children}
    </GlassView>
  );
}

function PillButton({
  label,
  icon,
  background,
  border,
  tint,
  onPress,
}: {
  label: string;
  icon: "elf" | "reuse";
  background: string;
  border: string;
  tint: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.pill,
        { backgroundColor: background, borderColor: border },
        pressed && { transform: [{ scale: 0.97 }] },
      ]}
    >
      <Text style={[styles.pillLabel, { color: tint }]}>{label}</Text>
      <WebIcon name={icon} color={tint} width={20} height={20} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    marginHorizontal: 4,
    paddingHorizontal: 28,
    paddingVertical: 16,
    borderRadius: 40,
  },
  fallback: {
    backgroundColor: "rgba(255,255,255,0.75)",
  },
  row: {
    flexDirection: "row",
    gap: 10,
  },
  pill: {
    flex: 1,
    height: 64,
    borderRadius: 32,
    borderWidth: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  pillLabel: {
    fontFamily: DDin.bold,
    fontSize: 20,
  },
});
