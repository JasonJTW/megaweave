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
// Pages the app shows over the tabs, under the website's own paths.
const PAGE = /^\/(?:item\/[^/]+|profile\/[^/]+|history|delivery\/[^/]+)$/;
const LOCALE_PREFIX = new RegExp(`^/(?:${LOCALES.join("|")})(?=[/?#]|$)`);

export type AppLink = {
  /** `tab`: a screen in a tab. `page`: one over the tabs. `web`: only the website has it. */
  target: "tab" | "page" | "web";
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
  const [, pathname, query, hash] = path.match(/^([^?#]*)(\?[^#]*)?(#.*)?/)!;
  const page = pathname.replace(/\/+$/, "") || "/";

  if (PAGE.test(page)) {
    const params = new URLSearchParams(query);
    const tradeNo = params.get("MerchantTradeNo");
    if (page === "/delivery/payment-result" && tradeNo) {
      return {
        target: "page",
        path: `${page}?MerchantTradeNo=${encodeURIComponent(tradeNo)}`,
      };
    }
    // expand=1 unfolds the delivery quote on the website's post page.
    if (page.startsWith("/item/") && params.has("expand")) {
      const weaveId = Number(params.get("weaveId"));
      return {
        target: "page",
        path: `${page.replace("/item/", "/quote/")}${weaveId ? `?weaveId=${weaveId}` : ""}`,
      };
    }
    const comment = hash?.match(/^#comment-(\d+)$/)?.[1];
    return {
      target: "page",
      path: comment ? `${page}?comment=${comment}` : page,
    };
  }
  const screen = CONVERSATION.test(page) ? page : TABS[page];
  return screen
    ? { target: "tab", path: `${screen}${query ?? ""}` }
    : { target: "web", path };
}

/** Follows a site link: inside the app when it has the screen, else on the website. */
export function useOpenAppLink() {
  const locale = useLocale();
  return useCallback(
    (link: string | null | undefined) => {
      const resolved = resolveAppLink(link);
      if (!resolved) return;
      if (resolved.target === "page") {
        router.push(resolved.path as Href);
        return;
      }
      if (resolved.target === "tab") {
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
