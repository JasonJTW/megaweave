import { test as setup } from "@playwright/test";

// On macOS, WebKit's GPU process blocks its main thread on a synchronous CoreAudio
// call (AudioSessionMac → AudioObjectGetPropertyData → HALC_ProxySystem) whenever
// it starts. When coreaudiod is stuck, that call does not return: pages render no
// frames, requestAnimationFrame never fires, and every click waits forever for the
// element to be "stable" (issue #148). Check once here so Mobile Safari fails with
// the fix instead of timing out test by test.
const FRAMES = 10;
const TIMEOUT_MS = 10_000;

setup("WebKit renders frames", async ({ page }) => {
  setup.skip(
    process.platform !== "darwin",
    "the CoreAudio stall only happens on macOS",
  );

  await page.setContent("<p>preflight</p>");
  const rendered = await Promise.race([
    page.evaluate(
      (frames) =>
        new Promise<boolean>((resolve) => {
          let count = 0;
          const tick = () =>
            ++count >= frames ? resolve(true) : requestAnimationFrame(tick);
          requestAnimationFrame(tick);
        }),
      FRAMES,
    ),
    new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), TIMEOUT_MS),
    ),
  ]);

  if (!rendered) {
    throw new Error(
      `WebKit rendered fewer than ${FRAMES} frames in ${TIMEOUT_MS / 1000}s: coreaudiod is stuck ` +
        "(check `ps -Ao pcpu,comm -r | head`). Restart it with `sudo killall coreaudiod`, " +
        "then run the suite again. See docs/e2e.md#mobile-safari-times-out-on-macos.",
    );
  }
});
