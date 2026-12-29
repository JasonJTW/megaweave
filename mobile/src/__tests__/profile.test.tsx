import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Alert } from "react-native";
import { SWRConfig } from "swr";

import ProfileScreen from "@/app/(tabs)/profile";
import { ProviderNotSetUpError, socialSignIn } from "@/lib/social-sign-in";
import { renderScreen, rerenderScreen } from "@/test/render";

// The native Google / Facebook sheets; each test says what the provider hands back.
jest.mock("@/lib/social-sign-in", () => {
  const actual = jest.requireActual("@/lib/social-sign-in");
  return { ...actual, socialSignIn: jest.fn() };
});

const mockParams: { highlightWeaveId?: string } = {};
let mockFocused = true;
jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  router: { push: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => mockFocused,
}));

jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn(async () => ({ type: "cancel" })),
}));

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

const PUBLIC_PROFILE = "/api/userprofile/public/pub-alice";

const weave = {
  id: 31,
  status: "approved",
  items: [{ id: 1, item_id: null, title: null, quantity: 1 }],
  giver_confirmed: 0,
  receiver_confirmed: 1,
  giver_name: "alice",
  giver_avatar: null,
  receiver_name: "bob",
  receiver_avatar: null,
  conversation_id: null as number | null,
  post: {
    id: 5,
    public_id: "post-5",
    title: "Blue chair",
    content: "Barely used",
    type: "share",
    status: "active",
    username: "alice",
  },
  viewer: {
    role: "giver",
    isInitiator: false,
    isReviewer: true,
    commands: ["confirm", "cancel"],
  },
};

const mePage = () => ({
  profile: {
    bio: "I like plants",
    custom_name: "alice",
    contact_email: "hi@example.com",
    contact_phone: null as string | null,
  },
  stats: { postCount: 3, weaveCount: 12, points: 0 },
  posts: [
    {
      id: 5,
      public_id: "post-5",
      title: "Blue chair",
      type: "share",
      status: "active",
      s3_keys: "posts/chair.jpg",
    },
  ],
  weaves: [] as (typeof weave)[],
  member: null as Record<string, unknown> | null,
});

// The fake server: sign-in answers with `signinResponse`, /api/currentUser knows the
// issued token, and `routes` ("METHOD /path") overrides or adds the rest.
type Reply = { status: number; body?: unknown };
let signinResponse: Reply;
let currentUser: Record<string, unknown>;
let me: ReturnType<typeof mePage>;
let routes: Record<string, () => Reply | Promise<Reply>>;
async function answer(url: string, init: RequestInit): Promise<Reply> {
  const path = url.replace("http://api.test", "");
  const route = routes[`${init.method ?? "GET"} ${path}`];
  if (route) return route();
  if (/^\/api\/(signin|signup|signin\/google|signin\/facebook)$/.test(path)) {
    return signinResponse;
  }
  switch (path) {
    case "/api/currentUser":
      return new Headers(init.headers).get("Authorization") === "Bearer tok"
        ? { status: 200, body: { user: currentUser } }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    case "/api/me":
      return { status: 200, body: me };
    case PUBLIC_PROFILE:
      return { status: 200, body: currentUser };
  }
  throw new Error(`Unexpected request ${init.method ?? "GET"} ${path}`);
}
const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
  const { status, body } = await answer(url, init);
  const text = JSON.stringify(body ?? {});
  return { ok: status < 400, status, json: async () => JSON.parse(text) };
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
  jest.mocked(WebBrowser.openBrowserAsync).mockClear();
  currentUser = { ...alice };
  me = mePage();
  routes = {};
});

// With its own SWR cache, so no test sees another's responses.
const renderProfile = () =>
  renderScreen(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ProfileScreen />
    </SWRConfig>,
  );

