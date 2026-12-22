import { useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import {
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";

/**
 * The create-post bar is drawn over the list, not in it, so it can stick under the header
 * (a sticky list row would stick under the blur, at the very top). It rides with the
 * content, while a spacer row keeps its place; once it reaches the header it tucks away as
 * the feed scrolls down and comes back as soon as it scrolls up.
 */
export function useTuckingBar({
  headerBottom,
  topPad,
}: {
  /** Where the bar sticks. */
  headerBottom: number;
  /** The list's own top padding; the rest of the header is its content inset. */
  topPad: number;
}) {
  // The scroll offset with the list at its top.
  const restY = topPad - headerBottom;
  const scrollY = useSharedValue(restY);
  const lastY = useSharedValue(restY);
  // How far (0 to the bar's height) the pinned bar has tucked away.
  const tucked = useSharedValue(0);
  const aboveHeight = useSharedValue(0);
  const barHeight = useSharedValue(0);
  const [spacerHeight, setSpacerHeight] = useState(0);

  const onScroll = useAnimatedScrollHandler((event) => {
    const y = event.contentOffset.y;
    // Overscroll at either end (bounces, pull-to-refresh) must not move the bar.
    const maxY =
      event.contentSize.height - event.layoutMeasurement.height + topPad;
    if (y <= restY) tucked.value = 0;
    else if (y < maxY) {
      tucked.value = Math.min(
        barHeight.value,
        Math.max(0, tucked.value + y - lastY.value),
      );
    }
    lastY.value = y;
    scrollY.value = y;
  });

  const barStyle = useAnimatedStyle(() => {
    const riding = topPad + aboveHeight.value - scrollY.value;
    const y = Math.max(riding, headerBottom - tucked.value);
    // Fade as it slides under the header; once gone, move it off screen so the
    // invisible bar can't catch taps meant for the header.
    const shown = Math.min(
      1,
      Math.max(
        0,
        (y - headerBottom + barHeight.value) / (barHeight.value || 1),
      ),
    );
    return {
      opacity: aboveHeight.value > 0 ? shown : 0,
      transform: [{ translateY: shown > 0 ? y : -1000 }],
    };
  });

  return {
    restY,
    onScroll,
    barStyle,
    /** Height for the row that keeps the bar's place in the list. */
    spacerHeight,
    onAboveLayout: (event: LayoutChangeEvent) =>
      aboveHeight.set(event.nativeEvent.layout.height),
    // Filter badges change the bar's height. A bar that was fully tucked away stays so,
    // or the row that was added would peek out from under the header.
    onBarLayout(event: LayoutChangeEvent) {
      const { height } = event.nativeEvent.layout;
      const hidden = tucked.get() > 0 && tucked.get() >= barHeight.get();
      tucked.set(hidden ? height : Math.min(tucked.get(), height));
      barHeight.set(height);
      setSpacerHeight(height);
    },
    /** The offset that puts the first post under the bar, if the list is past it. */
    offsetBackToFeedTop() {
      const feedTop = restY + aboveHeight.get();
      return scrollY.get() > feedTop ? feedTop : null;
    },
  };
}
