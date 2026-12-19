import { act, fireEvent, render, screen } from "@testing-library/react-native";

import ProfileScreen from "@/app/profile";
import { AuthProvider } from "@/lib/auth";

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

const alice = {
  userId: 7,
  role: "user",
  username: "alice",
  email: "alice@example.com",
  public_id: "pub-alice",
  joined_at: "2025-01-01T00:00:00.000Z",
};

// Sign-in answers with `signinResponse`; /api/currentUser knows the issued token.
let signinResponse: { status: number; body: unknown };
const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
  const respond = (status: number, body: unknown) => ({
    ok: status < 400,
    status,
    json: async () => body,
  });
  if (url.endsWith("/api/signin")) {
    return respond(signinResponse.status, signinResponse.body);
  }
  if (url.endsWith("/api/currentUser")) {
    const bearer = new Headers(init.headers).get("Authorization");
    return bearer === "Bearer tok"
      ? respond(200, { user: alice })
      : respond(401, { code: "UNAUTHENTICATED" });
  }
  throw new Error(`Unexpected request ${url}`);
});

const signinCalls = () =>
  fetchMock.mock.calls.filter(([url]) => url.endsWith("/api/signin"));

const store: Map<string, string> =
  jest.requireMock("expo-secure-store").__store;

beforeEach(() => {
  store.clear(); // every test starts signed out
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  signinResponse = { status: 200, body: { message: "ok", token: "tok" } };
});

async function renderSignedOut() {
  await render(
    <AuthProvider>
      <ProfileScreen />
    </AuthProvider>,
  );
  await screen.findByPlaceholderText("Email");
}

async function fillIn(email: string, password: string) {
  await fireEvent.changeText(screen.getByPlaceholderText("Email"), email);
  await fireEvent.changeText(screen.getByPlaceholderText("密碼"), password);
}

const submitButton = () => screen.getByRole("button", { name: "登入" });

it("keeps the button disabled until both fields are filled", async () => {
  await renderSignedOut();

  expect(submitButton()).toBeDisabled();
  await fillIn("alice@example.com", "");
  expect(submitButton()).toBeDisabled();
  await fillIn("alice@example.com", "password1");
  expect(submitButton()).toBeEnabled();
});

it("signs in and shows the user with a sign-out button", async () => {
  await renderSignedOut();
  await fillIn("  alice@example.com ", "password1");

  await fireEvent.press(submitButton());

  expect(await screen.findByText("alice")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "登出" })).toBeOnTheScreen();
  const [, init] = signinCalls()[0];
  expect(JSON.parse(String(init?.body))).toEqual({
    email: "alice@example.com",
    password: "password1",
  });
});

it("submits once when the return key fires twice before the first request returns", async () => {
  await renderSignedOut();
  await fillIn("alice@example.com", "password1");
  const password = screen.getByPlaceholderText("密碼");

  // The disabled button can't stop the keyboard; both presses land in the same tick
  await act(async () => {
    password.props.onSubmitEditing();
    password.props.onSubmitEditing();
  });

  expect(await screen.findByText("alice")).toBeOnTheScreen();
  expect(signinCalls()).toHaveLength(1);
});

it.each([
  [401, "INVALID_CREDENTIALS", "Email 或密碼錯誤"],
  [
    400,
    "USE_SOCIAL_SIGNIN",
    "這個帳號是用 Google 或 Facebook 註冊的，App 目前還不支援",
  ],
  [429, "RATE_LIMITED", "嘗試太多次，請稍後再試"],
  [500, "INTERNAL_ERROR", "登入失敗（INTERNAL_ERROR）"],
])("shows the message for a %i %s", async (status, code, message) => {
  signinResponse = { status, body: { code, errorMessage: "never shown" } };
  await renderSignedOut();
  await fillIn("alice@example.com", "password1");

  await fireEvent.press(submitButton());

  expect(await screen.findByText(message)).toBeOnTheScreen();
  expect(screen.queryByText("never shown")).toBeNull();
  expect(submitButton()).toBeEnabled();
});

it("says the server is unreachable on a network failure", async () => {
  fetchMock.mockImplementationOnce(async () => {
    throw new TypeError("Network request failed");
  });
  await renderSignedOut();
  await fillIn("alice@example.com", "password1");

  await fireEvent.press(submitButton());

  expect(
    await screen.findByText("連不到 server，請稍後再試"),
  ).toBeOnTheScreen();
});
