import { request } from "../testUtils/testApi";
import { emailQueue } from "../queue/queues";
import dbPool from "./db";
import { cacheRedisClient, vectorRedisClient } from "./redis";
import { unreachableDependencies } from "./readiness";

jest.mock("./db");
jest.mock("./redis", () => ({
  ...jest.requireActual("./redis"),
  cacheRedisClient: { isReady: true, ping: jest.fn() },
  vectorRedisClient: { isReady: true, ping: jest.fn() },
}));
jest.mock("../queue/queues", () => ({
  ...jest.requireActual("../queue/queues"),
  emailQueue: { getJobCounts: jest.fn() },
}));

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
  jest
    .mocked(emailQueue.getJobCounts)
    .mockReturnValue(new Promise(() => {}) as never);

  expect(await unreachableDependencies()).toEqual([
    "database",
    "redis-queue",
    "redis-vector",
  ]);
}, 10_000);

it("does not blame one Redis server for another that hangs", async () => {
  jest
    .mocked(cacheRedisClient.ping)
    .mockReturnValue(new Promise(() => {}) as never);

  expect(await unreachableDependencies()).toEqual(["redis-cache"]);
}, 10_000);

it("answers /ready with 503, without saying what is down", async () => {
  process.env.GOOGLE_CLIENT_ID ??= "test-client-id"; // signin.ts checks it on import
  const { createApp } = await import("../app");
  const app = createApp({ corsOrigins: [], enableHttps: false });

  const ready = await request(app).get("/ready");
  expect([ready.status, ready.body]).toEqual([200, { status: "OK" }]);

  jest.mocked(dbPool.query).mockRejectedValue(new Error("ECONNREFUSED"));
  const down = await request(app).get("/ready");
  expect(down.status).toBe(503);
  expect(down.body).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(JSON.stringify(down.body)).not.toMatch(/database/i);
});
