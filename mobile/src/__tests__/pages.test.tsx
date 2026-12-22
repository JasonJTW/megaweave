import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
  within,
} from "expo-router/testing-library";
import { Stack } from "expo-router";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { Alert, Linking, Share, Text } from "react-native";
import { SWRConfig } from "swr";

import ChatOverTabsScreen from "@/app/chat/[id]";
import HistoryScreen from "@/app/history";
import PostScreen from "@/app/item/[id]";
import PublicProfileScreen from "@/app/profile/[uuid]";
import SignInPage from "@/app/sign-in";
import { ToastProvider } from "@/components/toast";
import { I18nProvider } from "@/i18n";
import { useAuth } from "@/lib/auth";
import type { Comment } from "@/lib/comments";
import type { Post } from "@/lib/post";
import { ApiSWRProvider } from "@/lib/swr";

jest.mock("expo-secure-store", () => ({ getItem: jest.fn(() => "en") }));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn(async () => ({ type: "opened" })),
}));
jest.mock("@/lib/auth", () => ({ useAuth: jest.fn() }));
jest.mock("@/lib/socket", () => ({ useSocket: () => null }));

const ME = { userId: 7, public_id: "pub-me", username: "me" };

const basePost: Post = {
  id: 10,
  public_id: "post-1",
  title: "Moving out",
  content: "Everything must go",
  type: "share",
  status: "active",
  user_id: 3,
  author_public_id: "pub-ann",
  username: "ann",
  org_id: null,
  category_id: 7,
  condition_level: 3,
  tags: "wood, chair",
  expires_at: "2099-12-30T15:59:59.000Z",
  view_count: 5,
  likes_count: 2,
  s3_keys: "posts/a.webp,posts/b.webp",
  images: [
    { id: 91, s3_key: "posts/a.webp" },
    { id: 92, s3_key: "posts/b.webp" },
  ],
  items: [
    { id: 1, title: "Chair", quantity: 3, reserved_quantity: 1 },
    { id: 2, title: "Lamp", quantity: 1 },
  ],
};
const comment = (id: number, over: Partial<Comment> = {}): Comment => ({
  id,
  item_id: null,
  public_id: "pub-bo",
  username: "bo",
  content: `Comment ${id}`,
  like_count: 0,
  reply_count: 0,
  created_at: "2026-12-01T00:00:00.000Z",
  children: [],
  ...over,
});

// Fake server: "METHOD /path" → a body, or a failure.
let post: Post;
let routes: Record<string, (body: any) => unknown>;
let requests: { key: string; body: any }[];
const failure = (status: number, code?: string) => ({ __status: status, code });
const sent = (key: string) =>
  requests.filter((request) => request.key === key).map(({ body }) => body);

const POST = "GET /api/posts/post-1";
const LIKE = "/api/posts/post-1/like";
const COUNTS = "GET /api/comments/counts?post_id=10";
const COMMENTS = "GET /api/comments?post_id=10&item_id=all";
const START = "POST /api/messages/start";
const CHAT = "GET /api/messages/conversations/5";

const authenticate = (status: "signedIn" | "signedOut" | "loading") =>
  jest
    .mocked(useAuth)
    .mockReturnValue({ status, user: ME } as unknown as ReturnType<
      typeof useAuth
    >);

function Root() {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ApiSWRProvider>
        <I18nProvider>
          <ToastProvider>
            <Stack screenOptions={{ headerShown: false }} />
          </ToastProvider>
        </I18nProvider>
      </ApiSWRProvider>
    </SWRConfig>
  );
}

const open = (initialUrl: string) =>
  renderRouter(
    {
      _layout: { default: Root, unstable_settings: { anchor: "index" } },
      index: () => <Text>the tabs</Text>,
      "item/[id]": PostScreen,
      "profile/[uuid]": PublicProfileScreen,
      "chat/[id]": ChatOverTabsScreen,
      "sign-in": SignInPage,
      history: HistoryScreen,
    },
    { initialUrl },
  );
const press = (label: string | RegExp) =>
  fireEvent.press(screen.getByLabelText(label));
