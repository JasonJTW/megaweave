import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const CLIENT = path.join(__dirname, "..");

/**
 * Runs the after-build hook that sentryBuildOptions gives `next build`, with a stand-in for sentry-cli, and
 * returns the Sentry commands it tried. The token and URL are fake, so nothing leaves the machine.
 */
function sentryCommands(sentryEnabled: string): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "sentry-build-"));
  try {
    const log = path.join(dir, "commands.log");
    const cli = path.join(dir, "sentry-cli");
    // The plugin asks `info` which server it talks to; any but sentry.io turns its telemetry off
    writeFileSync(
      cli,
      `#!/bin/sh\necho "$@" >> "${log}"\necho "Sentry Server: http://127.0.0.1:9"\n`,
    );
    chmodSync(cli, 0o755);
    const distDir = path.join(dir, "dist");
    mkdirSync(path.join(distDir, "static/chunks"), { recursive: true });
    mkdirSync(path.join(distDir, "server"));
    for (const name of ["static/chunks/a.js", "server/b.js"]) {
      writeFileSync(
        path.join(distDir, name),
        `console.log(1);\n//# sourceMappingURL=${path.basename(name)}.map\n`,
      );
      writeFileSync(
        path.join(distDir, `${name}.map`),
        '{"version":3,"sources":[],"names":[],"mappings":""}',
      );
    }
    execFileSync(
      process.execPath,
      [
        "--require",
        "tsx/cjs",
        "-e",
        `(async () => {
          const { withSentryConfig } = require("@sentry/nextjs");
          const { sentryBuildOptions } = require("./lib/sentryBuildOptions.ts");
          const config = withSentryConfig({}, sentryBuildOptions);
          await config.compiler.runAfterProductionCompile({
            distDir: ${JSON.stringify(distDir)},
            projectDir: process.cwd(),
          });
        })()`,
      ],
      {
        cwd: CLIENT,
        stdio: "pipe",
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          TURBOPACK: "1",
          NEXT_PUBLIC_SENTRY_ENABLED: sentryEnabled,
          SENTRY_AUTH_TOKEN: "fake",
          SENTRY_URL: "http://127.0.0.1:9",
          SENTRY_RELEASE: "test-release",
          SENTRY_BINARY_PATH: cli,
        },
      },
    );
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a build with Sentry off runs no Sentry command", () => {
  assert.deepEqual(sentryCommands("false"), []);
});

test("a production build uploads source maps and records the release", () => {
  const commands = sentryCommands("").join("\n");
  assert.match(commands, /releases new/);
  assert.match(commands, /releases set-commits/);
  assert.match(commands, /sourcemaps upload/);
});
