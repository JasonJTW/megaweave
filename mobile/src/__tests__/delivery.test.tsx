import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { router, Stack } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect } from "react";
import { Alert, Text } from "react-native";
import { SWRConfig, useSWRConfig } from "swr";

import DeliveryScreen from "@/app/delivery/[orderId]";
import PaymentResultScreen from "@/app/delivery/payment-result";
import QuoteScreen from "@/app/quote/[id]";
import { ToastProvider } from "@/components/toast";
import { I18nProvider } from "@/i18n";
import { useAuth } from "@/lib/auth";
import { ApiSWRProvider } from "@/lib/swr";

jest.mock("expo-secure-store", () => ({ getItem: jest.fn(() => "en") }));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn(),
  dismissBrowser: jest.fn(),
}));
jest.mock("@/lib/auth", () => ({ useAuth: jest.fn() }));

const mockListeners = new Map<string, (event?: unknown) => void>();
const mockSocket = {
  on: (event: string, listener: () => void) =>
    mockListeners.set(event, listener),
  off: (event: string) => mockListeners.delete(event),
  emit: jest.fn(),
};
jest.mock("@/lib/socket", () => ({ useSocket: () => mockSocket }));

const TOKEN = "t".repeat(43);
const PAY_PATH = `/api/payments/pay/${TOKEN}`;
const QUOTATION = "POST /api/lalamove/quotation";
const CHECKOUT = "POST /api/payments/checkout";
const STATUS = "GET /api/payments/status/MW1";
const ORDER = "/api/lalamove/orders/55";
const WEAVES = "GET /api/weaves?postId=10&status=approved";

const post = {
  id: 10,
  public_id: "post-1",
  title: "Bookcase",
  content: "",
  type: "share",
  user_id: 3,
  author_public_id: "pub-ann",
  username: "ann",
  org_id: null,
  full_address: "110台北市信義區信義路五段7號",
  place_id: "place-a",
  lat: "25.03",
  lng: "121.56",
};
const weave = {
  id: 3,
  giver_name: "ann",
  receiver_id: 7,
  receiver_name: "me",
};
const quotation = (serviceType: string, total: string, minutes = 5) => ({
  quotationId: `Q-${serviceType}`,
  serviceType,
  expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  priceBreakdown: { total, base: "75" },
  distance: { value: "4800" },
  durationMins: 27,
});

let routes: Record<string, (body: any) => unknown>;
let requests: { key: string; body: any }[];
const failure = (status: number, code?: string) => ({ __status: status, code });
const sent = (key: string) =>
  requests.filter((request) => request.key === key).map(({ body }) => body);

let cache = new Map();

let reloadWeaves: () => Promise<unknown>;

function Reloader() {
  const { mutate } = useSWRConfig();
  useEffect(() => {
    reloadWeaves = () => mutate(WEAVES.replace("GET ", ""));
  }, [mutate]);
  return null;
}

function Root() {
  return (
    <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
      <ApiSWRProvider>
        <I18nProvider>
          <ToastProvider>
            <Reloader />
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
      "quote/[id]": QuoteScreen,
      "delivery/payment-result": PaymentResultScreen,
      "delivery/[orderId]": DeliveryScreen,
      "chat/[id]": () => <Text>chat page</Text>,
    },
    { initialUrl },
  );
const pressText = async (text: string | RegExp) =>
  fireEvent.press(await screen.findByText(text));
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);

async function pickDestination() {
  await choosePlace();
  await screen.findByText("106臺北市大安區和平東路一段162號");
}

async function choosePlace() {
  await fireEvent.press(
    await screen.findByLabelText(/^Delivery Destination: /),
  );
  await type("Delivery Destination", "和平東路");
  await fireEvent.press(
    await screen.findByLabelText("和平東路一段162號, 台北市大安區"),
  );
}

