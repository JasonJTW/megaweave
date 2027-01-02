import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
  within,
} from "expo-router/testing-library";
import { Slot } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { Alert, AppState, Text, type AlertButton } from "react-native";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";

import MessagesLayout, {
  unstable_settings as messagesSettings,
} from "@/app/(tabs)/messages/_layout";
import ChatScreen from "@/app/(tabs)/messages/[id]";
import MessagesScreen from "@/app/(tabs)/messages/index";
import AppTabs from "@/components/app-tabs";
import { ToastProvider } from "@/components/toast";
import { I18nProvider } from "@/i18n";
import { useAuth } from "@/lib/auth";
import {
  ChatLive,
  useUnreadMessages,
  type Conversation,
  type Message,
} from "@/lib/chat";
import { ApiSWRProvider } from "@/lib/swr";
import type { Weave } from "@/lib/weave";

jest.mock("expo-secure-store", () => ({
  getItem: jest.fn(() => null),
  setItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn(async () => ({ type: "opened" })),
}));
jest.mock("@/lib/auth", () => ({ useAuth: jest.fn() }));

const mockListeners = new Map<string, Set<(event?: unknown) => void>>();
const mockSocket = {
  on(event: string, listener: () => void) {
    if (!mockListeners.has(event)) mockListeners.set(event, new Set());
    mockListeners.get(event)!.add(listener);
  },
  off(event: string, listener: () => void) {
    mockListeners.get(event)?.delete(listener);
  },
};
jest.mock("@/lib/socket", () => ({ useSocket: () => mockSocket }));
const emit = (event: string, payload?: unknown) =>
  act(async () => mockListeners.get(event)?.forEach((l) => l(payload)));

const ME = "pub-me";
const ANN = "pub-ann";
const LIST = "GET /api/messages/conversations";
const CHAT = `${LIST}/5`;
const READ = "PATCH /api/messages/conversations/5/read";
const SEND = "POST /api/messages";

const conversation = (over: Partial<Conversation> = {}): Conversation => ({
  id: 5,
  last_message_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
  other_public_id: ANN,
  other_username: "ann",
  last_message_content: "Hello",
  unread_count: 0,
  ...over,
});
const message = (id: number, over: Partial<Message> = {}): Message => ({
  id,
  conversation_id: 5,
  sender_public_id: ANN,
  content: `Message ${id}`,
  is_read: false,
  created_at: "2026-12-01T04:00:00.000Z",
  ...over,
});
const mine = (id: number, over: Partial<Message> = {}) =>
  message(id, { sender_public_id: ME, ...over });

// Fake server: "METHOD /path" → a body, or a Response-like failure.
type Route = (body: unknown) => unknown;
let routes: Record<string, Route>;
let requests: string[];
const failure = (status: number, code?: string) => ({ __status: status, code });

const setChat = (messages: Message[], hasMore = false) => {
  routes[CHAT] = () => ({ messages, hasMore, conversation: conversation() });
};

function setAppState(state: "active" | "inactive") {
  AppState.currentState = state;
  return act(async () => {
    for (const [event, listener] of jest.mocked(AppState.addEventListener).mock
      .calls) {
      if (event === "change") listener(state);
    }
  });
}

function UnreadBadge() {
  return <Text testID="unread">{useUnreadMessages()}</Text>;
}

function Root({ children = <Slot /> }: { children?: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ApiSWRProvider>
        <I18nProvider>
          <ToastProvider>
            <ChatLive />
            <UnreadBadge />
            {children}
          </ToastProvider>
        </I18nProvider>
      </ApiSWRProvider>
    </SWRConfig>
  );
}

const open = (initialUrl: string, layout = () => <Root />) =>
  renderRouter(
    {
      _layout: layout,
      index: () => null,
      notifications: () => null,
      "messages/_layout": {
        default: MessagesLayout,
        unstable_settings: messagesSettings,
      },
      "messages/index": MessagesScreen,
      "messages/[id]": ChatScreen,
      profile: () => <Text>profile tab</Text>,
      "item/[id]": () => <Text>post page</Text>,
      "quote/[id]": () => <Text>quote page</Text>,
      "profile/[uuid]": () => <Text>public profile</Text>,
      "sign-in": () => <Text>sign-in page</Text>,
    },
    { initialUrl },
  );

