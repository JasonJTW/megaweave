import { readFileSync } from "fs";
import path from "path";
import { defineConfig, devices } from "@playwright/test";
import { parse } from "dotenv";

// By default the suite runs against the local E2E stack (docker-compose.e2e.yml,
// server/e2e.env; see docs/e2e.md), which Playwright starts below.
// Set E2E_BASE_URL + E2E_API_URL (+ E2E_USER_*) to test a deployed environment instead.
const isRemote = Boolean(process.env.E2E_BASE_URL);
const serverDir = path.join(__dirname, "../server");
const e2eEnv = parse(readFileSync(path.join(serverDir, "e2e.env")));

const baseURL = process.env.E2E_BASE_URL ?? "https://localhost:3100";
// Shared with the fixtures, which run in worker processes that load this config too
process.env.E2E_API_URL ??= `https://localhost:${e2eEnv.PORT}`;
if (!isRemote) {
  process.env.E2E_MAIL_URL ??= e2eEnv.RESEND_BASE_URL;
  process.env.E2E_USER_EMAIL ??= e2eEnv.E2E_USER_EMAIL;
  process.env.E2E_USER_PASSWORD ??= e2eEnv.E2E_USER_PASSWORD;
  process.env.E2E_ORG_VIEWER_EMAIL ??= e2eEnv.E2E_ORG_VIEWER_EMAIL;
  process.env.E2E_ORG_VIEWER_PASSWORD ??= e2eEnv.E2E_ORG_VIEWER_PASSWORD;
}

const reuseExistingServer = !process.env.CI;
// CI and the pre-push hook (E2E_BUILD=1) test the production build. `next dev` compiles
// pages on demand, and parallel workers hitting a cold dev server can read half-written
// build files ("Unexpected end of JSON input"), failing most of the suite.
const useBuild = Boolean(process.env.CI || process.env.E2E_BUILD);

// Tests tagged with this check routing, metadata or copy, or emulate the device in script, so
// a second browser or screen size runs the same code again: only Desktop Chrome runs them.
const ONE_BROWSER = /@one-browser/;

// E2E tests live in ./e2e and use *.spec.ts to stay separate from
// the node:test unit tests in ./__tests__ (*.test.ts).
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Measured on a 10-core M1 Max: 5 workers finish about 20% sooner than 3. CI runners have
  // 4 cores, which the servers, the containers and the browsers share.
  workers: process.env.CI ? 2 : 5,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "html",
  use: {
    baseURL,
    // Dev servers run with self-signed certificates
    ignoreHTTPSErrors: true,
    // Core users browse in Chinese; English-browser specs override this (and the
    // "Switch to English?" prompt would otherwise cover the page in every spec)
    locale: "zh-TW",
    extraHTTPHeaders: { "Accept-Language": "zh-TW,zh;q=0.9" },
    // Turns off smooth scrolling (app/globals.css). WebKit scrolls a click target into
    // view with the page's scroll-behavior, and a smooth scroll still moving when the
    // click fires can land it beside the button: the sign-in form then never submits.
    reducedMotion: "reduce",
    // Every page registers the Push service worker (public/sw.js). A registered worker
    // hides requests from page.route and keeps WebKit from reaching networkidle, so
    // specs run without one; e2e/push.spec.ts launches its own context with it.
    serviceWorkers: "block",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "on-first-retry",
    // Fixed location (Taipei 101) so location-based features are deterministic
    permissions: ["geolocation"],
    geolocation: { latitude: 25.0339, longitude: 121.5645 },
  },
  projects: [
    // Resets the local E2E stack (skipped for remote targets)
    { name: "seed", testMatch: "**/seed.setup.ts" },
    // Logs in once and saves the session to e2e/.auth/user.json
    { name: "setup", testMatch: "**/auth.setup.ts", dependencies: ["seed"] },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
    },
    {
      name: "Mobile Chrome",
      grepInvert: ONE_BROWSER,
      use: { ...devices["Pixel 7"] },
      dependencies: ["setup"],
    },
    // Fails fast when WebKit cannot render on this Mac (issue #148)
    {
      name: "webkit preflight",
      testMatch: "**/webkit.preflight.ts",
      use: { ...devices["iPhone 14"] },
    },
    {
      name: "Mobile Safari",
      grepInvert: ONE_BROWSER,
      use: { ...devices["iPhone 14"] },
      dependencies: ["setup", "webkit preflight"],
    },
  ],
  // Requires `make e2e-up` (MySQL, Redis, S3 mock). Reuses servers that are already running locally.
  webServer: isRemote
    ? undefined
    : [
        {
          name: "openai-mock",
          command: "pnpm run e2e:mock-openai",
          cwd: serverDir,
          port: Number(new URL(e2eEnv.OPENAI_BASE_URL).port),
          reuseExistingServer,
        },
        {
          name: "resend-mock",
          command: "pnpm run e2e:mock-resend",
          cwd: serverDir,
          port: Number(new URL(e2eEnv.RESEND_BASE_URL).port),
          reuseExistingServer,
        },
        {
          name: "api",
          command: "pnpm run e2e:api",
          cwd: serverDir,
          url: `${process.env.E2E_API_URL}/health`,
          ignoreHTTPSErrors: true,
          reuseExistingServer,
          timeout: 120_000,
        },
        {
          name: "worker",
          command: "pnpm run e2e:worker",
          cwd: serverDir,
          wait: { stdout: /Worker service is running/ },
          timeout: 120_000,
        },
        {
          name: "client",
          // The production build is stable; the dev server starts faster for local runs
          command: useBuild
            ? "pnpm run build:e2e && pnpm run start:e2e"
            : "pnpm run dev:e2e",
          url: baseURL,
          ignoreHTTPSErrors: true,
          // Never reuse a running dev server when the build is what should be tested
          reuseExistingServer: reuseExistingServer && !useBuild,
          timeout: useBuild ? 600_000 : 120_000,
        },
      ],
});
