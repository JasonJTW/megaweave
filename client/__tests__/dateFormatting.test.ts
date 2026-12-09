import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLIENT_ROOT = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe("client date and number formatting", () => {
  it("uses next-intl instead of browser-local formatting outside the calendar", () => {
    const findings = ["app", "components", "hooks", "lib"].flatMap((dir) =>
      sourceFiles(path.join(CLIENT_ROOT, dir)).flatMap((file) => {
        const relative = path
          .relative(CLIENT_ROOT, file)
          .split(path.sep)
          .join("/");
        // react-day-picker owns these labels; callers pass APP_TIME_ZONE to the calendar.
        if (relative === "components/ui/calendar.tsx") return [];
        return fs
          .readFileSync(file, "utf8")
          .split("\n")
          .flatMap((line, index) =>
            /\btoLocale(?:DateString|TimeString|String)\s*\(/.test(line)
              ? [`${relative}:${index + 1}: ${line.trim()}`]
              : [],
          );
      }),
    );
    assert.deepEqual(
      findings,
      [],
      "Use formatter.dateTime or formatter.number",
    );
  });
});
