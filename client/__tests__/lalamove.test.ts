import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDriverRemarks, sanitizeTwAddress } from "@/utils/lalamove";

describe("buildDriverRemarks", () => {
  it("prefixes the floor/unit in Chinese and joins it with the note", () => {
    assert.equal(
      buildDriverRemarks("3樓之1", "請按電鈴"),
      "樓層門牌：3樓之1，請按電鈴",
    );
  });

  it("returns only the part that was filled in", () => {
    assert.equal(buildDriverRemarks("A棟", ""), "樓層門牌：A棟");
    assert.equal(buildDriverRemarks("", "Call me"), "Call me");
  });

  it("returns undefined when both are empty", () => {
    assert.equal(buildDriverRemarks("", ""), undefined);
  });
});

describe("sanitizeTwAddress", () => {
  it("removes floor details before sending a Taiwan street address to Lalamove", () => {
    assert.equal(sanitizeTwAddress("信義路五段7號5F"), "信義路五段7號");
    assert.equal(sanitizeTwAddress("忠孝東路四段1號2樓之1"), "忠孝東路四段1號");
  });

  it("collapses duplicate house-number markers and trims trailing punctuation", () => {
    assert.equal(sanitizeTwAddress("  信義路五段7號號， "), "信義路五段7號");
    assert.equal(sanitizeTwAddress("信義路五段7號 號"), "信義路五段7號");
  });

  it("preserves a street-level address and accepts an empty address", () => {
    assert.equal(sanitizeTwAddress("信義路五段7號"), "信義路五段7號");
    assert.equal(sanitizeTwAddress(""), "");
  });
});
