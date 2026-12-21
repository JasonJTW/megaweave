import { useEffect, useMemo } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

// The web's three snow layers (client/app/components/holiday/snowScene.ts): far flakes
// small, slow and grey-blue; near flakes large, fast and white.
const LAYERS = [
  { radius: 1.8, fallSeconds: 22, color: "rgba(140,170,190,0.5)" },
  { radius: 3, fallSeconds: 13, color: "rgba(150,180,200,0.8)" },
  { radius: 5, fallSeconds: 8, color: "rgba(255,255,255,0.95)" },
] as const;
const FLAKE_COUNT = 40;

type Flake = {
  x: number;
  radius: number;
  color: string;
  fallMs: number;
  start: number;
  swayMs: number;
};

// A fixed pseudo-random spread (mulberry32), so rendering stays pure and every launch
// snows the same way.
function makeFlakes(width: number): Flake[] {
  let seed = 0x5eed;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: FLAKE_COUNT }, () => {
    const layer = LAYERS[random() < 0.5 ? 0 : random() < 0.6 ? 1 : 2];
    return {
      x: random() * width,
      radius: layer.radius * (0.7 + random() * 0.6),
      color: layer.color,
      fallMs: layer.fallSeconds * 1000 * (0.8 + random() * 0.4),
      start: random(),
      swayMs: 2500 + random() * 2500,
    };
  });
}

// Falling snow over the whole screen, behind nothing that takes touches. The web version
// also piles a snowbank on the ground; the app keeps just the falling flakes.
export function Snowfall() {
  const { width, height } = useWindowDimensions();
  const flakes = useMemo(() => makeFlakes(width), [width]);

  return (
    <View
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      testID="snowfall"
    >
      {flakes.map((flake, i) => (
        <FallingFlake key={i} flake={flake} height={height} />
      ))}
    </View>
  );
}

function FallingFlake({ flake, height }: { flake: Flake; height: number }) {
  const progress = useSharedValue(flake.start);
  const sway = useSharedValue(-1);

  useEffect(() => {
    const linear = { easing: Easing.linear };
    // Finish the first fall from the random start, then fall top to bottom forever.
    progress.value = withSequence(
      withTiming(1, { ...linear, duration: (1 - flake.start) * flake.fallMs }),
      withTiming(0, { duration: 0 }),
      withRepeat(withTiming(1, { ...linear, duration: flake.fallMs }), -1),
    );
    sway.value = withRepeat(
      withTiming(1, {
        duration: flake.swayMs,
        easing: Easing.inOut(Easing.sin),
      }),
      -1,
      true,
    );
  }, [flake, progress, sway]);

  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: -10 + progress.value * (height + 20) },
      { translateX: sway.value * 12 },
    ],
  }));

  const size = flake.radius * 2;
  return (
    <Animated.View
      style={[
        styles.flake,
        {
          left: flake.x,
          width: size,
          height: size,
          borderRadius: flake.radius,
          backgroundColor: flake.color,
        },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  flake: { position: "absolute", top: 0 },
});
