// server/src/worker.ts
// Standalone Worker Process Entry Point
import dotenv from "dotenv";
dotenv.config();

import { installProductionLog } from "./utils/errorLog";
installProductionLog();

import { assertEnvAtBoot } from "./utils/env";

async function main() {
  if (!assertEnvAtBoot("worker")) return;
  const { runWorkerService } = await import("./workerRunner");
  const { startMetricsServer } = await import("./utils/metrics");
  const service = await runWorkerService();
  startMetricsServer();

  process.on("SIGTERM", () => void service.shutdown("SIGTERM"));
  process.on("SIGINT", () => void service.shutdown("SIGINT"));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
