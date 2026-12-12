// Snowfall simulation and animation loop, kept free of DOM and canvas so it
// can be tested; <Snowfall> supplies the browser host and does the drawing.

const FLAKE_COUNT = 160;
export const BANK_COLUMNS = 120;
export const BANK_MAX_HEIGHT = 46;
const POINTER_RADIUS = 90;

// far → near; near flakes are blurred (like a shallow depth of field) and build the snowbank
export const SNOW_LAYERS = [
  { radius: 1.8, speed: 0.35, color: "rgba(140,170,190,0.5)", blur: 0 },
  { radius: 3, speed: 0.7, color: "rgba(150,180,200,0.8)", blur: 0 },
  { radius: 5, speed: 1.2, color: "rgba(255,255,255,0.95)", blur: 1 },
] as const;

export interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  phase: number;
  layer: 0 | 1 | 2;
}

export interface SnowScene {
  readonly flakes: readonly Flake[];
  /** Snow height per column, in CSS px above the ground's top edge (so it scrolls with the ground). */
  readonly bank: Float32Array;
  readonly width: number;
  readonly height: number;
  /** The viewport changed size; flakes and the snowbank are kept. */
  resize(width: number, height: number): void;
  /**
   * Advances one frame. `groundTop` is the ground's top edge in viewport px
   * (Infinity when there is none): flakes landing there pile up, flakes
   * leaving the viewport start again at the top.
   */
  step(groundTop: number, pointer: { x: number; y: number }): void;
}

export function createSnowScene(
  width: number,
  height: number,
  random: () => number = Math.random,
): SnowScene {
  let w = width;
  let h = height;
  let t = 0;
  const bank = Float32Array.from(
    { length: BANK_COLUMNS },
    (_, i) => 12 + Math.sin(i / 7) * 5 + Math.sin(i / 3) * 2,
  );

  const spawn = (anywhere: boolean): Flake => {
    const layer = random() < 0.5 ? 0 : random() < 0.6 ? 1 : 2;
    return {
      x: random() * w,
      y: anywhere ? random() * h : -10,
      r: SNOW_LAYERS[layer].radius * (0.7 + random() * 0.6),
      vy: SNOW_LAYERS[layer].speed * (0.8 + random() * 0.4),
      phase: random() * Math.PI * 2,
      layer,
    };
  };
  const flakes = Array.from({ length: FLAKE_COUNT }, () => spawn(true));

  return {
    flakes,
    bank,
    get width() {
      return w;
    },
    get height() {
      return h;
    },
    resize(width, height) {
      w = width;
      h = height;
    },
    step(groundTop, pointer) {
      t += 1;
      const wind = Math.sin(t / 240) * 0.6 + Math.sin(t / 67) * 0.2;

      for (const f of flakes) {
        f.phase += 0.01 + f.layer * 0.004;
        f.x += wind * (0.5 + f.layer * 0.4) + Math.sin(f.phase) * 0.3;
        f.y += f.vy;

        const dx = f.x - pointer.x;
        const dy = f.y - pointer.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 0 && dist < POINTER_RADIUS) {
          const push = (1 - dist / POINTER_RADIUS) * 2.5;
          f.x += (dx / dist) * push;
          f.y += (dy / dist) * push;
        }

        if (f.x < -10) f.x = w + 10;
        if (f.x > w + 10) f.x = -10;

        const col = Math.max(
          0,
          Math.min(BANK_COLUMNS - 1, Math.floor((f.x / w) * BANK_COLUMNS)),
        );
        if (f.y >= groundTop - bank[col]) {
          if (f.layer === 2 && bank[col] < BANK_MAX_HEIGHT) {
            bank[col] += 1.2;
            if (col > 0) bank[col - 1] += 0.25;
            if (col < BANK_COLUMNS - 1) bank[col + 1] += 0.25;
          }
          Object.assign(f, spawn(false));
        } else if (f.y > h + 10) {
          Object.assign(f, spawn(false));
        }
      }
    },
  };
}

/** The slice of `window` the loop needs. */
export type SnowfallHost = Pick<
  Window,
  | "innerWidth"
  | "innerHeight"
  | "matchMedia"
  | "requestAnimationFrame"
  | "cancelAnimationFrame"
  | "addEventListener"
  | "removeEventListener"
>;

export interface SnowfallCallbacks {
  /** Top edge of the ground in viewport px, or Infinity when there is none. */
  groundTop(): number;
  /** Called once at start and on every viewport resize. */
  resized(width: number, height: number): void;
  draw(scene: SnowScene, groundTop: number): void;
}

/**
 * Runs the snowfall until the returned stop function is called. Does nothing
 * (and returns a no-op) when the user prefers reduced motion.
 */
export function runSnowfall(
  host: SnowfallHost,
  callbacks: SnowfallCallbacks,
): () => void {
  if (host.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return () => {};
  }

  const scene = createSnowScene(host.innerWidth, host.innerHeight);
  const pointer = { x: -9999, y: -9999 };
  callbacks.resized(host.innerWidth, host.innerHeight);

  const onResize = () => {
    scene.resize(host.innerWidth, host.innerHeight);
    callbacks.resized(host.innerWidth, host.innerHeight);
  };
  const onPointerMove = (e: PointerEvent) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  };
  host.addEventListener("resize", onResize);
  host.addEventListener("pointermove", onPointerMove, { passive: true });

  let frame = 0;
  const tick = () => {
    const groundTop = callbacks.groundTop();
    scene.step(groundTop, pointer);
    callbacks.draw(scene, groundTop);
    frame = host.requestAnimationFrame(tick);
  };
  frame = host.requestAnimationFrame(tick);

  return () => {
    host.cancelAnimationFrame(frame);
    host.removeEventListener("resize", onResize);
    host.removeEventListener("pointermove", onPointerMove);
  };
}
