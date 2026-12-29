import {
  createDraft,
  messageIntent,
  requestItems,
  setItemQuantity,
  toggleItem,
} from "@/lib/weave-draft";

const item = (id: number, quantity: number, reserved_quantity = 0) => ({
  id,
  title: `Item ${id}`,
  quantity,
  reserved_quantity,
});
const post = { title: "Moving out", items: [item(1, 3, 1), item(2, 1)] };
const soldOut = { title: "Moving out", items: [item(1, 2, 2), item(2, 4)] };

it("asks for a post without items as a whole", () => {
  const draft = createDraft({ title: "Sofa", items: [] }, "all");
  expect(draft.mode).toBe("all_post");
  expect(requestItems(draft)).toEqual([{ itemId: null, quantity: 1 }]);
  expect(messageIntent(draft)).toEqual({ item_id: "all", item_title: "Sofa" });
});

it("takes everything that is not reserved", () => {
  const draft = createDraft(post, "all");
  expect(draft.mode).toBe("all_items");
  expect(requestItems(draft)).toEqual([
    { itemId: 1, quantity: 2 },
    { itemId: 2, quantity: 1 },
  ]);
  expect(requestItems(createDraft(soldOut, "all"))).toEqual([
    { itemId: 2, quantity: 4 },
  ]);
});

it("starts with one of the item that was tapped", () => {
  const draft = createDraft(post, 1);
  expect(draft.mode).toBe("custom");
  expect(requestItems(draft)).toEqual([{ itemId: 1, quantity: 1 }]);
  expect(messageIntent(draft)).toEqual({ item_id: "1", item_title: "Item 1" });
});

it("becomes everything, and stops being it, as items are picked", () => {
  let draft = toggleItem(setItemQuantity(createDraft(post, 1), 1, 2), 2);
  expect(draft.mode).toBe("all_items");
  draft = setItemQuantity(draft, 1, 1);
  expect(draft.mode).toBe("custom");
  // Several items: the server reads the post.
  expect(messageIntent(draft)).toEqual({
    item_id: "all",
    item_title: "Moving out",
  });
});

it("keeps quantities between one and what is left, and ignores what is gone", () => {
  expect(requestItems(setItemQuantity(createDraft(post, 1), 1, 99))).toEqual([
    { itemId: 1, quantity: 2 },
  ]);
  expect(requestItems(setItemQuantity(createDraft(post, 1), 1, 0))).toEqual([
    { itemId: 1, quantity: 1 },
  ]);
  const gone = createDraft(soldOut, 1);
  expect(toggleItem(gone, 1).items[0].selected).toBe(false);
  expect(messageIntent(gone)).toBeNull();
});
