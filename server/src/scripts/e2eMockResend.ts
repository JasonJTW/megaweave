// server/src/scripts/e2eMockResend.ts
// pnpm run e2e:mock-resend：在 RESEND_BASE_URL 指定的 loopback port 啟動 Resend 替身（Playwright 會自動啟動）。

import { startMockResend } from "../e2e/mockResend";

async function main(): Promise<void> {
  const baseUrl = new URL(process.env.RESEND_BASE_URL ?? "");
  if (baseUrl.hostname !== "127.0.0.1" || !baseUrl.port) {
    throw new Error(
      "RESEND_BASE_URL must point to 127.0.0.1 with an explicit port; load server/e2e.env",
    );
  }

  const mock = await startMockResend(Number(baseUrl.port));
  console.log(`Mock Resend listening on ${mock.url}`);

  const shutdown = () => {
    void mock.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(
    "❌ Mock Resend failed:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
