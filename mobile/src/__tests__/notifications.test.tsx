import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { Text } from "react-native";

import NotificationsScreen from "@/app/notifications";
import { ApiError, apiGet, apiPatch, apiPut } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  NotificationsLive,
  REQUIRED_PARAMS,
  useUnreadNotifications,
  type NotificationItem,
} from "@/lib/notifications";
import { renderScreen } from "@/test/render";

import { RENDERED_NOTIFICATION_TYPES } from "../../../server/src/utils/notificationTypes";

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  apiGet: jest.fn(),
  apiPatch: jest.fn(),
  apiPut: jest.fn(),
}));
jest.mock("@/lib/auth", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: jest.fn(),
}));
jest.mock("expo-router", () => ({ router: { navigate: jest.fn() } }));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn().mockResolvedValue({ type: "opened" }),
}));
jest.mock("expo-secure-store", () => ({
  getItem: jest.fn(),
  setItemAsync: jest.fn(),
}));

type Listener = (payload?: unknown) => void;
const mockListeners = new Map<string, Set<Listener>>();
const mockSocket = {
  on: (event: string, listener: Listener) =>
    mockListeners.set(
      event,
      (mockListeners.get(event) ?? new Set()).add(listener),
    ),
  off: (event: string, listener: Listener) =>
    mockListeners.get(event)?.delete(listener),
};
jest.mock("@/lib/socket", () => ({ useSocket: () => mockSocket }));
const emit = (event: string, payload?: unknown) =>
  act(async () => mockListeners.get(event)?.forEach((send) => send(payload)));

const like: NotificationItem = {
  id: 1,
  type: "LIKE",
  title: "stored title",
  content: "stored content",
  params: { actorName: "Amy", postTitle: "Lamp" },
  link: "/item/abc",
  is_read: 0,
  created_at: "2026-12-16T04:00:00.000Z",
};
const weave: NotificationItem = {
  ...like,
  id: 2,
  type: "WEAVE_COMPLETED",
  params: { postTitle: "Chair" },
  link: "/user?highlightWeaveId=7",
  is_read: 1,
};
const comment: NotificationItem = { ...like, id: 3, type: "COMMENT" };

// What the server has; the mocked API reads and writes it.
let inbox: NotificationItem[];
let nextUser = 1;

function signIn() {
  // A new user per test, so SWR's shared cache starts empty.
  const user = { userId: nextUser++ };
  jest
    .mocked(useAuth)
    .mockReturnValue({ status: "signedIn", user } as ReturnType<
      typeof useAuth
    >);
}

function Badge() {
  return <Text testID="badge">{useUnreadNotifications()}</Text>;
}

const renderTab = () =>
  renderScreen(
    <>
      <NotificationsLive />
      <Badge />
      <NotificationsScreen />
    </>,
  );

const expectBadge = (count: number) =>
  waitFor(() =>
    expect(screen.getByTestId("badge")).toHaveTextContent(`${count}`),
  );

const respond = () => ({
  notifications: inbox,
  unreadCount: inbox.filter((n) => !n.is_read).length,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  inbox = [like, weave];
  jest.mocked(SecureStore.getItem).mockReturnValue(null);
  jest.mocked(apiGet).mockImplementation(async () => respond() as never);
  jest.mocked(apiPatch).mockImplementation(async (path) => {
    const id = Number(path.split("/")[3]);
    inbox = inbox.map((n) => (n.id === id ? { ...n, is_read: 1 } : n));
    return { success: true } as never;
  });
  jest.mocked(apiPut).mockImplementation(async () => {
    inbox = inbox.map((n) => ({ ...n, is_read: 1 }));
    return { success: true } as never;
  });
  signIn();
});

it("words the notifications in Traditional Chinese, with the unread ones marked", async () => {
  await renderTab();

  expect(await screen.findByText("新的按讚")).toBeOnTheScreen();
  expect(screen.getByText("Amy 對您的貼文「Lamp」按讚")).toBeOnTheScreen();
  expect(screen.getAllByTestId("unread-dot")).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: /^未讀, 新的按讚/ }),
  ).toBeOnTheScreen();
  await expectBadge(1);
});

it("words them in English too", async () => {
  jest.mocked(SecureStore.getItem).mockReturnValue("en");
  inbox = [
    { ...like, params: { actorName: "org-anonymous", postTitle: "Lamp" } },
  ];
  await renderTab();

  expect(
    await screen.findByText('Anonymous liked your post "Lamp"'),
  ).toBeOnTheScreen();
  expect(
    screen.getByRole("button", { name: "Mark all as read" }),
  ).toBeOnTheScreen();
});

it("shows the stored text when the params are incomplete or the type is new", async () => {
  inbox = [
    { ...like, params: { actorName: "Amy" } },
    { ...like, id: 9, type: "FUTURE", title: "future title" },
  ];
  await renderTab();

  expect(await screen.findByText("stored title")).toBeOnTheScreen();
  expect(screen.getByText("future title")).toBeOnTheScreen();
});

it("knows every type the server leaves to the client to word", () => {
  expect(Object.keys(REQUIRED_PARAMS).sort()).toEqual(
    [...RENDERED_NOTIFICATION_TYPES].sort(),
  );
});

