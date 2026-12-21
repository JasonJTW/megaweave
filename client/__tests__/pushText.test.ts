import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";
import { REQUIRED_PARAMS } from "../utils/notificationText";

const catalogs = { "zh-TW": zhTW, en };

// A Push shows the same sentence as the in-app Notification: the server renders it
// from its own catalog (server/src/messages), so the two must not drift apart.
// Read at runtime (not imported) so `next build` in the client-only Docker context
// never resolves a server file.
function serverCatalog(locale: string): {
  Push?: { event?: unknown; anonymousActor?: unknown };
} {
  return JSON.parse(
    readFileSync(
      new URL(`../../server/src/messages/${locale}.json`, import.meta.url),
      "utf8",
    ),
  );
}

describe("Push text", () => {
  for (const [locale, catalog] of Object.entries(catalogs)) {
    it(`server Push templates equal the client Notification strings in ${locale}`, () => {
      const push = serverCatalog(locale).Push;
      assert.deepEqual(push?.event, catalog.Notifications.event);
      assert.equal(push?.anonymousActor, catalog.Notifications.anonymousActor);
    });
  }

  // The server falls back to the stored text when a placeholder of the template has no
  // value; the client does when a REQUIRED_PARAMS entry has none. Same rule only if
  // they name the same params.
  it("each type's required params are exactly its template's placeholders", () => {
    for (const [type, params] of Object.entries(REQUIRED_PARAMS)) {
      const events: Record<string, { content: string }> =
        zhTW.Notifications.event;
      const placeholders = [...events[type].content.matchAll(/\{(\w+)\}/g)].map(
        (match) => match[1],
      );
      assert.deepEqual([...params].sort(), placeholders.sort(), type);
    }
  });
});
