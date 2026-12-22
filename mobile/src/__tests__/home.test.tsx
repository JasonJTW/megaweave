import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { FlatList } from "react-native";
import { SWRConfig } from "swr";

import HomeScreen from "@/app/index";
import type { FeedPost } from "@/components/home/post-card";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { openWeb } from "@/lib/open-web";
import { renderScreen } from "@/test/render";

jest.mock("@/lib/api", () => ({
  ...jest.requireActual("@/lib/api"),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));
jest.mock("@/lib/auth", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: jest.fn(),
}));
jest.mock("@/lib/open-web", () => ({ openWeb: jest.fn(async () => {}) }));
jest.mock("expo-secure-store", () => ({ getItem: jest.fn(() => null) }));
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
  public_id: `public-${id}`,
  title: `Post ${id}`,
  content: `About post ${id}`,
  type: "share",
  created_at: "2026-12-16T04:00:00.000Z",
  expires_at: "2099-12-30T04:00:00.000Z",
  view_count: 0,
  username: "megaweaving",
  ...overrides,
});
const overdue = (id: number) =>
  post(id, { expires_at: "2020-01-01T00:00:00.000Z" });
const page = (posts: FeedPost[], totalPages = 1) => ({
  posts,
  pagination: { totalPages },
});

/** Answers feed requests, by their query params; reference data is always there. */
const feed = jest.fn<unknown, [URLSearchParams]>();
/** The feed requests so far, without the page size. */
const feedRequests = () =>
  feed.mock.calls.map(([params]) => {
    const { limit, ...rest } = Object.fromEntries(params);
    expect(limit).toBe("12");
    return rest;
  });

function renderHome() {
  return renderScreen(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <HomeScreen />
    </SWRConfig>,
  );
}
const inEnglish = () => jest.mocked(SecureStore.getItem).mockReturnValue("en");
const signIn = () =>
  jest.mocked(useAuth).mockReturnValue({
    status: "signedIn",
    user: { userId: 7 },
  } as ReturnType<typeof useAuth>);
const press = (label: string) => fireEvent.press(screen.getByLabelText(label));
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);

beforeEach(() => {
  jest.restoreAllMocks();
  feed.mockReset().mockReturnValue(page([]));
  jest.mocked(apiGet).mockImplementation(async (path: string) => {
    if (path === "/api/categories") {
      return {
        categories: [
          { id: 5, name_en: "Books" },
          { id: 7, name_en: "Home" },
        ],
      };
    }
    if (path === "/api/conditions") {
      return {
        conditions: [{ id: 1, level: 3, name: "Good", description: "ok" }],
      };
    }
    return feed(new URLSearchParams(path.split("?")[1]));
  });
  jest.mocked(apiPost).mockReset().mockResolvedValue({});
  jest.mocked(SecureStore.getItem).mockReset().mockReturnValue(null);
  jest
    .mocked(openWeb)
    .mockReset()
    .mockResolvedValue(undefined as never);
  jest
    .mocked(useAuth)
    .mockReset()
    .mockReturnValue({ status: "signedOut" } as ReturnType<typeof useAuth>);
  jest.mocked(router.navigate).mockClear();
});

