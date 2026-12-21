// Push text: the same sentence the in-app Notification shows (client/utils/notificationText.ts),
// rendered in the recipient's account language from server/src/messages (`Push` namespace).
// client/__tests__/pushText.test.ts keeps the templates and the fallback rule identical.
import { catalogs, getTranslator } from "../../utils/i18n";
import { RENDERED_NOTIFICATION_TYPES } from "../../utils/notificationTypes";
import { ANONYMOUS_PUBLISHER_NAME } from "../orgPublisher";
import type { Locale } from "../../validations";

type RenderedType = (typeof RENDERED_NOTIFICATION_TYPES)[number];

export interface NotificationTextInput {
  type: string;
  params: Record<string, unknown> | null;
  title: string;
  content: string;
}

function isRendered(type: string): type is RenderedType {
  return (RENDERED_NOTIFICATION_TYPES as readonly string[]).includes(type);
}

/** The params a type's sentence needs: the placeholders of its template */
function requiredParams(type: RenderedType): string[] {
  const template = catalogs["zh-TW"].Push.event[type].content;
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
}

/**
 * Renders by type + params; a notification without complete params, and the text-only
 * types (ORDER_UPDATE, SYSTEM), show their stored title and content.
 */
export function notificationPushText(
  { type, params, title, content }: NotificationTextInput,
  locale: Locale,
): { title: string; body: string } {
  const stored = { title, body: content };
  if (!params || !isRendered(type)) return stored;

  const t = getTranslator(locale, "Push");
  const values: Record<string, string> = {};
  for (const key of requiredParams(type)) {
    const value = params[key];
    if (typeof value !== "string" || value === "") return stored;
    // An organisation that publishes anonymously stores a marker as actorName (#140)
    values[key] =
      key === "actorName" && value === ANONYMOUS_PUBLISHER_NAME
        ? t("anonymousActor")
        : value;
  }
  return {
    title: t(`event.${type}.title`),
    body: t(`event.${type}.content`, values),
  };
}

/** The page a tapped Push opens, in the recipient's locale (zh-TW is unprefixed, ADR 0002) */
export function pushUrl(link: string | null, locale: Locale): string {
  const path = link?.startsWith("/") && !link.startsWith("//") ? link : null;
  const target = path ?? "/notifications";
  if (locale === "zh-TW") return target;
  return target === "/" ? `/${locale}` : `/${locale}${target}`;
}

/** How much of a private message a Push shows, in characters (code points) */
export const MESSAGE_PREVIEW_LENGTH = 100;

/**
 * A private message's Push: who sent it (the name the recipient sees in the conversation)
 * and the start of the message, or "sent an image" when it has images and no text.
 */
export function messagePushText(
  {
    senderName,
    content,
    hasImage,
  }: { senderName: string; content: string; hasImage: boolean },
  locale: Locale,
): { title: string; body: string } {
  const t = getTranslator(locale, "Push");
  // An organisation that publishes anonymously is shown by a marker (#140)
  const sender =
    senderName === ANONYMOUS_PUBLISHER_NAME ? t("anonymousActor") : senderName;
  const text = content.trim();
  if (text === "" && hasImage) {
    return { title: t("message.title"), body: t("message.image", { sender }) };
  }
  const chars = Array.from(text);
  const preview =
    chars.length > MESSAGE_PREVIEW_LENGTH
      ? `${chars.slice(0, MESSAGE_PREVIEW_LENGTH).join("")}…`
      : text;
  return {
    title: t("message.title"),
    body: t("message.text", { sender, preview }),
  };
}

/** A test Push the user sends to their own device from Settings */
export function testPushText(locale: Locale): { title: string; body: string } {
  const t = getTranslator(locale, "Push");
  return { title: t("test.title"), body: t("test.body") };
}
