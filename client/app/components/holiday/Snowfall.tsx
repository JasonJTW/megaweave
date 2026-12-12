"use client";
// Background snowfall for holiday themes with `backgroundEffect: "snow"`.
// Flakes fall behind the page content in three depth layers; near flakes are
// blurred, flakes shy away from the pointer, and landing flakes pile up into a
// snowbank on the top edge of the element marked `data-snow-ground` (the site
// footer). Render client-only: flake positions are random.

import { useEffect, useRef } from "react";

const FLAKE_COUNT = 160;
const BANK_COLUMNS = 120;
const BANK_MAX_HEIGHT = 46;
const POINTER_RADIUS = 90;

// far → near: radius, fall speed, colour; near flakes are blurred (like a shallow depth of field)
const LAYERS = [
  { radius: 1.8, speed: 0.35, color: "rgba(140,170,190,0.5)", blur: 0 },
  { radius: 3, speed: 0.7, color: "rgba(150,180,200,0.8)", blur: 0 },
  { radius: 5, speed: 1.2, color: "rgba(255,255,255,0.95)", blur: 1 },
] as const;

const SPRITE_RADIUS = 16;
const SPRITE_PADDING = 8;

/** One pre-rendered flake per layer, so blur and shadow are not recomputed every frame. */
function makeSprite(layer: (typeof LAYERS)[number], dpr: number) {
  const size = (SPRITE_RADIUS + SPRITE_PADDING) * 2;
  const sprite = document.createElement("canvas");
  sprite.width = size * dpr;
  sprite.height = size * dpr;
  const ctx = sprite.getContext("2d")!;
  ctx.scale(dpr, dpr);
  ctx.filter = layer.blur
    ? `blur(${layer.blur * (SPRITE_RADIUS / layer.radius)}px)`
    : "none";
  if (layer.blur) {
    ctx.shadowColor = "rgba(90,120,140,0.45)";
    ctx.shadowBlur = 4 * (SPRITE_RADIUS / layer.radius);
  }
  ctx.fillStyle = layer.color;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, SPRITE_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  return sprite;
}

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  phase: number;
  layer: 0 | 1 | 2;
}

function initialBank(): Float32Array {
  return Float32Array.from(
    { length: BANK_COLUMNS },
    (_, i) => 12 + Math.sin(i / 7) * 5 + Math.sin(i / 3) * 2,
  );
}

export default function Snowfall() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const sprites = LAYERS.map((layer) => makeSprite(layer, dpr));
    const pointer = { x: -9999, y: -9999 };
    // heights in CSS px above the ground's top edge, so the bank scrolls with the footer
    let bank = initialBank();
    let w = 0;
    let h = 0;

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bank = initialBank();
    };
    resize();

    const spawn = (anywhere: boolean): Flake => {
      const layer = Math.random() < 0.5 ? 0 : Math.random() < 0.6 ? 1 : 2;
      return {
        x: Math.random() * w,
        y: anywhere ? Math.random() * h : -10,
        r: LAYERS[layer].radius * (0.7 + Math.random() * 0.6),
        vy: LAYERS[layer].speed * (0.8 + Math.random() * 0.4),
        phase: Math.random() * Math.PI * 2,
        layer,
      };
    };
    const flakes = Array.from({ length: FLAKE_COUNT }, () => spawn(true));

    const onPointerMove = (e: PointerEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("resize", resize);

    let ground: Element | null = null;
    let t = 0;
    let raf = 0;
    const tick = () => {
      t += 1;
      const wind = Math.sin(t / 240) * 0.6 + Math.sin(t / 67) * 0.2;
      if (!ground?.isConnected) {
        ground = document.querySelector("[data-snow-ground]");
      }
      const groundTop = ground ? ground.getBoundingClientRect().top : Infinity;
      ctx.clearRect(0, 0, w, h);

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

        const scale = f.r / SPRITE_RADIUS;
        const drawSize = (SPRITE_RADIUS + SPRITE_PADDING) * 2 * scale;
        ctx.drawImage(
          sprites[f.layer],
          f.x - drawSize / 2,
          f.y - drawSize / 2,
          drawSize,
          drawSize,
        );
      }

      if (groundTop < h + BANK_MAX_HEIGHT) {
        ctx.shadowColor = "rgba(90,120,140,0.35)";
        ctx.shadowBlur = 10;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.moveTo(0, groundTop + 1);
        for (let i = 0; i < BANK_COLUMNS; i++) {
          ctx.lineTo((i / (BANK_COLUMNS - 1)) * w, groundTop - bank[i]);
        }
        ctx.lineTo(w, groundTop + 1);
        ctx.closePath();
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 -z-10"
    />
  );
}
