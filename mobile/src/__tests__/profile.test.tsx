import { act, fireEvent, render, screen } from "@testing-library/react-native";

import ProfileScreen from "@/app/profile";
import { AuthProvider } from "@/lib/auth";
import { ProviderNotSetUpError, socialSignIn } from "@/lib/social-sign-in";

// The native Google / Facebook sheets; each test says what the provider hands back.
jest.mock("@/lib/social-sign-in", () => {
  const actual = jest.requireActual("@/lib/social-sign-in");
  return { ...actual, socialSignIn: jest.fn() };
});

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
  if (/\/api\/(signin|signup|signin\/google|signin\/facebook)$/.test(url)) {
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

const callsTo = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => url.endsWith(path));
const signinCalls = () => callsTo("/api/signin");

const store: Map<string, string> =
  jest.requireMock("expo-secure-store").__store;

beforeEach(() => {
  store.clear(); // every test starts signed out
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  signinResponse = { status: 200, body: { message: "ok", token: "tok" } };
  jest.mocked(socialSignIn).mockReset();
});

async function renderSignedOut() {
  await render(
    <AuthProvider>
      <ProfileScreen />
    </AuthProvider>,
  );
  await screen.findByPlaceholderText(EMAIL);
}

const EMAIL = "請輸入您的電子郵件";
const PASSWORD = "請輸入您的密碼";

async function fillIn(email: string, password: string) {
  await fireEvent.changeText(screen.getByPlaceholderText(EMAIL), email);
  await fireEvent.changeText(screen.getByPlaceholderText(PASSWORD), password);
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
  const password = screen.getByPlaceholderText(PASSWORD);

  // The disabled button can't stop the keyboard; both presses land in the same tick
  await act(async () => {
    password.props.onSubmitEditing();
    password.props.onSubmitEditing();
  });

  expect(await screen.findByText("alice")).toBeOnTheScreen();
  expect(signinCalls()).toHaveLength(1);
});

it.each([
  [401, "INVALID_CREDENTIALS", "Email 或密碼錯誤。"],
  [
    400,
    "USE_SOCIAL_SIGNIN",
    "這個 Email 是用 Google 或 Facebook 註冊的，請改用那個方式登入。",
  ],
  [429, "RATE_LIMITED", "操作太頻繁，請稍後再試。"],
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

it("registers from the register tab and signs the new user in", async () => {
  await renderSignedOut();
  await fireEvent.press(screen.getByRole("tab", { name: "註冊" }));
  const register = screen.getByRole("button", { name: "註冊" });

  await fillIn("alice@example.com", "password1");
  expect(register).toBeDisabled(); // the username is still empty
  await fireEvent.changeText(
    screen.getByPlaceholderText("請輸入您的使用者名稱"),
    " alice ",
  );
  await fireEvent.press(register);

  expect(await screen.findByText("alice")).toBeOnTheScreen();
  const [, init] = callsTo("/api/signup")[0];
  expect(JSON.parse(String(init?.body))).toEqual({
    username: "alice",
    email: "alice@example.com",
    password: "password1",
  });
  expect(new Headers(init?.headers).get("X-Session-Transport")).toBe("bearer");
});

it("says the email is taken when registering an existing account", async () => {
  signinResponse = { status: 400, body: { code: "ACCOUNT_EXISTS" } };
  await renderSignedOut();
  await fireEvent.press(screen.getByRole("tab", { name: "註冊" }));
  await fireEvent.changeText(
    screen.getByPlaceholderText("請輸入您的使用者名稱"),
    "alice",
  );
  await fillIn("alice@example.com", "password1");

  await fireEvent.press(screen.getByRole("button", { name: "註冊" }));

  expect(
    await screen.findByText("這個 Email 已經註冊過了，請直接登入。"),
  ).toBeOnTheScreen();
});

it.each([
  [
    "Google",
    { path: "/api/signin/google", body: { credential: "google-id-token" } },
  ],
  [
    "Facebook",
    {
      path: "/api/signin/facebook",
      body: { authenticationToken: "facebook-oidc-token" },
    },
  ],
] as const)(
  "signs in with %s through the provider's credential",
  async (provider, credential) => {
    jest.mocked(socialSignIn).mockResolvedValue(credential);
    await renderSignedOut();

    await fireEvent.press(
      screen.getByRole("button", { name: `使用 ${provider} 帳戶登入` }),
    );

    expect(await screen.findByText("alice")).toBeOnTheScreen();
    const [, init] = callsTo(credential.path)[0];
    expect(JSON.parse(String(init?.body))).toEqual(credential.body);
    expect(new Headers(init?.headers).get("X-Session-Transport")).toBe(
      "bearer",
    );
  },
);

it("stays on the form without a request when the provider sheet is cancelled", async () => {
  jest.mocked(socialSignIn).mockResolvedValue(null);
  await renderSignedOut();

  await fireEvent.press(
    screen.getByRole("button", { name: "使用 Google 帳戶登入" }),
  );

  await screen.findByPlaceholderText(EMAIL);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "使用 Google 帳戶登入" }),
  ).toBeEnabled();
});

it("says so when the build has no config for the provider", async () => {
  jest
    .mocked(socialSignIn)
    .mockRejectedValue(new ProviderNotSetUpError("facebook"));
  await renderSignedOut();

  await fireEvent.press(
    screen.getByRole("button", { name: "使用 Facebook 帳戶登入" }),
  );

  expect(
    await screen.findByText("這個版本還沒設定好這個登入方式"),
  ).toBeOnTheScreen();
});

it("shows the server's verdict on a rejected provider token", async () => {
  jest.mocked(socialSignIn).mockResolvedValue({
    path: "/api/signin/facebook",
    body: { authenticationToken: "expired" },
  });
  signinResponse = { status: 401, body: { code: "INVALID_SOCIAL_TOKEN" } };
  await renderSignedOut();

  await fireEvent.press(
    screen.getByRole("button", { name: "使用 Facebook 帳戶登入" }),
  );

  expect(
    await screen.findByText("社群帳號驗證失敗，請重新登入。"),
  ).toBeOnTheScreen();
});
