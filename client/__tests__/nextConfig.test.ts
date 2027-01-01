import assert from "node:assert/strict";
import { test } from "node:test";
import nextConfig from "../next.config";

test("every page refuses to be framed by another site", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const everyPage = rules.find((rule) => rule.source === "/:path*");

  assert.deepEqual(everyPage?.headers, [
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  ]);
});
