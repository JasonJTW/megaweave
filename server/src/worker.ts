// server/src/worker.ts
// Standalone Worker Process Entry Point
import dotenv from "dotenv";
dotenv.config();

import { assertEnvAtBoot } from "./utils/env";

async function main() {
  if (!assertEnvAtBoot("worker")) return;
  const { runWorkerService } = await import("./workerRunner");
  const service = await runWorkerService();

  process.on("SIGTERM", () => service.shutdown("SIGTERM"));
  process.on("SIGINT", () => service.shutdown("SIGINT"));
}

main();
