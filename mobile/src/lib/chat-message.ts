import type { Message } from "@/lib/chat";
import { draftRole, type WeaveRole } from "@/lib/weave";

// What the messages in a chat mean on screen, ported from the web's utils/chatDay.ts,
// utils/handoverMessage.ts, utils/weavingBanner.ts and ChatWindow.tsx.

/** Server timestamps are UTC, sometimes without the "Z". */
export function parseDate(value: string): Date {
  if (!value) return new Date();
  return new Date(/(Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Counts calendar days in Taipei, which has no daylight saving time. */
function taipeiDay(date: Date): number {
  return Math.floor((date.getTime() + TAIPEI_OFFSET_MS) / DAY_MS);
}

export function isSameChatDay(a: Date, b: Date): boolean {
  return taipeiDay(a) === taipeiDay(b);
}

export function chatDayLabel(
  date: Date,
  now: Date,
): "today" | "yesterday" | "date" {
  const daysAgo = taipeiDay(now) - taipeiDay(date);
  if (daysAgo === 0) return "today";
  return daysAgo === 1 ? "yesterday" : "date";
}

function metadataOf(message: Pick<Message, "metadata">) {
  let meta: unknown = message.metadata;
  if (typeof meta === "string") {
    try {
      meta = JSON.parse(meta);
    } catch {
      return null;
    }
  }
  return meta && typeof meta === "object"
    ? (meta as Record<string, unknown>)
    : null;
}

export type HandoverNotice = {
  kind: "movedOut" | "movedIn";
  title: string;
  /** Null for the contact who wrote the notice: they are not in the other conversation. */
  otherConversationId: number | null;
};

/** Another contact of the unit took over the item (ADR 0004). */
export function handoverNotice(
  message: Pick<Message, "message_type" | "metadata" | "sender_public_id">,
  myPublicId: string,
): HandoverNotice | null {
  if (message.message_type !== "system_handover") return null;
  const meta = metadataOf(message);
  const kind =
    meta?.handover === "moved_out"
      ? "movedOut"
      : meta?.handover === "moved_in"
        ? "movedIn"
        : null;
  if (!meta || !kind) return null;
  const other = Number(meta.other_conversation_id);
  return {
    kind,
    title: typeof meta.item_title === "string" ? meta.item_title : "",
    otherConversationId:
      Number.isInteger(other) &&
      other > 0 &&
      message.sender_public_id !== myPublicId
        ? other
        : null,
  };
}

export type WeaveStart = {
  /** Null until the server has created the Weave (then `update_message` brings it). */
  weaveId: number | string | null;
  itemTitle: string;
  quantity: number | string;
  imageKey: string | null;
  isPostAuthor: boolean;
  /** Direction until the Weave is loaded; undefined for messages without a post type. */
  fallbackRole: WeaveRole | undefined;
  banner: {
    role: "offer" | "give" | "request" | "other";
    /** Null when the Weave covers the whole post. */
    itemTitle: string | null;
  };
};

/** How the "Start weaving ..." line words the viewer's side of the exchange. */
export function bannerRole(
  postType: string | null,
  isPostAuthor: boolean,
): WeaveStart["banner"]["role"] {
  if (!postType) return "other";
  if (draftRole(postType, isPostAuthor) === "receiver") return "request";
  // On a Wish the Giver answers someone's wish, so they offer rather than give.
  return postType === "wish" ? "offer" : "give";
}

/** The "Start weaving" message a Weave request leaves in the chat. */
export function weaveStart(
  message: Pick<Message, "message_type" | "metadata">,
  myPublicId: string,
): WeaveStart | null {
  if (message.message_type !== "system_start_weaving") return null;
  const meta = metadataOf(message) ?? {};
  const itemTitle = String(meta.item_title ?? "").trim();
  const postType = meta.post_type ? String(meta.post_type) : null;
  const isPostAuthor = meta.post_author_public_id === myPublicId;
  const wholePost =
    !itemTitle ||
    itemTitle.toLowerCase() === "all" ||
    !meta.item_id ||
    String(meta.item_id).toLowerCase() === "all";
  const role = postType ? draftRole(postType, isPostAuthor) : undefined;
  return {
    weaveId: (meta.weave_id as number | string | null | undefined) || null,
    itemTitle,
    quantity: (meta.quantity as number | string | undefined) || 1,
    imageKey: meta.image_s3_key ? String(meta.image_s3_key) : null,
    isPostAuthor,
    fallbackRole: role,
    banner: {
      role: bannerRole(postType, isPostAuthor),
      itemTitle: wholePost ? null : itemTitle,
    },
  };
}

/** The public id whose profile can be opened; organisations' contact tokens have none. */
export function profilePublicId(
  publicId: string | null | undefined,
): string | null {
  return publicId && !publicId.startsWith("org-") ? publicId : null;
}
