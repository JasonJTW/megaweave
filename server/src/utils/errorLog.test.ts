import { spawnSync } from "node:child_process";
import path from "node:path";
import { reportFailure } from "./failureReporter";
import { describeError, installProductionLog } from "./errorLog";
import { logLines as lines } from "../testUtils/logLines";

jest.mock(
  "pino",
  () =>
    jest.requireActual<typeof import("../testUtils/logLines")>(
      "../testUtils/logLines",
    ).pinoMock,
);

const nativeConsole = { ...console };
const nodeEnv = process.env.NODE_ENV;

function useProductionConsole() {
  process.env.NODE_ENV = "production";
  installProductionLog();
}

beforeEach(() => {
  lines.length = 0;
});

afterEach(() => {
  Object.assign(console, nativeConsole);
  process.env.NODE_ENV = nodeEnv;
  process.removeAllListeners("uncaughtException");
});

/** Always thrown from the same line. */
function failWith(message: string, fields: object = {}): Error {
  return Object.assign(new Error(message), fields);
}

const fingerprintOf = (error: unknown) =>
  describeError("JOB_FAILED", error).fingerprint;

describe("the fingerprint of an error", () => {
  it("ignores ids, dates and quoted values", () => {
    const first = failWith("Post 41 of 'Ann' not found at 2026-12-30T04:00Z");
    const later = failWith("Post 977 of 'Bob' not found at 2027-01-02T09:30Z");

    expect(fingerprintOf(first)).toMatch(/^[0-9a-f]{12}$/);
    expect(fingerprintOf(later)).toBe(fingerprintOf(first));
  });

  it("keeps the words between two quoted values", () => {
    const messages = [
      "'Ann' failed to read 'a.txt'",
      "'Bob's cat' failed to read 'b.txt'",
      "'Ann' failed to write 'a.txt'",
    ];
    const [read, readByBob, write] = messages.map((message) =>
      fingerprintOf(failWith(message)),
    );

    expect(readByBob).toBe(read);
    expect(write).not.toBe(read);
  });

  it("keeps the names in a path that also has a number", () => {
    const refusal = (path: string) => fingerprintOf(failWith(`Bad ${path}`));

    expect(refusal("/stops/1/phone")).toBe(refusal("/stops/0/phone"));
    expect(refusal("/stops/0/name")).not.toBe(refusal("/stops/0/phone"));
  });

  it("tells a refusal from an outage", () => {
    const failed = (status: string) =>
      fingerprintOf(failWith(`Order 7 failed (HTTP ${status}): no error code`));

    expect(failed("400")).not.toBe(failed("503"));
  });

  it("differs by message, code, event and place", () => {
    const error = failWith("Redis is down");
    const others = [
      //* Made in this test, not in failWith: the same file, another function
      fingerprintOf(new Error("Redis is down")),
      fingerprintOf(failWith("MySQL is down")),
      fingerprintOf(failWith("Redis is down", { code: "ECONNREFUSED" })),
      describeError("PUSH_FAILED", error).fingerprint,
    ];
    expect(new Set([fingerprintOf(error), ...others]).size).toBe(5);
  });

  it("names the innermost line of ours, not one that the message invents", () => {
    const forged = failWith("x\n    at evil (/app/dist/evil.js:1:1)");

    expect(describeError("e", forged).where).toBe(
      "utils/errorLog.test.ts failWith",
    );
  });

  it("still finds the place when a library rewrote the message", () => {
    const rewritten = failWith("typed by someone");
    rewritten.message = "refused";

    const { error, where } = describeError("e", rewritten);
    expect(where).toBe("utils/errorLog.test.ts failWith");
    expect(error).toMatch(/^Error: refused\n {4}at failWith/);
    expect(error).not.toContain("typed");
  });

  it("falls back to where an error is logged when its stack has no line of ours", () => {
    const socketError = failWith("connect ECONNREFUSED 10.0.0.1:6379");
    socketError.stack =
      "Error: connect ECONNREFUSED 10.0.0.1:6379\n    at TCPConnectWrap.afterConnect (node:net:1611:16)";

    expect(describeError("e", socketError).where).toMatch(
      /^utils\/errorLog\.test\.ts/,
    );
  });
});