// What the native tab bar reports when the user taps a tab.
const tapTab = (name: string) =>
  fireEvent(screen.getByTestId("messages"), "tabSelected", {
    nativeEvent: {
      selectedScreenKey: name,
      provenance: 0,
      actionOrigin: "user",
    },
  });

const unread = () => screen.getByTestId("unread");
const input = () => screen.getByLabelText(/^(輸入訊息⋯|Type a message\.\.\.)$/);

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  AppState.currentState = "active";
  jest.mocked(SecureStore.getItem).mockReturnValue(null);
  jest.mocked(useAuth).mockReturnValue({
    status: "signedIn",
    user: { userId: 7, public_id: ME },
  } as ReturnType<typeof useAuth>);
  requests = [];
  routes = {
    [LIST]: () => ({ conversations: [conversation()] }),
    [READ]: () => ({ success: true }),
  };
  setChat([message(1)]);
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url.replace("http://api.test", "")}`;
    requests.push(key);
    const route = routes[key];
    if (!route) throw new Error(`No fake route for ${key}`);
    const body = (await route(init.body && JSON.parse(String(init.body)))) as {
      __status?: number;
    };
    const status = body.__status ?? 200;
    return { ok: status < 400, status, json: async () => body };
  }) as unknown as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
});

describe("conversation list", () => {
  it("shows name, time, preview and unread count", async () => {
    routes[LIST] = () => ({
      conversations: [
        conversation({ unread_count: 3 }),
        conversation({
          id: 6,
          other_username: "org-anonymous",
          last_message_content: "",
          last_message_attachment_count: 2,
        }),
      ],
    });
    await open("/messages");

    expect(await screen.findByText("ann")).toBeOnTheScreen();
    expect(screen.getByText("AN")).toBeOnTheScreen();
    expect(screen.getAllByText("2 小時前")).toHaveLength(2);
    expect(screen.getByText("Hello")).toBeOnTheScreen();
    expect(
      screen.getByRole("button", { name: /ann, 3 則未讀訊息/ }),
    ).toBeOnTheScreen();
    // The initials and the name.
    expect(screen.getAllByText("匿名")).toHaveLength(2);
    expect(screen.getByText("[圖片]")).toBeOnTheScreen();
    expect(unread()).toHaveTextContent("3");
  });

  it("is in English when the app is", async () => {
    jest.mocked(SecureStore.getItem).mockReturnValue("en");
    await open("/messages");

    expect(await screen.findByText("2 hours ago")).toBeOnTheScreen();
    expect(screen.getByText("Messages")).toBeOnTheScreen();
  });

  it("says when there are none", async () => {
    routes[LIST] = () => ({ conversations: [] });
    await open("/messages");
    expect(await screen.findByText("還沒有任何對話。")).toBeOnTheScreen();
  });

  it("offers a retry when it cannot load", async () => {
    const list = routes[LIST];
    routes[LIST] = () => failure(500);
    await open("/messages");
    const retry = await screen.findByText("重試");

    routes[LIST] = list;
    await fireEvent.press(retry);

    expect(await screen.findByText("ann")).toBeOnTheScreen();
  });

  it("asks a signed-out visitor to sign in, without any request", async () => {
    jest
      .mocked(useAuth)
      .mockReturnValue({ status: "signedOut" } as ReturnType<typeof useAuth>);
    const app = await open("/messages");
    expect(screen.getByText("請先登入")).toBeOnTheScreen();
    expect(unread()).toHaveTextContent("0");

    await fireEvent.press(screen.getByRole("button", { name: "登入" }));

    expect(app.getPathname()).toBe("/sign-in");
    expect(requests).toEqual([]);
  });

  it("moves a conversation to the top and counts a new message", async () => {
    routes[LIST] = () => ({
      conversations: [
        conversation({ id: 6, other_username: "bob" }),
        conversation({ unread_count: 1 }),
      ],
    });
    await open("/messages");
    await screen.findByText("bob");

    await emit("new_message", message(9, { content: "Still there?" }));

    const rows = screen.getAllByRole("button");
    expect(within(rows[0]).getByText("Still there?")).toBeOnTheScreen();
    expect(unread()).toHaveTextContent("2");

    // My own message from another device reads what came before it.
    await emit("new_message", mine(10));
    expect(unread()).toHaveTextContent("0");
    await emit("new_message", message(11));
    expect(unread()).toHaveTextContent("1");
    await emit("messages_read", { conversation_id: 5, reader_public_id: ME });
    expect(unread()).toHaveTextContent("0");
  });

  it("does not count a message the fetched list already counts", async () => {
    routes[LIST] = () => ({
      conversations: [conversation({ unread_count: 1, last_message_id: 9 })],
    });
    await open("/messages");
    await screen.findByText("ann");

    await emit("new_message", message(9));

    expect(unread()).toHaveTextContent("1");
  });

  it("never dates a message in the future", async () => {
    await open("/messages");
    await screen.findByText("ann");
    const created_at = new Date(Date.now() + 40_000).toISOString();

    await emit("new_message", message(9, { created_at }));

    expect(screen.getByText("現在")).toBeOnTheScreen();
  });

  it("refetches for a conversation it does not know, and on reconnect", async () => {
    await open("/messages");
    await screen.findByText("ann");
    routes[LIST] = () => ({
      conversations: [
        conversation({ id: 8, other_username: "cara", unread_count: 1 }),
        conversation(),
      ],
    });

    await emit("new_message", message(20, { conversation_id: 8 }));
    expect(await screen.findByText("cara")).toBeOnTheScreen();
    expect(unread()).toHaveTextContent("1");

    routes[LIST] = () => ({ conversations: [conversation({ id: 8 })] });
    await emit("connect");
    await waitFor(() => expect(unread()).toHaveTextContent("0"));
  });
});

describe("chat", () => {
  it("opens from the list and marks it read", async () => {
    routes[LIST] = () => ({
      conversations: [conversation({ unread_count: 2 })],
    });
    const app = await open("/messages");
    await fireEvent.press(await screen.findByText("ann"));

    expect(app.getPathname()).toBe("/messages/5");
    expect(await screen.findByText("Message 1")).toBeOnTheScreen();
    await waitFor(() => expect(unread()).toHaveTextContent("0"));
    expect(requests).toContain(READ);
  });

  it("has the list below it when opened by a link", async () => {
    const app = await open("/messages/5");
    await screen.findByText("Message 1");

    await fireEvent.press(screen.getByRole("button", { name: "返回" }));

    expect(app.getPathname()).toBe("/messages");
  });

  it("shows a message that arrives, already read", async () => {
    await open("/messages/5");
    await screen.findByText("Message 1");
    requests = [];

    await emit("new_message", message(2));

    expect(screen.getByText("Message 2")).toBeOnTheScreen();
    expect(unread()).toHaveTextContent("0");
    await waitFor(() => expect(requests).toEqual([READ]));
  });

  it("reads messages from the background only once the app is active", async () => {
    await open("/messages/5");
    await screen.findByText("Message 1");
    await setAppState("inactive");
    requests = [];

    await emit("new_message", message(2));
    expect(unread()).toHaveTextContent("1");
    expect(requests).toEqual([]);

    await setAppState("active");
    await waitFor(() => expect(unread()).toHaveTextContent("0"));
    expect(requests).toContain(READ);
  });

  it("does not mark read while another screen is on top", async () => {
    const app = await open("/messages/5");
    await screen.findByText("Message 1");
    await fireEvent.press(screen.getByRole("button", { name: "返回" }));
    expect(app.getPathname()).toBe("/messages");
    requests = [];

    await emit("new_message", message(2));

    expect(unread()).toHaveTextContent("1");
    expect(requests).toEqual([]);
  });

  it("does not mark read while another tab is open", async () => {
    const app = await open("/messages/5", () => (
      <Root>
        <AppTabs />
      </Root>
    ));
    await screen.findByText("Message 1");
    await tapTab("profile");
    expect(app.getPathname()).toBe("/profile");
    requests = [];

    await emit("new_message", message(2));
    expect(unread()).toHaveTextContent("1");
    expect(requests).toEqual([]);

    await tapTab("messages");
    await waitFor(() => expect(requests).toEqual([READ]));
    // The link that opened the app left the list below the chat.
    await fireEvent.press(screen.getByRole("button", { name: "返回" }));
    expect(app.getPathname()).toBe("/messages");
  });

  it("shows what I send at once, and once only", async () => {
    let respond!: (body: unknown) => void;
    const sent = jest.fn();
    routes[SEND] = (body) => {
      sent(body);
      return new Promise((resolve) => (respond = resolve));
    };
    await open("/messages/5");
    await screen.findByText("Message 1");

    await fireEvent.changeText(input(), "On my way");
    await fireEvent.press(screen.getByRole("button", { name: "傳送" }));

    expect(screen.getByText("On my way")).toBeOnTheScreen();
    expect(input()).toHaveDisplayValue("");
    expect(sent).toHaveBeenCalledWith({
      recipient_public_id: ANN,
      content: "On my way",
    });

    const real = mine(2, { content: "On my way" });
    await emit("new_message", real);
    await act(async () => respond({ message: real, conversationId: 5 }));
    expect(screen.getAllByText("On my way")).toHaveLength(1);
  });

  it("takes a failed message back into the box", async () => {
    routes[SEND] = () => failure(500);
    await open("/messages/5");
    await screen.findByText("Message 1");

    await fireEvent.changeText(input(), "Hi");
    await fireEvent.press(screen.getByRole("button", { name: "傳送" }));

    expect(await screen.findByText("訊息傳送失敗")).toBeOnTheScreen();
    expect(input()).toHaveDisplayValue("Hi");
    expect(screen.queryByText("Hi")).toBeNull();
  });

  it("shows read receipts as they come", async () => {
    setChat([mine(3), mine(2, { is_read: true }), message(1)]);
    await open("/messages/5");
    await screen.findByText("Message 3");
    expect(screen.getAllByText("已讀")).toHaveLength(1);
    expect(screen.getAllByLabelText("已送出")).toHaveLength(1);

    await emit("messages_read", { conversation_id: 5, reader_public_id: ANN });

    expect(screen.getAllByText("已讀")).toHaveLength(1);
    expect(screen.queryByLabelText("已送出")).toBeNull();
  });

  it("loads older pages and keeps them after a reconnect", async () => {
    setChat([message(12), message(11)], true);
    routes[`${CHAT}?before_id=11`] = () => ({
      messages: [message(10)],
      hasMore: false,
    });
    await open("/messages/5");
    await screen.findByText("Message 12");

    await fireEvent(screen.getByTestId("messages"), "endReached");
    expect(await screen.findByText("Message 10")).toBeOnTheScreen();

    setChat([message(13), message(12)], true);
    await emit("connect");
    expect(await screen.findByText("Message 13")).toBeOnTheScreen();
    expect(screen.getByText("Message 10")).toBeOnTheScreen();
    expect(screen.getByText("Message 11")).toBeOnTheScreen();
  });

  it("leaves no hole for messages missed while the socket was away", async () => {
    setChat([message(2), message(1)]);
    await open("/messages/5");
    await screen.findByText("Message 2");

    // 3 and 4 were missed; 5 comes live before the refetch does
    setChat([message(5), message(4)], true);
    routes[`${CHAT}?before_id=4`] = () => ({
      messages: [message(3), message(2)],
      hasMore: true,
    });
    await emit("new_message", message(5));
    await emit("connect");
    expect(await screen.findByText("Message 4")).toBeOnTheScreen();
    expect(screen.queryByText("Message 2")).toBeNull();

    await fireEvent(screen.getByTestId("messages"), "endReached");
    expect(await screen.findByText("Message 3")).toBeOnTheScreen();
    expect(screen.getByText("Message 2")).toBeOnTheScreen();
  });

  it("leaves a late sent message to the older page it belongs to", async () => {
    setChat([message(2), message(1)]);
    let respond!: (body: unknown) => void;
    routes[SEND] = () => new Promise((resolve) => (respond = resolve));
    await open("/messages/5");
    await screen.findByText("Message 2");
    await fireEvent.changeText(input(), "On my way");
    await fireEvent.press(screen.getByRole("button", { name: "傳送" }));

    // It became 3; 4 was missed, and a reconnect brings 6 and 5 before the answer comes
    const real = mine(3, { content: "On my way" });
    setChat([message(6), message(5)], true);
    routes[`${CHAT}?before_id=5`] = () => ({
      messages: [message(4), real],
      hasMore: true,
    });
    await emit("connect");
    await screen.findByText("Message 5");
    await act(async () => respond({ message: real, conversationId: 5 }));

    await fireEvent(screen.getByTestId("messages"), "endReached");
    expect(await screen.findByText("Message 4")).toBeOnTheScreen();
    expect(screen.getAllByText("On my way")).toHaveLength(1);
  });

  it("ignores an older page that a refetch has overtaken", async () => {
    setChat([message(12), message(11)], true);
    let answer = (_page: unknown) => {};
    routes[`${CHAT}?before_id=11`] = () =>
      new Promise((resolve) => (answer = resolve));
    await open("/messages/5");
    await screen.findByText("Message 12");
    await fireEvent(screen.getByTestId("messages"), "endReached");

    setChat([message(21), message(20)], true);
    routes[`${CHAT}?before_id=20`] = () => ({
      messages: [message(19)],
      hasMore: true,
    });
    await emit("connect");
    await screen.findByText("Message 20");
    await act(async () => answer({ messages: [message(10)], hasMore: false }));
    expect(screen.queryByText("Message 10")).toBeNull();

    await fireEvent(screen.getByTestId("messages"), "endReached");
    expect(await screen.findByText("Message 19")).toBeOnTheScreen();
  });

  it("names the day of the first message, in English too", async () => {
    jest.mocked(SecureStore.getItem).mockReturnValue("en");
    setChat([
      message(2, { created_at: new Date().toISOString() }),
      message(1, { created_at: "2025-12-01T17:00:00.000Z" }),
    ]);
    await open("/messages/5");

    // 17:00 UTC is 01:00 the next day in Taipei.
    expect(await screen.findByText("Dec 2, 2025")).toBeOnTheScreen();
    expect(screen.getByText("01:00")).toBeOnTheScreen();
    expect(screen.getByText("Today")).toBeOnTheScreen();
  });

  it("offers a retry when it cannot load", async () => {
    const chat = routes[CHAT];
    routes[CHAT] = () => failure(500);
    await open("/messages/5");
    const retry = await screen.findByText("重試");

    routes[CHAT] = chat;
    await fireEvent.press(retry);

    expect(await screen.findByText("Message 1")).toBeOnTheScreen();
  });

  it("opens images full screen", async () => {
    const image = (id: number, file_url: string) =>
      ({ id, file_url, file_type: "image" }) as const;
    setChat([
      message(2, { content: "", attachments: [image(2, "http://cdn/b.webp")] }),
      message(1, { attachments: [image(1, "http://cdn/a.webp")] }),
    ]);
    await open("/messages/5");
    const images = await screen.findAllByRole("imagebutton");

    await fireEvent.press(images[0]);

    // Oldest first, opened at the one pressed (the newest).
    expect(screen.getByText("2 / 2")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "關閉圖片" }));
    expect(screen.queryByText("2 / 2")).toBeNull();
  });

  it("links a requester to the conversation with the new contact", async () => {
    setChat([
      message(1, {
        message_type: "system_handover",
        metadata: {
          handover: "moved_out",
          item_title: "螢幕",
          other_conversation_id: 9,
        },
      }),
    ]);
    routes[`${LIST}/9`] = () => ({ messages: [], hasMore: false });
    const app = await open("/messages/5");

    await fireEvent.press(await screen.findByText("前往新的對話"));

    expect(app.getPathname()).toBe("/messages/9");
  });

  it("goes to the list for a link without a conversation id", async () => {
    const app = await open("/messages/abc");
    await waitFor(() => expect(app.getPathname()).toBe("/messages"));
  });
});

describe("Weave card", () => {
  const start = message(1, {
    message_type: "system_start_weaving",
    content: "Start Weaving",
    metadata: {
      weave_id: 42,
      item_id: 3,
      item_title: "檯燈",
      post_type: "share",
      post_author_public_id: ME,
    },
  });
  const weave = (over: Partial<Weave> = {}): Weave => ({
    id: 42,
    post_title: "搬家出清",
    items: [{ item_id: 3, title: "檯燈", quantity: 2 }],
    status: "requested",
    created_at: "2026-12-30T04:00:00.000Z",
    giver_confirmed: false,
    receiver_confirmed: false,
    giver_name: "me",
    giver_avatar: null,
    receiver_id: 7,
    receiver_name: "ann",
    receiver_avatar: null,
    post: { public_id: "post-1", org_id: null },
    viewer: {
      role: "giver",
      isInitiator: false,
      isReviewer: true,
      commands: ["approve", "decline"],
    },
    ...over,
  });
  const approved = weave({
    status: "approved",
    viewer: {
      role: "giver",
      isInitiator: false,
      isReviewer: true,
      commands: ["confirm", "cancel"],
    },
  });
  const WEAVE = "GET /api/weaves/42";
  const STATUS = "PATCH /api/weaves/42/status";
  const pressAlert = (text: string) =>
    act(async () => {
      const buttons = jest.mocked(Alert.alert).mock.lastCall![2]!;
      buttons.find((b: AlertButton) => b.text === text)!.onPress?.();
    });

  beforeEach(() => {
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    setChat([start]);
    routes[WEAVE] = () => ({ weave: weave() });
  });

  it("approves a request and shows the new state", async () => {
    const patched = jest.fn();
    routes[STATUS] = (body) => {
      patched(body);
      routes[WEAVE] = () => ({ weave: approved });
      return { newStatus: "approved", fullyCompleted: false };
    };
    await open("/messages/5");

    expect(await screen.findByText("搬家出清")).toBeOnTheScreen();
    expect(screen.getByText("開始交織，提供「檯燈」")).toBeOnTheScreen();
    expect(screen.getByText("提供數量：2")).toBeOnTheScreen();
    expect(screen.getByText("新請求")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "同意請求" }));

    expect(patched).toHaveBeenCalledWith({ status: "approved" });
    expect(await screen.findByText("交織中")).toBeOnTheScreen();
    expect(screen.getByText("已同意請求！交織進行中。")).toBeOnTheScreen();
  });

  it.each([
    ["zh-TW", "無法查看此貼文", "查看貼文 →"],
    ["en", "This post is unavailable", "View Post Detail →"],
  ])(
    "says in %s that the viewer can no longer see the post",
    async (locale, text, link) => {
      jest.mocked(SecureStore.getItem).mockReturnValue(locale);
      routes[WEAVE] = () => ({
        weave: weave({
          status: "approved",
          items: [{ item_id: 3, title: null, quantity: 2 }],
          post_title: undefined,
          post: { public_id: "post-1", title: "", org_id: 9 },
        }),
      });
      await open("/messages/5");

      expect(await screen.findByText(text)).toBeOnTheScreen();
      expect(screen.queryByText(link)).toBeNull();
      expect(screen.queryByText("Get Quote")).toBeNull();
    },
  );

  it("asks before declining, and says when it failed", async () => {
    routes[STATUS] = () => failure(500);
    await open("/messages/5");
    await fireEvent.press(
      await screen.findByRole("button", { name: "婉拒請求" }),
    );
    expect(requests).not.toContain(STATUS);

    await pressAlert("確定");

    expect(await screen.findByText("婉拒請求失敗")).toBeOnTheScreen();
  });

  it("follows the other side's changes", async () => {
    await open("/messages/5");
    await screen.findByText("新請求");
    routes[WEAVE] = () => ({ weave: weave({ status: "withdrawn" }) });

    await emit("weave_status_updated", { weaveId: 42, status: "withdrawn" });

    expect(await screen.findByText("已撤回")).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "同意請求" })).toBeNull();
  });

  it("appears when the message gains its Weave", async () => {
    setChat([{ ...start, metadata: { item_title: "檯燈", item_id: 3 } }]);
    await open("/messages/5");
    expect(await screen.findByText("開始交織「檯燈」")).toBeOnTheScreen();
    expect(screen.queryByTestId("weave-card-42")).toBeNull();

    await emit("update_message", start);

    expect(await screen.findByText("搬家出清")).toBeOnTheScreen();
  });

  it.each([
    ["Get Quote", "quote page", { id: "post-1", weaveId: "42" }],
    ["View Post Detail →", "post page", { id: "post-1" }],
  ])("leads from %s to the %s", async (link, page, params) => {
    jest.mocked(SecureStore.getItem).mockReturnValue("en");
    routes[WEAVE] = () => ({ weave: approved });
    const app = await open("/messages/5");
    await fireEvent.press(await screen.findByText(link));
    expect(screen.getByText(page)).toBeOnTheScreen();
    expect(app.getSearchParams()).toEqual(params);
  });

  it("loads older messages until it finds the highlighted Weave", async () => {
    setChat([message(9)], true);
    routes[`${CHAT}?before_id=9`] = () => ({
      messages: [start],
      hasMore: false,
    });
    await open("/messages/5?highlightWeaveId=42");

    expect(await screen.findByText("搬家出清")).toBeOnTheScreen();
  });
});