let closeBrowser: () => void;

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  cache = new Map();
  jest.mocked(useAuth).mockReturnValue({
    status: "signedIn",
    user: { userId: 7, public_id: "pub-me", username: "me" },
  } as ReturnType<typeof useAuth>);
  jest.mocked(WebBrowser.openBrowserAsync).mockImplementation(
    () =>
      new Promise((resolve) => {
        closeBrowser = () => resolve({ type: "cancel" } as never);
      }),
  );
  jest
    .mocked(WebBrowser.dismissBrowser)
    .mockImplementation(async () => closeBrowser() as never);
  requests = [];
  routes = {
    "GET /api/posts/post-1": () => ({ post }),
    [WEAVES]: () => ({ weaves: [weave] }),
    "POST https://places.googleapis.com/v1/places:autocomplete": () => ({
      suggestions: [
        {
          placePrediction: {
            placeId: "place-b",
            text: { text: "x" },
            structuredFormat: {
              mainText: { text: "和平東路一段162號" },
              secondaryText: { text: "台北市大安區" },
            },
          },
        },
      ],
    }),
    "GET https://places.googleapis.com/v1/places/place-b": () => ({
      id: "place-b",
      formattedAddress: "106臺北市大安區和平東路一段162號",
      location: { latitude: 25.02, longitude: 121.52 },
    }),
    [QUOTATION]: () => ({
      quotations: [quotation("MOTORCYCLE", "98"), quotation("TRUCK330", "322")],
    }),
    [CHECKOUT]: () => ({
      session: { formData: { MerchantTradeNo: "MW1" } },
      paymentPagePath: PAY_PATH,
    }),
    [STATUS]: () => ({
      outcome: "AWAITING_PAYMENT",
      amount: 98,
      lalamoveOrderId: null,
    }),
    [`GET ${ORDER}`]: () => ({ order }),
  };
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.startsWith("https://places")
      ? url.split("?")[0]
      : url.replace("http://api.test", "");
    const key = `${init.method ?? "GET"} ${path}`;
    const body = init.body && JSON.parse(String(init.body));
    requests.push({ key, body });
    const route = routes[key];
    if (!route) throw new Error(`No fake route for ${key}`);
    const answer = (await route(body)) as { __status?: number };
    const status = answer.__status ?? 200;
    return { ok: status < 400, status, json: async () => answer };
  }) as unknown as typeof fetch;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const order = {
  orderId: "55",
  status: "ASSIGNING_DRIVER",
  serviceType: "MOTORCYCLE",
  shareLink: "https://share.lalamove.com/x",
  driver: null as null | Record<string, string>,
  priceBreakdown: { total: "98" },
  stops: [
    { address: "Pickup St. 1", name: "ann", phone: "+886912345678" },
    { address: "Drop-off St. 2", name: "me", phone: "+886987654321" },
  ],
};

