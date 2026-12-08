// server/src/workerRunner.test.ts
import { runWorkerService } from "./workerRunner";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";

describe("Worker Runner Lifecycle (Slice 3)", () => {
  let mockConnectRedis: jest.Mock;
  let mockDisconnectRedis: jest.Mock;
  let mockCloseDatabase: jest.Mock;
  let mockStartWorkers: jest.Mock;
  let mockStopWorkers: jest.Mock;
  let mockInitHotScoreCron: jest.Mock;
  let mockExitProcess: jest.Mock;

  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    process.env = dotenv.parse(
      fs.readFileSync(path.resolve(__dirname, "../.env.example")),
    );
    mockConnectRedis = jest.fn().mockResolvedValue(undefined);
    mockDisconnectRedis = jest.fn().mockResolvedValue(undefined);
    mockCloseDatabase = jest.fn().mockResolvedValue(undefined);
    mockStartWorkers = jest.fn().mockResolvedValue(undefined);
    mockStopWorkers = jest.fn().mockResolvedValue(undefined);
    mockInitHotScoreCron = jest.fn().mockResolvedValue(undefined);
    mockExitProcess = jest.fn();
  });

  it("should boot redis, workers, and cron schedule in order", async () => {
    const service = await runWorkerService({
      connectRedis: mockConnectRedis,
      disconnectRedis: mockDisconnectRedis,
      closeDatabase: mockCloseDatabase,
      startWorkers: mockStartWorkers,
      stopWorkers: mockStopWorkers,
      initHotScoreCron: mockInitHotScoreCron,
      exitProcess: mockExitProcess,
    });

    expect(mockConnectRedis).toHaveBeenCalledTimes(1);
    expect(mockStartWorkers).toHaveBeenCalledTimes(1);
    expect(mockInitHotScoreCron).toHaveBeenCalledTimes(1);
    expect(service.isRunning).toBe(true);
  });

  it("should handle graceful shutdown in sequence: workers -> redis -> db -> exit", async () => {
    const executionOrder: string[] = [];

    mockStopWorkers.mockImplementation(async () => {
      executionOrder.push("stopWorkers");
    });
    mockDisconnectRedis.mockImplementation(async () => {
      executionOrder.push("disconnectRedis");
    });
    mockCloseDatabase.mockImplementation(async () => {
      executionOrder.push("closeDatabase");
    });

    const service = await runWorkerService({
      connectRedis: mockConnectRedis,
      disconnectRedis: mockDisconnectRedis,
      closeDatabase: mockCloseDatabase,
      startWorkers: mockStartWorkers,
      stopWorkers: mockStopWorkers,
      initHotScoreCron: mockInitHotScoreCron,
      exitProcess: mockExitProcess,
    });

    await service.shutdown("SIGTERM");

    expect(executionOrder).toEqual([
      "stopWorkers",
      "disconnectRedis",
      "closeDatabase",
    ]);
    expect(mockExitProcess).toHaveBeenCalledWith(0);
    expect(service.isRunning).toBe(false);
  });

  it("should exit with code 1 if startup encounters an error", async () => {
    mockConnectRedis.mockRejectedValueOnce(
      new Error("Redis connection refused"),
    );

    await runWorkerService({
      connectRedis: mockConnectRedis,
      disconnectRedis: mockDisconnectRedis,
      closeDatabase: mockCloseDatabase,
      startWorkers: mockStartWorkers,
      stopWorkers: mockStopWorkers,
      initHotScoreCron: mockInitHotScoreCron,
      exitProcess: mockExitProcess,
    });

    expect(mockExitProcess).toHaveBeenCalledWith(1);
  });
  it("exits before connecting Redis or starting workers when configuration is invalid", async () => {
    delete process.env.DB_HOST;
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    const service = await runWorkerService({
      connectRedis: mockConnectRedis,
      startWorkers: mockStartWorkers,
      initHotScoreCron: mockInitHotScoreCron,
      exitProcess: mockExitProcess,
    });

    expect(mockExitProcess).toHaveBeenCalledWith(1);
    expect(mockConnectRedis).not.toHaveBeenCalled();
    expect(mockStartWorkers).not.toHaveBeenCalled();
    expect(mockInitHotScoreCron).not.toHaveBeenCalled();
    expect(service.isRunning).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("DB_HOST"));
  });
});
