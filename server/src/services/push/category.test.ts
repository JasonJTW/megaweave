import { pushCategory } from "./category";

describe("pushCategory", () => {
  it("puts private messages in the messages category", () => {
    expect(pushCategory({ kind: "message" })).toBe("messages");
  });

  it.each([
    ["LIKE", "likes"],
    ["COMMENT", "comments"],
    ["COMMENT_REPLY", "comments"],
    ["WEAVE_REQUESTED", "weaves"],
    ["WEAVE_COMPLETED", "weaves"],
    ["ORDER_UPDATE", "orders"],
    ["ORG_HANDOVER", "organisation"],
    ["SYSTEM", "system"],
  ])("puts a %s Notification in the %s category", (type, category) => {
    expect(pushCategory({ kind: "notification", type })).toBe(category);
  });
});