it("marks a tapped notification read and opens its page on the website", async () => {
  await renderTab();
  await fireEvent.press(await screen.findByText("新的按讚"));

  expect(apiPatch).toHaveBeenCalledWith("/api/notifications/1/read");
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
    "https://megaweaving.net/item/abc",
  );
  await expectBadge(0);
  expect(screen.queryByTestId("unread-dot")).toBeNull();
});

it("follows an already-read one without touching the unread count", async () => {
  await renderTab();
  await fireEvent.press(await screen.findByText("交織成功"));

  expect(router.navigate).toHaveBeenCalledWith(
    "/profile?highlightWeaveId=7",
    expect.anything(),
  );
  expect(apiPatch).not.toHaveBeenCalled();
  await expectBadge(1);
});

it("puts a notification back to unread when marking it fails", async () => {
  let fail!: (error: Error) => void;
  jest
    .mocked(apiPatch)
    .mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await renderTab();
  await fireEvent.press(await screen.findByText("新的按讚"));
  await expectBadge(0);

  await act(async () => fail(new ApiError(500, undefined)));

  await expectBadge(1);
  expect(screen.getByTestId("unread-dot")).toBeOnTheScreen();
});

it("marks all read", async () => {
  await renderTab();
  await screen.findByText("新的按讚");
  await fireEvent.press(screen.getByRole("button", { name: "全部標為已讀" }));

  expect(apiPut).toHaveBeenCalledWith("/api/notifications/read-all");
  expect(await screen.findByText("已全部標為已讀")).toBeOnTheScreen();
  await expectBadge(0);
});

it("says so and restores the list when marking all fails", async () => {
  jest.mocked(apiPut).mockRejectedValue(new ApiError(500, undefined));
  await renderTab();
  await screen.findByText("新的按讚");
  await fireEvent.press(screen.getByRole("button", { name: "全部標為已讀" }));

  expect(await screen.findByText("無法全部標為已讀")).toBeOnTheScreen();
  await expectBadge(1);
});

it("adds a live notification once and announces it", async () => {
  await renderTab();
  await screen.findByText("新的按讚");

  inbox = [comment, ...inbox];
  // The refetch hangs, so what shows is the live update alone.
  jest.mocked(apiGet).mockReturnValue(new Promise(() => {}));
  await emit("new_notification", { ...comment, is_read: false });
  await emit("new_notification", { ...comment, is_read: false });

  // The row and the toast
  expect(await screen.findAllByText("新的留言")).toHaveLength(2);
  expect(screen.getAllByTestId("unread-dot")).toHaveLength(2);
  await expectBadge(2);
});

it("waits for the whole list when one arrives before the first fetch", async () => {
  const pending: ((value: unknown) => void)[] = [];
  jest
    .mocked(apiGet)
    .mockImplementation(
      () => new Promise((resolve) => pending.push(resolve as never)),
    );
  await renderTab();
  const stale = respond();
  inbox = [comment, ...inbox];
  await emit("new_notification", { ...comment, is_read: false });
  expect(screen.getByText("正在載入通知⋯")).toBeOnTheScreen();

  // The fetch from before the arrival answers too, without the new one.
  await act(async () => {
    pending.at(-1)!(respond());
    pending[0](stale);
  });

  expect(await screen.findByText("交織成功")).toBeOnTheScreen();
  expect(screen.getAllByTestId("unread-dot")).toHaveLength(2);
  await expectBadge(2);
});

it("catches up when the socket reconnects", async () => {
  await renderTab();
  await screen.findByText("新的按讚");
  inbox = [comment, ...inbox];
  await emit("connect");

  expect(await screen.findByText("新的留言")).toBeOnTheScreen();
  await expectBadge(2);
});

it("shows the empty state", async () => {
  inbox = [];
  await renderTab();
  expect(await screen.findByText("還沒有任何通知")).toBeOnTheScreen();
});

it("offers a retry when the list cannot load", async () => {
  jest
    .mocked(apiGet)
    .mockRejectedValue(new TypeError("Network request failed"));
  await renderTab();
  expect(await screen.findByText("連不到伺服器，請稍後再試")).toBeOnTheScreen();

  jest.mocked(apiGet).mockImplementation(async () => respond() as never);
  await fireEvent.press(screen.getByRole("button", { name: "重試" }));
  expect(await screen.findByText("新的按讚")).toBeOnTheScreen();
});

it("refetches on pull to refresh", async () => {
  await renderTab();
  await screen.findByText("新的按讚");
  inbox = [comment, ...inbox];
  await act(async () =>
    screen.getByTestId("notifications").props.refreshControl.props.onRefresh(),
  );
  expect(await screen.findByText("新的留言")).toBeOnTheScreen();
});

it("asks a signed-out visitor to sign in, and requests nothing", async () => {
  jest
    .mocked(useAuth)
    .mockReturnValue({ status: "signedOut" } as ReturnType<typeof useAuth>);
  await renderTab();

  expect(screen.getByText("請先登入以查看通知")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "登入" }));
  expect(router.navigate).toHaveBeenCalledWith("/profile");
  expect(apiGet).not.toHaveBeenCalled();
  expect(screen.getByTestId("badge")).toHaveTextContent("0");
});
