import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { StyleSheet, Text } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Brand, DDin } from "@/constants/brand";

type Toast = { id: number; message: string; kind: "success" | "error" };
type ShowToast = (message: string, kind?: Toast["kind"]) => void;

const VISIBLE_MS = 3000;
const ToastContext = createContext<ShowToast | null>(null);

// One short message at the top of the screen, like the web's react-hot-toast. A new one
// replaces the one showing.
export function ToastProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<Toast | null>(null);
  const show = useCallback<ShowToast>((message, kind = "success") => {
    setToast((previous) => ({ id: (previous?.id ?? 0) + 1, message, kind }));
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast && (
        <Animated.View
          key={toast.id}
          entering={FadeInUp}
          exiting={FadeOutUp}
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={[
            styles.toast,
            { top: insets.top + 8 },
            toast.kind === "error" && styles.error,
          ]}
        >
          <Text accessibilityRole="alert" style={styles.message}>
            {toast.message}
          </Text>
        </Animated.View>
      )}
    </ToastContext.Provider>
  );
}

/** `toast("Saved")`, `toast("Failed", "error")`. */
export function useToast(): ShowToast {
  const show = useContext(ToastContext);
  if (!show) throw new Error("useToast needs a <ToastProvider>");
  return show;
}

const styles = StyleSheet.create({
  toast: {
    position: "absolute",
    alignSelf: "center",
    maxWidth: "90%",
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 24,
    backgroundColor: Brand.forestDark,
  },
  error: {
    backgroundColor: "#C0392B",
  },
  message: {
    fontFamily: DDin.medium,
    fontSize: 16,
    color: Brand.white,
    textAlign: "center",
  },
});
