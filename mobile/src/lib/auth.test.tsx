import { act, renderHook, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import type { ReactNode } from "react";

import { apiGet } from "@/lib/api";
import { AuthProvider, useAuth } from "@/lib/auth";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      store.delete(key);
    }),
  };
});

const store: Map<string, string> =
  jest.requireMock("expo-secure-store").__store;
const TOKEN_KEY = "session-token";

const alice = {
  userId: 7,
  role: "user",
  username: "alice",
  email: "alice@example.com",
  public_id: "pub-alice",
  joined_at: "2025-01-01T00:00:00.000Z",
};

type Route = (init: RequestInit) => { status: number; body?: unknown } | Error;

// Fake server: "METHOD /path" → response, or an Error for a network failure.
let routes: Record<string, Route> = {};
const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
  const key = `${init.method ?? "GET"} ${url.replace("http://api.test", "")}`;
  const route = routes[key];
  if (!route) throw new Error(`No fake route for ${key}`);
  const result = route(init);
  if (result instanceof Error) throw result;
  return {
    ok: result.status < 400,
    status: result.status,
    json: async () => result.body,
  };
});

function bearerOf(init: RequestInit) {
  return new Headers(init.headers).get("Authorization");
}

const currentUserFor =
  (token: string): Route =>
  (init) =>
    bearerOf(init) === `Bearer ${token}`
      ? { status: 200, body: { user: alice } }
      : { status: 401, body: { code: "UNAUTHENTICATED" } };

const wrapper = ({ children }: { children: ReactNode }) => (
  <AuthProvider>{children}</AuthProvider>
);

async function renderAuth() {
  const view = await renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(view.result.current.status).not.toBe("loading"));
  return view;
}

beforeEach(() => {
  store.clear();
  routes = {};
  jest.clearAllMocks();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

describe("restoring the session on launch", () => {
  it("signs in with a stored token the server still accepts", async () => {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = currentUserFor("tok");

    const { result } = await renderAuth();

    expect(result.current).toMatchObject({ status: "signedIn", user: alice });
  });

  it("shows the sign-in form when nothing is stored", async () => {
    const { result } = await renderAuth();

    expect(result.current.status).toBe("signedOut");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes a token the server rejects", async () => {
    store.set(TOKEN_KEY, "revoked");
    routes["GET /api/currentUser"] = currentUserFor("other");

    const { result } = await renderAuth();

    expect(result.current.status).toBe("signedOut");
    await waitFor(() => expect(store.has(TOKEN_KEY)).toBe(false));
  });

  it("keeps the token when the server is unreachable, for the next launch", async () => {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = () =>
      new TypeError("Network request failed");

    const { result } = await renderAuth();

    expect(result.current.status).toBe("signedOut");
    expect(store.get(TOKEN_KEY)).toBe("tok");
  });

  it("falls back to the sign-in form when the keychain cannot be read", async () => {
    jest
      .mocked(SecureStore.getItemAsync)
      .mockRejectedValueOnce(new Error("User interaction is not allowed"));

    const { result } = await renderAuth();

    expect(result.current.status).toBe("signedOut");
  });
});

describe("signing in", () => {
  it("asks for a bearer token, stores it and loads the user", async () => {
    routes["POST /api/signin"] = (init) =>
      new Headers(init.headers).get("X-Session-Transport") === "bearer"
        ? { status: 200, body: { message: "ok", token: "fresh" } }
        : { status: 200, body: { message: "ok" } };
    routes["GET /api/currentUser"] = currentUserFor("fresh");
    const { result } = await renderAuth();

    await act(() => result.current.signIn("alice@example.com", "password1"));

    expect(result.current).toMatchObject({ status: "signedIn", user: alice });
    expect(store.get(TOKEN_KEY)).toBe("fresh");
  });

  it("does not send a token kept from a failed restore with the sign-in request", async () => {
    store.set(TOKEN_KEY, "kept");
    routes["GET /api/currentUser"] = () =>
      new TypeError("Network request failed");
    let signinBearer: string | null = "unset";
    routes["POST /api/signin"] = (init) => {
      signinBearer = bearerOf(init);
      return { status: 401, body: { code: "INVALID_CREDENTIALS" } };
    };
    const { result } = await renderAuth();

    await expect(
      act(() => result.current.signIn("alice@example.com", "wrong-pass")),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });

    expect(signinBearer).toBeNull();
    expect(result.current.status).toBe("signedOut");
  });
});

describe("leaving the session", () => {
  async function signedIn() {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = currentUserFor("tok");
    const view = await renderAuth();
    expect(view.result.current.status).toBe("signedIn");
    return view;
  }

  it("signOut revokes the session on the server and forgets the token", async () => {
    let revokedWith: string | null = null;
    routes["POST /api/signout"] = (init) => {
      revokedWith = bearerOf(init);
      return { status: 200, body: { message: "ok" } };
    };
    const { result } = await signedIn();

    await act(() => result.current.signOut());

    expect(revokedWith).toBe("Bearer tok");
    expect(result.current.status).toBe("signedOut");
    expect(store.has(TOKEN_KEY)).toBe(false);
  });

  it("signOut still forgets the token when the server is unreachable", async () => {
    routes["POST /api/signout"] = () => new TypeError("Network request failed");
    const { result } = await signedIn();

    await act(() => result.current.signOut());

    expect(result.current.status).toBe("signedOut");
    expect(store.has(TOKEN_KEY)).toBe(false);
  });

  it("a 401 on any request while signed in ends the session", async () => {
    routes["GET /api/posts"] = () => ({
      status: 401,
      body: { code: "UNAUTHENTICATED" },
    });
    const { result } = await signedIn();

    await act(async () => {
      await expect(apiGet("/api/posts")).rejects.toMatchObject({ status: 401 });
    });

    expect(result.current.status).toBe("signedOut");
    await waitFor(() => expect(store.has(TOKEN_KEY)).toBe(false));
  });
});