describe("the feed", () => {
  it("lists the posts like the web cards", async () => {
    feed.mockReturnValue(
      page([
        post(1, {
          title: "免費贈送三分板",
          province: "臺北市",
          city: "中正區",
          location_name: "YouBike 捷運站",
          view_count: 5,
          username: "org-anonymous",
        }),
      ]),
    );
    await renderHome();

    expect(await screen.findByText("免費贈送三分板")).toBeOnTheScreen();
    expect(screen.getByText("About post 1")).toBeOnTheScreen();
    expect(
      screen.getByText("臺北市, 中正區, YouBike 捷運站"),
    ).toBeOnTheScreen();
    expect(screen.getByText("2026/12/16 - 2099/12/30")).toBeOnTheScreen();
    expect(screen.getByText("5")).toBeOnTheScreen();
    expect(screen.getByLabelText("匿名")).toBeOnTheScreen();
    expect(feedRequests()).toEqual([{ page: "1" }]);
  });

  it("is in English too", async () => {
    inEnglish();
    feed.mockReturnValue(page([overdue(1)]));
    await renderHome();

    expect(await screen.findByText("OVERDUE")).toBeOnTheScreen();
    expect(screen.getByText("12/16/2026 - 1/1/2020")).toBeOnTheScreen();
    expect(screen.getByText("+ Wish")).toBeOnTheScreen();
    expect(screen.getByText("+ Share")).toBeOnTheScreen();
    expect(screen.getByLabelText("Open search and filters")).toBeOnTheScreen();
  });

  it("opens a post on the website, in the app's language", async () => {
    inEnglish();
    feed.mockReturnValue(page([post(1)]));
    await renderHome();

    await fireEvent.press(await screen.findByText("Post 1"));

    expect(openWeb).toHaveBeenCalledTimes(1);
    expect(openWeb).toHaveBeenCalledWith("/item/public-1", "en");
  });

  it("loads the next page at the end of the list, and stops after the last", async () => {
    feed
      .mockReturnValueOnce(page([post(1), post(2)], 2))
      // The feed re-ranks between requests; post 2 coming back must not show twice.
      .mockReturnValueOnce(page([post(2), post(3)], 2));
    await renderHome();
    await screen.findByText("Post 2");

    await fireEvent(screen.getByTestId("feed"), "endReached");

    expect(await screen.findByText("Post 3")).toBeOnTheScreen();
    expect(screen.getAllByText("Post 2")).toHaveLength(1);

    await fireEvent(screen.getByTestId("feed"), "endReached");
    expect(feedRequests()).toEqual([{ page: "1" }, { page: "2" }]);
  });

  it("says the server is unreachable, and a pull refetches", async () => {
    feed
      .mockImplementationOnce(() => {
        throw new Error("Network request failed");
      })
      .mockReturnValueOnce(page([post(1)]));
    await renderHome();
    expect(
      await screen.findByText("連不到伺服器，下拉重新整理"),
    ).toBeOnTheScreen();

    await fireEvent(screen.getByTestId("feed"), "refresh");

    expect(await screen.findByText("Post 1")).toBeOnTheScreen();
    expect(
      screen.getByTestId("feed").props.refreshControl.props.refreshing,
    ).toBe(false);
  });

  it("scrolls back to the top when the home tab is tapped again", async () => {
    const scrollToOffset = jest
      .spyOn(FlatList.prototype, "scrollToOffset")
      .mockImplementation(() => {});
    feed.mockReturnValue(page([post(1)]));
    await renderHome();
    await screen.findByText("Post 1");

    tabPressListeners.at(-1)?.();

    // At the top the content sits below the header: status bar 47 + header row 64.
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: -111,
      animated: true,
    });
  });
});

