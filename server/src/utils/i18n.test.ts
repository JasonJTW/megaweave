import { IntlMessageFormat } from "intl-messageformat";
import { catalogs, DEFAULT_LOCALE } from "./i18n";
import { LOCALES } from "../validations";

type MessageTree = { [key: string]: string | MessageTree };

function flatten(tree: MessageTree, prefix = ""): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      entries.set(path, value);
    } else {
      for (const [nested, message] of flatten(value, path)) {
        entries.set(nested, message);
      }
    }
  }
  return entries;
}

describe("server translation catalogs", () => {
  it("has the same keys in every locale", () => {
    const source = [...flatten(catalogs[DEFAULT_LOCALE]).keys()].sort();
    for (const locale of LOCALES) {
      expect([...flatten(catalogs[locale]).keys()].sort()).toEqual(source);
    }
  });

  it("has only non-empty, ICU-parsable messages", () => {
    for (const locale of LOCALES) {
      for (const [key, message] of flatten(catalogs[locale])) {
        expect({ key, empty: !message.trim() }).toEqual({ key, empty: false });
        expect(() => new IntlMessageFormat(message, locale)).not.toThrow();
      }
    }
  });
});

// zh-TW addresses the user as 「您」, never 「你」 (GLOSSARY.md, zh-TW 用語).
// List a full key path here only for a 「你」 that does not address the user,
// such as a quote of someone else's words.
const INFORMAL_YOU_ALLOWLIST: ReadonlySet<string> = new Set([]);

describe("zh-TW form of address", () => {
  it("addresses the user as 您 in every message", () => {
    const offenders = [...flatten(catalogs["zh-TW"])]
      .filter(
        ([key, message]) =>
          message.includes("你") && !INFORMAL_YOU_ALLOWLIST.has(key),
      )
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
