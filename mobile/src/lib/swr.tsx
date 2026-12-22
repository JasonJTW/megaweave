import { useEffect, useRef, type ReactNode } from "react";
import { AppState } from "react-native";
import { SWRConfig, useSWRConfig } from "swr";

import { apiGet } from "@/lib/api";
import { useAuth } from "@/lib/auth";

// SWR for the app: `useSWR("/api/...")` fetches through apiGet, and coming back from the
// background counts as the browser's window focus.
export function ApiSWRProvider({ children }: { children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        fetcher: apiGet,
        isVisible: () => AppState.currentState !== "background",
        initFocus(refetch) {
          let previous = AppState.currentState;
          const subscription = AppState.addEventListener("change", (next) => {
            if (previous !== "active" && next === "active") refetch();
            previous = next;
          });
          return () => subscription.remove();
        },
      }}
    >
      <ForgetOnUserChange />
      {children}
    </SWRConfig>
  );
}

// Cached responses belong to the account that fetched them: drop them when it signs out,
// so the next account never sees them. (useSWRInfinite keys are not covered: put the user
// id in the key, as the home feed does.)
function ForgetOnUserChange() {
  const auth = useAuth();
  const { mutate } = useSWRConfig();
  const userId = auth.status === "signedIn" ? auth.user.userId : null;
  const previous = useRef(userId);

  useEffect(() => {
    if (previous.current !== null && previous.current !== userId) {
      void mutate(() => true, undefined, { revalidate: false });
    }
    previous.current = userId;
  }, [mutate, userId]);
  return null;
}