describe("search and filters", () => {
  async function openPanel() {
    await renderHome();
    await screen.findByText("沒有符合的貼文");
    await press("開啟搜尋與篩選");
    feed.mockClear();
  }

  it("searches only when submitted, and clearing resets", async () => {
    await openPanel();
    const box = "搜尋物品或關鍵字...";

    await type(box, " 書 ");
    expect(feedRequests()).toEqual([]);
    await fireEvent(screen.getByLabelText(box), "submitEditing");
    await waitFor(() =>
      expect(feedRequests()).toEqual([{ page: "1", search: "書" }]),
    );

    await press("清除搜尋");
    expect(screen.getByLabelText(box).props.value).toBe("");
    // Back to the unfiltered feed, which is still cached.
    await fireEvent.press(screen.getByText("搜尋"));
    expect(feedRequests()).toHaveLength(1);
  });

  it("sends every filter as the web feed does", async () => {
    await openPanel();

    await press("資源分類");
    await fireEvent.press(await screen.findByText("書籍與手作"));
    await fireEvent.press(screen.getByText("僅看許願"));
    await fireEvent.press(screen.getByText("僅看分享"));
    await type("選擇地區/縣市", "板橋");
    await fireEvent(screen.getByLabelText("選擇地區/縣市"), "submitEditing");

    await waitFor(() =>
      expect(feedRequests().at(-1)).toEqual({
        page: "1",
        category_id: "5",
        type: "share",
        location: "板橋",
      }),
    );
    await fireEvent.press(screen.getByText("僅看分享"));
    await waitFor(() =>
      expect(feedRequests().at(-1)).not.toHaveProperty("type"),
    );
  });

  it("shows the filters as badges that remove them", async () => {
    inEnglish();
    await renderHome();
    await screen.findByText("No matching posts");
    await press("Open search and filters");
    await press("Categories");
    await fireEvent.press(await screen.findByText("Books & Crafts"));
    await type("Location", "Banqiao");
    await fireEvent(screen.getByLabelText("Location"), "submitEditing");

    expect(screen.getByText("Location: Banqiao")).toBeOnTheScreen();
    await press("Remove filter (Category: Books & Crafts)");

    expect(screen.queryByText("Category: Books & Crafts")).toBeNull();
    await waitFor(() =>
      expect(feedRequests().at(-1)).toEqual({ page: "1", location: "Banqiao" }),
    );
    await press("Remove filter (Location: Banqiao)");
    expect(screen.getByLabelText("Location").props.value).toBe("");
  });

  it("filters by a place tapped on a card; a typed place replaces it", async () => {
    feed.mockReturnValue(
      page([post(1, { province: "臺北市", city: "中正區", route: "公園路" })]),
    );
    await renderHome();

    await fireEvent.press(await screen.findByText("臺北市"));
    await fireEvent.press(await screen.findByText("中正區"));

    await waitFor(() =>
      expect(feedRequests().at(-1)).toEqual({
        page: "1",
        province: "臺北市",
        city: "中正區",
      }),
    );
    expect(openWeb).not.toHaveBeenCalled();
    expect(screen.getByText("縣市：臺北市")).toBeOnTheScreen();
    expect(screen.getByText("鄉鎮市區：中正區")).toBeOnTheScreen();

    await press("開啟搜尋與篩選");
    await type("選擇地區/縣市", "板橋");
    await fireEvent.press(screen.getByText("搜尋"));
    await waitFor(() =>
      expect(feedRequests().at(-1)).toEqual({ page: "1", location: "板橋" }),
    );
  });

  it("keeps the old posts while a filter loads, but not when it fails", async () => {
    feed.mockReturnValue(page([post(1)]));
    await renderHome();
    await screen.findByText("Post 1");
    let fail: (error: Error) => void = () => {};
    feed.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));

    await press("開啟搜尋與篩選");
    await fireEvent.press(screen.getByText("僅看許願"));
    expect(screen.getByText("Post 1")).toBeOnTheScreen();
    expect(screen.getByTestId("feed-spinner")).toBeOnTheScreen();

    await act(async () => fail(new ApiError(429, "RATE_LIMITED")));
    expect(await screen.findByText(/操作.*頻繁|稍/)).toBeOnTheScreen();
    expect(screen.queryByText("Post 1")).toBeNull();
  });

  it("hides overdue posts, loading on past pages that have nothing else", async () => {
    feed.mockImplementation((params) =>
      page(
        params.get("page") === "3"
          ? [post(3)]
          : [overdue(Number(params.get("page")))],
        3,
      ),
    );
    await renderHome();
    await screen.findByText("Post 1");

    await press("開啟搜尋與篩選");
    await fireEvent.press(screen.getByText("隱藏已過期/已結束"));

    expect(await screen.findByText("Post 3")).toBeOnTheScreen();
    expect(screen.queryByText("Post 1")).toBeNull();
    expect(feedRequests().map((params) => params.page)).toEqual([
      "1",
      "2",
      "3",
    ]);
  });

  it("ends with an empty state when every post is overdue", async () => {
    feed.mockImplementation((params) =>
      page([overdue(Number(params.get("page")))], 2),
    );
    await renderHome();
    await screen.findByText("Post 1");

    await press("開啟搜尋與篩選");
    await fireEvent.press(screen.getByText("隱藏已過期/已結束"));

    expect(await screen.findByText("沒有符合的貼文")).toBeOnTheScreen();
    expect(feed).toHaveBeenCalledTimes(2);
  });
});

describe("creating a post", () => {
  it("sends a signed-out visitor to the sign-in tab", async () => {
    await renderHome();

    await fireEvent.press(await screen.findByText("+ 許願"));

    expect(router.navigate).toHaveBeenCalledWith("/profile");
    expect(screen.queryByText("發布")).toBeNull();
  });

  it("posts, says so, closes and refetches the feed", async () => {
    signIn();
    await renderHome();
    await screen.findByText("沒有符合的貼文");
    feed.mockReturnValue(page([post(9)]));

    await fireEvent.press(screen.getByText("+ 許願"));
    await press("資源分類");
    await fireEvent.press(await screen.findByText("書籍與手作"));
    await press("資源狀況");
    await fireEvent.press(
      await screen.findByText("良好 － 使用正常，功能外觀完好"),
    );
    await type("標題", "想要幾本舊書");
    await type("關於資源的更多描述⋯⋯若有多項物品可於下方詳列。", "什麼書都好");
    await press("貼文截止日期");
    await press("下個月");
    await fireEvent.press(screen.getByText("15"));
    await fireEvent.press(screen.getByText("發布"));

    expect(await screen.findByText("Post 9")).toBeOnTheScreen();
    expect(apiPost).toHaveBeenCalledWith(
      "/api/posts",
      expect.objectContaining({ type: "wish", categoryId: 5 }),
    );
    expect(screen.getByText("貼文已發布！")).toBeOnTheScreen();
    expect(screen.queryByText("發布")).toBeNull();
  });
});
