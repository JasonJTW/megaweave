import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { WebIcon } from "@/components/icons/web-icon";
import type { HolidayTheme } from "@/constants/holiday";

const SPRING = { stiffness: 300, damping: 25 };

// The home screen's 2x2 illustration (web IconGrid): every 2 seconds each tile moves one
// place clockwise and turns another 90 degrees.
export function IconGrid({
  theme,
  tileSize,
}: {
  theme: HolidayTheme;
  tileSize: number;
}) {
  const [step, setStep] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setStep((s) => s + 1), 2000);
    return () => clearInterval(timer);
  }, []);

  // Grid cell i shows tile (i - step) mod 4, like the web's [p3, p0, p1, p2] rotation.
  const order = [0, 1, 2, 3].map((cell) => (((cell - step) % 4) + 4) % 4);

  return (
    <View style={styles.grid} testID="icon-grid">
      {order.map((tile) => (
        <Tile
          key={tile}
          theme={theme}
          tile={tile}
          rotation={step * 90}
          size={tileSize}
        />
      ))}
    </View>
  );
}

function Tile({
  theme,
  tile,
  rotation,
  size,
}: {
  theme: HolidayTheme;
  tile: number;
  rotation: number;
  size: number;
}) {
  const { icon, color } = theme.gridIcons[tile];
  const angle = useSharedValue(rotation);
  useEffect(() => {
    angle.value = withSpring(rotation, SPRING);
  }, [angle, rotation]);
  const spin = useAnimatedStyle(() => ({
    transform: [{ rotate: `${angle.value}deg` }],
  }));

  return (
    <Animated.View
      layout={LinearTransition.springify().stiffness(300).damping(25)}
      style={[styles.tile, { width: size, height: size }, spin]}
    >
      <WebIcon name={icon} color={color} width={size} height={size} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    padding: 8,
  },
  tile: {
    alignItems: "center",
    justifyContent: "center",
  },
});
