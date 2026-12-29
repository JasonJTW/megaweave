import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";

// #328: the Settings Push section for devices that can't simply turn Push on.
// Each case makes the page see one device (lib/push readPushState) through an init
// script, so one browser is enough (@one-browser); the E2E API has VAPID keys, so the
// server side is always configured.

interface Device {
  ios?: boolean;
  standalone?: boolean;
  permission?: NotificationPermission;
  /** false: the browser has no Web Push (no PushManager) */
  webPush?: boolean;
}

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function emulateDevice(page: Page, device: Device) {
  return page.addInitScript(
    ({ device, iphoneUA }) => {
      const define = (target: object, key: string, value: unknown) =>
        Object.defineProperty(target, key, {
          configurable: true,
          get: () => value,
        });
      const w = window as unknown as Record<string, unknown>;
      const nav = Navigator.prototype;
      define(
        nav,
        "userAgent",
        device.ios ? iphoneUA : "Mozilla/5.0 (X11; Linux x86_64)",
      );
      define(nav, "platform", device.ios ? "iPhone" : "Linux x86_64");
      define(nav, "standalone", Boolean(device.standalone));
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query: string) =>
        query.includes("display-mode: standalone")
          ? ({
              matches: Boolean(device.standalone),
              media: query,
              addEventListener() {},
              removeEventListener() {},
            } as unknown as MediaQueryList)
          : matchMedia(query);
      // Specs block service workers; a worker-less stand-in answers readPushState
      define(nav, "serviceWorker", {
        register: () => Promise.reject(new Error("blocked in E2E")),
        getRegistration: () => Promise.resolve(undefined),
      });
      if (device.webPush === false) {
        delete w.PushManager;
      } else if (typeof w.PushManager === "undefined") {
        w.PushManager = function PushManager() {};
      }
      // A plain function, not a class: static fields can compile to helpers this
      // serialized script doesn't have
      // Read on every access, so a spec can change it as the user would in system settings
      w.__e2ePushPermission = device.permission ?? "default";
      const Notification = function Notification() {};
      Object.defineProperty(Notification, "permission", {
        configurable: true,
        get: () => w.__e2ePushPermission,
      });
      w.Notification = Object.assign(Notification, {
        requestPermission: () => Promise.resolve(w.__e2ePushPermission),
      });
    },
    { device, iphoneUA: IPHONE_UA },
  );
}

const LOCALES = [
  { locale: "zh-TW", prefix: "", t: zhTW.Settings.push },
  { locale: "en", prefix: "/en", t: en.Settings.push },
] as const;

for (const { locale, prefix, t } of LOCALES) {
  test.describe(
    `Settings Push guidance in ${locale}`,
    { tag: "@one-browser" },
    () => {
      async function openSettings(page: Page) {
        await page.goto(`${prefix}/settings`);
        await expect(
          page.getByRole("heading", { name: t.title, level: 2 }),
        ).toBeVisible();
      }

      async function expectCategoriesEditable(page: Page) {
        await expect(
          page.getByRole("switch", { name: t.categories.messages }),
        ).toBeEnabled();
      }

      test("an iPhone Safari tab is sent to the install page", async ({
        page,
      }) => {
        await emulateDevice(page, { ios: true, standalone: false });
        await openSettings(page);

        await expect(page.getByText(t.needsInstall.body)).toBeVisible();
        await expect(
          page.getByRole("link", { name: t.needsInstall.action }),
        ).toHaveAttribute("href", `${prefix}/install`);
        await expect(
          page.getByRole("switch", { name: t.deviceSwitch }),
        ).toHaveCount(0);
        await expectCategoriesEditable(page);
      });

      test("a denied browser gets a disabled switch and site-settings steps", async ({
        page,
      }) => {
        await emulateDevice(page, { permission: "denied" });
        await openSettings(page);

        const deviceSwitch = page.getByRole("switch", { name: t.deviceSwitch });
        await expect(deviceSwitch).toBeDisabled();
        await expect(deviceSwitch).toHaveAttribute("aria-checked", "false");
        await expect(page.getByText(t.denied.generic)).toBeVisible();
        await expect(page.getByText(t.denied.ios)).toHaveCount(0);
        await expectCategoriesEditable(page);
      });

      test("the switch works once notifications are allowed again and the user comes back", async ({
        page,
      }) => {
        await emulateDevice(page, {
          ios: true,
          standalone: true,
          permission: "denied",
        });
        await openSettings(page);
        const deviceSwitch = page.getByRole("switch", { name: t.deviceSwitch });
        await expect(deviceSwitch).toBeDisabled();

        // The user follows the steps in iOS Settings, then returns to the app
        await page.evaluate(() => {
          (window as unknown as Record<string, unknown>).__e2ePushPermission =
            "granted";
          document.dispatchEvent(new Event("visibilitychange"));
        });

        await expect(deviceSwitch).toBeEnabled();
        await expect(deviceSwitch).toHaveAttribute("aria-checked", "false");
        await expect(page.getByText(t.denied.ios)).toHaveCount(0);
      });

      test("a denied home-screen app gets the iOS Settings steps", async ({
        page,
      }) => {
        await emulateDevice(page, {
          ios: true,
          standalone: true,
          permission: "denied",
        });
        await openSettings(page);

        await expect(
          page.getByRole("switch", { name: t.deviceSwitch }),
        ).toBeDisabled();
        await expect(page.getByText(t.denied.ios)).toBeVisible();
        await expect(page.getByText(t.denied.generic)).toHaveCount(0);
      });

      test("a browser without Web Push gets the unsupported notice", async ({
        page,
      }) => {
        await emulateDevice(page, { webPush: false });
        await openSettings(page);

        await expect(page.getByText(t.unsupported)).toBeVisible();
        await expect(
          page.getByRole("switch", { name: t.deviceSwitch }),
        ).toHaveCount(0);
        await expectCategoriesEditable(page);
      });
    },
  );
}