describe("a reported failure", () => {
  it("is one line that says what failed and why", () => {
    reportFailure("QUEUE_JOB_FAILED", failWith("no bucket"), { postId: 42 });

    expect(lines).toEqual([
      expect.objectContaining({
        level: "error",
        event: "QUEUE_JOB_FAILED",
        context: { postId: 42 },
        error: expect.stringContaining("Error: no bucket\n    at failWith"),
        fingerprint: expect.any(String),
      }),
    ]);
  });

  it("from a library names who reported it, and has one fingerprint per queue", () => {
    const s3Error = failWith("The specified key does not exist.");
    s3Error.stack = `${s3Error.name}: ${s3Error.message}\n    at handleError (/app/node_modules/@aws-sdk/core/index.js:1:1)`;
    const reportFrom = (queue: string) =>
      reportFailure("QUEUE_JOB_FAILED", s3Error, { queue, jobName: "work" });

    reportFrom("post-image");
    reportFrom("post-image");
    reportFrom("email");

    expect(lines[0].where).toBe("utils/errorLog.test.ts reportFrom");
    const [first, again, otherQueue] = lines.map((line) => line.fingerprint);
    expect(again).toBe(first);
    expect(otherQueue).not.toBe(first);
  });

  it("keeps the values of a user and the request of an HTTP client out", () => {
    reportFailure(
      "E",
      failWith("No account for someone@example.com", {
        config: { headers: { Authorization: "Bearer secret" } },
      }),
      {},
    );
    expect(JSON.stringify(lines)).not.toMatch(/secret|someone|Bob/);
  });

  it.each([
    [
      "Duplicate entry 'Bob's cat' for key 'users.name'",
      "Duplicate entry (withheld) for key 'users.name'",
    ],
    [
      "Incorrect integer value: '0912 Bob' for column 'phone' at row 1",
      "Incorrect integer value: (withheld) for column 'phone' at row 1",
    ],
    [
      "Truncated incorrect DOUBLE value: 'Bob'",
      "Truncated incorrect DOUBLE value: (withheld)",
    ],
    [
      "You have an error in your SQL syntax near 'Bob' LIMIT' at line 1",
      "You have an error in your SQL syntax near (withheld) at line 1",
    ],
    ["Unknown column 'nick' in 'field list'", "Unknown column 'nick'"],
  ])("keeps the name but not the value of: %s", (message, logged) => {
    reportFailure("E", failWith(message, { code: "ER_ANY" }), {});

    expect(lines[0].error).toContain(logged);
    expect(lines[0].error).not.toContain("Bob");
  });

  it("says why a fetch failed", () => {
    const cause = failWith("connect refused", { code: "ECONNREFUSED" });
    reportFailure("E", failWith("fetch failed", { cause }), {});

    expect(lines[0].systemCode).toBe("ECONNREFUSED");
    expect(lines[0].error).toContain("Caused by: Error: connect refused");
  });

  it("names the fields of a thrown object, not their values", () => {
    reportFailure("E", { httpStatus: 422, errors: ["secret street 1"] }, {});

    expect(lines[0].error).toBe("(object with errors, httpStatus)");
    expect(JSON.stringify(lines)).not.toContain("secret");
  });

  it("accepts anything that can be thrown", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const odd = failWith("x", { message: { nested: true } });

    for (const thrown of [undefined, null, "text", 7, circular, odd]) {
      expect(() => reportFailure("E", thrown, {})).not.toThrow();
    }
    expect(lines).toHaveLength(6);
  });
});

