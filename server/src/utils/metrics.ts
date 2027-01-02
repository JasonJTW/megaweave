//* metrics.ts
//* Numbers for Prometheus on the maintainer's homelab: is something getting worse? Why it did
//* is in the log (requestLog.ts). They are served on a port of their own that is never public,
//* because Caddy forwards every path of the API's.
//* Labels hold only fixed names (route templates, queues, statuses). An id or a full path would
//* start a new series per value and fill Prometheus.
import http from "http";
import type { Job, Queue, Worker } from "bullmq";
import type { NextFunction, Request, Response } from "express";
import client from "prom-client";
import { dbPoolUsage } from "./db";
import { withTimeout } from "./withTimeout";

const requestSeconds = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "Time to answer an API request",
  labelNames: ["method", "route", "status"],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});

const jobSeconds = new client.Histogram({
  name: "job_duration_seconds",
  help: "Time one attempt at a background job took",
  labelNames: ["queue", "result"],
  buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60],
});

//* A time, not a count: counts start at 0 with every deploy, and an hourly schedule may complete
//* once between two of them. The homelab's alert rules name each schedule and how often it runs
const scheduleCompleted = new client.Gauge({
  name: "schedule_last_completed_timestamp_seconds",
  help: "When a scheduled job last completed; absent until it does in this process",
  labelNames: ["schedule"],
});

new client.Gauge({
  name: "db_pool_connections",
  help: "Database connections of this process; `waiting` are requests that wait for one",
  labelNames: ["state"],
  collect() {
    for (const [state, count] of Object.entries(dbPoolUsage()))
      this.set({ state }, count);
  },
});

const segments = (path: string) => path.split("/").filter(Boolean);

//* Express knows the template of the route itself, not of the routers it is mounted in. A route
//* that matched proves that the start of the path is one of our fixed mount paths, except where
//* one holds an id in third place: /api/posts/:postId/like
function routeTemplate(req: Request, path: string): string {
  //* Also when it was refused before routing, by a rate limit for example
  if (!req.route) return "unmatched";
  const route = segments(String((req.route as { path: unknown }).path));
  const mount = segments(path.toLowerCase());
  mount.length -= Math.min(mount.length, route.length);
  if (mount.length > 3) mount[2] = ":id";
  return `/${[...mount, ...route].join("/")}`;
}

/** Express middleware; mount it on the app itself and first, so refused requests count too. */
export function measureRequest(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  //* Routers shorten this later. Not originalUrl: that may start with a host the caller made up
  const { path } = req;
  const stop = requestSeconds.startTimer({ method: req.method });
  res.once("close", () =>
    stop({
      route: routeTemplate(req, path),
      status: res.writableFinished ? res.statusCode : "aborted",
    }),
  );
  next();
}

export function measureJobs(worker: Worker): void {
  const record = (result: string) => (job: Job | undefined) => {
    if (job?.processedOn)
      jobSeconds.observe(
        { queue: worker.name, result },
        (Date.now() - job.processedOn) / 1000,
      );
  };
  worker.on("completed", record("completed"));
  worker.on("completed", (job: Job) => {
    //* The id of its job scheduler; a job that was added by hand or at startup has none
    if (job.repeatJobKey)
      scheduleCompleted.set({ schedule: job.repeatJobKey }, Date.now() / 1000);
  });
  worker.on("failed", record("failed"));
}

//* Reported by the API, so the numbers are there when the worker is not
function reportQueues(queues: Queue[]): void {
  //* One at a time: without Redis a count never returns, and every scrape would leave one behind
  let counting: Promise<Record<string, number>[]> | null = null;
  new client.Gauge({
    name: "queue_jobs",
    help: "Jobs in each queue by state; failed ones stay until the queue drops them",
    labelNames: ["queue", "state"],
    async collect() {
      this.reset();
      counting ??= Promise.all(
        queues.map((queue) =>
          queue.getJobCounts("waiting", "active", "delayed", "failed"),
        ),
      ).finally(() => (counting = null));
      try {
        const counts = await withTimeout(counting, 3000);
        counts.forEach((states, i) => {
          for (const [state, count] of Object.entries(states))
            this.set({ queue: queues[i].name, state }, count);
        });
      } catch (error) {
        //* The other numbers must still arrive
        console.error("[metrics] Could not count jobs:", error);
      }
    },
  });
}

/**
 * Serves GET /metrics on METRICS_PORT; does nothing when that is unset. Never keeps the process
 * alive. Pass the queues in one process only.
 */
export function startMetricsServer(queues: Queue[] = []): http.Server | null {
  const port = process.env.METRICS_PORT;
  if (!port) return null;
  client.collectDefaultMetrics();
  if (queues.length > 0) reportQueues(queues);

  const server = http.createServer((req, res) => {
    if (req.url !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    client.register.metrics().then(
      (body) =>
        res
          .writeHead(200, { "Content-Type": client.register.contentType })
          .end(body),
      (error) => {
        console.error("[metrics] Could not collect:", error);
        res.writeHead(500).end();
      },
    );
  });
  server.on("error", (error) =>
    console.error("[metrics] Server error:", error.message),
  );
  server.listen(Number(port));
  server.unref();
  return server;
}
