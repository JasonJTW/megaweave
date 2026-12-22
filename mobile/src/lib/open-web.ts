import * as WebBrowser from "expo-web-browser";

import type { Locale } from "@/i18n";

export const SITE_URL = "https://megaweaving.net";

/** The website's URL for a locale-less path ("/item/abc"); English lives under /en. */
export function webUrl(path: string, locale: Locale): string {
  const prefix = locale === "zh-TW" ? "" : `/${locale}`;
  return `${SITE_URL}${prefix}${path}`;
}

/**
 * Opens a page the app has no screen for yet (deliveries, organisations) on the website, in
 * an in-app browser. The browser has its own sign-in.
 */
export function openWeb(path: string, locale: Locale) {
  return WebBrowser.openBrowserAsync(webUrl(path, locale));
}