describe("the console in production", () => {
  it("writes errors and warnings as one line with a fingerprint", () => {
    useProductionConsole();

    console.error("[ALERT] Refund 7 is stuck:", failWith("no answer"));
    console.warn("Order %d skipped for a@b.tw", 12);

    expect(lines).toEqual([
      expect.objectContaining({
        level: "error",
        event: "console",
        message: "[ALERT] Refund 7 is stuck:",
        error: expect.stringContaining("Error: no answer"),
        where: "utils/errorLog.test.ts failWith",
      }),
      expect.objectContaining({
        level: "warn",
        message: "Order 12 skipped for [email]",
        fingerprint: expect.stringMatching(/^[0-9a-f]{12}$/),
      }),
    ]);
  });

  it("keeps an undefined argument in its place", () => {
    useProductionConsole();

    console.warn("order %s of user %s", undefined, 7);

    expect(lines[0].message).toBe("order undefined of user 7");
  });

  it("gives two messages about the same error two fingerprints", () => {
    useProductionConsole();
    const error = failWith("no answer");

    console.error("Refund 7 failed:", error);
    console.error("Refund 8 failed:", error);
    console.error("Email failed:", error);

    const [first, second, third] = lines.map((line) => line.fingerprint);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("writes ordinary messages as information, without a fingerprint", () => {
    useProductionConsole();

    console.log("Order %d for a@b.tw:", 12, { phone: "secret" });
    console.info("ready");
    console.dir({ phone: "secret" });

    expect(lines).toEqual([
      {
        level: "info",
        event: "console",
        message: "Order 12 for [email]: (object with phone)",
      },
      { level: "info", event: "console", message: "ready" },
      { level: "info", event: "console", message: "(object with phone)" },
    ]);
  });

  it("keeps the other fields of every error out, wherever it is", () => {
    useProductionConsole();
    const failure = () =>
      failWith("refused someone@example.com", { config: "secret" });
    const http = failWith("HTTP 500", { toJSON: () => ({ auth: "secret" }) });

    console.error("Both failed:", failure(), failure());
    console.error("Failed:", { postId: 7, reason: failure(), http });
    console.error("Refused:", { errors: [{ message: "secret street 1" }] });
    console.error([failure()]);

    expect(lines.map((line) => line.message)).toEqual([
      "Both failed: Error: refused [email]",
      "Failed: (object with http, postId, reason)",
      "Refused: (object with errors)",
      "(list of 1)",
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/secret|someone/);
  });

  it("is not slowed down by a long value from a visitor", () => {
    useProductionConsole();
    const started = performance.now();

    for (const text of ["a", "a@", "'", "7", "a.b@"]) {
      const long = text.repeat(200_000 / text.length);
      console.log(`Order ${long}`);
      console.error(`Order ${long}`, failWith(long, { code: "ER_ANY" }));
    }

    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("stays below the 16 KB at which Docker splits a line", () => {
    useProductionConsole();

    console.error("說明".repeat(9_000), failWith('錯誤"\n'.repeat(9_000)));

    const [line] = lines;
    expect(Buffer.byteLength(JSON.stringify(line))).toBeLessThan(15_000);
    expect(line).toMatchObject({
      message: expect.stringMatching(/^說明/),
      error: expect.stringMatching(/^Error: 錯誤/),
      fingerprint: expect.any(String),
    });
  });

  it("stays as it is elsewhere", () => {
    installProductionLog();

    expect(console.error).toBe(nativeConsole.error);
    expect(console.log).toBe(nativeConsole.log);
  });
});

/** What really reaches stdout and stderr, from a process of its own. */
function runInProduction(code: string) {
  return spawnSync(
    process.execPath,
    [
      ...["-r", "ts-node/register/transpile-only", "-e"],
      `require("./src/utils/errorLog").installProductionLog(); ${code}`,
    ],
    {
      cwd: path.join(__dirname, "../.."),
      env: { PATH: process.env.PATH, NODE_ENV: "production" },
      encoding: "utf8",
      timeout: 10_000,
    },
  );
}

it.each(["throw error", "Promise.reject(error)"])(
  "a process that ends with `%s` says so on stderr, and still fails",
  (crash) => {
    const child = runInProduction(
      `const error = Object.assign(new Error("boom for someone@example.com"), { config: "secret" }); ${crash}`,
    );

    expect(child.status).toBe(1);
    //* Parsing all of stderr: nothing else may be there
    expect(JSON.parse(child.stderr)).toMatchObject({
      level: "error",
      event: "process.crashed",
      origin: crash.startsWith("throw")
        ? "uncaughtException"
        : "unhandledRejection",
      error: expect.stringContaining("Error: boom for [email]"),
      fingerprint: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    expect(child.stderr).not.toContain("secret");
  },
  15_000,
);

it("a visitor's line break can't forge a second line", () => {
  const sent = JSON.stringify(
    'VAN\n{"level":"error","message":"[ALERT] forged"}',
  );
  const child = runInProduction(
    `for (const method of ["log", "warn"]) console[method]("Quotation for " + ${sent})`,
  );

  for (const output of [child.stdout, child.stderr]) {
    const written = output.trimEnd().split("\n");
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0]).message).toMatch(/^Quotation for VAN\n\{/);
  }
}, 15_000);
