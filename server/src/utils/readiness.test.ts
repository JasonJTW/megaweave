import type { Express } from "express";
import { request } from "../testUtils/testApi";
import { emailQueue } from "../queue/queues";
import dbPool from "./db";
import { cacheRedisClient, vectorRedisClient } from "./redis";
import { unreachableDependencies } from "./readiness";

jest.mock("./db");
jest.mock("./redis", () => ({
  ...jest.requireActual("./redis"),
  cacheRedisClient: {
    isOpen: true,
    isReady: true,
    ping: jest.fn(),
    sendCommand: jest.fn(() => new Promise(() => {})),
  },
  vectorRedisClient: { isReady: true, ping: jest.fn() },
}));
jest.mock("../queue/queues", () => ({
  ...jest.requireActual("../queue/queues"),
  emailQueue: { getJobCounts: jest.fn() },
}));

//* Probes are shared between checks, so one that hangs must end with its test
const hanging: (() => void)[] = [];
function hang(): never {
  return new Promise((resolve) =>
    hanging.push(() => resolve(undefined)),
  ) as never;
}

afterEach(async () => {
  hanging.splice(0).forEach((end) => end());
  await new Promise(setImmediate);
});

beforeEach(() => {
  jest.mocked(dbPool.query).mockResolvedValue([[], []] as never);
  Object.assign(vectorRedisClient, { isReady: true });
  jest.mocked(cacheRedisClient.ping).mockResolvedValue("PONG");
  jest.mocked(vectorRedisClient.ping).mockResolvedValue("PONG");
  jest.mocked(emailQueue.getJobCounts).mockResolvedValue({ waiting: 0 });
});

it("names nothing when everything answers", async () => {
  expect(await unreachableDependencies()).toEqual([]);
});

it("names each part that fails, or does not answer at all", async () => {
  jest.mocked(dbPool.query).mockRejectedValue(new Error("ECONNREFUSED"));
  Object.assign(vectorRedisClient, { isReady: false });
  jest.mocked(emailQueue.getJobCounts).mockReturnValue(hang());

  expect(await unreachableDependencies()).toEqual([
    "database",
    "redis-queue",
    "redis-vector",
  ]);
}, 10_000);

it("does not blame one Redis server for another that hangs", async () => {
  jest.mocked(cacheRedisClient.ping).mockReturnValue(hang());

  expect(await unreachableDependencies()).toEqual(["redis-cache"]);
}, 10_000);

it("does not pile up probes while something hangs", async () => {
  jest.mocked(dbPool.query).mockClear().mockReturnValue(hang());

  const checks = [unreachableDependencies(), unreachableDependencies()];
  expect(await Promise.all(checks)).toEqual([["database"], ["database"]]);
  expect(dbPool.query).toHaveBeenCalledTimes(1);

  hanging.splice(0).forEach((end) => end());
  expect(await unreachableDependencies()).toEqual([]);
  await unreachableDependencies();
  expect(dbPool.query).toHaveBeenCalledTimes(2);
}, 10_000);

describe("/ready", () => {
  let app: Express;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID ??= "test-client-id"; // signin.ts checks it on import
    process.env.ENABLE_RATE_LIMIT_TEST = "true";
    const { createApp } = await import("../app");
    app = createApp({ corsOrigins: [], enableHttps: false });
  });

  afterAll(() => {
    delete process.env.ENABLE_RATE_LIMIT_TEST;
  });

  it("answers 503 without saying what is down", async () => {
    const ready = await request(app).get("/ready");
    expect([ready.status, ready.body]).toEqual([200, { status: "OK" }]);

    jest.mocked(dbPool.query).mockRejectedValue(new Error("ECONNREFUSED"));
    const down = await request(app).get("/ready");
    expect(down.status).toBe(503);
    expect(down.body).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(JSON.stringify(down.body)).not.toMatch(/database/i);
  });

  it("still answers when the cache hangs, which the rate limits wait for", async () => {
    jest.mocked(cacheRedisClient.ping).mockReturnValue(hang());

    expect((await request(app).get("/ready")).status).toBe(503);
    //* The limiter of every other route is what would have hung
    expect(cacheRedisClient.sendCommand).not.toHaveBeenCalled();
  }, 10_000);

  it("limits how often one address may ask", async () => {
    let status = 0;
    for (let i = 0; i < 61 && status !== 429; i++)
      status = (await request(app).get("/ready")).status;
    expect(status).toBe(429);
  }, 60_000);
});
