import * as Haptics from "expo-haptics";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import * as SplashScreen from "expo-splash-screen";
import { StyleSheet, useColorScheme } from "react-native";
import { Keyframe } from "react-native-reanimated";

import RootLayout, { unstable_settings } from "@/app/_layout";
import TabsLayout from "@/app/(tabs)/_layout";
import HomeScreen from "@/app/(tabs)/index";
import MessagesLayout from "@/app/(tabs)/messages/_layout";
import MessagesScreen from "@/app/(tabs)/messages/index";
import NotificationsScreen from "@/app/(tabs)/notifications";
import ProfileScreen from "@/app/(tabs)/profile";

jest.mock("expo-secure-store", () => ({
  getItem: jest.fn(() => null),
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: jest.fn(async () => {}),
  hideAsync: jest.fn(async () => {}),
}));

jest.mock("expo-haptics", () => ({ impactAsync: jest.fn() }));

// The home feed's empty page; the other tabs make no requests while signed out.
globalThis.fetch = jest.fn(async () => ({
  ok: true,
  status: 200,
  json: async () => ({ posts: [], pagination: { totalPages: 0 } }),
})) as unknown as typeof fetch;

function renderApp() {
  return renderRouter({
    _layout: { default: RootLayout, unstable_settings },
    "(tabs)/_layout": TabsLayout,
    "(tabs)/index": HomeScreen,
    "(tabs)/messages/_layout": MessagesLayout,
    "(tabs)/messages/index": MessagesScreen,
    "(tabs)/notifications": NotificationsScreen,
    "(tabs)/profile": ProfileScreen,
  });
}

type Element = ReturnType<typeof screen.getByText>;

// Each tab's content sits in a native tab screen; only the focused one takes touches.
function isFocused(content: Element) {
  let node: Element | null = content;
  while (node && !String(node.props.nativeID).startsWith("expo-router-tab:")) {
    node = node.parent;
  }
  if (!node) throw new Error("the element is not inside a tab screen");
  return node.props.pointerEvents !== "none";
}

const homeContent = () => screen.getByText("megaweaving");

// What the native tab bar reports when the user taps a tab.
async function tapTab(name: string) {
  await fireEvent(homeContent(), "tabSelected", {
    nativeEvent: {
      selectedScreenKey: name,
      provenance: 0,
      actionOrigin: "user",
    },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

// renderRouter switches to fake timers and leaves them on.
afterEach(() => {
  jest.useRealTimers();
  // The React Native preset mocks useColorScheme as a jest.fn returning "light".
  jest.mocked(useColorScheme).mockReturnValue("light");
});

test("opens on the home tab", async () => {
  const app = await renderApp();

  expect(app.getPathname()).toBe("/");
  expect(isFocused(homeContent())).toBe(true);
  expect(isFocused(screen.getByText("登入後就能查看和傳送訊息。"))).toBe(false);
});

test.each([
  [
    "messages",
    "/messages",
    () => screen.getByText("登入後就能查看和傳送訊息。"),
  ],
  [
    "notifications",
    "/notifications",
    () => screen.getByText("請先登入以查看通知"),
  ],
  ["profile", "/profile", () => screen.getByPlaceholderText("請輸入您的密碼")],
])("tapping the %s tab opens it with a buzz", async (tab, path, content) => {
  const app = await renderApp();

  await tapTab(tab);

  expect(app.getPathname()).toBe(path);
  expect(isFocused(content())).toBe(true);
  expect(isFocused(homeContent())).toBe(false);
  expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
});

test("tapping home from another tab goes back", async () => {
  const app = await renderApp();
  await tapTab("profile");

  await tapTab("index");

  expect(app.getPathname()).toBe("/");
  expect(isFocused(homeContent())).toBe(true);
});

test("the splash overlay hides the native splash, then removes itself", async () => {
  const exitAnimation = jest.spyOn(Keyframe.prototype, "withCallback");
  await renderApp();
  expect(SplashScreen.hideAsync).not.toHaveBeenCalled();

  await fireEvent(screen.getByTestId("splash-overlay"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } },
  });
  expect(SplashScreen.hideAsync).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(exitAnimation).toHaveBeenCalled());
  expect(screen.getByTestId("splash-overlay")).toBeOnTheScreen();

  const onExitEnd = exitAnimation.mock.calls.at(-1)![0] as (
    finished: boolean,
  ) => void;
  await act(async () => onExitEnd(true));

  await waitFor(() =>
    expect(screen.queryByTestId("splash-overlay")).toBeNull(),
  );
  // The tabs stay usable once the overlay is gone.
  expect(isFocused(homeContent())).toBe(true);
});

// app.config.ts sets extra.appVariant; the overlay must match that variant's native splash.
const mockExpoConfig: { extra?: { appVariant?: string } } = {};
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return mockExpoConfig;
    },
  },
}));

test.each([
  ["production", "light", "#FDFCE8", "splash-icon.png"],
  ["production", "dark", "#000000", "splash-icon.png"],
  ["development", "light", "#1A1340", "splash-icon-nightly.png"],
  ["development", "dark", "#1A1340", "splash-icon-nightly.png"],
] as const)(
  "the %s splash overlay matches its native %s splash",
  async (appVariant, scheme, color, image) => {
    mockExpoConfig.extra = { appVariant };
    jest.mocked(useColorScheme).mockReturnValue(scheme);
    await renderApp();

    const overlay = screen.getByTestId("splash-overlay");
    expect(StyleSheet.flatten(overlay.props.style).backgroundColor).toBe(color);
    const [logo] = overlay.children;
    if (typeof logo === "string") throw new Error("expected the logo image");
    expect(JSON.stringify(logo.props.source)).toContain(`/${image}`);
  },
);
