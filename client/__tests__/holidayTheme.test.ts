import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getHolidayTheme } from "../app/components/holiday/holidayThemes";

const ids = (name: string | undefined) =>
  getHolidayTheme(name).gridIcons.map((icon) => icon.id);

describe("getHolidayTheme", () => {
  it("gives Christmas its icons and the snowfall", () => {
    const theme = getHolidayTheme("christmas");
    assert.deepEqual(ids("christmas"), [
      "christmas-star",
      "christmas-sock",
      "christmas-tree",
      "christmas-snowman",
    ]);
    assert.equal(theme.backgroundEffect, "snow");
  });

  it("gives no other theme a background effect", () => {
    for (const name of ["default", "chineseNewYear", "dragonBoat"]) {
      assert.equal(getHolidayTheme(name).backgroundEffect, undefined, name);
    }
  });

  it("trims the configured name", () => {
    assert.deepEqual(ids(" dragonBoat "), ids("dragonBoat"));
  });

  it("falls back to the default theme when unset or unknown", () => {
    for (const name of [undefined, "", "halloween"]) {
      assert.deepEqual(ids(name), ["reuse", "elf", "weaving", "common"]);
      assert.equal(getHolidayTheme(name).backgroundEffect, undefined);
    }
  });
});
