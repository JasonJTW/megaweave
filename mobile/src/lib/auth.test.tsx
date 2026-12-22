import { act, renderHook, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import type { ReactNode } from "react";

import { apiGet } from "@/lib/api";
import { AuthProvider, useAuth } from "@/lib/auth";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    getItem: jest.fn((key: string) => store.get(key) ?? null),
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
async function fakeServer(url: string, init: RequestInit = {}) {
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
}
const fetchMock = jest.fn(fakeServer);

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
  fetchMock.mockImplementation(fakeServer);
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

describe("overlapping operations", () => {
  it("a sign-in that finishes after a newer one never replaces it", async () => {
    const bob = {
      ...alice,
      userId: 8,
      username: "bob",
      email: "bob@example.com",
    };
    const pending: Record<string, (body: unknown) => void> = {};
    fetchMock.mockImplementation(
      async (url: string, init: RequestInit = {}) => {
        const path = url.replace("http://api.test", "");
        if (path === "/api/signin") {
          const email = JSON.parse(String(init.body)).email as string;
          const body = await new Promise(
            (resolve) => (pending[email] = resolve),
          );
          return { ok: true, status: 200, json: async () => body };
        }
        const bearer = bearerOf(init);
        const user = bearer === "Bearer tok-bob" ? bob : alice;
        return { ok: true, status: 200, json: async () => ({ user }) };
      },
    );
    const { result } = await renderAuth();

    let first!: Promise<void>;
    let second!: Promise<void>;
    await act(async () => {
      first = result.current.signIn("alice@example.com", "password1");
      second = result.current.signIn("bob@example.com", "password1");
    });
    await act(async () => {
      pending["bob@example.com"]({ message: "ok", token: "tok-bob" });
      await second;
    });
    await act(async () => {
      pending["alice@example.com"]({ message: "ok", token: "tok-alice" });
      await first;
    });

    expect(result.current).toMatchObject({ status: "signedIn", user: bob });
    expect(store.get(TOKEN_KEY)).toBe("tok-bob");
  });

  it("a sign-out that finishes after a newer sign-in leaves that session alone", async () => {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = (init) =>
      bearerOf(init) === "Bearer tok-new" || bearerOf(init) === "Bearer tok"
        ? { status: 200, body: { user: alice } }
        : { status: 401, body: {} };
    const { result } = await renderAuth();
    let finishSignout!: () => void;
    fetchMock.mockImplementation(
      async (url: string, init: RequestInit = {}) => {
        if (url.endsWith("/api/signout")) {
          await new Promise<void>((resolve) => (finishSignout = resolve));
          return { ok: true, status: 200, json: async () => ({}) };
        }
        if (url.endsWith("/api/signin")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ token: "tok-new" }),
          };
        }
        return fakeServer(url, init);
      },
    );

    let slowSignOut!: Promise<void>;
    await act(async () => {
      slowSignOut = result.current.signOut();
    });
    await act(() => result.current.signIn("alice@example.com", "password1"));
    await act(async () => {
      finishSignout();
      await slowSignOut;
    });

    expect(result.current.status).toBe("signedIn");
    expect(store.get(TOKEN_KEY)).toBe("tok-new");
  });

  it("a slow keychain write from an older sign-in cannot overwrite a newer one", async () => {
    let releaseFirstWrite!: () => void;
    jest
      .mocked(SecureStore.setItemAsync)
      .mockImplementationOnce(async (key: string, value: string) => {
        await new Promise<void>((resolve) => (releaseFirstWrite = resolve));
        store.set(key, value);
      });
    let n = 0;
    routes["POST /api/signin"] = () => ({
      status: 200,
      body: { token: ++n === 1 ? "tok-first" : "tok-second" },
    });
    routes["GET /api/currentUser"] = () => ({
      status: 200,
      body: { user: alice },
    });
    const { result } = await renderAuth();

    let first!: Promise<void>;
    await act(async () => {
      first = result.current.signIn("alice@example.com", "password1");
    });
    await waitFor(() => expect(releaseFirstWrite).toBeDefined());
    let second!: Promise<void>;
    await act(async () => {
      second = result.current.signIn("alice@example.com", "password1");
    });
    await act(async () => {
      releaseFirstWrite();
      await Promise.all([first, second]);
    });

    expect(store.get(TOKEN_KEY)).toBe("tok-second");
    expect(result.current.status).toBe("signedIn");
  });

  it("a slow keychain delete from sign-out cannot erase the next sign-in's token", async () => {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = () => ({
      status: 200,
      body: { user: alice },
    });
    routes["POST /api/signout"] = () => ({ status: 200, body: {} });
    routes["POST /api/signin"] = () => ({
      status: 200,
      body: { token: "tok-new" },
    });
    const { result } = await renderAuth();
    let releaseDelete!: () => void;
    jest
      .mocked(SecureStore.deleteItemAsync)
      .mockImplementationOnce(async (key: string) => {
        await new Promise<void>((resolve) => (releaseDelete = resolve));
        store.delete(key);
      });

    let signOut!: Promise<void>;
    await act(async () => {
      signOut = result.current.signOut();
    });
    await waitFor(() => expect(releaseDelete).toBeDefined());
    let signIn!: Promise<void>;
    await act(async () => {
      signIn = result.current.signIn("alice@example.com", "password1");
    });
    await act(async () => {
      releaseDelete();
      await Promise.all([signOut, signIn]);
    });

    expect(result.current.status).toBe("signedIn");
    expect(store.get(TOKEN_KEY)).toBe("tok-new");
  });

  it("a failed keychain delete during sign-out is contained, not thrown", async () => {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = currentUserFor("tok");
    routes["POST /api/signout"] = () => ({ status: 200, body: {} });
    const { result } = await renderAuth();
    jest
      .mocked(SecureStore.deleteItemAsync)
      .mockRejectedValueOnce(new Error("keychain locked"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    await act(() => result.current.signOut());

    expect(result.current.status).toBe("signedOut");
    expect(warn).toHaveBeenCalled();
  });

  it("a failed keychain delete after an expired session is contained too", async () => {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = currentUserFor("other");
    jest
      .mocked(SecureStore.deleteItemAsync)
      .mockRejectedValueOnce(new Error("keychain locked"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    const { result } = await renderAuth();

    expect(result.current.status).toBe("signedOut");
    await waitFor(() => expect(warn).toHaveBeenCalled());
  });
});

describe("updating the signed-in user", () => {
  async function renderSignedIn() {
    store.set(TOKEN_KEY, "tok");
    routes["GET /api/currentUser"] = currentUserFor("tok");
    return renderAuth();
  }

  it("shows a saved profile change", async () => {
    const { result } = await renderSignedIn();

    await act(() =>
      result.current.updateUser(alice.userId, { username: "Alice W." }),
    );

    expect(result.current).toMatchObject({
      status: "signedIn",
      user: { ...alice, username: "Alice W." },
    });
  });

  it("ignores a change saved for another account", async () => {
    const { result } = await renderSignedIn();

    await act(() => result.current.updateUser(99, { username: "bob" }));

    expect(result.current).toMatchObject({ user: { username: "alice" } });
  });

  it("does not bring back a user who signed out meanwhile", async () => {
    routes["POST /api/signout"] = () => ({ status: 200, body: {} });
    const { result } = await renderSignedIn();
    await act(() => result.current.signOut());

    await act(() =>
      result.current.updateUser(alice.userId, { username: "Alice W." }),
    );

    expect(result.current.status).toBe("signedOut");
  });

  it("does not cancel a sign-in in progress", async () => {
    const { result } = await renderSignedIn();
    routes["POST /api/signin"] = () => ({
      status: 200,
      body: { token: "fresh" },
    });
    routes["GET /api/currentUser"] = currentUserFor("fresh");

    await act(async () => {
      const signingIn = result.current.signIn("alice@example.com", "password1");
      result.current.updateUser(alice.userId, { username: "Alice W." });
      await signingIn;
    });

    expect(store.get(TOKEN_KEY)).toBe("fresh");
    expect(result.current).toMatchObject({ status: "signedIn", user: alice });
  });
});