const pressText = async (text: string) =>
  fireEvent.press(await screen.findByText(text));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(SecureStore.getItem).mockReturnValue("en");
  authenticate("signedIn");
  jest.spyOn(Linking, "openURL").mockResolvedValue();
  requests = [];
  post = { ...basePost };
  routes = {
    [POST]: () => ({ post }),
    [`GET ${LIKE}`]: () => ({ liked: false }),
    [COUNTS]: () => ({ counts: { all: 1, item_1: 0 } }),
    [COMMENTS]: () => ({ comments: { all: [comment(1)] } }),
    [START]: () => ({ conversationId: 5 }),
    [CHAT]: () => ({
      messages: [],
      hasMore: false,
      conversation: {
        id: 5,
        other_public_id: "pub-ann",
        other_username: "ann",
        unread_count: 0,
      },
    }),
    "GET /api/messages/conversations": () => ({ conversations: [] }),
    "GET /api/categories": () => ({ categories: [] }),
    "GET /api/conditions": () => ({ conditions: [] }),
  };
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url.replace("http://api.test", "")}`;
    const sentBody = init.body && JSON.parse(String(init.body));
    requests.push({ key, body: sentBody });
    const route = routes[key];
    if (!route) throw new Error(`No fake route for ${key}`);
    const body = (await route(sentBody)) as { __status?: number };
    const status = body.__status ?? 200;
    return { ok: status < 400, status, json: async () => body };
  }) as unknown as typeof fetch;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("a post", () => {
  it("shows what the web page does", async () => {
    await open("/item/post-1");

    expect(await screen.findByText("Moving out")).toBeOnTheScreen();
    expect(screen.getByText("Everything must go")).toBeOnTheScreen();
    expect(screen.getByText("Home & Living")).toBeOnTheScreen();
    expect(screen.getByText("#wood")).toBeOnTheScreen();
    expect(screen.getByText("December 30, 2099")).toBeOnTheScreen();
    expect(screen.getByText("ann")).toBeOnTheScreen();
    expect(screen.getByText("Left : 03")).toBeOnTheScreen();
    expect(screen.queryByText("Edit")).toBeNull();
  });

  // The server stores whatever link the author's client sent.
  it.each([
    ["https://maps.google.com/?cid=1", 1],
    ["tel:+886900000000", 0],
    ["otherapp://pay", 0],
  ])("opens its place only on the web: %s", async (url, times) => {
    post = { ...post, location_name: "Daan Park", location_url: url };
    await open("/item/post-1");
    await pressText("Daan Park");
    expect(Linking.openURL).toHaveBeenCalledTimes(times);
  });

  it("is in Chinese by default", async () => {
    jest.mocked(SecureStore.getItem).mockReturnValue(null);
    await open("/item/post-1");

    expect(await screen.findByText("傳訊息")).toBeOnTheScreen();
    expect(screen.getByText("剩餘：03")).toBeOnTheScreen();
    expect(screen.getByLabelText("交織「Chair」")).toBeOnTheScreen();
  });

  // The server puts it in the history of whoever asks for it.
  it("is not fetched before it is known who is looking", async () => {
    authenticate("loading");
    await open("/item/post-1");
    expect(sent(POST)).toHaveLength(0);
  });

  it("says when there is no such post, and goes back", async () => {
    routes[POST] = () => failure(404, "POST_NOT_FOUND");
    await open("/item/post-1");
    expect(await screen.findByText("Post not found")).toBeOnTheScreen();

    await press("Back");
    expect(screen.getByText("the tabs")).toBeOnTheScreen();
  });

  it("shares its public page", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({
      action: "sharedAction",
      activityType: undefined,
    });
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Share post");
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://megaweaving.net/en/item/post-1",
      }),
      expect.anything(),
    );
  });

  it("leaves delivery to the website", async () => {
    post = { ...post, lat: 25.03, lng: 121.5 };
    await open("/item/post-1");
    await pressText("Get Quote");
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
      "https://megaweaving.net/en/item/post-1?expand=1",
    );
  });

  it("opens its author's profile", async () => {
    routes["GET /api/userprofile/public/pub-ann"] = () => failure(404);
    routes["GET /api/user/stats/public/pub-ann"] = () => failure(404);
    const app = await open("/item/post-1");
    await pressText("ann");
    expect(app.getPathname()).toBe("/profile/pub-ann");
  });
});

describe("liking", () => {
  it("shows at once and ends at the last tap", async () => {
    let answer!: () => void;
    routes[`PUT ${LIKE}`] = ({ liked }) =>
      new Promise((resolve) => {
        answer = () => resolve({ liked, likesCount: liked ? 3 : 2 });
      });
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await waitFor(() => expect(screen.getByLabelText("Like")).toBeEnabled());

    await press("Like");
    expect(screen.getByLabelText("Like")).toBeSelected();
    expect(screen.getByLabelText("Like")).toHaveTextContent("3");
    await press("Like");
    await press("Like");
    await press("Like");
    expect(sent(`PUT ${LIKE}`)).toEqual([{ liked: true }]);

    await act(async () => answer());
    await waitFor(() =>
      expect(sent(`PUT ${LIKE}`)).toEqual([{ liked: true }, { liked: false }]),
    );
    await act(async () => answer());
    expect(screen.getByLabelText("Like")).not.toBeSelected();
    expect(screen.getByLabelText("Like")).toHaveTextContent("2");
  });

  it("goes back when the server refuses", async () => {
    routes[`PUT ${LIKE}`] = () => failure(500);
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await waitFor(() => expect(screen.getByLabelText("Like")).toBeEnabled());
    await press("Like");
    expect(
      await screen.findByText("Failed to like, please try again"),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText("Like")).not.toBeSelected();
  });

  it("asks a visitor to sign in", async () => {
    authenticate("signedOut");
    const app = await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Like");
    expect(app.getPathname()).toBe("/sign-in");
  });
});

describe("an organisation's post", () => {
  beforeEach(() => {
    // What maskOrgPublishers sends to everyone but the contact.
    post = {
      ...post,
      org_id: 4,
      audience_tier: "members",
      user_id: null,
      author_public_id: "org-post:post-1",
      username: "org-anonymous",
      avatar_url: null,
      lat: 25,
      lng: 121,
    };
    routes["GET /api/weaves/acting-units?postId=10"] = () => ({
      units: [{ id: 30, name: "Engineering" }],
    });
  });

  it("names nobody and is not shared below the Public tier", async () => {
    const app = await open("/item/post-1");
    expect(await screen.findByText("Anonymous")).toBeOnTheScreen();
    expect(screen.queryByLabelText("Share post")).toBeNull();
    expect(screen.queryByText("Message")).toBeNull();
    expect(screen.queryByText("Get Quote")).toBeNull();
    await fireEvent.press(screen.getByText("Anonymous"));
    expect(app.getPathname()).toBe("/item/post-1");
  });

  it("asks who the request is for, then sends it to the contact token", async () => {
    routes["POST /api/weaves"] = () => ({ weaveId: 42 });
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Weave: Chair");

    const request = await screen.findByRole("button", { name: "Request (1)" });
    expect(sent(START)).toEqual([{ recipient_public_id: "org-post:post-1" }]);
    expect(request).toBeDisabled();
    await press("Choose who you represent");
    await pressText("Engineering");
    await fireEvent.press(request);

    await waitFor(() =>
      expect(sent("POST /api/weaves")).toEqual([
        {
          postId: 10,
          items: [{ itemId: 1, quantity: 1 }],
          actingUnitId: 30,
        },
      ]),
    );
  });

  it("sends null for the person themselves", async () => {
    routes["POST /api/weaves"] = () => ({ weaveId: 42 });
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Weave: Chair");
    await screen.findByText("Request (1)");
    await press("Choose who you represent");
    await pressText("Myself");
    await pressText("Request (1)");
    await waitFor(() =>
      expect(sent("POST /api/weaves")[0]).toMatchObject({ actingUnitId: null }),
    );
  });
});

describe("weaving", () => {
  it("requests the picked items and quantities from the chat", async () => {
    routes["POST /api/weaves"] = () => ({ weaveId: 42 });
    const app = await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Weave: Chair");

    expect(
      await screen.findByText("Start weaving to request Chair"),
    ).toBeOnTheScreen();
    expect(app.getPathname()).toBe("/chat/5");
    // The post is on the phone already; another fetch would count as another look.
    expect(sent(POST)).toHaveLength(1);

    await pressText("Choose items (2)");
    await press("More of Chair");
    // One of the three is reserved for someone else.
    expect(screen.getByLabelText("More of Chair")).toBeDisabled();
    expect(screen.queryByLabelText("Quantity of Lamp")).toBeNull();
    await press("Lamp");
    await press("Fewer of Chair");
    expect(
      screen.getByText("Start weaving to request 2 items"),
    ).toBeOnTheScreen();
    await pressText("Request (2)");

    expect(
      await screen.findByText("Request sent successfully!"),
    ).toBeOnTheScreen();
    expect(sent("POST /api/weaves")).toEqual([
      {
        postId: 10,
        items: [
          { itemId: 1, quantity: 1 },
          { itemId: 2, quantity: 1 },
        ],
      },
    ]);
    expect(screen.queryByTestId("post-info")).toBeNull();

    await press("Back");
    expect(app.getPathname()).toBe("/item/post-1");
  });

  it("keeps the picked items when the request is refused", async () => {
    routes["POST /api/weaves"] = () => failure(409, "INSUFFICIENT_STOCK");
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Weave: Lamp");
    await pressText("Request (1)");
    expect(await screen.findByRole("alert")).toBeOnTheScreen();
    expect(screen.getByText("Request (1)")).toBeEnabled();
  });

  it("tells the server which item a first message is about", async () => {
    routes["POST /api/messages"] = ({ content }) => ({
      message: {
        id: 9,
        conversation_id: 5,
        sender_public_id: "pub-me",
        content,
        is_read: false,
        created_at: "2026-12-01T00:00:00.000Z",
      },
    });
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Weave: Chair");
    await screen.findByText("Start weaving to request Chair");
    await fireEvent.changeText(
      screen.getByLabelText("Type a message..."),
      "Hi!",
    );
    await press("Send");

    await waitFor(() => expect(screen.queryByTestId("post-info")).toBeNull());
    expect(sent("POST /api/messages")).toEqual([
      {
        recipient_public_id: "pub-ann",
        content: "Hi!",
        post_id: 10,
        item_id: "1",
        item_title: "Chair",
      },
    ]);
  });

  it("writes to the author without picking anything", async () => {
    const app = await open("/item/post-1");
    await pressText("Message");
    expect(await screen.findByText("No messages yet")).toBeOnTheScreen();
    expect(app.getPathname()).toBe("/chat/5");
    expect(screen.queryByTestId("post-info")).toBeNull();
  });

  it("sends the user to the Source Post of a Mirrored Post", async () => {
    const source = "https://www.facebook.com/groups/1/posts/2";
    post = { ...post, source_url: source, source_author: "Bo" };
    await open("/item/post-1");
    expect(await screen.findByText("Original Post")).toBeOnTheScreen();
    await press("Weave: Chair");
    expect(Linking.openURL).toHaveBeenCalledWith(source);
    expect(sent(START)).toHaveLength(0);
  });
});

describe("comments", () => {
  const reply = comment(2, {
    content: "A reply",
    public_id: "org-post:post-1",
    username: "org-anonymous",
  });

  it("shows a thread with its replies, an organisation's in its name", async () => {
    routes[COMMENTS] = () => ({
      comments: { all: [comment(1, { children: [reply] })] },
    });
    const app = await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("All, 1 comments");

    expect(await screen.findByText("Comment 1")).toBeOnTheScreen();
    expect(screen.getByText("A reply")).toBeOnTheScreen();
    await fireEvent.press(screen.getByText("Anonymous"));
    expect(app.getPathname()).toBe("/item/post-1");
  });

  it("adds a comment about an item", async () => {
    let saved: Comment[] = [];
    routes["GET /api/comments?post_id=10&item_id=1"] = () => ({
      comments: { all: [], item_1: saved },
    });
    routes["POST /api/comments"] = ({ content }) => {
      saved = [comment(3, { item_id: 1, content })];
      return { comment: saved[0] };
    };
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("Chair, 0 comments");
    expect(await screen.findByText(/No comments yet/)).toBeOnTheScreen();
    await fireEvent.changeText(
      screen.getByLabelText("Comment on Chair"),
      " Is it oak? ",
    );
    await pressText("Submit");

    expect(await screen.findByText("Is it oak?")).toBeOnTheScreen();
    expect(sent("POST /api/comments")).toEqual([
      { post_id: 10, item_id: 1, parent_id: null, content: "Is it oak?" },
    ]);
    expect(sent(COUNTS)).toHaveLength(2);
    expect(screen.getByLabelText("Comment on Chair").props.value).toBe("");
  });

  it("replies, and keeps the text when that fails", async () => {
    routes["POST /api/comments"] = () => failure(400, "REPLY_DEPTH_EXCEEDED");
    await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("All, 1 comments");
    await pressText("reply");
    const box = screen.getByLabelText("Reply bo...");
    await fireEvent.changeText(box, "Yes");
    await fireEvent.press(
      within(screen.getByTestId("post")).getAllByText("Submit")[1],
    );
    expect(await screen.findByRole("alert")).toBeOnTheScreen();
    expect(sent("POST /api/comments")[0]).toMatchObject({ parent_id: 1 });
    expect(screen.getByLabelText("Reply bo...").props.value).toBe("Yes");
  });

  it("opens the thread a notification leads to", async () => {
    routes["GET /api/comments/1"] = () => ({ comment: { item_id: null } });
    await open("/item/post-1?comment=1");
    expect(await screen.findByText("Comment 1")).toBeOnTheScreen();
  });

  it("asks a visitor to sign in", async () => {
    authenticate("signedOut");
    const app = await open("/item/post-1");
    await screen.findByText("Moving out");
    await press("All, 1 comments");
    await pressText("Please sign in to comment");
    expect(app.getPathname()).toBe("/sign-in");
  });
});

describe("the user's own post", () => {
  beforeEach(() => {
    post = { ...post, user_id: ME.userId, author_public_id: ME.public_id };
  });

  it("can't be asked for", async () => {
    await open("/item/post-1");
    await screen.findByText("Moving out");
    expect(screen.queryByText("Message")).toBeNull();
    await press("Weave: Chair");
    expect(
      await screen.findByText("You cannot message yourself."),
    ).toBeOnTheScreen();
  });

  it("is deleted after a confirmation", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    routes["DELETE /api/posts/post-1"] = () => ({ message: "ok" });
    await open("/item/post-1");
    await pressText("Delete");
    expect(sent("DELETE /api/posts/post-1")).toHaveLength(0);
    await act(async () => alert.mock.calls[0][2]!.at(-1)!.onPress!());

    expect(await screen.findByText("the tabs")).toBeOnTheScreen();
    expect(screen.getByText("Post deleted successfully")).toBeOnTheScreen();
    expect(sent(POST)).toHaveLength(1);
  });

  it("is edited without touching its location and expiry, items keeping their ids", async () => {
    post.expires_at = "2099-12-29T16:00:00.000Z";
    routes["PUT /api/posts/post-1"] = (body) => {
      post = { ...post, title: body.title };
      return { post };
    };
    await open("/item/post-1");
    await pressText("Edit");
    await fireEvent.changeText(
      screen.getByLabelText("Title"),
      "Moving out soon",
    );
    await fireEvent.press(screen.getAllByLabelText("Remove this photo")[0]);
    await fireEvent(screen.getByLabelText("Public"), "valueChange", false);
    await pressText("Save changes");

    expect(await screen.findByText("Moving out soon")).toBeOnTheScreen();
    expect(sent("PUT /api/posts/post-1")).toEqual([
      {
        title: "Moving out soon",
        content: "Everything must go",
        categoryId: 7,
        conditionLevel: 3,
        tags: "wood, chair",
        expiresAt: "2099-12-29T16:00:00.000Z",
        items: [
          { id: 1, title: "Chair", quantity: 3 },
          { id: 2, title: "Lamp", quantity: 1 },
        ],
        stagingKeys: [],
        status: "inactive",
        deleteImageIds: [91],
      },
    ]);
  });

  it("keeps at least one photo", async () => {
    await open("/item/post-1");
    await pressText("Edit");
    await fireEvent.press(screen.getAllByLabelText("Remove this photo")[0]);
    await fireEvent.press(screen.getByLabelText("Remove this photo"));
    await pressText("Save changes");
    expect(
      await screen.findByText("Required fields cannot be empty."),
    ).toBeOnTheScreen();
    expect(sent("PUT /api/posts/post-1")).toHaveLength(0);
  });
});

describe("someone's profile", () => {
  const PROFILE = "GET /api/userprofile/public/pub-ann";
  const STATS = "GET /api/user/stats/public/pub-ann";
  beforeEach(() => {
    routes[PROFILE] = () => ({
      username: "ann",
      role: "contributor",
      bio: "Hello",
    });
    routes[STATS] = () => ({
      postCount: 2,
      weaveCount: 1,
      points: 30,
      posts: [
        { id: 10, public_id: "post-1", title: "Moving out", type: "share" },
      ],
    });
  });

  it("shows who they are and their posts, and opens one", async () => {
    const app = await open("/profile/pub-ann");
    expect(await screen.findByText("ann")).toBeOnTheScreen();
    expect(screen.getAllByText("Contributor")).toHaveLength(2);
    expect(screen.getByText("Hello")).toBeOnTheScreen();
    expect(await screen.findByText("30")).toBeOnTheScreen();
    expect(screen.getByText("No Wish posts yet.")).toBeOnTheScreen();

    await press("Share, Moving out");
    expect(app.getPathname()).toBe("/item/post-1");
  });

  it("still shows the person when their posts fail to load", async () => {
    routes[STATS] = () => failure(500, "INTERNAL_ERROR");
    await open("/profile/pub-ann");
    expect(await screen.findByText("Hello")).toBeOnTheScreen();
    expect(await screen.findByText("Retry")).toBeOnTheScreen();
  });

  it("says when there is no such person", async () => {
    routes[PROFILE] = () => failure(404, "USER_NOT_FOUND");
    await open("/profile/pub-ann");
    expect(await screen.findByRole("alert")).toBeOnTheScreen();
  });
});

describe("the viewing history", () => {
  const page = (n: number) => `GET /api/posts/history?page=${n}&limit=20`;
  const viewed = (id: number) => ({
    ...basePost,
    id,
    public_id: `post-${id}`,
    title: `Post ${id}`,
    viewed_at: "2026-12-21T17:00:00.000Z",
  });
  const answer = (ids: number[], totalPages: number, totalPosts: number) =>
    function () {
      return {
        posts: ids.map(viewed),
        pagination: { totalPages, totalPosts },
      };
    };

  it("lists the posts, page by page, each once", async () => {
    routes[page(1)] = answer([3, 2], 2, 3);
    routes[page(2)] = answer([2, 1], 2, 3);
    const app = await open("/history");
    expect(await screen.findByText("Post 3")).toBeOnTheScreen();
    expect(screen.getByText("3 posts viewed")).toBeOnTheScreen();
    // The day in Taipei.
    expect(screen.getAllByText("12/22/2026")).toHaveLength(2);

    await fireEvent(screen.getByTestId("history"), "endReached");
    expect(await screen.findByText("Post 1")).toBeOnTheScreen();
    expect(screen.getAllByText("Post 2")).toHaveLength(1);
    await fireEvent(screen.getByTestId("history"), "endReached");
    expect(requests.filter(({ key }) => key.includes("page=3"))).toEqual([]);

    await pressText("Post 1");
    expect(app.getPathname()).toBe("/item/post-1");
  });

  it("invites to explore when it is empty", async () => {
    routes[page(1)] = answer([], 0, 0);
    await open("/history");
    await pressText("Explore Posts");
    expect(screen.getByText("the tabs")).toBeOnTheScreen();
  });

  it("asks a visitor to sign in", async () => {
    authenticate("signedOut");
    const app = await open("/history");
    expect(
      screen.getByText("Please sign in to view your history"),
    ).toBeOnTheScreen();
    await pressText("Sign in");
    expect(app.getPathname()).toBe("/sign-in");
    expect(requests).toEqual([]);
  });
});
