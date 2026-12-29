import type { Post } from "@/lib/post";

// What the user is about to ask for from a post, before the Weave exists: ported from the
// web's app/types/weaveDraft.ts.

export type ReservableItem = {
  id: number;
  title: string;
  quantity?: number | null;
  /** Set aside for approved Weaves. */
  reserved_quantity?: number | null;
};

export type DraftItem = {
  id: number;
  title: string;
  quantity: number;
  quantityLeft: number;
  selected: boolean;
};

export type WeaveDraft = {
  /** `all_post`: a post without items. `all_items`: everything that is left. */
  mode: "all_post" | "all_items" | "custom";
  postTitle: string;
  items: DraftItem[];
};

const quantityLeft = (item: ReservableItem) =>
  Math.max(0, (item.quantity ?? 0) - (item.reserved_quantity ?? 0));

export const selectedItems = (draft: WeaveDraft) =>
  draft.items.filter((item) => item.selected && item.quantity > 0);

/** Starts with one of the item the user tapped, or with all of everything. */
export function createDraft(
  post: Pick<Post, "title" | "items">,
  itemId: number | "all",
): WeaveDraft {
  const items = post.items ?? [];
  const isAll = itemId === "all";
  return {
    mode: items.length === 0 ? "all_post" : isAll ? "all_items" : "custom",
    postTitle: post.title,
    items: items.map((item) => {
      const left = quantityLeft(item);
      const selected = left > 0 && (isAll || item.id === itemId);
      return {
        id: item.id,
        title: item.title,
        quantity: !selected ? 0 : isAll ? left : 1,
        quantityLeft: left,
        selected,
      };
    }),
  };
}

function editItem(
  draft: WeaveDraft,
  itemId: number,
  change: (item: DraftItem) => Partial<DraftItem>,
): WeaveDraft {
  const items = draft.items.map((item) =>
    item.id === itemId && item.quantityLeft > 0
      ? { ...item, ...change(item) }
      : item,
  );
  const available = items.filter((item) => item.quantityLeft > 0);
  const isAll =
    available.length > 0 &&
    available.every(
      (item) => item.selected && item.quantity === item.quantityLeft,
    );
  return { ...draft, items, mode: isAll ? "all_items" : "custom" };
}

/** Picking an item again takes all that is left of it. */
export const toggleItem = (draft: WeaveDraft, itemId: number) =>
  editItem(draft, itemId, (item) => ({
    selected: !item.selected,
    quantity: item.selected ? 0 : item.quantityLeft,
  }));

export const setItemQuantity = (
  draft: WeaveDraft,
  itemId: number,
  quantity: number,
) =>
  editItem(draft, itemId, (item) => ({
    selected: true,
    quantity: Math.max(1, Math.min(item.quantityLeft, quantity)),
  }));

/** The items of POST /api/weaves; a null id asks for the whole post. */
export function requestItems(
  draft: WeaveDraft,
): { itemId: number | null; quantity: number }[] {
  const selected = selectedItems(draft);
  return selected.length > 0
    ? selected.map(({ id, quantity }) => ({ itemId: id, quantity }))
    : [{ itemId: null, quantity: 1 }];
}

/** What a message sent with the draft tells POST /api/messages; null when nothing is picked. */
export function messageIntent(
  draft: WeaveDraft,
): { item_id: string; item_title: string } | null {
  const all = { item_id: "all", item_title: draft.postTitle };
  if (draft.mode !== "custom") return all;
  const selected = selectedItems(draft);
  if (selected.length === 0) return null;
  // The server reads the post for several items.
  if (selected.length > 1) return all;
  return { item_id: String(selected[0].id), item_title: selected[0].title };
}
