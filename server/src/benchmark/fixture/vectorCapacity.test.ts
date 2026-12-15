// server/src/benchmark/fixture/vectorCapacity.test.ts

import { BenchmarkSafetyError } from "../errors";
import {
  HASH_DOC_OVERHEAD_BYTES,
  HNSW_DOC_OVERHEAD_BYTES,
  VECTOR_BYTES,
  VECTOR_MEMORY_USABLE_FRACTION,
  assertVectorCapacity,
  estimateVectorMemoryBytes,
} from "./vectorCapacity";

const counts = (posts: number, users: number) => ({
  redisPostVectors: posts,
  userInterestVectors: users,
});

function stubVectorRedis(maxmemory: string | undefined) {
  return {
    configGet: jest.fn(async (): Promise<Record<string, string>> =>
      maxmemory === undefined ? {} : { maxmemory },
    ),
  };
}

describe("estimateVectorMemoryBytes", () => {
  it("counts an indexed hash copy and a graph copy for every post vector", () => {
    expect(estimateVectorMemoryBytes(counts(1, 0))).toBe(
      VECTOR_BYTES * 2 + HASH_DOC_OVERHEAD_BYTES + HNSW_DOC_OVERHEAD_BYTES,
    );
  });

  it("counts one hash copy for every user vector, which is not indexed", () => {
    expect(estimateVectorMemoryBytes(counts(0, 1))).toBe(
      VECTOR_BYTES + HASH_DOC_OVERHEAD_BYTES,
    );
  });

  it("scales linearly with the dataset", () => {
    const one = estimateVectorMemoryBytes(counts(10, 4));
    expect(estimateVectorMemoryBytes(counts(1_000, 400))).toBe(one * 100);
  });

  it("keeps the 50k-post dataset under the S1 vector ceiling", () => {
    expect(estimateVectorMemoryBytes(counts(50_000, 8_000))).toBeLessThan(
      4 * 1024 * 1024 * 1024 * VECTOR_MEMORY_USABLE_FRACTION,
    );
  });
});

describe("assertVectorCapacity", () => {
  it("accepts a dataset that fits within the headroom", async () => {
    const redis = stubVectorRedis(String(4 * 1024 * 1024 * 1024));
    await expect(
      assertVectorCapacity(redis, counts(50_000, 8_000)),
    ).resolves.toBeUndefined();
    expect(redis.configGet).toHaveBeenCalledWith(["maxmemory"]);
  });

  it("refuses a dataset that would exceed the ceiling", async () => {
    const redis = stubVectorRedis(String(384 * 1024 * 1024));
    await expect(
      assertVectorCapacity(redis, counts(50_000, 8_000)),
    ).rejects.toBeInstanceOf(BenchmarkSafetyError);
  });

  it("refuses a dataset that only fits without headroom", async () => {
    const needed = estimateVectorMemoryBytes(counts(10_000, 1_600));
    await expect(
      assertVectorCapacity(
        stubVectorRedis(String(needed + 1)),
        counts(10_000, 1_600),
      ),
    ).rejects.toThrow(/headroom/);
  });

  it("names the ceiling and the requirement so the sizing can be corrected", async () => {
    await expect(
      assertVectorCapacity(
        stubVectorRedis(String(384 * 1024 * 1024)),
        counts(50_000, 8_000),
      ),
    ).rejects.toThrow(/384 MB[\s\S]*needs/);
  });

  it("allows the load when the vector instance has no maxmemory", async () => {
    await expect(
      assertVectorCapacity(stubVectorRedis("0"), counts(50_000, 8_000)),
    ).resolves.toBeUndefined();
  });

  it("reads the ceiling from a RESP3 map reply", async () => {
    const redis = {
      configGet: async () =>
        new Map([["maxmemory", String(4 * 1024 * 1024 * 1024)]]),
    };
    await expect(
      assertVectorCapacity(redis, counts(50_000, 8_000)),
    ).resolves.toBeUndefined();
  });

  it("refuses the load when the ceiling cannot be read", async () => {
    const redis = {
      configGet: jest.fn(async () => {
        throw new Error("CONFIG GET is not permitted");
      }),
    };
    await expect(
      assertVectorCapacity(redis, counts(1_000, 160)),
    ).rejects.toBeInstanceOf(BenchmarkSafetyError);
  });

  it("refuses the load when maxmemory is missing or unparsable", async () => {
    await expect(
      assertVectorCapacity(stubVectorRedis(undefined), counts(1_000, 160)),
    ).rejects.toBeInstanceOf(BenchmarkSafetyError);
    await expect(
      assertVectorCapacity(stubVectorRedis("not-a-number"), counts(1_000, 160)),
    ).rejects.toBeInstanceOf(BenchmarkSafetyError);
  });
});
