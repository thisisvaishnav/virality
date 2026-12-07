import { useEffect, useRef, type CSSProperties } from "react";

const BAYER8: readonly (readonly number[])[] = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21]
];

export const DEFAULT_DARK_RAMP: readonly string[] = [
  "#1E2416",
  "#2B3B13",
  "#3E5B0E",
  "#5D8E0D",
  "#8AC81D",
  "#B8F842"
];

function hashNoise(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

export type DitherGradientFn = (nx: number, ny: number) => number;

export const heroPixelGradient: DitherGradientFn = (nx, ny) => {
  const dx = Math.max(0, (nx - 0.36) / 0.64);
  const radial = Math.max(
    0,
    1 - Math.hypot((nx - 0.9) * 0.95, (ny - 0.44) * 1.15) * 0.95
  );
  const topMerge = ny < 0.16 ? 0.45 + 0.55 * (ny / 0.16) : 1;
  const bottomFade = ny > 0.76 ? Math.max(0, 1 - (ny - 0.76) / 0.24) : 1;
  return (dx * 0.5 + radial * 0.55) * topMerge * bottomFade;
};

export const studioAccentGradient: DitherGradientFn = (nx, ny) =>
  Math.max(0, nx * 0.85 + (1 - ny) * 0.5 - 0.4);

export const bottomPixelGradient: DitherGradientFn = (nx, ny) => {
  const topFade = ny < 0.25 ? ny / 0.25 : 1;
  const bottomFade = ny > 0.72 ? Math.max(0.06, 1 - (ny - 0.72) / 0.28) : 1;
  const radial = Math.max(
    0,
    1 - Math.hypot((nx - 0.85) * 0.9, (ny - 0.5) * 1.1) * 0.95
  );
  const sideBias = Math.max(0, (nx - 0.28) / 0.72) * 0.45 + radial * 0.55;
  return sideBias * topFade * bottomFade * 0.68;
};

export const ctaPixelGradient: DitherGradientFn = (nx, ny) => {
  const dx = Math.max(0, (nx - 0.36) / 0.64);
  const radial = Math.max(0, 1 - Math.hypot(nx - 0.92, (ny - 0.5) * 1.2) * 0.95);
  return dx * 0.6 + radial * 0.5;
};

export interface DitheredCanvasProps {
  id?: string;
  pixelSize?: number;
  gap?: number;
  ramp?: readonly string[];
  gradient: DitherGradientFn;
  className?: string;
  style?: CSSProperties;
}

export function DitheredCanvas({
  id,
  pixelSize = 6,
  gap = 1,
  ramp = DEFAULT_DARK_RAMP,
  gradient,
  className,
  style
}: DitheredCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      const cols = Math.ceil(w / pixelSize);
      const rows = Math.ceil(h / pixelSize);
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return;
      }
      ctx.clearRect(0, 0, w, h);

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const nx = c / Math.max(1, cols - 1);
          const ny = r / Math.max(1, rows - 1);
          const raw = gradient(nx, ny);
          if (raw <= 0.015) {
            continue;
          }
          const t = Math.pow(Math.max(0, Math.min(1, raw)), 1.3);
          const bayer = ((BAYER8[r & 7]?.[c & 7] ?? 0) + 0.5) / 64;
          const jitter = (hashNoise(c, r) - 0.5) * 0.09;
          if (t > bayer + jitter) {
            const idx = Math.min(ramp.length - 1, Math.floor(t * ramp.length));
            ctx.fillStyle = ramp[idx] ?? ramp[0]!;
            ctx.fillRect(c * pixelSize, r * pixelSize, pixelSize - gap, pixelSize - gap);
          }
        }
      }
    };

    render();

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(render) : null;
    observer?.observe(canvas);
    window.addEventListener("resize", render);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", render);
    };
  }, [pixelSize, gap, ramp, gradient]);

  return (
    <canvas
      ref={canvasRef}
      id={id}
      aria-hidden="true"
      className={["pixel-canvas", className ?? ""].filter(Boolean).join(" ")}
      style={style}
    />
  );
}
