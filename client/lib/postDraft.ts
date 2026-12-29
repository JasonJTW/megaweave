//* What the post form holds while someone writes or edits a personal Post: starting it from
//* a post, checking it and turning it into the API's request body. No React, no requests.
//* Organisation listings have other fields: lib/publicListing.ts.
//* The app's copy of these rules: mobile/src/components/post-form/draft.ts
import type { ItemInput, Post } from "@/app/types/schema";
import { endOfDay } from "@/i18n/timeZone";
import { splitTags, type PickedLocation } from "@/lib/publicListing";
import { formatLocationText } from "@/utils/locationUtils";

/** The server's limits (CreatePostSchema in server/src/posts.ts). */
export const POST_LIMITS = {
  title: { min: 5, max: 60 },
  content: { min: 3, max: 1000 },
  items: 20,
  itemTitle: 20,
  images: 5,
  imageMegabytes: 10,
} as const;

export interface PostDraft {
  categoryId: number | null;
  conditionLevel: number | null;
  title: string;
  content: string;
  status: Post["status"];
  /** The last day; sent as the end of that day. */
  expiresOn: Date | undefined;
  tags: string[];
  /** The text in the location field. */
  locationText: string;
  /** The place picked from Google's suggestions; editing the text clears it. */
  location: PickedLocation | null;
  items: ItemInput[];
  newImages: File[];
  /** Photos of the edited post to take off. */
  deletedImageIds: number[];
}

/** The draft of a new post, or of `post` as it is now. */
export function draftOf(post?: Post): PostDraft {
  const items = (post?.items ?? []).map(({ id, title, quantity }) => ({
    id,
    title,
    quantity,
  }));
  return {
    categoryId: post?.category_id ?? null,
    conditionLevel: post?.condition_level ?? null,
    title: post?.title ?? "",
    content: post?.content ?? "",
    status: post?.status ?? "active",
    expiresOn: post?.expires_at ? new Date(post.expires_at) : undefined,
    tags: splitTags(post?.tags),
    locationText: post ? post.full_address || formatLocationText(post) : "",
    // Set only once a place is picked: until then an edit leaves the stored one alone.
    location: null,
    items: items.length > 0 ? items : [{ title: "", quantity: "" }],
    newImages: [],
    deletedImageIds: [],
  };
}

/** How many photos the post will have. */
export function photoCount(draft: PostDraft, post?: Post): number {
  const kept = (post?.images ?? []).filter(
    ({ id }) => !draft.deletedImageIds.includes(id),
  );
  return kept.length + draft.newImages.length;
}

export type DraftProblem =
  | "tooManyItems"
  | "duplicateItems"
  | "lastItemRemoved"
  | "missingFields"
  | "locationNotPicked"
  | "titleLength"
  | "contentLength";

type Field =
  | "images"
  | "categoryId"
  | "conditionLevel"
  | "title"
  | "location"
  | "expiresOn"
  | "content";

export interface DraftCheck {
  /** What to tell the user, or null for a draft that can be sent. */
  problem: DraftProblem | null;
  /** The fields to mark. */
  fields: Record<Field, boolean>;
  items: { title: boolean; quantity: boolean }[];
}

const nameOf = (item: ItemInput) => item.title.trim().toLowerCase();
const isBlank = (item: ItemInput) => !item.title.trim() && item.quantity === "";

const outside = (length: number, { min, max }: { min: number; max: number }) =>
  length < min || length > max;

/**
 * Checks a new post, or an edit of `post`. An edit may leave out a location or photo that
 * the post never had, and may keep an item that has run out at 0.
 */
