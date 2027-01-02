import { EventEmitter, once } from "events";
import http from "http";
import type { AddressInfo } from "net";
import type { Queue, Worker } from "bullmq";
import express, { Router } from "express";
import client from "prom-client";
import { request } from "../testUtils/testApi";
import { measureJobs, measureRequest, startMetricsServer } from "./metrics";

const servers: { close(): unknown }[] = [];

async function scrape(queues: Queue[] = []) {
  process.env.METRICS_PORT = "0";
  const server = startMetricsServer(queues)!;
  servers.push(server);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return (path = "/metrics") =>
    fetch(`http://127.0.0.1:${port}${path}`).then(async (res) => ({
      status: res.status,
      body: await res.text(),
    }));
}

//* Default metrics can be registered once per process
beforeAll(() => {
  jest.spyOn(client, "collectDefaultMetrics").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.METRICS_PORT;
  servers.splice(0).forEach((server) => server.close());
  client.register.removeSingleMetric("queue_jobs");
});

it("does not listen without a port", () => {
  expect(startMetricsServer()).toBeNull();
});

it("counts a request under its route, never under the ids in its path", async () => {
  const likes = Router({ mergeParams: true });
  likes.put("/", (_req, res) => res.sendStatus(200));
  const posts = Router();
  posts.get("/", (_req, res) => res.json([]));
  posts.get("/:id", (_req, _res, next) => next(new Error("broken")));
  posts.use("/:postId/like", likes);
  const stats = Router();
  stats.get("/:id", (_req, res) => res.json({}));

  const app = express();
  app.use(measureRequest);
  app.use("/api/posts", posts);
  app.use("/api/user/stats", stats);
  //* Errors leave the routers, and with them the mount path, before they are answered
  app.use(((_error, _req, res, _next) =>
    res.sendStatus(500)) as express.ErrorRequestHandler);

  await request(app).get("/api/posts?token=secret-query");
  await request(app).get("/API/Posts/secret-post");
  await request(app).put("/api/posts/secret-like/like");
  await request(app).get("/api/user/stats/secret-user/");
  await request(app).get("/api/secret-unknown");

  const { body } = await (await scrape())();
  const series = (labels: string) =>
    `http_request_duration_seconds_count{${labels}} 1`;
  expect(body).toContain(
    series('method="GET",route="/api/posts",status="200"'),
  );
  expect(body).toContain(
    series('method="GET",route="/api/posts/:id",status="500"'),
  );
  expect(body).toContain(
    series('method="PUT",route="/api/posts/:id/like",status="200"'),
  );
  expect(body).toContain(
    series('method="GET",route="/api/user/stats/:id",status="200"'),
  );
  expect(body).toContain(series('method="GET",route="unmatched",status="404"'));
  expect(body).not.toContain("secret");
});

it("ignores a host the caller puts in the request line", async () => {
  const app = express();
  app.use(measureRequest);
  app.use(
    "/api/hosts",
    Router().get("/", (_req, res) => res.sendStatus(200)),
  );
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  for (const host of ["made-up-1.test", "made-up-2.test"]) {
    const req = http.get({
      host: "127.0.0.1",
      port,
      path: `http://${host}/api/hosts`,
    });
    const [res] = (await once(req, "response")) as [http.IncomingMessage];
    res.resume();
    await once(res, "close");
    expect(res.statusCode).toBe(200);
  }

  const { body } = await (await scrape())();
  expect(body).toContain(
    'http_request_duration_seconds_count{method="GET",route="/api/hosts",status="200"} 2',
  );
  expect(body).not.toContain("made-up");
});

it("measures how long jobs ran, by queue and result", async () => {
  const worker = Object.assign(new EventEmitter(), { name: "email" });
  measureJobs(worker as unknown as Worker);
  worker.emit("completed", { processedOn: Date.now() - 2000 });
  worker.emit("failed", { processedOn: Date.now() });
  worker.emit("failed", undefined);

  const { body } = await (await scrape())();
  expect(body).toContain(
    'job_duration_seconds_bucket{le="1",queue="email",result="completed"} 0',
  );
  expect(body).toContain(
    'job_duration_seconds_count{queue="email",result="completed"} 1',
  );
  expect(body).toContain(
    'job_duration_seconds_count{queue="email",result="failed"} 1',
  );
});

it("tells when each schedule last completed", async () => {
  const worker = Object.assign(new EventEmitter(), { name: "hot-score" });
  measureJobs(worker as unknown as Worker);
  const startedAt = Date.now() / 1000;
  worker.emit("completed", { repeatJobKey: "cron-hot-score" });
  worker.emit("completed", { name: "added-by-hand" });
  worker.emit("failed", { repeatJobKey: "cron-broken" });

  const { body } = await (await scrape())();
  const series = [
    ...body.matchAll(
      /^schedule_last_completed_timestamp_seconds\{(.*)\} (.*)$/gm,
    ),
  ];
  expect(series.map(([, labels]) => labels)).toEqual([
    'schedule="cron-hot-score"',
  ]);
  expect(Number(series[0][2])).toBeGreaterThanOrEqual(startedAt);
});

it("serves the queue counts and nothing but /metrics", async () => {
  const get = await scrape([
    {
      name: "delivery-refund",
      getJobCounts: () => Promise.resolve({ waiting: 3, failed: 1 }),
    } as unknown as Queue,
  ]);

  expect((await get()).body).toContain(
    'queue_jobs{queue="delivery-refund",state="waiting"} 3',
  );
  expect((await get("/")).status).toBe(404);
});

it("still serves the rest when Redis does not answer, and asks it only once", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  const getJobCounts = jest.fn(() => new Promise(() => {}));
  const get = await scrape([
    { name: "email", getJobCounts } as unknown as Queue,
  ]);

  await get();
  const { status, body } = await get();
  expect(status).toBe(200);
  expect(body).toContain('db_pool_connections{state="waiting"} 0');
  expect(body).not.toContain("queue_jobs{");
  expect(getJobCounts).toHaveBeenCalledTimes(1);
}, 15_000);
