"use client";
// Background snowfall for holiday themes with `backgroundEffect: "snow"`.
// Flakes fall behind the page content and pile up into a snowbank on the top
// edge of the element marked `data-snow-ground` (the site footer). The
// simulation lives in ./snowScene; this component draws it on a canvas.
// Render client-only: flake positions are random.

import { useEffect, useRef } from "react";
import {
  BANK_COLUMNS,
  BANK_MAX_HEIGHT,
  SNOW_LAYERS,
  runSnowfall,
} from "./snowScene";

const SPRITE_RADIUS = 16;
const SPRITE_PADDING = 8;
const SPRITE_SIZE = (SPRITE_RADIUS + SPRITE_PADDING) * 2;

/** One pre-rendered flake per layer, so the blur is not recomputed every frame. */
function makeSprite(layer: (typeof SNOW_LAYERS)[number], dpr: number) {
  const sprite = document.createElement("canvas");
  sprite.width = SPRITE_SIZE * dpr;
  sprite.height = SPRITE_SIZE * dpr;
  const ctx = sprite.getContext("2d")!;
  ctx.scale(dpr, dpr);
  ctx.filter = layer.blur
    ? `blur(${layer.blur * (SPRITE_RADIUS / layer.radius)}px)`
    : "none";
  ctx.fillStyle = layer.color;
  ctx.beginPath();
  ctx.arc(SPRITE_SIZE / 2, SPRITE_SIZE / 2, SPRITE_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  return sprite;
}

export default function Snowfall() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let sprites: HTMLCanvasElement[] | null = null;
    let ground: Element | null = null;

    return runSnowfall(window, {
      groundTop() {
        if (!ground?.isConnected) {
          ground = document.querySelector("[data-snow-ground]");
        }
        return ground ? ground.getBoundingClientRect().top : Infinity;
      },
      resized(w, h) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      },
      draw(scene, groundTop) {
        sprites ??= SNOW_LAYERS.map((layer) => makeSprite(layer, dpr));
        const { width: w, height: h } = scene;
        ctx.clearRect(0, 0, w, h);

        for (const f of scene.flakes) {
          const size = SPRITE_SIZE * (f.r / SPRITE_RADIUS);
          ctx.drawImage(
            sprites[f.layer],
            f.x - size / 2,
            f.y - size / 2,
            size,
            size,
          );
        }

        if (groundTop < h + BANK_MAX_HEIGHT) {
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.moveTo(0, groundTop + 1);
          for (let i = 0; i < BANK_COLUMNS; i++) {
            ctx.lineTo((i / (BANK_COLUMNS - 1)) * w, groundTop - scene.bank[i]);
          }
          ctx.lineTo(w, groundTop + 1);
          ctx.closePath();
          ctx.fill();
        }
      },
    });
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 -z-10"
    />
  );
}
