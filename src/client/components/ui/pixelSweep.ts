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

export const DEFAULT_PIXEL_SWEEP_DURATION_MS = 8000;
export const DEFAULT_PIXEL_SWEEP_DELAY_MS = 200;
export const IDLE_BLINK_INTERVAL_MS = 90;
export const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";

export type DitherGradientFn = (nx: number, ny: number) => number;
export type DitherRevealTrigger = "static" | "immediate" | "in-view";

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

const SWEEP_WAVE_BAND = 0.28;
const SWEEP_REVEAL_BAND = 0.18;
const MAX_WAVE_LEAD = 0.22;
const RESTING_INTENSITY_THRESHOLD = 0.015;
const RESTING_INTENSITY_GAMMA = 1.3;
const MIN_EFFECTIVE_INTENSITY = Math.pow(
  RESTING_INTENSITY_THRESHOLD,
  RESTING_INTENSITY_GAMMA
);
const TRANSIENT_WAVE_RISE_FRACTION = 0.16;
const TRANSIENT_WAVE_FALL_EXPONENT = 1.6;
// Peak of (rise * fall) occurs at u = TRANSIENT_WAVE_RISE_FRACTION where rise reaches 1.
const TRANSIENT_WAVE_PEAK = Math.pow(
  1 - TRANSIENT_WAVE_RISE_FRACTION,
  TRANSIENT_WAVE_FALL_EXPONENT
);

