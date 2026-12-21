import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pushState, type PushCapabilities } from "../utils/pushState";

// A desktop browser that can subscribe, with Push not yet turned on
const available: PushCapabilities = {
  configured: true,
  serviceWorker: true,
  pushManager: true,
  notification: true,
  permission: "default",
  ios: false,
  standalone: false,
  subscribed: false,
};

describe("pushState", () => {
  it("is available when the browser can subscribe and Push is off", () => {
    assert.equal(pushState(available), "available");
    assert.equal(
      pushState({ ...available, permission: "granted" }),
      "available",
    );
  });

  it("is enabled when this device has a subscription and permission", () => {
    assert.equal(
      pushState({ ...available, permission: "granted", subscribed: true }),
      "enabled",
    );
  });

  it("is available again when permission was reset after subscribing", () => {
    assert.equal(
      pushState({ ...available, permission: "default", subscribed: true }),
      "available",
    );
  });

  it("is denied when the user blocked notifications", () => {
    assert.equal(pushState({ ...available, permission: "denied" }), "denied");
    assert.equal(
      pushState({ ...available, permission: "denied", subscribed: true }),
      "denied",
    );
  });

  it("needs a home-screen install on iOS outside the installed app", () => {
    // A Safari tab has no PushManager at all
    assert.equal(
      pushState({
        ...available,
        ios: true,
        pushManager: false,
        notification: false,
        permission: null,
      }),
      "needs-install",
    );
    assert.equal(pushState({ ...available, ios: true }), "needs-install");
  });

  it("is available in the installed iOS home-screen app", () => {
    assert.equal(
      pushState({ ...available, ios: true, standalone: true }),
      "available",
    );
  });

  it("is unsupported without service workers, PushManager or Notification", () => {
    for (const missing of ["serviceWorker", "pushManager", "notification"]) {
      assert.equal(
        pushState({ ...available, [missing]: false }),
        "unsupported",
        missing,
      );
    }
    // An installed app on iOS before 16.4
    assert.equal(
      pushState({
        ...available,
        ios: true,
        standalone: true,
        pushManager: false,
      }),
      "unsupported",
    );
  });

  it("is unconfigured, not the browser's fault, when the server has no Push configured", () => {
    assert.equal(
      pushState({ ...available, configured: false }),
      "unconfigured",
    );
    assert.equal(
      pushState({ ...available, configured: false, ios: true }),
      "unconfigured",
    );
  });
});
