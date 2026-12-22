import { resolveAppLink } from "@/lib/app-link";

jest.mock("expo-router", () => ({ router: { navigate: jest.fn() } }));

const app = (path: string) => ({ target: "app", path });
const web = (path: string) => ({ target: "web", path });

it.each([
  ["/", app("/")],
  ["/messages", app("/messages")],
  ["/notifications/", app("/notifications")],
  // The links the server writes into notifications
  ["/user?highlightWeaveId=7", app("/profile?highlightWeaveId=7")],
  ["/item/abc", web("/item/abc")],
  ["/item/abc#comment-9", web("/item/abc#comment-9")],
  ["/org/items", web("/org/items")],
  [
    "/delivery/payment-result?MerchantTradeNo=A%2F1",
    web("/delivery/payment-result?MerchantTradeNo=A%2F1"),
  ],
  // Conversations
  ["/messages/12", app("/messages/12")],
  ["/messages/12?highlightWeaveId=7#x", app("/messages/12?highlightWeaveId=7")],
  ["/messages/12/other", web("/messages/12/other")],
  // Locale prefixes
  ["/en", app("/")],
  ["/en/messages/12", app("/messages/12")],
  ["/zh-TW/user?highlightWeaveId=7", app("/profile?highlightWeaveId=7")],
  ["/en/item/abc", web("/item/abc")],
  ["/english", web("/english")],
])("resolves %s", (link, expected) => {
  expect(resolveAppLink(link)).toEqual(expected);
});

it.each([
  null,
  undefined,
  "",
  "https://evil.example/item/abc",
  "//evil.example",
  "/\\evil.example",
  "javascript:alert(1)",
  "item/abc",
])("refuses %s", (link) => {
  expect(resolveAppLink(link)).toBeNull();
});