export function checkDraft(draft: PostDraft, post?: Post): DraftCheck {
  const title = draft.title.trim();
  const content = draft.content.trim();
  const locationText = draft.locationText.trim();

  const names = draft.items.map(nameOf);
  const isDuplicate = (name: string) =>
    name !== "" && names.indexOf(name) !== names.lastIndexOf(name);
  const ranOut = (item: ItemInput) =>
    item.id !== undefined &&
    post?.items?.find(({ id }) => id === item.id)?.quantity === 0;
  // A blank row is fine; a started one needs both a unique name and a quantity.
  const items = draft.items.map((item, i) =>
    isBlank(item)
      ? { title: false, quantity: false }
      : {
          title:
            names[i] === "" ||
            isDuplicate(names[i]) ||
            item.title.trim().length > POST_LIMITS.itemTitle,
          quantity:
            item.quantity === "" ||
            item.quantity < (item.quantity === 0 && ranOut(item) ? 0 : 1),
        },
  );

  const missing = {
    images: photoCount(draft, post) === 0 && (!post || !!post.images?.length),
    categoryId: draft.categoryId === null,
    conditionLevel: draft.conditionLevel === null,
    title: title === "",
    location:
      locationText === "" && (!post || draftOf(post).locationText !== ""),
    expiresOn: draft.expiresOn === undefined,
    content: content === "",
  };
  const notPicked =
    locationText !== "" &&
    draft.location === null &&
    !(post && draft.locationText === draftOf(post).locationText);
  const badTitle = outside(title.length, POST_LIMITS.title);
  const badContent = outside(content.length, POST_LIMITS.content);

  let problem: DraftProblem | null = null;
  if (draft.items.length > POST_LIMITS.items) problem = "tooManyItems";
  else if (names.some(isDuplicate)) problem = "duplicateItems";
  else if (post?.items?.length && draft.items.every(isBlank)) {
    problem = "lastItemRemoved";
  } else if (
    Object.values(missing).some(Boolean) ||
    items.some((item) => item.title || item.quantity)
  ) {
    problem = "missingFields";
  } else if (notPicked) problem = "locationNotPicked";
  else if (badTitle) problem = "titleLength";
  else if (badContent) problem = "contentLength";

  return {
    problem,
    fields: {
      ...missing,
      title: badTitle,
      content: badContent,
      location: missing.location || notPicked,
    },
    items,
  };
}

function commonPayload(draft: PostDraft, stagingKeys: string[]) {
  const items = draft.items
    .filter((item) => !isBlank(item))
    .map((item) => ({ ...item, title: item.title.trim() }));
  const place = draft.location;
  return {
    title: draft.title.trim(),
    content: draft.content.trim(),
    status: draft.status,
    categoryId: draft.categoryId,
    conditionLevel: draft.conditionLevel,
    // Without a picked place: a new post has none, an edited one keeps its own.
    ...(place && {
      place_id: place.place_id,
      location_name: place.name ?? undefined,
      location_url: place.url ?? undefined,
      full_address: place.full_address,
      province: place.province ?? undefined,
      city: place.city ?? undefined,
      route: place.route ?? undefined,
      zip: place.zip_code ?? undefined,
      lat: place.lat,
      lng: place.lng,
    }),
    items: items.length > 0 ? items : undefined,
    stagingKeys,
  };
}

/** The body for POST /api/posts, for a draft that passed `checkDraft`. */
export function toCreatePayload(
  type: Post["type"],
  draft: PostDraft,
  stagingKeys: string[],
) {
  return {
    ...commonPayload(draft, stagingKeys),
    type,
    tags: draft.tags.join(", ") || undefined,
    expiresAt: draft.expiresOn && endOfDay(draft.expiresOn).toISOString(),
  };
}

/** The body for PUT /api/posts/:id, for a draft that passed `checkDraft`. */
export function toEditPayload(
  post: Post,
  draft: PostDraft,
  stagingKeys: string[],
) {
  const before = draftOf(post).expiresOn;
  const isSameDay = draft.expiresOn?.getTime() === before?.getTime();
  return {
    ...commonPayload(draft, stagingKeys),
    // Empty, not left out: the server keeps the stored tags when the field is missing.
    tags: draft.tags.join(", "),
    // The form shows only the day: untouched, the exact moment stays.
    expiresAt:
      draft.expiresOn &&
      (isSameDay ? draft.expiresOn : endOfDay(draft.expiresOn)).toISOString(),
    deleteImageIds:
      draft.deletedImageIds.length > 0 ? draft.deletedImageIds : undefined,
  };
}
