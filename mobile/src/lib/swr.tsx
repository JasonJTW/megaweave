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
// so the next account never sees them. What is on screen is refetched either way: a post
// open while someone signs in may show them more. (useSWRInfinite keys are not covered: put
// the user id in the key, as the home feed does.)
function ForgetOnUserChange() {
  const auth = useAuth();
  const { mutate } = useSWRConfig();
  // Undefined until the session is restored, null for a visitor.
  const userId =
    auth.status === "signedIn"
      ? auth.user.userId
      : auth.status === "signedOut"
        ? null
        : undefined;
  const previous = useRef(userId);

  useEffect(() => {
    const before = previous.current;
    previous.current = userId;
    if (before === undefined || before === userId) return;
    if (before === null) void mutate(() => true);
    else void mutate(() => true, undefined);
  }, [mutate, userId]);
  return null;
}