async function renderSignedOut() {
  await renderProfile();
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
    "VALIDATION_FAILED",
    "輸入的資料格式不正確：使用者名稱至少 2 個字，密碼至少 8 個字元。",
  ],
  [429, "RATE_LIMITED", "操作太頻繁，請稍後再試。"],
  [500, "INTERNAL_ERROR", "伺服器發生錯誤，請稍後再試。"],
])("shows the message for a %i %s", async (status, code, message) => {
  signinResponse = { status, body: { code, errorMessage: "never shown" } };
  await renderSignedOut();
  await fillIn("alice@example.com", "password1");

  await fireEvent.press(submitButton());

  expect(await screen.findByText(message)).toBeOnTheScreen();
  expect(screen.queryByText("never shown")).toBeNull();
  expect(submitButton()).toBeEnabled();
});

it("names the provider an email is registered with", async () => {
  signinResponse = {
    status: 400,
    body: { code: "USE_SOCIAL_SIGNIN", params: { providers: "Google" } },
  };
  await renderSignedOut();
  await fillIn("alice@example.com", "password1");

  await fireEvent.press(submitButton());

  expect(
    await screen.findByText(
      "這個 Email 是用 Google 註冊的，請改用 Google 登入。",
    ),
  ).toBeOnTheScreen();
});

it("switches the form and the error it shows to English and back", async () => {
  signinResponse = { status: 401, body: { code: "INVALID_CREDENTIALS" } };
  await renderSignedOut();
  await fillIn("alice@example.com", "password1");
  await fireEvent.press(submitButton());
  await screen.findByText("Email 或密碼錯誤。");

  await fireEvent.press(screen.getByText("English"));

  expect(screen.getByText("Incorrect email or password.")).toBeOnTheScreen();
  expect(screen.getByPlaceholderText("Enter your password")).toBeOnTheScreen();
  expect(
    screen.getByRole("button", { name: "Log in with Google" }),
  ).toBeOnTheScreen();
  await fireEvent.press(screen.getByText("繁體中文"));
  expect(screen.getByPlaceholderText(PASSWORD)).toBeOnTheScreen();
});

it("says the server is unreachable on a network failure", async () => {
  fetchMock.mockImplementationOnce(async () => {
    throw new TypeError("Network request failed");
  });
  await renderSignedOut();
  await fillIn("alice@example.com", "password1");

  await fireEvent.press(submitButton());

  expect(await screen.findByText("連不到伺服器，請稍後再試")).toBeOnTheScreen();
});