describe("the quote", () => {
  it("quotes every vehicle and pays for the one that is picked", async () => {
    const app = await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");

    expect(await screen.findAllByText("NT$ 98")).toHaveLength(2);
    // Taipei's code for the 1.75 t truck; it never stands in for the 3.49 t one.
    expect(screen.getAllByText("NT$ 322")).toHaveLength(1);
    expect(screen.getByRole("radio", { name: /3\.49T Truck/ })).toBeDisabled();
    expect(sent(QUOTATION)[0].stops).toEqual([
      {
        coordinates: { lat: "25.030000", lng: "121.560000" },
        address: "110台北市信義區信義路五段7號",
      },
      {
        coordinates: { lat: "25.020000", lng: "121.520000" },
        address: "106臺北市大安區和平東路一段162號",
      },
    ]);

    await pressText("1.75T Truck");
    // The Weave says who gives and who receives.
    expect(screen.getByLabelText("Sender Name").props.value).toBe("ann");
    expect(screen.getByLabelText("Recipient Name").props.value).toBe("me");
    await pressText("Pay Securely (NT$ 322)");
    expect(screen.getByText("Sender phone is required")).toBeOnTheScreen();
    expect(sent(CHECKOUT)).toHaveLength(0);

    await type("Sender Phone", "0912-345-678");
    await type("Recipient Phone", "0987654321");
    await type("Drop-off Floor / Unit (optional)", "5樓");
    await type("Drop-off Note for Driver (optional)", "請先電聯");
    await pressText("Pay Securely (NT$ 322)");

    await waitFor(() =>
      expect(app.getPathname()).toBe("/delivery/payment-result"),
    );
    expect(sent(CHECKOUT)).toEqual([
      // Fare, vehicle and route are the server's, from the quotation.
      {
        channel: "app",
        postId: 10,
        weaveId: 3,
        quotationId: "Q-TRUCK330",
        senderName: "ann",
        recipientName: "me",
        senderPhone: "+886912345678",
        recipientPhone: "+886987654321",
        dropoffRemarks: "樓層門牌：5樓，請先電聯",
      },
    ]);
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
      `http://api.test${PAY_PATH}`,
    );
  });

  it("asks which Weave it is for when the post has several, and keeps nothing of another", async () => {
    const created_at = "2026-12-30T04:00:00.000Z";
    routes[WEAVES] = () => ({
      weaves: [
        { ...weave, created_at },
        { ...weave, id: 4, receiver_id: 8, receiver_name: "bob", created_at },
      ],
    });
    await open("/quote/post-1");
    await pressText(/ann → me .*#3/);
    await pickDestination();
    await pressText("Get Instant Quote");
    await type("Sender Phone", "0912-345-678");
    await type("Recipient Phone", "0911111111");
    await type("Recipient Name", "my flatmate");

    await pressText(/ann → bob .*#4/);
    expect(screen.queryByText(/Pay Securely/)).toBeNull();
    await pickDestination();
    await pressText("Get Instant Quote");
    expect(await screen.findByLabelText("Recipient Name")).toHaveProp(
      "value",
      "bob",
    );
    expect(screen.getByLabelText("Recipient Phone").props.value).toBe("");
    await type("Sender Phone", "0912-345-678");
    await type("Recipient Phone", "0987654321");
    await pressText("Pay Securely (NT$ 98)");

    await waitFor(() => expect(sent(CHECKOUT)).toHaveLength(1));
    expect(sent(CHECKOUT)[0]).toMatchObject({
      weaveId: 4,
      recipientName: "bob",
      recipientPhone: "+886987654321",
    });
  });

  it.each([
    ["the search was closed", false],
    ["another Weave was picked", true],
  ])("ignores a place that arrives after %s", async (_name, pickAnother) => {
    const created_at = "2026-12-30T04:00:00.000Z";
    routes[WEAVES] = () => ({
      weaves: [
        { ...weave, created_at },
        { ...weave, id: 4, receiver_id: 8, receiver_name: "bob", created_at },
      ],
    });
    const PLACE = "GET https://places.googleapis.com/v1/places/place-b";
    const answer = routes[PLACE];
    let arrive = () => {};
    routes[PLACE] = () =>
      new Promise((resolve) => {
        arrive = () => resolve(answer(undefined));
      }) as never;
    await open("/quote/post-1");
    await pressText(/ann → me .*#3/);
    await choosePlace();
    await waitFor(() => expect(sent(PLACE)).toHaveLength(1));

    await fireEvent.press(screen.getByLabelText("Close address search"));
    if (pickAnother) await pressText(/ann → bob .*#4/);
    await act(async () => arrive());

    expect(screen.queryByLabelText(/Delivery Destination: 106/)).toBeNull();
  });

  it("asks again when the one Weave it knew turns out to be one of several", async () => {
    const created_at = "2026-12-30T04:00:00.000Z";
    const known = { ...weave, created_at };
    cache.set(WEAVES.replace("GET ", ""), { data: { weaves: [known] } });
    routes[WEAVES] = () => ({
      weaves: [
        known,
        { ...weave, id: 4, receiver_id: 8, receiver_name: "bob", created_at },
      ],
    });
    await open("/quote/post-1");
    await screen.findByText(/ann → bob .*#4/);

    for (const choice of screen.getAllByRole("radio", { name: /ann → / })) {
      expect(choice).not.toBeChecked();
    }
    expect(
      screen.getByText("Choose which Weave this delivery is for"),
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Delivery Destination: /)).toBeNull();

    await pressText(/ann → bob .*#4/);
    expect(screen.getByLabelText(/^Delivery Destination: /)).toBeOnTheScreen();
  });

  it.each([
    ["another one is approved", [3, 4]],
    ["its Weave ended", [4]],
  ])("keeps the Weave it is checking out when %s", async (_name, after) => {
    const created_at = "2026-12-30T04:00:00.000Z";
    const both = [
      { ...weave, created_at },
      { ...weave, id: 4, receiver_id: 8, receiver_name: "bob", created_at },
    ];
    let weaves = [both[0]];
    routes[WEAVES] = () => ({ weaves });
    const answer = routes[CHECKOUT](undefined);
    let arrive = () => {};
    routes[CHECKOUT] = () =>
      new Promise((resolve) => {
        arrive = () => resolve(answer);
      });
    const app = await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");
    await screen.findByText("Pay Securely (NT$ 98)");
    await type("Sender Phone", "0912-345-678");
    await type("Recipient Phone", "0987654321");
    await pressText("Pay Securely (NT$ 98)");
    await waitFor(() => expect(sent(CHECKOUT)).toHaveLength(1));

    weaves = both.filter(({ id }) => after.includes(id));
    await act(() => reloadWeaves());
    expect(screen.getByLabelText("Recipient Name").props.value).toBe("me");
    for (const choice of screen.queryAllByRole("radio", { name: /ann → / })) {
      expect(choice).toBeDisabled();
    }

    await act(async () => arrive());
    await waitFor(() =>
      expect(app.getPathname()).toBe("/delivery/payment-result"),
    );
    expect(sent(CHECKOUT)[0].weaveId).toBe(3);
  });

  it("never swaps the Weave it was opened for with another one", async () => {
    routes[WEAVES] = () => ({
      weaves: [
        {
          ...weave,
          id: 4,
          receiver_id: 8,
          receiver_name: "bob",
          created_at: "2026-12-30T04:00:00.000Z",
        },
      ],
    });
    await open("/quote/post-1?weaveId=3");

    expect(
      await screen.findByRole("radio", { name: /ann → bob/ }),
    ).not.toBeChecked();
    expect(
      screen.getByText("Choose which Weave this delivery is for"),
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Delivery Destination: /)).toBeNull();

    await pressText(/ann → bob .*#4/);
    expect(screen.getByLabelText(/^Delivery Destination: /)).toBeOnTheScreen();
  });

  it("starts anew when the Weave it was opened for is known late", async () => {
    // A Wish that was edited into a Share: only the Weave tells where the item goes.
    let weaves: object[] = [];
    routes[WEAVES] = () => ({ weaves });
    await open("/quote/post-1?weaveId=3");
    await pickDestination();
    await pressText("Get Instant Quote");
    await screen.findByText("weave this");

    weaves = [{ ...weave, receiver_id: post.user_id }];
    await act(() => reloadWeaves());

    expect(
      await screen.findByLabelText(
        "Delivery Destination: 110台北市信義區信義路五段7號",
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/Pay Securely/)).toBeNull();
  });

  it("keeps nothing that was entered before there was a Weave", async () => {
    let weaves: object[] = [];
    routes[WEAVES] = () => ({ weaves });
    await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");
    await screen.findByText("weave this");

    weaves = [weave];
    await act(() => reloadWeaves());

    await waitFor(() =>
      expect(screen.queryByLabelText(/Delivery Destination: 106/)).toBeNull(),
    );
    expect(screen.queryByText(/Pay Securely/)).toBeNull();
  });

  it("asks for no address until it knows the Weaves", async () => {
    let arrive = () => {};
    routes[WEAVES] = () =>
      new Promise((resolve) => {
        arrive = () => resolve({ weaves: [weave] });
      });
    await open("/quote/post-1");
    await waitFor(() => expect(sent(WEAVES)).toHaveLength(1));
    expect(screen.queryByLabelText(/^Delivery Destination: /)).toBeNull();

    await act(async () => arrive());
    expect(
      await screen.findByLabelText(/^Delivery Destination: /),
    ).toBeOnTheScreen();
  });

  it("says nothing of a late quote once another Weave was picked", async () => {
    const created_at = "2026-12-30T04:00:00.000Z";
    routes[WEAVES] = () => ({
      weaves: [
        { ...weave, created_at },
        { ...weave, id: 4, receiver_id: 8, receiver_name: "bob", created_at },
      ],
    });
    let fail = () => {};
    routes[QUOTATION] = () =>
      new Promise((resolve) => {
        fail = () => resolve(failure(502, "DELIVERY_PROVIDER_ERROR"));
      });
    await open("/quote/post-1");
    await pressText(/ann → me .*#3/);
    await pickDestination();
    await pressText("Get Instant Quote");
    await waitFor(() => expect(sent(QUOTATION)).toHaveLength(1));

    await pressText(/ann → bob .*#4/);
    await act(async () => fail());

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens no payment for someone who went back while it was checking out", async () => {
    const answer = routes[CHECKOUT](undefined);
    let arrive = () => {};
    routes[CHECKOUT] = () =>
      new Promise((resolve) => {
        arrive = () => resolve(answer);
      });
    const app = await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");
    await screen.findByText("Pay Securely (NT$ 98)");
    await type("Sender Phone", "0912-345-678");
    await type("Recipient Phone", "0987654321");
    await pressText("Pay Securely (NT$ 98)");
    await waitFor(() => expect(sent(CHECKOUT)).toHaveLength(1));

    await act(async () => router.back());
    expect(await screen.findByText("the tabs")).toBeOnTheScreen();
    await act(async () => arrive());

    expect(app.getPathname()).toBe("/");
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
  });

  it("shows the route the quotation is for, which is what is paid", async () => {
    routes[QUOTATION] = () => ({
      quotations: [
        {
          ...quotation("MOTORCYCLE", "98"),
          stops: [{ address: "Quoted pickup" }, { address: "Quoted drop-off" }],
        },
      ],
    });
    await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");

    expect(await screen.findByText(/Quoted pickup/)).toBeOnTheScreen();
    expect(screen.getByText(/Quoted drop-off/)).toBeOnTheScreen();
  });

  it("drops the fares when an address changes", async () => {
    await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");
    await screen.findAllByText("NT$ 98");
    await fireEvent.press(screen.getByLabelText(/^Delivery Destination: /));
    await type("Delivery Destination", "和平東路");
    await fireEvent.press(
      await screen.findByLabelText("和平東路一段162號, 台北市大安區"),
    );
    await waitFor(() => expect(screen.queryByText("NT$ 98")).toBeNull());
    expect(screen.getByText("Get Instant Quote")).toBeOnTheScreen();
  });

  it("offers to weave when there is no approved Weave", async () => {
    routes[WEAVES] = () => ({ weaves: [] });
    routes["POST /api/messages/start"] = () => ({ conversationId: 5 });
    const app = await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");
    await screen.findAllByText("NT$ 98");
    expect(screen.queryByText(/Pay Securely/)).toBeNull();
    await pressText("weave this");
    await waitFor(() => expect(app.getPathname()).toBe("/chat/5"));
  });

  it("asks for a new quote when the old one ran out", async () => {
    routes[QUOTATION] = () => ({
      quotations: [quotation("MOTORCYCLE", "98", -1)],
    });
    await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");
    expect(
      await screen.findByText("Quote Expired · Click to Recalculate"),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/Pay Securely/)).toBeNull();
  });

  it("says why there is no quote", async () => {
    routes[QUOTATION] = () => failure(502, "DELIVERY_PROVIDER_ERROR");
    await open("/quote/post-1");
    await pickDestination();
    await pressText("Get Instant Quote");
    expect(await screen.findByRole("alert")).toBeOnTheScreen();
    expect(screen.getByText("Get Instant Quote")).toBeEnabled();
  });

  it.each([
    ["a Wish", "wish"],
    ["a Wish that was edited into a Share later", "share"],
  ])("delivers to the address of %s", async (_name, type) => {
    routes["GET /api/posts/post-1"] = () => ({ post: { ...post, type } });
    routes[WEAVES] = () => ({
      weaves: [{ ...weave, receiver_id: post.user_id }],
    });
    await open("/quote/post-1");
    expect(
      await screen.findByLabelText(
        "Delivery Destination: 110台北市信義區信義路五段7號",
      ),
    ).toBeOnTheScreen();
  });

  it("has none for an organisation's item, which is pickup only", async () => {
    routes["GET /api/posts/post-1"] = () => ({ post: { ...post, org_id: 1 } });
    await open("/quote/post-1");
    await screen.findByText("Post not found");
    expect(screen.queryByText("Get Instant Quote")).toBeNull();
  });
});

describe("the payment", () => {
  const PAID = `/delivery/payment-result?MerchantTradeNo=MW1&pay=${encodeURIComponent(PAY_PATH)}`;
  const outcome = (name: string, lalamoveOrderId: string | null = null) => {
    routes[STATUS] = () => ({ outcome: name, amount: 98, lalamoveOrderId });
  };

  it("closes the browser once paid and moves on to the order", async () => {
    jest.useFakeTimers();
    const app = await open(PAID);
    await screen.findByText("Confirming payment and finding a driver...");
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);

    outcome("DISPATCHED", "55");
    await act(async () => jest.advanceTimersByTimeAsync(2_500));
    expect(WebBrowser.dismissBrowser).toHaveBeenCalled();
    expect(await screen.findByText("Payment successful!")).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTimeAsync(2_000));
    expect(app.getPathname()).toBe("/delivery/55");
  });

  it("offers to try again when the browser was closed without paying", async () => {
    jest.useFakeTimers();
    await open(PAID);
    await screen.findByText("Confirming payment and finding a driver...");
    await act(async () => closeBrowser());
    await act(async () => jest.advanceTimersByTimeAsync(9_000));
    expect(screen.getByText("Still confirming")).toBeOnTheScreen();
    expect(screen.getByText("Back to try again")).toBeOnTheScreen();
  });

  it.each([
    ["PAYMENT_FAILED", "Payment not completed", /have not been charged/],
    ["REFUNDING", "Refund in progress", /was cancelled or couldn't be booked/],
    ["REFUNDED", "Fully refunded", /NT\$98 has been refunded/],
  ])("explains %s, from a notification", async (name, title, body) => {
    outcome(name);
    await open("/delivery/payment-result?MerchantTradeNo=MW1");
    expect(await screen.findByText(title)).toBeOnTheScreen();
    expect(screen.getAllByText(body).length).toBeGreaterThan(0);
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
  });

  it("opens nothing but the payment page of our own server", async () => {
    await open(
      "/delivery/payment-result?MerchantTradeNo=MW1&pay=%40evil.example%2Fx",
    );
    await screen.findByText("Confirming payment and finding a driver...");
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
  });
});

describe("tracking", () => {
  it("follows the order over the socket", async () => {
    await open("/delivery/55");
    expect(await screen.findByText("Lalamove tracking page")).toBeOnTheScreen();
    expect(screen.getByText("Pickup St. 1")).toBeOnTheScreen();
    expect(mockSocket.emit).toHaveBeenCalledWith("join_delivery", "55");

    routes[`GET ${ORDER}`] = () => ({
      order: {
        ...order,
        status: "PICKED_UP",
        driver: { name: "Wang", phone: "+886911222333", plateNumber: "ABC-1" },
      },
    });
    await act(async () =>
      mockListeners.get("delivery_update")?.({
        orderId: "55",
        status: "PICKED_UP",
      }),
    );
    expect(await screen.findByText("Wang")).toBeOnTheScreen();
    expect(screen.getByText("Picked up and on the way")).toBeOnTheScreen();
    expect(screen.queryByText("Cancel delivery")).toBeNull();
  });

  it("names the truck of a Taipei order by its real size", async () => {
    routes[`GET ${ORDER}`] = () => ({
      order: { ...order, serviceType: "TRUCK330" },
    });
    await open("/delivery/55");

    expect(await screen.findByText(/1\.75T Truck/)).toBeOnTheScreen();
  });

  it("cancels after a confirmation", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    routes[`DELETE ${ORDER}`] = () => {
      routes[`GET ${ORDER}`] = () => ({
        order: { ...order, status: "CANCELLED" },
      });
      return { success: true };
    };
    await open("/delivery/55");
    await pressText("Cancel delivery");
    expect(sent(`DELETE ${ORDER}`)).toHaveLength(0);
    await act(async () => alert.mock.calls[0][2]!.at(-1)!.onPress!());
    expect(await screen.findByText("Order cancelled")).toBeOnTheScreen();
  });

  it("shows how far the order got when it can't be cancelled any more", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    routes[`DELETE ${ORDER}`] = () => {
      routes[`GET ${ORDER}`] = () => ({
        order: { ...order, status: "PICKED_UP" },
      });
      return failure(400, "ORDER_NOT_CANCELLABLE");
    };
    await open("/delivery/55");
    await pressText("Cancel delivery");
    await act(async () => alert.mock.calls[0][2]!.at(-1)!.onPress!());
    expect(
      await screen.findByText("Picked up and on the way"),
    ).toBeOnTheScreen();
    expect(screen.getByRole("alert")).toBeOnTheScreen();
  });

  it.each([
    [403, "You can't view this order"],
    [404, "Delivery order not found"],
  ])("explains a %s", async (status, title) => {
    routes[`GET ${ORDER}`] = () => failure(status);
    await open("/delivery/55");
    expect(await screen.findByText(title)).toBeOnTheScreen();
  });
});
