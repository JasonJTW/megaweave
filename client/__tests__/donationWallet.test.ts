import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseDonationWallet } from "../lib/donationWallet";

describe("parseDonationWallet", () => {
  it("returns the trimmed wallet when every field is set", () => {
    assert.deepEqual(
      parseDonationWallet({
        address: " 0xabc ",
        network: "Polygon",
        token: " USDC",
      }),
      { address: "0xabc", network: "Polygon", token: "USDC" },
    );
  });

  it("hides the wallet when any field is missing or blank", () => {
    const full = { address: "0xabc", network: "Polygon", token: "USDC" };
    for (const field of ["address", "network", "token"] as const) {
      assert.equal(parseDonationWallet({ ...full, [field]: undefined }), null);
      assert.equal(parseDonationWallet({ ...full, [field]: "  " }), null);
    }
  });
});
