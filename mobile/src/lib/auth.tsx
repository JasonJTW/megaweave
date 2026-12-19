import * as SecureStore from "expo-secure-store";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  ApiError,
  apiGet,
  apiPost,
  setAuthToken,
  setUnauthorizedHandler,
} from "@/lib/api";

// Shape from server/openapi.yaml (#/components/schemas/UserSession)
export type SessionUser = {
  userId: number;
  role: "user" | "admin" | "contributor";
  username: string;
  email: string;
  avatar_url?: string | null;
  public_id: string;
  joined_at: string;
};

type AuthState =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; user: SessionUser };

type AuthContextValue = AuthState & {
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

// The session id from the server, kept in the iOS Keychain / Android Keystore.
// Never AsyncStorage: that is a plain file on disk.
const TOKEN_KEY = "session-token";

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const forgetSession = useCallback(async () => {
    setAuthToken(null);
    setState({ status: "signedOut" });
    await SecureStore.deleteItemAsync(TOKEN_KEY);
  }, []);

  // On launch: restore the saved token and ask the server who it belongs to.
  useEffect(() => {
    setUnauthorizedHandler(() => void forgetSession());

    async function restore() {
      try {
        const token = await SecureStore.getItemAsync(TOKEN_KEY);
        if (!token) {
          setState({ status: "signedOut" });
          return;
        }
        setAuthToken(token);
        const { user } = await apiGet<{ user: SessionUser }>(
          "/api/currentUser",
        );
        setState({ status: "signedIn", user });
      } catch (error) {
        // A 401 already went through forgetSession. Anything else (keychain unreadable,
        // server down, no network) shows the sign-in form but keeps the stored token,
        // so the next launch can still restore the session.
        if (!(error instanceof ApiError && error.status === 401)) {
          setState({ status: "signedOut" });
        }
      }
    }
    void restore();

    return () => setUnauthorizedHandler(null);
  }, [forgetSession]);

  const signIn = useCallback(async (email: string, password: string) => {
    // Drop a token kept from a failed restore: the sign-in request must not carry it,
    // or a wrong password (401) would look like that session expiring.
    setAuthToken(null);
    // The header asks the server for the session id in the body instead of cookies.
    const { token } = await apiPost<{ token?: string }>(
      "/api/signin",
      { email, password },
      { "X-Session-Transport": "bearer" },
    );
    if (!token) throw new Error("Server did not return a session token");

    await SecureStore.setItemAsync(TOKEN_KEY, token);
    setAuthToken(token);
    const { user } = await apiGet<{ user: SessionUser }>("/api/currentUser");
    setState({ status: "signedIn", user });
  }, []);

  const signOut = useCallback(async () => {
    try {
      // Deletes the session in Redis, so the token stops working everywhere.
      await apiPost("/api/signout");
    } catch {
      // Already expired, or the server is unreachable: the phone forgets the token anyway.
    }
    await forgetSession();
  }, [forgetSession]);

  const value = useMemo(
    () => ({ ...state, signIn, signOut }),
    [state, signIn, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}
