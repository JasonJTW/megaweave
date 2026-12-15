import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultTestDatabase } from "./connection";

describe("defaultTestDatabase", () => {
  const root = mkdtempSync(path.join(tmpdir(), "test-db-name-"));
  const checkout = (name: string, git: "dir" | "file" | "none") => {
    const dir = path.join(root, name);
    mkdirSync(dir);
    if (git === "dir") mkdirSync(path.join(dir, ".git"));
    if (git === "file")
      writeFileSync(path.join(dir, ".git"), "gitdir: /elsewhere\n");
    return dir;
  };

  it("keeps megaweave_test in the main checkout and a tree without .git", () => {
    expect(defaultTestDatabase(checkout("main", "dir"))).toBe("megaweave_test");
    expect(defaultTestDatabase(checkout("export", "none"))).toBe(
      "megaweave_test",
    );
  });

  it("gives each linked worktree its own database that globalSetup accepts", () => {
    const a = defaultTestDatabase(checkout("wt-a", "file"));
    const b = defaultTestDatabase(checkout("wt-b", "file"));
    expect(a).not.toBe(b);
    for (const name of [a, b]) expect(name).toMatch(/^[a-z0-9_]+_test$/);
    expect(defaultTestDatabase(path.join(root, "wt-a"))).toBe(a);
  });
});
