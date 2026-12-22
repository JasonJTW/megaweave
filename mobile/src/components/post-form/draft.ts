import { endOfDay, type Day } from "@/components/post-form/expiry-day";

// Limits of the web form (PostFormModal.tsx) and of the server's CreatePostSchema
// (server/src/posts.ts).
export const LIMITS = {
  title: { min: 5, max: 60 },
  content: { min: 3, max: 1000 },
  items: 20,
  itemTitle: 20,
} as const;

export type DraftItem = {
  /** Identifies the row while editing; not sent. */
  key: number;
  title: string;
  /** Digits, or "" while empty. */
  quantity: string;
};

export type PostDraft = {
  categoryId: number | null;
  conditionLevel: number | null;
  title: string;
  tags: string[];
  expiryDay: Day | null;
  content: string;
  items: DraftItem[];
};

export const EMPTY_DRAFT: PostDraft = {
  categoryId: null,
  conditionLevel: null,
  title: "",
  tags: [],
  expiryDay: null,
  content: "",
  items: [{ key: 0, title: "", quantity: "" }],
};

type Field = Exclude<keyof PostDraft, "tags" | "items">;

export type DraftCheck = {
  /** What to tell the user, or null for a draft that can be posted. */
  problem:
    "duplicateItems" | "missingFields" | "titleLength" | "contentLength" | null;
  fields: Partial<Record<Field, boolean>>;
  items: { title: boolean; quantity: boolean }[];
};

const normalised = (item: DraftItem) => item.title.trim().toLowerCase();
const isBlank = (item: DraftItem) => !item.title.trim() && !item.quantity;

export function checkDraft(draft: PostDraft): DraftCheck {
  const title = draft.title.trim();
  const content = draft.content.trim();
  const missing = {
    categoryId: draft.categoryId === null,
    conditionLevel: draft.conditionLevel === null,
    title: !title,
    expiryDay: draft.expiryDay === null,
    content: !content,
  };
  const titleTooShort = title.length < LIMITS.title.min;
  const contentTooShort = content.length < LIMITS.content.min;

  const isDuplicate = (item: DraftItem) =>
    normalised(item) !== "" &&
    draft.items.some(
      (other) => other !== item && normalised(other) === normalised(item),
    );
  // A blank row is fine; a started one needs both a unique name and a quantity.
  const items = draft.items.map((item) =>
    isBlank(item)
      ? { title: false, quantity: false }
      : {
          title: !item.title.trim() || isDuplicate(item),
          quantity: !(Number(item.quantity) >= 1),
        },
  );
  const itemIncomplete = draft.items.some(
    (item, i) => !isBlank(item) && (!item.title.trim() || items[i].quantity),
  );

  let problem: DraftCheck["problem"] = null;
  if (draft.items.some(isDuplicate)) problem = "duplicateItems";
  else if (Object.values(missing).some(Boolean) || itemIncomplete) {
    problem = "missingFields";
  } else if (titleTooShort) problem = "titleLength";
  else if (contentTooShort) problem = "contentLength";

  return {
    problem,
    fields: { ...missing, title: titleTooShort, content: contentTooShort },
    items,
  };
}

/**
 * The body for POST /api/posts, for a draft that passed `checkDraft`. It has no location:
 * the server saves only a Google place with coordinates, which the app can't look up yet.
 */
export function toPayload(type: "share" | "wish", draft: PostDraft) {
  const items = draft.items
    .filter((item) => !isBlank(item))
    .map((item) => ({
      title: item.title.trim(),
      quantity: Number(item.quantity),
    }));
  return {
    title: draft.title,
    content: draft.content,
    type,
    categoryId: draft.categoryId,
    conditionLevel: draft.conditionLevel,
    tags: draft.tags.join(", ") || undefined,
    expiresAt: draft.expiryDay
      ? endOfDay(draft.expiryDay).toISOString()
      : undefined,
    items: items.length > 0 ? items : undefined,
    // The app has no photo picker yet.
    stagingKeys: [],
  };
}
