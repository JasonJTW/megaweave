// node --test scripts/
import "./git-test-env.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCK_SH = new URL("./e2e-lock.sh", import.meta.url).pathname;
const ROOT = new URL("..", import.meta.url).pathname;

// A throwaway clone: the lock lives in its git common dir, away from this repo's real one
function repo() {
  const cwd = mkdtempSync(join(tmpdir(), "e2e-lock-"));
  execFileSync("git", ["init", "-q"], { cwd });
  return { cwd, lock: join(cwd, ".git", "megaweave-e2e.lock"), log: join(cwd, "events.log") };
}

/** Runs `e2e-lock.sh sh -c <script>`; resolves with the exit code and output. */
function locked(cwd, script) {
  return new Promise((resolve) => {
    const child = spawn("bash", [LOCK_SH, "sh", "-c", script], { cwd, env: { ...process.env, LOCK: LOCK_SH } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}

async function until(condition, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const events = (log) => readFileSync(log, "utf8").trim().split("\n");

describe("e2e-lock.sh", () => {
  it("runs a nested call at once instead of waiting for its own holder", async () => {
    const { cwd, lock } = repo();
    const started = Date.now();
    const result = await locked(cwd, 'bash "$LOCK" bash "$LOCK" echo nested');
    assert.equal(result.code, 0);
    assert.match(result.out, /nested/);
    assert.doesNotMatch(result.out, /Waiting/);
    assert.ok(Date.now() - started < 2_000, "a nested call waited for the lock");
    assert.equal(existsSync(lock), false, "the lock was not released");
  });

  // The pre-push hook's shape: `make e2e-up` and `make e2e` both take the lock inside one hold
  it("keeps the lock across nested setup and suite, so a competing stack change waits for both", async () => {
    const { cwd, lock, log } = repo();
    writeFileSync(log, "");
    const holder = locked(
      cwd,
      `bash "$LOCK" sh -c 'echo setup >> ${log}'; sleep 1; bash "$LOCK" sh -c 'echo suite >> ${log}'`,
    );
    await until(() => existsSync(join(lock, "pid")));
    const competitor = locked(cwd, `echo other >> ${log}`);

    const [first, second] = await Promise.all([holder, competitor]);
    assert.equal(first.code, 0);
    assert.equal(second.code, 0);
    assert.match(second.out, /Waiting for the E2E run/);
    assert.deepEqual(events(log), ["setup", "suite", "other"]);
    assert.equal(existsSync(lock), false);
  });

  it("passes on the command's exit code and releases the lock when it fails", async () => {
    const { cwd, lock } = repo();
    const result = await locked(cwd, "exit 3");
    assert.equal(result.code, 3);
    assert.equal(existsSync(lock), false);
  });

  it("takes over a lock left by a run that was killed", async () => {
    const { cwd, lock } = repo();
    mkdirSync(lock);
    // A pid no live process has
    writeFileSync(join(lock, "pid"), "999999\n");
    const result = await locked(cwd, "echo ran");
    assert.equal(result.code, 0);
    assert.match(result.out, /ran/);
  });
});

describe("Makefile E2E stack targets", () => {
  // GNU Make runs a recipe line that contains $(MAKE) even under -n, so a dry run of
  // e2e-reset once really ran `docker compose down -v` and deleted the E2E database
  it("leave docker alone under make -n", () => {
    const bin = mkdtempSync(join(tmpdir(), "fake-docker-"));
    const calls = join(bin, "calls.log");
    writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "$@" >> ${calls}\n`);
    chmodSync(join(bin, "docker"), 0o755);

    const out = execFileSync("make", ["-n", "e2e-up", "e2e-down", "e2e-reset"], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.match(out, /down -v/);
    assert.equal(existsSync(calls), false, `docker ran under make -n: ${existsSync(calls) && readFileSync(calls, "utf8")}`);
  });
});
