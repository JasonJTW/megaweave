import { dayOf, endOfDay, type Day } from "@/components/post-form/expiry-day";
import { postTags, type Post } from "@/lib/post";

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
  /** An item the post already has: Weaves refer to it, so an edit keeps the id. */
  id?: number;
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

/** An existing post as the form shows it. */
export function draftOf(post: Post): PostDraft {
  const items = (post.items ?? []).map(({ id, title, quantity }, key) => ({
    key,
    id,
    title,
    quantity: String(quantity),
  }));
  return {
    categoryId: post.category_id,
    conditionLevel: post.condition_level,
    title: post.title,
    tags: postTags(post),
    expiryDay: post.expires_at ? dayOf(new Date(post.expires_at)) : null,
    content: post.content,
    items: items.length > 0 ? items : EMPTY_DRAFT.items,
  };
}

type Field = Exclude<keyof PostDraft, "tags" | "items">;

export type DraftCheck = {
  /** What to tell the user, or null for a draft that can be posted. */
  problem:
    | "duplicateItems"
    | "lastItemRemoved"
    | "missingFields"
    | "titleLength"
    | "contentLength"
    | null;
  fields: Partial<Record<Field, boolean>>;
  items: { title: boolean; quantity: boolean }[];
};

const normalised = (item: DraftItem) => item.title.trim().toLowerCase();
const isBlank = (item: DraftItem) => !item.title.trim() && !item.quantity;

/** Checks a new post, or an edit of the post that `original` was made from (`draftOf`). */
export function checkDraft(draft: PostDraft, original?: PostDraft): DraftCheck {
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
  // An item that has run out may stay at 0.
  const ranOut = (item: DraftItem) =>
    item.id !== undefined &&
    original?.items.find(({ id }) => id === item.id)?.quantity === "0";
  // A blank row is fine; a started one needs both a unique name and a quantity.
  const items = draft.items.map((item) =>
    isBlank(item)
      ? { title: false, quantity: false }
      : {
          title: !item.title.trim() || isDuplicate(item),
          quantity:
            !item.quantity || (Number(item.quantity) < 1 && !ranOut(item)),
        },
  );
  const itemIncomplete = draft.items.some(
    (item, i) => !isBlank(item) && (!item.title.trim() || items[i].quantity),
  );

  let problem: DraftCheck["problem"] = null;
  if (draft.items.some(isDuplicate)) problem = "duplicateItems";
  else if (
    original?.items.some((item) => !isBlank(item)) &&
    draft.items.every(isBlank)
  ) {
    problem = "lastItemRemoved";
  } else if (Object.values(missing).some(Boolean) || itemIncomplete) {
    problem = "missingFields";
  } else if (titleTooShort) problem = "titleLength";
  else if (contentTooShort) problem = "contentLength";

  return {
    problem,
    fields: { ...missing, title: titleTooShort, content: contentTooShort },
    items,
  };
}

function commonPayload(draft: PostDraft) {
  const items = draft.items
    .filter((item) => !isBlank(item))
    .map((item) => ({
      ...(item.id !== undefined && { id: item.id }),
      title: item.title.trim(),
      quantity: Number(item.quantity),
    }));
  return {
    title: draft.title,
    content: draft.content,
    categoryId: draft.categoryId,
    conditionLevel: draft.conditionLevel,
    expiresAt: draft.expiryDay
      ? endOfDay(draft.expiryDay).toISOString()
      : undefined,
    items: items.length > 0 ? items : undefined,
    // The app has no photo picker yet.
    stagingKeys: [],
  };
}

/**
 * The body for POST /api/posts, for a draft that passed `checkDraft`. It has no location:
 * the server saves only a Google place with coordinates, which the app can't look up yet.
 */
export function toPayload(type: "share" | "wish", draft: PostDraft) {
  return {
    ...commonPayload(draft),
    type,
    tags: draft.tags.join(", ") || undefined,
  };
}

/** The body for PUT /api/posts/:id. What it leaves out, like the location, stays as it is. */
export function toEditPayload(
  post: Post,
  draft: PostDraft,
  changes: { status: Post["status"]; deleteImageIds: number[] },
) {
  return {
    ...commonPayload(draft),
    // The day is all the form shows: untouched, the exact moment stays.
    ...(post.expires_at &&
      draft.expiryDay === dayOf(new Date(post.expires_at)) && {
        expiresAt: new Date(post.expires_at).toISOString(),
      }),
    // Empty, not left out: the last tag can be removed.
    tags: draft.tags.join(", "),
    status: changes.status,
    deleteImageIds:
      changes.deleteImageIds.length > 0 ? changes.deleteImageIds : undefined,
  };
}
