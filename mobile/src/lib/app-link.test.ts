import { resolveAppLink } from "@/lib/app-link";

jest.mock("expo-router", () => ({ router: {} }));

const tab = (path: string) => ({ target: "tab", path });
const page = (path: string) => ({ target: "page", path });
const web = (path: string) => ({ target: "web", path });

it.each([
  ["/", tab("/")],
  ["/messages", tab("/messages")],
  ["/notifications/", tab("/notifications")],
  // The links the server writes into notifications
  ["/user?highlightWeaveId=7", tab("/profile?highlightWeaveId=7")],
  ["/item/abc", page("/item/abc")],
  ["/item/abc#comment-9", page("/item/abc?comment=9")],
  ["/item/abc?utm_source=x#comments", page("/item/abc")],
  // The website unfolds the delivery quote on the post's page.
  ["/item/abc?expand=1", page("/quote/abc")],
  ["/item/abc?expand=1&weaveId=7", page("/quote/abc?weaveId=7")],
  ["/profile/pub-ann", page("/profile/pub-ann")],
  ["/history", page("/history")],
  ["/org/items", web("/org/items")],
  [
    "/delivery/payment-result?MerchantTradeNo=A%2F1&RtnMsg=x",
    page("/delivery/payment-result?MerchantTradeNo=A%2F1"),
  ],
  ["/delivery/55", page("/delivery/55")],
  // Conversations
  ["/messages/12", tab("/messages/12")],
  ["/messages/12?highlightWeaveId=7#x", tab("/messages/12?highlightWeaveId=7")],
  ["/messages/12/other", web("/messages/12/other")],
  // Locale prefixes
  ["/en", tab("/")],
  ["/en/messages/12", tab("/messages/12")],
  ["/zh-TW/user?highlightWeaveId=7", tab("/profile?highlightWeaveId=7")],
  ["/en/item/abc", page("/item/abc")],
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
