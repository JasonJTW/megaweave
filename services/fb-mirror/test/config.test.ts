import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";

const TOKEN = { MIRROR_API_TOKEN: "secret" };

test("defaults apply to unset or blank settings", () => {
  const config = loadConfig({ ...TOKEN, CDP_PORT: "", GOOGLE_MAPS_API_KEY: "  " });
  assert.equal(config.apiBaseUrl, "https://api.megaweaving.net");
  assert.equal(config.cdpPort, 9222);
  assert.equal(config.googleMapsApiKey, null);
  assert.match(config.dataDir, /fb-mirror$/);
});

test("valid settings are used, the base URL without a trailing slash", () => {
  const config = loadConfig({ ...TOKEN, MIRROR_API_BASE_URL: "https://localhost:18443/", CDP_PORT: "9333", FB_MIRROR_DATA_DIR: "/tmp/fbm" });
  assert.deepEqual(config, {
    apiBaseUrl: "https://localhost:18443",
    apiToken: "secret",
    dataDir: "/tmp/fbm",
    cdpPort: 9333,
    googleMapsApiKey: null,
  });
});

test("a missing token or an invalid value is an error, never a silent default", () => {
  assert.throws(() => loadConfig({}), /MIRROR_API_TOKEN is not set/);
  assert.throws(() => loadConfig({ MIRROR_API_TOKEN: "  " }), /MIRROR_API_TOKEN is not set/);
  assert.throws(() => loadConfig({ ...TOKEN, CDP_PORT: "chrome" }), /CDP_PORT must be a port number/);
  assert.throws(() => loadConfig({ ...TOKEN, CDP_PORT: "70000" }), /CDP_PORT must be a port number/);
  assert.throws(() => loadConfig({ ...TOKEN, MIRROR_API_BASE_URL: "megaweaving.net" }), /MIRROR_API_BASE_URL/);
  assert.throws(() => loadConfig({ ...TOKEN, MIRROR_API_BASE_URL: "ftp://megaweaving.net" }), /MIRROR_API_BASE_URL/);
});
