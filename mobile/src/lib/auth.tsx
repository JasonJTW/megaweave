import * as SecureStore from "expo-secure-store";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { socialSignIn, type SocialProvider } from "@/lib/social-sign-in";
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

/** The longest username the server takes (server/src/validations.ts). */
export const USERNAME_MAX_LENGTH = 30;

type AuthState =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; user: SessionUser };

type AuthContextValue = AuthState & {
  signIn: (email: string, password: string) => Promise<void>;
  /** `locale` is the language of the emails to the new account. */
  signUp: (
    username: string,
    email: string,
    password: string,
    locale: string,
  ) => Promise<void>;
  /** Resolves false when the user cancels the provider's sign-in sheet. */
  signInWith: (provider: SocialProvider) => Promise<boolean>;
  signOut: () => Promise<void>;
  /**
   * Shows a profile change the server already saved. Name the account it was saved for: by
   * the time the request returns, someone else (or nobody) may be signed in.
   */
  updateUser: (
    userId: number,
    changes: Partial<Pick<SessionUser, "username" | "avatar_url">>,
  ) => void;
};

// The session id from the server, kept in the iOS Keychain / Android Keystore.
// Never AsyncStorage: that is a plain file on disk.
const TOKEN_KEY = "session-token";

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });
  // Every restore, sign-in and sign-out takes a new generation. An operation that
  // finishes after a newer one started is stale and must not touch the token or state,
  // or the screen could show one user while requests carry another user's token.
  const generation = useRef(0);
  const begin = () => ++generation.current;
  const isStale = (op: number) => op !== generation.current;

  // Keychain writes run one at a time in call order, and a write whose operation went
  // stale while it waited is skipped. A generation check alone can't stop a write that
  // already started, which could otherwise land after a newer one and persist the
  // wrong account for the next launch.
  const keychainQueue = useRef<Promise<void>>(Promise.resolve());
  const persist = useCallback((op: number, write: () => Promise<void>) => {
    const run = keychainQueue.current.then(() =>
      op !== generation.current ? undefined : write(),
    );
    keychainQueue.current = run.catch(() => {});
    return run;
  }, []);

  const forgetSession = useCallback(async () => {
    const op = begin();
    setAuthToken(null);
    setState({ status: "signedOut" });
    try {
      await persist(op, () => SecureStore.deleteItemAsync(TOKEN_KEY));
    } catch (error) {
      // The session is already gone from memory and the server rejects the token;
      // a token left in the keychain only fails the next launch's restore once.
      console.warn("Could not delete the session token", error);
    }
  }, [persist]);

  // On launch: restore the saved token and ask the server who it belongs to.
  useEffect(() => {
    setUnauthorizedHandler(() => void forgetSession());

    async function restore() {
      const op = begin();
      try {
        const token = await SecureStore.getItemAsync(TOKEN_KEY);
        if (isStale(op)) return;
        if (!token) {
          setState({ status: "signedOut" });
          return;
        }
        setAuthToken(token);
        const { user } = await apiGet<{ user: SessionUser }>(
          "/api/currentUser",
        );
        if (!isStale(op)) setState({ status: "signedIn", user });
      } catch (error) {
        // A 401 already went through forgetSession. Anything else (keychain unreadable,
        // server down, no network) shows the sign-in form but keeps the stored token,
        // so the next launch can still restore the session.
        if (
          isStale(op) ||
          (error instanceof ApiError && error.status === 401)
        ) {
          return;
        }
        setState({ status: "signedOut" });
      }
    }
    void restore();

    return () => setUnauthorizedHandler(null);
  }, [forgetSession]);

  // Every way in (password, sign-up, Google, Facebook) ends the same: the server answers
  // a sign-in request with a session id, which goes to the keychain and the API client.
  const startSession = useCallback(
    async (path: string, body: unknown) => {
      const op = begin();
      // Drop a token kept from a failed restore: the sign-in request must not carry it,
      // or a wrong password (401) would look like that session expiring.
      setAuthToken(null);
      // The header asks the server for the session id in the body instead of cookies.
      const { token } = await apiPost<{ token?: string }>(path, body, {
        "X-Session-Transport": "bearer",
      });
      if (!token) throw new Error("Server did not return a session token");
      if (isStale(op)) return;

      await persist(op, () => SecureStore.setItemAsync(TOKEN_KEY, token));
      if (isStale(op)) return;
      setAuthToken(token);
      const { user } = await apiGet<{ user: SessionUser }>("/api/currentUser");
      if (!isStale(op)) setState({ status: "signedIn", user });
    },
    [persist],
  );

  const signIn = useCallback(
    (email: string, password: string) =>
      startSession("/api/signin", { email, password }),
    [startSession],
  );

  const signUp = useCallback(
    (username: string, email: string, password: string, locale: string) =>
      startSession("/api/signup", { username, email, password, locale }),
    [startSession],
  );

  const signInWith = useCallback(
    async (provider: SocialProvider) => {
      const credential = await socialSignIn(provider);
      if (!credential) return false;
      await startSession(credential.path, credential.body);
      return true;
    },
    [startSession],
  );

  const signOut = useCallback(async () => {
    const op = begin();
    try {
      // Deletes the session in Redis, so the token stops working everywhere.
      await apiPost("/api/signout");
    } catch {
      // Already expired, or the server is unreachable: the phone forgets the token anyway.
    }
    // A sign-in that started meanwhile (e.g. after a second, faster sign-out) owns the
    // session now; this late completion must not delete it.
    if (!isStale(op)) await forgetSession();
  }, [forgetSession]);

  // Not a session operation: it takes no generation, so it can neither cancel one in
  // progress nor sign anyone in.
  const updateUser = useCallback<AuthContextValue["updateUser"]>(
    (userId, changes) =>
      setState((current) =>
        current.status === "signedIn" && current.user.userId === userId
          ? { ...current, user: { ...current.user, ...changes } }
          : current,
      ),
    [],
  );

  const value = useMemo(
    () => ({ ...state, signIn, signUp, signInWith, signOut, updateUser }),
    [state, signIn, signUp, signInWith, signOut, updateUser],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}
