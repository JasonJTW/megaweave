import { Platform } from "react-native";
import {
  initialWindowMetrics,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { BottomTabInset } from "@/constants/theme";

const HOME_INDICATOR = initialWindowMetrics?.insets.bottom ?? 0;

/**
 * The height at the bottom of a tab's screen that the tab bar covers. Android's native tabs
 * already end the screen above the bar. On iOS the screen runs under it, and the safe area
 * may or may not count the bar already, hence the maximum rather than a sum.
 */
export function useTabBarInset(): number {
  const { bottom } = useSafeAreaInsets();
  if (Platform.OS === "android") return 0;
  return Math.max(bottom, HOME_INDICATOR + BottomTabInset);
}
