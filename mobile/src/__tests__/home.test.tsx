import { fireEvent, render, screen } from "@testing-library/react-native";
import { router } from "expo-router";
import { Alert, FlatList } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SWRConfig } from "swr";

import HomeScreen from "@/app/index";
import type { FeedPost } from "@/components/home/post-card";
import { apiGet } from "@/lib/api";
import { useAuth } from "@/lib/auth";

jest.mock("@/lib/api", () => ({
  CDN_BASE_URL: "http://cdn.test",
  apiGet: jest.fn(),
}));
jest.mock("@/lib/auth", () => ({ useAuth: jest.fn() }));
const tabPressListeners: (() => void)[] = [];
jest.mock("expo-router", () => ({
  router: { navigate: jest.fn() },
  useNavigation: () => ({
    isFocused: () => true,
    addListener: (_event: string, listener: () => void) => {
      tabPressListeners.push(listener);
      return () => {};
    },
  }),
}));

const post = (id: number, overrides: Partial<FeedPost> = {}): FeedPost => ({
  id,
  title: `Post ${id}`,
  content: `About post ${id}`,
  type: "share",
  created_at: "2026-12-16T04:00:00.000Z",
  expires_at: "2099-12-30T04:00:00.000Z",
  view_count: 0,
  username: "megaweaving",
  ...overrides,
});
const page = (posts: FeedPost[], totalPages = 1) => ({
  posts,
  pagination: { totalPages },
});

function renderHome() {
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 47, left: 0, right: 0, bottom: 34 },
      }}
    >
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <HomeScreen />
      </SWRConfig>
    </SafeAreaProvider>,
  );
}

beforeEach(() => {
  jest.mocked(apiGet).mockReset();
  jest
    .mocked(useAuth)
    .mockReturnValue({ status: "signedOut" } as ReturnType<typeof useAuth>);
  jest.mocked(router.navigate).mockClear();
});

it("lists the feed's posts like the web cards", async () => {
  jest.mocked(apiGet).mockResolvedValue(
    page([
      post(1, {
        title: "免費贈送三分板",
        province: "臺北市",
        city: "中正區",
        location_name: "YouBike 捷運站",
        view_count: 5,
        expires_at: "2099-12-30T04:00:00.000Z",
      }),
    ]),
  );

  await renderHome();

  expect(await screen.findByText("免費贈送三分板")).toBeOnTheScreen();
  expect(screen.getByText("About post 1")).toBeOnTheScreen();
  expect(screen.getByText("臺北市, 中正區, YouBike 捷運站")).toBeOnTheScreen();
  expect(screen.getByText("2026/12/16 - 2099/12/30")).toBeOnTheScreen();
  expect(screen.getByText("5")).toBeOnTheScreen();
  expect(apiGet).toHaveBeenCalledWith("/api/posts/feed?page=1&limit=12");
});

it("marks an expired post", async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValue(
      page([post(1, { expires_at: "2020-01-01T00:00:00.000Z" })]),
    );

  await renderHome();

  expect(await screen.findByText("已過期")).toBeOnTheScreen();
});

it("loads the next page at the end of the list, and stops after the last", async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValueOnce(page([post(1), post(2)], 2))
    // The feed re-ranks between requests; post 2 coming back must not show twice.
    .mockResolvedValueOnce(page([post(2), post(3)], 2));
  await renderHome();
  await screen.findByText("Post 2");

  await fireEvent(screen.getByTestId("feed"), "endReached");

  expect(await screen.findByText("Post 3")).toBeOnTheScreen();
  expect(screen.getAllByText("Post 2")).toHaveLength(1);
  expect(apiGet).toHaveBeenLastCalledWith("/api/posts/feed?page=2&limit=12");

  await fireEvent(screen.getByTestId("feed"), "endReached");
  expect(apiGet).toHaveBeenCalledTimes(2);
});

it("says the server is unreachable, and a pull refetches", async () => {
  jest
    .mocked(apiGet)
    .mockRejectedValueOnce(new Error("Network request failed"))
    .mockResolvedValueOnce(page([post(1)]));
  await renderHome();
  expect(
    await screen.findByText("連不到 server，下拉重新整理"),
  ).toBeOnTheScreen();

  await fireEvent(screen.getByTestId("feed"), "refresh");

  expect(await screen.findByText("Post 1")).toBeOnTheScreen();
  expect(screen.getByTestId("feed").props.refreshControl.props.refreshing).toBe(
    false,
  );
});

it("sends a signed-out visitor who wants to post to the sign-in tab", async () => {
  jest.mocked(apiGet).mockResolvedValue(page([]));
  await renderHome();

  await fireEvent.press(await screen.findByText("+ 許願"));

  expect(router.navigate).toHaveBeenCalledWith("/profile");
});

it("tells a signed-in user that posting is coming", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.mocked(useAuth).mockReturnValue({
    status: "signedIn",
    user: { userId: 7 },
  } as ReturnType<typeof useAuth>);
  jest.mocked(apiGet).mockResolvedValue(page([]));
  await renderHome();

  await fireEvent.press(await screen.findByText("+ 分享"));

  expect(router.navigate).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith("發文功能即將推出", expect.any(String));
});

it("scrolls back to the top when the home tab is tapped again", async () => {
  const scrollToOffset = jest
    .spyOn(FlatList.prototype, "scrollToOffset")
    .mockImplementation(() => {});
  jest.mocked(apiGet).mockResolvedValue(page([post(1)]));
  await renderHome();
  await screen.findByText("Post 1");

  tabPressListeners.at(-1)?.();

  // At the top the content sits below the header: status bar 47 + header row 64.
  expect(scrollToOffset).toHaveBeenCalledWith({ offset: -111, animated: true });
});