it("registers from the register tab and signs the new user in", async () => {
  await renderSignedOut();
  await fireEvent.press(screen.getByRole("tab", { name: "註冊" }));
  const register = screen.getByRole("button", { name: "註冊" });

  await fillIn("alice@example.com", "password1");
  expect(register).toBeDisabled(); // the username is still empty
  const username = screen.getByPlaceholderText("請輸入您的使用者名稱");
  expect(username).toHaveProp("maxLength", 30);
  await fireEvent.changeText(username, " alice ");
  await fireEvent.press(register);

  expect(await screen.findByText("alice")).toBeOnTheScreen();
  const [, init] = callsTo("/api/signup")[0];
  expect(JSON.parse(String(init?.body))).toEqual({
    username: "alice",
    email: "alice@example.com",
    password: "password1",
    locale: "zh-TW",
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
    await screen.findByText("這個 Email 已經註冊過了。"),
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

describe("signed in", () => {
  async function renderSignedIn(locale?: "en") {
    store.set("session-token", "tok");
    if (locale) store.set("locale", locale);
    await renderProfile();
    await screen.findByText(currentUser.email as string);
  }
  const loaded = () => screen.findByText("I like plants");
  const press = (name: string) =>
    fireEvent.press(screen.getByRole("button", { name }));
  const bodiesTo = (path: string) =>
    callsTo(path).map(([, init]) => JSON.parse(String(init?.body)));
  const ok = { status: 200, body: {} };
  const refused = { status: 429, body: { code: "RATE_LIMITED" } };
  const RATE_LIMITED = "操作太頻繁，請稍後再試。";

  it.each([
    [
      undefined,
      ["會員", "交織成功", "關於我", "加入時間：2025年1月", "未提供電話號碼"],
      "登出",
    ],
    [
      "en" as const,
      [
        "Member",
        "weaved",
        "About Me",
        "Joined in January 2025",
        "No phone provided",
      ],
      "Sign Out",
    ],
  ])("shows the page (language: %s)", async (locale, texts, signOut) => {
    await renderSignedIn(locale);
    await loaded();

    for (const text of [...texts, "12", "hi@example.com"]) {
      expect(screen.getByText(text)).toBeOnTheScreen();
    }
    expect(screen.getByRole("button", { name: signOut })).toBeOnTheScreen();
  });

  it("switches the language and saves it as the account's", async () => {
    routes["PUT /api/me/locale"] = () => ok;
    await renderSignedIn();
    await loaded();

    await fireEvent.press(screen.getByText("English"));

    expect(screen.getByText("About Me")).toBeOnTheScreen();
    expect(bodiesTo("/api/me/locale")).toEqual([{ locale: "en" }]);
  });

  it("offers a retry, and still a way out, when the page cannot load", async () => {
    routes["GET /api/me"] = () => ({
      status: 503,
      body: { code: "SERVICE_UNAVAILABLE" },
    });
    store.set("session-token", "tok");
    await renderProfile();
    await screen.findByText("服務暫時無法使用，請稍後再試。");
    expect(screen.getByRole("button", { name: "登出" })).toBeEnabled();

    delete routes["GET /api/me"];
    await press("重試");

    expect(await loaded()).toBeOnTheScreen();
  });

  it("reloads on pull to refresh", async () => {
    await renderSignedIn();
    await loaded();
    me.profile.bio = "Changed on the web";

    await act(() =>
      screen.getByTestId("profile").props.refreshControl.props.onRefresh(),
    );

    expect(await screen.findByText("Changed on the web")).toBeOnTheScreen();
  });

  it("saves a new name", async () => {
    routes["POST /api/userprofile/custom_name"] = () => ok;
    await renderSignedIn();
    await loaded();

    await press("編輯 使用者名稱");
    const input = screen.getByLabelText("編輯名稱");
    await fireEvent.changeText(input, "  ");
    expect(
      screen.getByRole("button", { name: "儲存 使用者名稱" }),
    ).toBeDisabled();
    await fireEvent.changeText(input, "Alice W. ");
    await press("儲存 使用者名稱");

    expect(await screen.findByText("Alice W.")).toBeOnTheScreen();
    expect(bodiesTo("/api/userprofile/custom_name")).toEqual([
      { custom_name: "Alice W." },
    ]);
  });

  it("brings the saved name back when the server refuses the new one", async () => {
    let refuse = (_: Reply) => {};
    routes["POST /api/userprofile/custom_name"] = () =>
      new Promise<Reply>((resolve) => (refuse = resolve));
    await renderSignedIn();
    await loaded();

    await press("編輯 使用者名稱");
    await fireEvent.changeText(screen.getByLabelText("編輯名稱"), "Bad");
    await press("儲存 使用者名稱");
    expect(screen.getByText("Bad")).toBeOnTheScreen(); // shown before the answer
    await act(async () => refuse(refused));

    expect(await screen.findByText(RATE_LIMITED)).toBeOnTheScreen();
    expect(screen.getByText("alice")).toBeOnTheScreen();
    expect(screen.queryByText("Bad")).toBeNull();
  });

  it("saves the bio, or brings the saved one back on a failure", async () => {
    routes["POST /api/userprofile/bio"] = () => ok;
    await renderSignedIn();
    await loaded();

    await press("編輯 關於我");
    await fireEvent.changeText(screen.getByLabelText("關於我"), "Hello");
    await press("儲存 關於我");
    expect(await screen.findByText("Hello")).toBeOnTheScreen();
    expect(bodiesTo("/api/userprofile/bio")).toEqual([{ bio: "Hello" }]);

    routes["POST /api/userprofile/bio"] = () => refused;
    await press("編輯 關於我");
    await fireEvent.changeText(screen.getByLabelText("關於我"), "Nope");
    await press("儲存 關於我");
    expect(await screen.findByText(RATE_LIMITED)).toBeOnTheScreen();
    expect(screen.getByText("Hello")).toBeOnTheScreen();
  });

  it("opens a link in the bio", async () => {
    me.profile.bio = "Shop: https://example.com/a，歡迎";
    await renderSignedIn();

    await fireEvent.press(await screen.findByText("https://example.com/a"));

    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
      "https://example.com/a",
    );
  });

  it("saves only the contact field that changed", async () => {
    routes["POST /api/userprofile/contact_phone"] = () => ok;
    await renderSignedIn();
    await loaded();

    await press("編輯 聯絡資訊設定");
    await fireEvent.changeText(screen.getByLabelText("電話號碼"), "0912345678");
    await press("儲存 聯絡資訊設定");

    expect(await screen.findByText("0912345678")).toBeOnTheScreen();
    expect(bodiesTo("/api/userprofile/contact_phone")).toEqual([
      { contact_phone: "0912345678" },
    ]);
    expect(callsTo("/api/userprofile/contact_email")).toHaveLength(0);
  });

  it("keeps the contact form open on a failure; cancel restores the saved value", async () => {
    routes["POST /api/userprofile/contact_email"] = () => refused;
    await renderSignedIn();
    await loaded();

    await press("編輯 聯絡資訊設定");
    await fireEvent.changeText(screen.getByLabelText("電子郵件"), "x@y.z");
    await press("儲存 聯絡資訊設定");
    expect(await screen.findByText(RATE_LIMITED)).toBeOnTheScreen();
    expect(screen.getByDisplayValue("x@y.z")).toBeOnTheScreen();

    await press("取消 聯絡資訊設定");
    expect(screen.getByText("hi@example.com")).toBeOnTheScreen();
  });

  it("hides the team section from a regular member", async () => {
    await renderSignedIn();
    await loaded();
    expect(screen.queryByText("團隊成員資訊")).toBeNull();
    expect(screen.queryByText("歡迎您，親愛的貢獻者！")).toBeNull();
  });

  it("lets a contributor edit their team info", async () => {
    currentUser.role = "contributor";
    me.member = {
      title: "Designer",
      location: null,
      email: null,
      websites: '[{"url":"https://old.example","type":"personal"}]',
    };
    routes["POST /api/member"] = () => ok;
    await renderSignedIn();
    await loaded();
    expect(screen.getByText("歡迎您，親愛的貢獻者！")).toBeOnTheScreen();
    expect(screen.getByText("https://old.example")).toBeOnTheScreen();

    await press("編輯 團隊成員資訊");
    await fireEvent.changeText(screen.getByLabelText("所在地區"), "Taipei");
    await fireEvent.changeText(
      screen.getByLabelText("個人網站 / 連結"),
      "https://new.example",
    );
    await press("儲存 團隊成員資訊");

    expect(await screen.findByText("團隊成員資訊已儲存")).toBeOnTheScreen();
    expect(screen.getByText("https://new.example")).toBeOnTheScreen();
    expect(bodiesTo("/api/member")).toEqual([
      {
        updates: {
          title: "Designer",
          location: "Taipei",
          email: "",
          websites: '[{"url":"https://new.example","type":"personal"}]',
        },
      },
    ]);
  });

  it("removes the photo", async () => {
    currentUser.avatar_url = "http://cdn.test/a.webp";
    routes["DELETE /api/avatar"] = () => ok;
    await renderSignedIn();
    await loaded();

    await press("移除照片");

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "移除照片" })).toBeNull(),
    );
    expect(callsTo("/api/avatar")).toHaveLength(1);
  });

  it("keeps the photo when removing it fails", async () => {
    currentUser.avatar_url = "http://cdn.test/a.webp";
    routes["DELETE /api/avatar"] = () => refused;
    await renderSignedIn();
    await loaded();

    await press("移除照片");

    expect(await screen.findByText(RATE_LIMITED)).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "移除照片" })).toBeEnabled();
  });

  it("sends the user to the website to change the photo, then shows the new one", async () => {
    await renderSignedIn("en");
    await loaded();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    // The session keeps the old photo; the public profile has the new one.
    routes[`GET ${PUBLIC_PROFILE}`] = () => ({
      status: 200,
      body: { username: "alice", avatar_url: "http://cdn.test/new.webp" },
    });

    await fireEvent.press(screen.getByText("Change your photo on the website"));

    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
      "https://megaweaving.net/en/user",
    );
    expect(
      await screen.findByRole("button", { name: "Remove" }),
    ).toBeOnTheScreen();
  });

  it("shares the public profile as a QR code", async () => {
    await renderSignedIn();
    await loaded();

    await press("分享個人檔案 QR code");

    expect(screen.getByText("掃描 QR code 與我聯繫。")).toBeOnTheScreen();
    expect(
      screen.getByLabelText(
        "QR code: https://megaweaving.net/profile/pub-alice",
      ),
    ).toBeOnTheScreen();
    await press("關閉");
    expect(screen.queryByText("掃描 QR code 與我聯繫。")).toBeNull();
  });

  it("opens one of the user's posts", async () => {
    await renderSignedIn();
    await loaded();

    await press("分享, Blue chair");

    expect(router.push).toHaveBeenCalledWith("/item/post-5");
  });

  it("refetches when the user comes back to the tab", async () => {
    await renderSignedIn();
    await loaded();
    me.posts = [{ ...me.posts[0], id: 6, public_id: "p6", title: "Lamp" }];
    const page = () => (
      <SWRConfig value={{ provider: () => new Map() }}>
        <ProfileScreen />
      </SWRConfig>
    );

    mockFocused = false;
    await rerenderScreen(page());
    expect(callsTo("/api/me")).toHaveLength(1);
    mockFocused = true;
    await rerenderScreen(page());

    await waitFor(() => expect(callsTo("/api/me")).toHaveLength(2));
  });

  it.each([
    [undefined, "無法查看此貼文"],
    ["en" as const, "This post is unavailable"],
  ])(
    "says that a Weave's post is no longer visible (locale: %s)",
    async (locale, text) => {
      me.weaves = [
        { ...weave, post: { ...weave.post, title: "", content: "" } },
      ];
      await renderSignedIn(locale);

      const card = within(await screen.findByTestId("weave-31"));
      expect(card.getByText(text)).toBeOnTheScreen();
    },
  );

  it("shows the Weave a notification leads to first, even one newer than the page", async () => {
    mockParams.highlightWeaveId = "40";
    me.weaves = [weave];
    routes["GET /api/me"] = () => {
      const page = { ...me };
      me.weaves = [weave, { ...weave, id: 40 }]; // from the second request on
      return { status: 200, body: page };
    };
    await renderSignedIn();

    expect(await screen.findByTestId("weave-40")).toBeOnTheScreen();
    const cards = screen.getAllByTestId(/^weave-/);
    expect(cards.map((card) => card.props.testID)).toEqual([
      "weave-40",
      "weave-31",
    ]);
    expect(callsTo("/api/me")).toHaveLength(2);
    delete mockParams.highlightWeaveId;
  });

  it("confirms a handover after asking, then shows the new status", async () => {
    me.weaves = [weave];
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const completed = {
      ...weave,
      status: "completed",
      giver_confirmed: 1,
      viewer: { ...weave.viewer, commands: [] },
    };
    routes["PATCH /api/weaves/31/status"] = () => ({
      status: 200,
      body: { newStatus: "completed", fullyCompleted: true },
    });
    routes["GET /api/weaves/31"] = () => ({
      status: 200,
      body: { weave: completed },
    });
    await renderSignedIn();
    await loaded();
    const card = within(screen.getByTestId("weave-31"));
    expect(card.getByText("bob 已確認收到，請確認交出！")).toBeOnTheScreen();

    await press("確認完成交織");
    expect(callsTo("/api/weaves/31/status")).toHaveLength(0); // not before the answer
    me.weaves = [completed];
    await act(async () => alert.mock.calls[0][2]![1].onPress!());

    expect(await screen.findByText("交織成功！")).toBeOnTheScreen();
    expect(bodiesTo("/api/weaves/31/status")).toEqual([
      { status: "completed" },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "確認完成交織" })).toBeNull(),
    );
    alert.mockRestore();
  });

  it("signs out back to the sign-in form", async () => {
    routes["POST /api/signout"] = () => ok;
    await renderSignedIn();
    await loaded();

    await press("登出");

    expect(await screen.findByPlaceholderText(PASSWORD)).toBeOnTheScreen();
    expect(callsTo("/api/signout")).toHaveLength(1);
    expect(store.has("session-token")).toBe(false);
  });
});
