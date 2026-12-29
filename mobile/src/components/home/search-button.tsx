import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { Pressable, StyleSheet } from "react-native";
import { useTranslations } from "use-intl";

import { WebIcon } from "@/components/icons/web-icon";

// The floating search-and-filter button at the bottom right of the home screen.
export function SearchButton({
  onPress,
  bottom,
}: {
  onPress: () => void;
  bottom: number;
}) {
  const t = useTranslations("HomeFeed");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("openFilters")}
      onPress={onPress}
      style={[styles.position, { bottom }]}
    >
      <GlassView
        style={[styles.button, !isLiquidGlassAvailable() && styles.fallback]}
        glassEffectStyle="regular"
        tintColor="rgba(35,54,26,0.3)"
        isInteractive
      >
        <WebIcon name="search" color="#FFFFFF" width={26} />
      </GlassView>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  position: {
    position: "absolute",
    right: 24,
  },
  button: {
    width: 70,
    height: 60,
    borderRadius: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  fallback: {
    backgroundColor: "rgba(35,54,26,0.55)",
  },
});
