import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { Keyboard, type HostInstance } from "react-native";

/** Scrolls the page down by so many points. Provided by the page's ScrollView. */
export const ScrollByContext = createContext<(distance: number) => void>(
  () => {},
);

const MARGIN = 12;
const SETTLE_MS = 250;

/**
 * Keeps a whole block, not just the text box in it, above the keyboard: iOS itself scrolls
 * only the box into view and leaves the buttons under it covered. Spread `block` on the
 * View around it and `input` on the TextInput.
 */
export function useAboveKeyboard() {
  const scrollBy = useContext(ScrollByContext);
  const ref = useRef<HostInstance>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [focused, setFocused] = useState(false);

  // Measuring while the keyboard or iOS's own scrolling still moves gives a wrong distance.
  function revealWhenSettled() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const keyboardTop = Keyboard.metrics()?.screenY;
      if (!keyboardTop) return;
      ref.current?.measureInWindow((_x, y, _width, height) => {
        const covered = y + height + MARGIN - keyboardTop;
        if (covered > 0) scrollBy(covered);
      });
    }, SETTLE_MS);
  }

  const onKeyboard = useEffectEvent(revealWhenSettled);
  useEffect(() => {
    if (!focused) return;
    // Already up when the focus moves from another box.
    onKeyboard();
    const subscriptions = [
      Keyboard.addListener("keyboardDidShow", () => onKeyboard()),
      // The row of suggestions comes later.
      Keyboard.addListener("keyboardDidChangeFrame", () => onKeyboard()),
    ];
    return () => {
      clearTimeout(timer.current);
      subscriptions.forEach((subscription) => subscription.remove());
    };
  }, [focused]);

  return {
    // The box grows with what is typed.
    block: {
      ref,
      onLayout: () => focused && revealWhenSettled(),
      collapsable: false,
    },
    input: {
      onFocus: () => setFocused(true),
      onBlur: () => setFocused(false),
    },
  };
}
