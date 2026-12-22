import { router, type Href } from "expo-router";
import { useCallback } from "react";
import { useLocale } from "use-intl";

import { LOCALES } from "@/i18n";
import { openWeb } from "@/lib/open-web";

// Site pages that are one of the app's tabs. The website keeps the profile at /user.
const TABS: Record<string, string> = {
  "/": "/",
  "/messages": "/messages",
  "/notifications": "/notifications",
  "/user": "/profile",
};
const CONVERSATION = /^\/messages\/[^/]+$/;
const LOCALE_PREFIX = new RegExp(`^/(?:${LOCALES.join("|")})(?=[/?#]|$)`);

export type AppLink = {
  /** `app`: a screen of this app. `web`: a page only the website has. */
  target: "app" | "web";
  /** Without the locale prefix; the query is kept. */
  path: string;
};

/**
 * Where a link written for the website ("/user?highlightWeaveId=7") leads in the app, or
 * null for anything but a path on our own site.
 */
export function resolveAppLink(
  link: string | null | undefined,
): AppLink | null {
  if (!link || !/^\/(?![/\\])/.test(link)) return null;

  const rest = link.replace(LOCALE_PREFIX, "");
  const path = rest.startsWith("/") ? rest : `/${rest}`;
  const [, pathname, query] = path.match(/^([^?#]*)(\?[^#]*)?/)!;
  const page = pathname.replace(/\/+$/, "") || "/";

  const screen = CONVERSATION.test(page) ? page : TABS[page];
  return screen
    ? { target: "app", path: `${screen}${query ?? ""}` }
    : { target: "web", path };
}

/** Follows a site link: inside the app when it has the screen, else on the website. */
export function useOpenAppLink() {
  const locale = useLocale();
  return useCallback(
    (link: string | null | undefined) => {
      const resolved = resolveAppLink(link);
      if (!resolved) return;
      if (resolved.target === "app") {
        // withAnchor: a chat opened from another tab still has the chat list behind it.
        router.navigate(resolved.path as Href, { withAnchor: true });
        return;
      }
      openWeb(resolved.path, locale).catch((error) =>
        console.warn("Could not open the website", error),
      );
    },
    [locale],
  );
}
