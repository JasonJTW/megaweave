import RNMaskedView from "@react-native-masked-view/masked-view";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import type { ComponentType, ReactElement } from "react";
import { StyleSheet, Text, View, type ViewProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Brand, DDin } from "@/constants/brand";

// The package's class type mixes in NativeMethods, which React 19's JSX types reject.
const MaskedView = RNMaskedView as unknown as ComponentType<
  ViewProps & { maskElement: ReactElement }
>;

// Height of the wordmark row, below the status bar.
export const SITE_HEADER_HEIGHT = 64;
// How far the blur fades out past the header's bottom edge.
const FADE = 28;

// Blur layers, strongest at the top: stacking masks of different lengths makes the blur
// itself thin out downwards (a progressive blur), not just its opacity.
const LAYERS = [
  { intensity: 10, solidUntil: 0.55 },
  { intensity: 20, solidUntil: 0.4 },
  { intensity: 36, solidUntil: 0.25 },
] as const;

// The wordmark, floating over the feed on a blur that fades into the content as it
// scrolls underneath (like an iOS 26 scroll edge effect). Place it last in a full-screen
// parent; the content below starts at `insets.top + SITE_HEADER_HEIGHT`.
export function SiteHeader() {
  const insets = useSafeAreaInsets();
  const height = insets.top + SITE_HEADER_HEIGHT + FADE;

  return (
    <View style={[styles.header, { height }]} pointerEvents="box-none">
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {LAYERS.map(({ intensity, solidUntil }) => (
          <MaskedView
            key={intensity}
            style={StyleSheet.absoluteFill}
            maskElement={<Fade solidUntil={solidUntil} />}
          >
            <BlurView
              intensity={intensity}
              tint="light"
              style={StyleSheet.absoluteFill}
            />
          </MaskedView>
        ))}
        <LinearGradient
          colors={[tint(0.85), tint(0.5), tint(0)]}
          locations={[0, 0.55, 1]}
          style={StyleSheet.absoluteFill}
        />
      </View>
      <View style={[styles.bar, { marginTop: insets.top }]}>
        <Text style={styles.wordmark} accessibilityRole="header">
          megaweaving
        </Text>
      </View>
    </View>
  );
}

function Fade({ solidUntil }: { solidUntil: number }) {
  return (
    <LinearGradient
      colors={["#000", "#000", "transparent"]}
      locations={[0, solidUntil, 1]}
      style={StyleSheet.absoluteFill}
    />
  );
}

// Brand.primary5 (#F4F5F3), the page background, at the given opacity.
const tint = (alpha: number) => `rgba(244,245,243,${alpha})`;

const styles = StyleSheet.create({
  header: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  bar: {
    height: SITE_HEADER_HEIGHT,
    paddingHorizontal: 20,
    justifyContent: "center",
  },
  wordmark: {
    fontFamily: DDin.bold,
    fontSize: 28,
    color: Brand.primary,
  },
});
