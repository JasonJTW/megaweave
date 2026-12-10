import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { BenchmarkSafetyError } from "./errors";
import {
  DEFAULT_BENCHMARK_ENV_FILE,
  loadBenchmarkEnvironment,
  resolveBenchmarkEnvironmentFile,
} from "./environmentFile";

const serverRoot = resolve(__dirname, "../..");

describe("benchmark environment file selection", () => {
  it("defaults to the committed local file when nothing is selected", () => {
    expect(resolveBenchmarkEnvironmentFile({})).toEqual({
      path: resolve(serverRoot, DEFAULT_BENCHMARK_ENV_FILE),
      label: DEFAULT_BENCHMARK_ENV_FILE,
    });
  });

  it("resolves a selected file relative to server/", () => {
    expect(
      resolveBenchmarkEnvironmentFile({
        BENCHMARK_ENV_FILE: "benchmark.aws.env",
      }),
    ).toEqual({
      path: resolve(serverRoot, "benchmark.aws.env"),
      label: "benchmark.aws.env",
    });
  });

  it("accepts an absolute path outside server/ and labels it as such", async () => {
    const directory = await mkdtemp(join(tmpdir(), "megaweave-env-file-"));
    const path = join(directory, "benchmark.s1.env");
    await writeFile(path, "DB_HOST=10.0.0.1\n", "utf8");

    try {
      expect(
        resolveBenchmarkEnvironmentFile({ BENCHMARK_ENV_FILE: path }),
      ).toEqual({ path, label: path });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses a file that does not exist", () => {
    expect(() =>
      resolveBenchmarkEnvironmentFile({
        BENCHMARK_ENV_FILE: "benchmark.missing.env",
      }),
    ).toThrow(BenchmarkSafetyError);
  });

  // npm script 的 ${BENCHMARK_ENV_FILE:-benchmark.env} 對空值也會退回預設，兩處必須一致
  it("treats an empty selection as no selection, like the npm scripts do", () => {
    expect(resolveBenchmarkEnvironmentFile({ BENCHMARK_ENV_FILE: "" })).toEqual(
      {
        path: resolve(serverRoot, DEFAULT_BENCHMARK_ENV_FILE),
        label: DEFAULT_BENCHMARK_ENV_FILE,
      },
    );
  });

  it("refuses a whitespace-only selection, like the npm scripts do", () => {
    expect(() =>
      resolveBenchmarkEnvironmentFile({ BENCHMARK_ENV_FILE: "  " }),
    ).toThrow(BenchmarkSafetyError);
  });
});

describe("benchmark environment loading", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "benchmark-env-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("lets the file win and keeps shell values the file does not list", async () => {
    const path = join(dir, "benchmark.aws.env");
    await writeFile(path, "DB_HOST=s1-mysql\nDB_PORT=3306\n");

    const loaded = loadBenchmarkEnvironment({
      BENCHMARK_ENV_FILE: path,
      DB_HOST: "127.0.0.1",
      DB_USER: "benchmark",
      DB_PASSWORD: "from-shell",
    });

    expect(loaded).toMatchObject({
      DB_HOST: "s1-mysql",
      DB_PORT: "3306",
      DB_USER: "benchmark",
      DB_PASSWORD: "from-shell",
    });
  });

  it("refuses a missing file before reading anything", () => {
    expect(() =>
      loadBenchmarkEnvironment({
        BENCHMARK_ENV_FILE: join(dir, "missing.env"),
      }),
    ).toThrow(BenchmarkSafetyError);
  });
});
