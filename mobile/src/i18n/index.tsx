import "./polyfills";

import * as SecureStore from "expo-secure-store";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { IntlProvider } from "use-intl";

import webEn from "../../../client/messages/en.json";
import webZhTW from "../../../client/messages/zh-TW.json";
import appEn from "./messages/en.json";
import appZhTW from "./messages/zh-TW.json";

// The web client's catalogs, read straight from client/messages so both show the same
// wording, plus the `App` namespace for text only the app has (./messages).
const MESSAGES = {
  "zh-TW": { ...webZhTW, ...appZhTW },
  en: { ...webEn, ...appEn },
};

export type Locale = keyof typeof MESSAGES;
export const LOCALES = Object.keys(MESSAGES) as Locale[];

// Traditional Chinese until the user picks another language, whatever language the phone
// is set to: many of the core users run their devices in English (ADR 0002).
const DEFAULT_LOCALE: Locale = "zh-TW";
const LOCALE_KEY = "locale";

// Dates follow Taipei time wherever the reader is (client/i18n/timeZone.ts).
export const APP_TIME_ZONE = "Asia/Taipei";

declare module "use-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: (typeof MESSAGES)["zh-TW"];
  }
}

const SetLocaleContext = createContext<((locale: Locale) => void) | null>(null);

function savedLocale(): Locale {
  try {
    // Read synchronously, so the first frame is already in the right language.
    const saved = SecureStore.getItem(LOCALE_KEY);
    return LOCALES.find((locale) => locale === saved) ?? DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

// Screens read text with `useTranslations` / `useFormatter` / `useLocale` from "use-intl",
// the same API as the web's next-intl.
export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState(savedLocale);
  const changeLocale = useCallback((next: Locale) => {
    setLocale(next);
    SecureStore.setItemAsync(LOCALE_KEY, next).catch((error) =>
      console.warn("Could not save the language", error),
    );
  }, []);
  const messages = useMemo(() => MESSAGES[locale], [locale]);

  return (
    <SetLocaleContext.Provider value={changeLocale}>
      <IntlProvider
        locale={locale}
        messages={messages}
        timeZone={APP_TIME_ZONE}
      >
        {children}
      </IntlProvider>
    </SetLocaleContext.Provider>
  );
}

/** Changes the app's language and remembers it on this phone. */
export function useSetLocale() {
  const setLocale = useContext(SetLocaleContext);
  if (!setLocale) throw new Error("useSetLocale needs an <I18nProvider>");
  return setLocale;
}
