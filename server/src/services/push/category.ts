// Push Category (GLOSSARY): the groups a user can switch Push on and off for.
// System announcements cannot be switched off.
import type { NOTIFICATION_TYPES } from "../../utils/notificationTypes";

export const PUSH_CATEGORIES = [
  "messages",
  "weaves",
  "comments",
  "likes",
  "orders",
  "organisation",
  "system",
] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

type NotificationType = (typeof NOTIFICATION_TYPES)[number];

const NOTIFICATION_CATEGORY: Record<NotificationType, PushCategory> = {
  LIKE: "likes",
  COMMENT: "comments",
  COMMENT_REPLY: "comments",
  WEAVE_REQUESTED: "weaves",
  WEAVE_APPROVED: "weaves",
  WEAVE_DECLINED: "weaves",
  WEAVE_WITHDRAWN: "weaves",
  WEAVE_CANCELLED: "weaves",
  WEAVE_CONFIRMED: "weaves",
  WEAVE_COMPLETED: "weaves",
  ORDER_UPDATE: "orders",
  ORG_HANDOVER: "organisation",
  SYSTEM: "system",
};

/** The category a Push belongs to; a Notification type it doesn't know counts as a system announcement */
export function pushCategory(
  subject: { kind: "message" } | { kind: "notification"; type: string },
): PushCategory {
  if (subject.kind === "message") return "messages";
  return (
    (NOTIFICATION_CATEGORY as Record<string, PushCategory>)[subject.type] ??
    "system"
  );
}
