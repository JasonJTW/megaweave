import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BANK_MAX_HEIGHT,
  createSnowScene,
  runSnowfall,
  type SnowfallHost,
} from "../app/components/holiday/snowScene";

// Deterministic Math.random stand-in.
function seeded(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

const AWAY = { x: -9999, y: -9999 };
const total = (bank: Float32Array) => bank.reduce((a, b) => a + b, 0);

describe("createSnowScene", () => {
  it("piles landing flakes onto the ground, up to the maximum height", () => {
    const scene = createSnowScene(800, 600, seeded());
    const before = total(scene.bank);
    for (let i = 0; i < 20_000; i++) scene.step(500, AWAY);
    assert.ok(total(scene.bank) > before, "the snowbank grew");
    // a column stops taking snow once it reaches the cap; one landing adds at most 1.2 + 2 × 0.25
    for (const height of scene.bank) assert.ok(height <= BANK_MAX_HEIGHT + 2);
  });

  it("keeps flakes above the ground", () => {
    const scene = createSnowScene(800, 600, seeded(7));
    for (let i = 0; i < 2_000; i++) {
      scene.step(400, AWAY);
      for (const f of scene.flakes) assert.ok(f.y < 400, `flake at y=${f.y}`);
    }
  });

  it("recycles flakes that leave the viewport when there is no ground", () => {
    const scene = createSnowScene(800, 600, seeded(3));
    const before = Array.from(scene.bank);
    for (let i = 0; i < 5_000; i++) {
      scene.step(Infinity, AWAY);
      for (const f of scene.flakes) assert.ok(f.y <= 600 + 10 + 5);
    }
    assert.deepEqual(Array.from(scene.bank), before, "nothing piled up");
  });

  it("keeps the snowbank when the viewport resizes", () => {
    const scene = createSnowScene(800, 600, seeded(5));
    for (let i = 0; i < 5_000; i++) scene.step(500, AWAY);
    const piled = Array.from(scene.bank);
    scene.resize(390, 700);
    assert.deepEqual(Array.from(scene.bank), piled);
    assert.equal(scene.width, 390);
    assert.equal(scene.height, 700);
  });
});

function fakeHost(reducedMotion: boolean) {
  const listeners = new Map<string, EventListener>();
  const frames = new Map<number, FrameRequestCallback>();
  const cancelled: number[] = [];
  let nextFrame = 1;
  const host = {
    innerWidth: 800,
    innerHeight: 600,
    matchMedia: (query: string) =>
      ({
        matches: reducedMotion && query.includes("prefers-reduced-motion"),
      }) as MediaQueryList,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frames.set(nextFrame, cb);
      return nextFrame++;
    },
    cancelAnimationFrame: (id: number) => {
      cancelled.push(id);
      frames.delete(id);
    },
    addEventListener: (type: string, fn: EventListener) =>
      listeners.set(type, fn),
    removeEventListener: (type: string, fn: EventListener) => {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  } as unknown as SnowfallHost;
  const runFrame = () => {
    const [id, cb] = frames.entries().next().value!;
    frames.delete(id);
    cb(0);
  };
  return { host, listeners, frames, cancelled, runFrame };
}

const noopCallbacks = () => {
  const calls = { draws: 0, resized: [] as [number, number][] };
  return {
    calls,
    callbacks: {
      groundTop: () => Infinity,
      resized: (w: number, h: number) => void calls.resized.push([w, h]),
      draw: () => void calls.draws++,
    },
  };
};

describe("runSnowfall", () => {
  it("does nothing when the user prefers reduced motion", () => {
    const fake = fakeHost(true);
    const { calls, callbacks } = noopCallbacks();
    const stop = runSnowfall(fake.host, callbacks);
    assert.equal(fake.frames.size, 0);
    assert.equal(fake.listeners.size, 0);
    assert.equal(calls.resized.length, 0);
    stop();
  });

  it("draws every animation frame and follows viewport resizes", () => {
    const fake = fakeHost(false);
    const { calls, callbacks } = noopCallbacks();
    runSnowfall(fake.host, callbacks);
    assert.deepEqual(calls.resized, [[800, 600]]);

    fake.runFrame();
    fake.runFrame();
    assert.equal(calls.draws, 2);
    assert.equal(fake.frames.size, 1, "the next frame is scheduled");

    (fake.host as { innerWidth: number }).innerWidth = 390;
    fake.listeners.get("resize")!(new Event("resize"));
    assert.deepEqual(calls.resized.at(-1), [390, 600]);
  });

  it("cancels the pending frame and removes its listeners when stopped", () => {
    const fake = fakeHost(false);
    const { callbacks } = noopCallbacks();
    const stop = runSnowfall(fake.host, callbacks);
    fake.runFrame();
    const pending = [...fake.frames.keys()];

    stop();
    assert.deepEqual(fake.cancelled, pending);
    assert.equal(fake.frames.size, 0);
    assert.equal(fake.listeners.size, 0);
  });
});
