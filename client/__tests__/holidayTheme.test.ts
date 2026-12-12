import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveHolidayTheme } from "../lib/holidayTheme";

describe("resolveHolidayTheme", () => {
  it("returns a known theme name", () => {
    assert.equal(resolveHolidayTheme("christmas"), "christmas");
    assert.equal(resolveHolidayTheme(" dragonBoat "), "dragonBoat");
  });

  it("falls back to default when unset or unknown", () => {
    assert.equal(resolveHolidayTheme(undefined), "default");
    assert.equal(resolveHolidayTheme(""), "default");
    assert.equal(resolveHolidayTheme("halloween"), "default");
  });
});