function hashNoise(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function smoothstep01(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function toRestingIntensity(raw: number): number {
  if (raw <= RESTING_INTENSITY_THRESHOLD) {
    return 0;
  }
  return Math.pow(Math.max(0, Math.min(1, raw)), RESTING_INTENSITY_GAMMA);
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
  const rise =
    u < TRANSIENT_WAVE_RISE_FRACTION
      ? smoothstep01(u / TRANSIENT_WAVE_RISE_FRACTION)
      : 1;
  const fall = Math.pow(1 - u, TRANSIENT_WAVE_FALL_EXPONENT);
  const envelope = Math.min(1, (rise * fall) / TRANSIENT_WAVE_PEAK);
  const waveBase = envelope * 0.54;

  // Sparse #8AC81D flecks near the active leading wavefront crest (never #B8F842)
  const isFleck =
    u >= 0.04 && u <= 0.34 && hashNoise(col * 1.7 + 13, row * 2.3 + 7) > 0.84;
  return isFleck ? Math.max(waveBase, 0.7) : waveBase;
}

function computeWaveRowShape(ny: number, row: number): number {
  const waveCurve =
    Math.sin(ny * Math.PI * 2.3 + 0.55) * 0.52 +
    Math.sin(ny * Math.PI * 5.4 - 1.15) * 0.31 +
    Math.cos(ny * Math.PI * 10.7 + 2.1) * 0.17;
  return (waveCurve + 1) * 0.5 * 0.68 + hashNoise(Math.floor(row / 2), 19) * 0.32;
}

interface BlinkTiming {
  periodMs: number;
  phaseMs: number;
}

function blinkTiming(col: number, row: number): BlinkTiming | null {
  if (hashNoise(col * 3.1 + 17, row * 5.7 + 29) <= 0.93) return null;
  const periodMs = 3400 + hashNoise(col * 7.3 + 3, row * 11.1 + 5) * 3600;
  return {
    periodMs,
    phaseMs: hashNoise(col * 13.7 + 1, row * 17.9 + 2) * periodMs
  };
}

function blinkColor(
  baseIdx: number,
  rampLength: number,
  timeMs: number,
  periodMs: number,
  phaseMs: number
): number | null {
  const cyclePos = ((timeMs + phaseMs) % periodMs) / periodMs;
  if (cyclePos >= 0.14) return baseIdx;
  if (cyclePos < 0.065) return null;
  const brightCap = rampLength > 1 ? rampLength - 2 : 0;
  return Math.min(rampLength - 1, Math.max(baseIdx, Math.min(brightCap, baseIdx + 2)));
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

export interface RenderDitheredGridOptions {
  width: number;
  height: number;
  pixelSize?: number;
  gap?: number;
  ramp?: readonly string[];
  gradient: DitherGradientFn;
  sweepProgress?: number;
  blinkTimeMs?: number;
}

/**
 * Renders a Bayer8-dithered pixel gradient onto a 2D canvas context, optionally
 * clipped and animated by an irregular right-to-left wave sweep progress in [0, 1]
 * and subtle post-sweep idle pixel blinking via `blinkTimeMs`.
 */
export function renderDitheredGrid(ctx: CanvasRenderingContext2D, options: RenderDitheredGridOptions): void {
  drawGrid(ctx, options);
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  {
    width,
    height,
    pixelSize = 6,
    gap = 1,
    ramp = DEFAULT_DARK_RAMP,
    gradient,
    sweepProgress = 1,
    blinkTimeMs
  }: RenderDitheredGridOptions,
  collectBlinker?: (col: number, row: number, baseIdx: number, timing: BlinkTiming) => void
): void {
  ctx.clearRect(0, 0, width, height);
  if (sweepProgress <= 0 || ramp.length === 0) {
    return;
  }

  const cols = Math.ceil(width / pixelSize);
  const rows = Math.ceil(height / pixelSize);
  const isResting = sweepProgress >= 1;
  const baseFront = isResting
    ? 1 + SWEEP_WAVE_BAND
    : sweepProgress * (1 + SWEEP_WAVE_BAND);

  const maxLead = MAX_WAVE_LEAD * Math.min(1, baseFront / 0.14);
  const colDenominator = Math.max(1, cols - 1);
  const rowDenominator = Math.max(1, rows - 1);
  const firstColumn = isResting ? 0 : Math.max(0, Math.floor((1 - baseFront - maxLead) * colDenominator));

  for (let r = 0; r < rows; r++) {
    const ny = r / rowDenominator;
    const rowShape = isResting ? 0 : computeWaveRowShape(ny, r);
    for (let c = firstColumn; c < cols; c++) {
      const nx = c / colDenominator;
      const bayer = ((BAYER8[r & 7]?.[c & 7] ?? 0) + 0.5) / 64;
      let t: number;
      if (isResting) {
        t = toRestingIntensity(gradient(nx, ny));
        if (t === 0) continue;
      } else {
        const localScatter = (bayer - 0.5) * 0.16 + (hashNoise(c, r) - 0.5) * 0.14;
        const shape = Math.max(0, Math.min(1, rowShape + localScatter));
        const waveLead = shape * MAX_WAVE_LEAD * Math.min(1, baseFront / 0.14);
        const dist = baseFront + waveLead - (1 - nx);
        if (dist <= 0) continue;
        const revealFactor = smoothstep01(dist / SWEEP_REVEAL_BAND);
        const baseT = toRestingIntensity(gradient(nx, ny) * revealFactor);
        t = Math.max(baseT, computeTransientWaveIntensity(dist, c, r));
        if (t <= MIN_EFFECTIVE_INTENSITY) continue;
      }

      const jitter = (hashNoise(c, r) - 0.5) * 0.09;
      if (!(t > bayer + jitter)) continue;
      const baseIdx = Math.min(ramp.length - 1, Math.floor(t * ramp.length));
      const timing = isResting && (collectBlinker || (blinkTimeMs !== undefined && blinkTimeMs >= 0))
        ? blinkTiming(c, r)
        : null;
      if (timing) collectBlinker?.(c, r, baseIdx, timing);
      const idx = timing && blinkTimeMs !== undefined && blinkTimeMs >= 0
        ? blinkColor(baseIdx, ramp.length, blinkTimeMs, timing.periodMs, timing.phaseMs)
        : baseIdx;
      if (idx === null) continue;
      ctx.fillStyle = ramp[idx] ?? ramp[0]!;
      ctx.fillRect(c * pixelSize, r * pixelSize, pixelSize - gap, pixelSize - gap);
    }
  }
}

/** Paint the resting frame once; a tick updates only blinkers whose color changed. */
export function paintRestingDither(
  ctx: CanvasRenderingContext2D,
  options: Omit<RenderDitheredGridOptions, "sweepProgress" | "blinkTimeMs">
): (timeMs: number) => void {
  const { pixelSize = 6, gap = 1, ramp = DEFAULT_DARK_RAMP } = options;
  const size = pixelSize - gap;
  const columns = Math.ceil(options.width / pixelSize);
  const pendingPositions: number[] = [];
  const pendingColors: number[] = [];
  const pendingPeriods: number[] = [];
  const pendingPhases: number[] = [];
  drawGrid(ctx, options, (col, row, base, timing) => {
    pendingPositions.push(row * columns + col);
    pendingColors.push(base);
    pendingPeriods.push(timing.periodMs);
    pendingPhases.push(timing.phaseMs);
  });

  const positions = Uint32Array.from(pendingPositions);
  const baseColors = Int32Array.from(pendingColors);
  const previousColors = baseColors.slice();
  const periods = Float64Array.from(pendingPeriods);
  const phases = Float64Array.from(pendingPhases);
  const off = -1;

  return (timeMs) => {
    for (let i = 0; i < positions.length; i++) {
      const base = baseColors[i]!;
      const next = timeMs < 0 ? base : blinkColor(base, ramp.length, timeMs, periods[i]!, phases[i]!) ?? off;
      if (next === previousColors[i]) continue;
      previousColors[i] = next;
      const position = positions[i]!;
      const x = (position % columns) * pixelSize;
      const y = Math.floor(position / columns) * pixelSize;
      if (next === off) {
        ctx.clearRect(x, y, size, size);
      } else {
        ctx.fillStyle = ramp[next] ?? ramp[0]!;
        ctx.fillRect(x, y, size, size);
      }
    }
  };
}

/**
 * Returns the active `MediaQueryList` for `prefers-reduced-motion: reduce`, or `null` when unavailable.
 */
export function queryReducedMotionMedia(): MediaQueryList | null {
  const matchMedia =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (query: string) => window.matchMedia(query)
      : typeof globalThis.matchMedia === "function"
        ? (query: string) => globalThis.matchMedia(query)
        : undefined;
  return matchMedia?.(REDUCED_MOTION_MEDIA_QUERY) ?? null;
}

/**
 * Safely checks whether `prefers-reduced-motion: reduce` matches in the active environment.
 */
export function prefersReducedMotion(): boolean {
  return Boolean(queryReducedMotionMedia()?.matches);
}

function getAnimationFrameHandlers(): {
  requestFrame: (cb: (timestamp: number) => void) => number;
  cancelFrame: (id: number) => void;
} | null {
  const requestFrame =
    typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? (cb: (timestamp: number) => void) => window.requestAnimationFrame(cb)
      : typeof globalThis.requestAnimationFrame === "function"
        ? (cb: (timestamp: number) => void) => globalThis.requestAnimationFrame(cb)
        : null;
  if (!requestFrame) {
    return null;
  }
  const cancelFrame =
    typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function"
      ? (id: number) => window.cancelAnimationFrame(id)
      : typeof globalThis.cancelAnimationFrame === "function"
        ? (id: number) => globalThis.cancelAnimationFrame(id)
        : () => {};
  return { requestFrame, cancelFrame };
}

export interface StartPixelSweepOptions {
  durationMs?: number;
  delayMs?: number;
  onFrame: (progress: number) => void;
  onComplete?: () => void;
}

/**
 * Runs a one-shot requestAnimationFrame pixel sweep from 0 to 1 without looping,
 * optionally holding empty at progress 0 for `delayMs` before advancing.
 */
export function startPixelSweep({
  durationMs = DEFAULT_PIXEL_SWEEP_DURATION_MS,
  delayMs = 0,
  onFrame,
  onComplete
}: StartPixelSweepOptions): () => void {
  const normalizedDelayMs = Math.max(0, delayMs);
  const raf = getAnimationFrameHandlers();
  if (durationMs <= 0 || !raf) {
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
    const totalElapsed = Math.max(0, timestamp - startTime);
    if (totalElapsed < normalizedDelayMs) {
      rafId = raf.requestFrame(step);
      return;
    }
    const sweepElapsed = totalElapsed - normalizedDelayMs;
    const progress = computeSweepProgress(sweepElapsed, durationMs);
    onFrame(progress);

    if (progress >= 1 || sweepElapsed >= durationMs) {
      rafId = null;
      stopped = true;
      onComplete?.();
      return;
    }

    rafId = raf.requestFrame(step);
  };

  rafId = raf.requestFrame(step);

  return () => {
    stopped = true;
    if (rafId !== null) {
      raf.cancelFrame(rafId);
      rafId = null;
    }
  };
}

export interface StartIdlePixelBlinkOptions {
  intervalMs?: number;
  onTick: (timeMs: number) => void;
}

/**
 * Drives a low-frequency throttled requestAnimationFrame loop for subtle post-sweep idle blinking.
 */
export function startIdlePixelBlink({
  intervalMs = IDLE_BLINK_INTERVAL_MS,
  onTick
}: StartIdlePixelBlinkOptions): () => void {
  const raf = getAnimationFrameHandlers();
  if (!raf) {
    return () => {};
  }

  let rafId: number | null = null;
  let startTime: number | null = null;
  let lastTickElapsed = -intervalMs;
  let stopped = false;

  const step = (timestamp: number) => {
    if (stopped) {
      return;
    }
    if (startTime === null) {
      startTime = timestamp;
    }
    const elapsed = Math.max(0, timestamp - startTime);
    if (elapsed - lastTickElapsed >= intervalMs) {
      lastTickElapsed = elapsed;
      onTick(elapsed);
    }
    rafId = raf.requestFrame(step);
  };

  rafId = raf.requestFrame(step);

  return () => {
    stopped = true;
    if (rafId !== null) {
      raf.cancelFrame(rafId);
      rafId = null;
    }
  };
}
