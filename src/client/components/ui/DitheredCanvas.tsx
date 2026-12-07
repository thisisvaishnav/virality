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

export const DEFAULT_PIXEL_SWEEP_DURATION_MS = 2400;
export const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";

export interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: "change", listener: (event: { matches: boolean }) => void) => void;
  removeEventListener?: (
    type: "change",
    listener: (event: { matches: boolean }) => void
  ) => void;
}

export type MatchMediaFn = (query: string) => MediaQueryListLike | null | undefined;

function getDefaultMatchMedia(): MatchMediaFn | undefined {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return (query) => window.matchMedia(query);
  }
  return undefined;
}

/**
 * Safely checks whether `prefers-reduced-motion: reduce` matches in the active environment.
 */
export function prefersReducedMotion(
  matchMedia: MatchMediaFn | undefined = getDefaultMatchMedia()
): boolean {
  if (typeof matchMedia !== "function") {
    return false;
  }
  return Boolean(matchMedia(REDUCED_MOTION_MEDIA_QUERY)?.matches);
}

/**
 * Cubic ease-out curve clamped to [0, 1] for decelerating reveal motion.
 */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/**
 * Maps elapsed animation time in milliseconds to eased sweep progress in [0, 1].
 */
export function computeSweepProgress(
  elapsedMs: number,
  durationMs: number = DEFAULT_PIXEL_SWEEP_DURATION_MS
): number {
  if (durationMs <= 0 || elapsedMs >= durationMs) {
    return 1;
  }
  if (elapsedMs <= 0) {
    return 0;
  }
  return easeOutCubic(elapsedMs / durationMs);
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

export interface RenderDitheredGridOptions {
  width: number;
  height: number;
  pixelSize?: number;
  gap?: number;
  ramp?: readonly string[];
  gradient: DitherGradientFn;
  sweepProgress?: number;
}

const SWEEP_WAVE_BAND = 0.28;
const SWEEP_REVEAL_BAND = 0.18;
const MIN_EFFECTIVE_INTENSITY = Math.pow(0.015, 1.3);

function smoothstep01(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function computeTransientWaveIntensity(
  dist: number,
  col: number,
  row: number
): number {
  if (dist <= 0 || dist >= SWEEP_WAVE_BAND) {
    return 0;
  }
  const u = dist / SWEEP_WAVE_BAND;
  const rise = u < 0.16 ? smoothstep01(u / 0.16) : 1;
  const fall = Math.pow(1 - u, 1.6);
  const envelope = Math.min(1, (rise * fall) / 0.756);
  const waveBase = envelope * 0.54;

  // Sparse #8AC81D flecks near the active leading wavefront crest (never #B8F842)
  const isFleck =
    u >= 0.04 && u <= 0.34 && hashNoise(col * 1.7 + 13, row * 2.3 + 7) > 0.84;
  return isFleck ? Math.max(waveBase, 0.7) : waveBase;
}

/**
 * Renders a Bayer8-dithered pixel gradient onto a 2D canvas context, optionally
 * clipped and animated by a left-to-right sweep progress in [0, 1].
 */
export function renderDitheredGrid(
  ctx: CanvasRenderingContext2D,
  {
    width,
    height,
    pixelSize = 6,
    gap = 1,
    ramp = DEFAULT_DARK_RAMP,
    gradient,
    sweepProgress = 1
  }: RenderDitheredGridOptions
): void {
  ctx.clearRect(0, 0, width, height);
  if (sweepProgress <= 0 || ramp.length === 0) {
    return;
  }

  const cols = Math.ceil(width / pixelSize);
  const rows = Math.ceil(height / pixelSize);
  const isResting = sweepProgress >= 1;
  const baseFront = isResting ? 1 + SWEEP_WAVE_BAND : sweepProgress * (1 + SWEEP_WAVE_BAND);
  const wobbleScale = Math.min(1, baseFront / 0.05);

  for (let r = 0; r < rows; r++) {
    const ny = r / Math.max(1, rows - 1);
    const rowWobble = (hashNoise(0, r) - 0.5) * 0.02;

    for (let c = 0; c < cols; c++) {
      const nx = c / Math.max(1, cols - 1);
      const raw = gradient(nx, ny);
      const bayer = ((BAYER8[r & 7]?.[c & 7] ?? 0) + 0.5) / 64;

      let t: number;
      if (isResting) {
        if (raw <= 0.015) {
          continue;
        }
        t = Math.pow(Math.max(0, Math.min(1, raw)), 1.3);
      } else {
        const edgeWobble = ((bayer - 0.5) * 0.02 + rowWobble) * wobbleScale;
        const cellFront = Math.max(baseFront * 0.5, baseFront + edgeWobble);
        const dist = cellFront - nx;
        if (dist <= 0) {
          continue;
        }
        const revealFactor = smoothstep01(dist / SWEEP_REVEAL_BAND);
        const revealedRaw = raw * revealFactor;
        const baseT =
          revealedRaw > 0.015 ? Math.pow(Math.max(0, Math.min(1, revealedRaw)), 1.3) : 0;
        const waveT = computeTransientWaveIntensity(dist, c, r);
        t = Math.max(baseT, waveT);
        if (t <= MIN_EFFECTIVE_INTENSITY) {
          continue;
        }
      }

      const jitter = (hashNoise(c, r) - 0.5) * 0.09;
      if (t > bayer + jitter) {
        const idx = Math.min(ramp.length - 1, Math.floor(t * ramp.length));
        ctx.fillStyle = ramp[idx] ?? ramp[0]!;
        ctx.fillRect(c * pixelSize, r * pixelSize, pixelSize - gap, pixelSize - gap);
      }
    }
  }
}

export type DitherRevealTrigger = "static" | "immediate" | "in-view";

export interface StartPixelSweepOptions {
  durationMs?: number;
  onFrame: (progress: number) => void;
  onComplete?: () => void;
  requestFrame?: (cb: (timestamp: number) => void) => number;
  cancelFrame?: (id: number) => void;
}

/**
 * Runs a one-shot requestAnimationFrame pixel sweep from 0 to 1 without looping.
 */
export function startPixelSweep({
  durationMs = DEFAULT_PIXEL_SWEEP_DURATION_MS,
  onFrame,
  onComplete,
  requestFrame = (cb) => window.requestAnimationFrame(cb),
  cancelFrame = (id) => window.cancelAnimationFrame(id)
}: StartPixelSweepOptions): () => void {
  if (durationMs <= 0) {
    onFrame(1);
    onComplete?.();
    return () => {};
  }

  let rafId: number | null = null;
  let startTime: number | null = null;
  let stopped = false;

  onFrame(0);

  const step = (timestamp: number) => {
    if (stopped) {
      return;
    }
    if (startTime === null) {
      startTime = timestamp;
    }
    const elapsed = Math.max(0, timestamp - startTime);
    const progress = computeSweepProgress(elapsed, durationMs);
    onFrame(progress);

    if (progress >= 1 || elapsed >= durationMs) {
      rafId = null;
      stopped = true;
      onComplete?.();
      return;
    }

    rafId = requestFrame(step);
  };

  rafId = requestFrame(step);

  return () => {
    stopped = true;
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
  };
}

export interface ViewportObserverHandle {
  disconnect: () => void;
}

export type ObserveViewportFn<TTarget = Element> = (
  target: TTarget,
  onEnterViewport: () => void
) => ViewportObserverHandle | null;

export interface ScheduleDitherRevealOptions<TTarget = Element> {
  target: TTarget;
  revealTrigger: DitherRevealTrigger;
  durationMs?: number;
  onProgress: (progress: number) => void;
  onComplete?: () => void;
  requestFrame?: (cb: (timestamp: number) => void) => number;
  cancelFrame?: (id: number) => void;
  observeViewport?: ObserveViewportFn<TTarget>;
}

function createBrowserViewportObserver(
  target: unknown,
  onEnterViewport: () => void
): ViewportObserverHandle | null {
  if (typeof IntersectionObserver === "undefined") {
    return null;
  }
  let active = true;
  const observer = new IntersectionObserver(
    (entries) => {
      if (
        active &&
        entries.some((entry) => entry.isIntersecting || entry.intersectionRatio > 0)
      ) {
        disconnect();
        onEnterViewport();
      }
    },
    { threshold: 0 }
  );
  const disconnect = () => {
    if (!active) {
      return;
    }
    active = false;
    observer.disconnect();
  };
  observer.observe(target as Element);
  return { disconnect };
}

/**
 * Schedules a dither reveal for `"static"`, `"immediate"`, or `"in-view"` triggers,
 * keeping `"in-view"` canvases at progress 0 until entering the viewport once.
 */
export function scheduleDitherReveal<TTarget = Element>({
  target,
  revealTrigger,
  durationMs = DEFAULT_PIXEL_SWEEP_DURATION_MS,
  onProgress,
  onComplete,
  requestFrame,
  cancelFrame,
  observeViewport = createBrowserViewportObserver
}: ScheduleDitherRevealOptions<TTarget>): () => void {
  if (revealTrigger === "static") {
    onProgress(1);
    onComplete?.();
    return () => {};
  }

  let disposed = false;
  let started = false;
  let stopSweep: (() => void) | undefined;
  let viewportObserver: ViewportObserverHandle | null = null;

  const beginSweep = () => {
    if (disposed || started) {
      return;
    }
    started = true;
    viewportObserver?.disconnect();
    viewportObserver = null;
    stopSweep = startPixelSweep({
      durationMs,
      onFrame: onProgress,
      onComplete,
      requestFrame,
      cancelFrame
    });
  };

  if (revealTrigger === "immediate") {
    beginSweep();
  } else {
    viewportObserver = observeViewport(target, beginSweep);
    if (!viewportObserver) {
      beginSweep();
    } else if (!started) {
      onProgress(0);
    }
  }

  return () => {
    disposed = true;
    viewportObserver?.disconnect();
    viewportObserver = null;
    stopSweep?.();
    stopSweep = undefined;
  };
}

export interface DitheredCanvasElement {
  width: number;
  height: number;
  getBoundingClientRect: () => { width: number; height: number };
  getContext: (contextId: "2d") => CanvasRenderingContext2D | null;
}

export interface DitheredCanvasEnv {
  matchMedia?: MatchMediaFn;
  requestAnimationFrame?: (callback: (timestamp: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  observeViewport?: ObserveViewportFn<DitheredCanvasElement>;
  observeElementResize?: (target: DitheredCanvasElement, onResize: () => void) => () => void;
  addWindowResizeListener?: (listener: () => void) => void;
  removeWindowResizeListener?: (listener: () => void) => void;
}

export interface MountDitheredCanvasOptions {
  canvas: DitheredCanvasElement;
  pixelSize?: number;
  gap?: number;
  ramp?: readonly string[];
  gradient: DitherGradientFn;
  revealTrigger?: DitherRevealTrigger;
  revealDurationMs?: number;
  completedState?: { current: boolean };
  env?: DitheredCanvasEnv;
}

function defaultObserveElementResize(
  target: DitheredCanvasElement,
  onResize: () => void
): () => void {
  if (typeof ResizeObserver === "undefined" || typeof Element === "undefined") {
    return () => {};
  }
  if (!(target instanceof Element)) {
    return () => {};
  }
  const observer = new ResizeObserver(onResize);
  observer.observe(target);
  return () => {
    observer.disconnect();
  };
}

function normalizeCanvasDimension(value: number): number {
  return Math.max(1, Math.floor(Number.isFinite(value) ? value : 0));
}

/**
 * Mounts dithered canvas rendering, one-shot pixel sweep playback (immediate or in-view),
 * reduced-motion bypass, and resize stability onto a canvas element, returning a full cleanup function.
 */
export function mountDitheredCanvas({
  canvas,
  pixelSize = 6,
  gap = 1,
  ramp = DEFAULT_DARK_RAMP,
  gradient,
  revealTrigger = "static",
  revealDurationMs = DEFAULT_PIXEL_SWEEP_DURATION_MS,
  completedState,
  env
}: MountDitheredCanvasOptions): () => void {
  const matchMedia = env?.matchMedia ?? getDefaultMatchMedia();
  const requestFrame =
    env?.requestAnimationFrame ??
    ((cb: (timestamp: number) => void) =>
      typeof window !== "undefined" ? window.requestAnimationFrame(cb) : 0);
  const cancelFrame =
    env?.cancelAnimationFrame ??
    ((id: number) => {
      if (typeof window !== "undefined") {
        window.cancelAnimationFrame(id);
      }
    });
  const observeElementResize = env?.observeElementResize ?? defaultObserveElementResize;
  const addWindowResizeListener =
    env?.addWindowResizeListener ??
    ((listener: () => void) => {
      if (typeof window !== "undefined") {
        window.addEventListener("resize", listener);
      }
    });
  const removeWindowResizeListener =
    env?.removeWindowResizeListener ??
    ((listener: () => void) => {
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", listener);
      }
    });

  let disposed = false;
  const isSweepTrigger = revealTrigger !== "static";
  const reducedMotion = prefersReducedMotion(matchMedia);
  const alreadyCompleted = Boolean(completedState?.current);
  let latestProgress = isSweepTrigger && !reducedMotion && !alreadyCompleted ? 0 : 1;

  if (isSweepTrigger && (reducedMotion || alreadyCompleted) && completedState) {
    completedState.current = true;
  }

  const render = (progress: number = latestProgress) => {
    if (disposed) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const w = normalizeCanvasDimension(rect.width);
    const h = normalizeCanvasDimension(rect.height);
    if (canvas.width !== w) {
      canvas.width = w;
    }
    if (canvas.height !== h) {
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    renderDitheredGrid(ctx, {
      width: w,
      height: h,
      pixelSize,
      gap,
      ramp,
      gradient,
      sweepProgress: progress
    });
  };

  let stopReveal: (() => void) | undefined;
  if (isSweepTrigger && !reducedMotion && !alreadyCompleted) {
    stopReveal = scheduleDitherReveal<DitheredCanvasElement>({
      target: canvas,
      revealTrigger,
      durationMs: revealDurationMs,
      requestFrame,
      cancelFrame,
      observeViewport: env?.observeViewport,
      onProgress: (progress) => {
        if (disposed) {
          return;
        }
        latestProgress = progress;
        render(progress);
      },
      onComplete: () => {
        if (disposed) {
          return;
        }
        latestProgress = 1;
        if (completedState) {
          completedState.current = true;
        }
      }
    });
  } else {
    render(1);
  }

  const handleResize = () => {
    render(latestProgress);
  };

  const stopElementResize = observeElementResize(canvas, handleResize);
  addWindowResizeListener(handleResize);

  const mql = matchMedia?.(REDUCED_MOTION_MEDIA_QUERY);
  const handleReducedMotionChange = (event: { matches: boolean }) => {
    if (disposed || !event.matches) {
      return;
    }
    stopReveal?.();
    stopReveal = undefined;
    latestProgress = 1;
    if (isSweepTrigger && completedState) {
      completedState.current = true;
    }
    render(1);
  };
  mql?.addEventListener?.("change", handleReducedMotionChange);

  return () => {
    disposed = true;
    stopReveal?.();
    stopReveal = undefined;
    stopElementResize();
    removeWindowResizeListener(handleResize);
    mql?.removeEventListener?.("change", handleReducedMotionChange);
  };
}

export interface DitheredCanvasProps {
  id?: string;
  pixelSize?: number;
  gap?: number;
  ramp?: readonly string[];
  gradient: DitherGradientFn;
  revealTrigger?: DitherRevealTrigger;
  revealDurationMs?: number;
  className?: string;
  style?: CSSProperties;
}

export function DitheredCanvas({
  id,
  pixelSize = 6,
  gap = 1,
  ramp = DEFAULT_DARK_RAMP,
  gradient,
  revealTrigger = "static",
  revealDurationMs = DEFAULT_PIXEL_SWEEP_DURATION_MS,
  className,
  style
}: DitheredCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const completedStateRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    return mountDitheredCanvas({
      canvas,
      pixelSize,
      gap,
      ramp,
      gradient,
      revealTrigger,
      revealDurationMs,
      completedState: completedStateRef
    });
  }, [pixelSize, gap, ramp, gradient, revealTrigger, revealDurationMs]);

  return (
    <canvas
      ref={canvasRef}
      id={id}
      aria-hidden="true"
      data-reveal-trigger={revealTrigger}
      className={["pixel-canvas", className ?? ""].filter(Boolean).join(" ")}
      style={style}
    />
  );
}
