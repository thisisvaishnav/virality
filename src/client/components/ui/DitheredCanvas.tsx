import { useEffect, useRef, type CSSProperties } from "react";
import {
  DEFAULT_DARK_RAMP,
  DEFAULT_PIXEL_SWEEP_DELAY_MS,
  DEFAULT_PIXEL_SWEEP_DURATION_MS,
  bottomPixelGradient,
  ctaPixelGradient,
  heroPixelGradient,
  paintRestingDither,
  queryReducedMotionMedia,
  renderDitheredGrid,
  startIdlePixelBlink,
  startPixelSweep,
  studioAccentGradient,
  type DitherGradientFn,
  type DitherRevealTrigger
} from "./pixelSweep.js";

export {
  DEFAULT_DARK_RAMP,
  bottomPixelGradient,
  ctaPixelGradient,
  heroPixelGradient,
  studioAccentGradient,
  type DitherGradientFn,
  type DitherRevealTrigger
};

export interface DitheredCanvasElement {
  width: number;
  height: number;
  getBoundingClientRect: () => { width: number; height: number };
  getContext: (contextId: "2d") => CanvasRenderingContext2D | null;
}

export interface ScheduleDitherRevealOptions {
  target: DitheredCanvasElement;
  revealTrigger: DitherRevealTrigger;
  durationMs?: number;
  delayMs?: number;
  onProgress: (progress: number) => void;
  onComplete?: () => void;
}

function observeViewportOnce(
  target: DitheredCanvasElement,
  onEnterViewport: () => void
): (() => void) | null {
  const Observer =
    typeof window !== "undefined" && typeof window.IntersectionObserver === "function"
      ? window.IntersectionObserver
      : typeof globalThis.IntersectionObserver === "function"
        ? globalThis.IntersectionObserver
        : null;
  if (!Observer) {
    return null;
  }

  let active = true;
  let observer: IntersectionObserver | null = null;
  let observerDisconnected = false;
  const disconnect = () => {
    active = false;
    if (observer && !observerDisconnected) {
      observerDisconnected = true;
      observer.disconnect();
    }
  };

  observer = new Observer(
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
  observer.observe(target as unknown as Element);

  // If IntersectionObserver fired synchronously before observer was assigned, disconnect now.
  if (!active) {
    disconnect();
  }

  return disconnect;
}

/**
 * Schedules a dither reveal for `"static"`, `"immediate"`, or `"in-view"` triggers,
 * keeping `"in-view"` canvases at progress 0 until entering the viewport once.
 */
export function scheduleDitherReveal({
  target,
  revealTrigger,
  durationMs = DEFAULT_PIXEL_SWEEP_DURATION_MS,
  delayMs = revealTrigger === "immediate" ? DEFAULT_PIXEL_SWEEP_DELAY_MS : 0,
  onProgress,
  onComplete
}: ScheduleDitherRevealOptions): () => void {
  if (revealTrigger === "static") {
    onProgress(1);
    onComplete?.();
    return () => {};
  }

  let disposed = false;
  let started = false;
  let stopSweep: (() => void) | undefined;
  let stopObserving: (() => void) | null = null;

  const beginSweep = () => {
    if (disposed || started) {
      return;
    }
    started = true;
    stopObserving?.();
    stopObserving = null;
    stopSweep = startPixelSweep({
      durationMs,
      delayMs,
      onFrame: onProgress,
      onComplete
    });
  };

  if (revealTrigger === "immediate") {
    beginSweep();
  } else {
    const disconnect = observeViewportOnce(target, beginSweep);
    if (!disconnect) {
      beginSweep();
    } else if (started || disposed) {
      disconnect();
    } else {
      stopObserving = disconnect;
      onProgress(0);
    }
  }

  return () => {
    disposed = true;
    stopObserving?.();
    stopObserving = null;
    stopSweep?.();
    stopSweep = undefined;
  };
}

function observeElementResize(
  target: DitheredCanvasElement,
  onResize: () => void
): () => void {
  const Observer =
    typeof window !== "undefined" && typeof window.ResizeObserver === "function"
      ? window.ResizeObserver
      : typeof globalThis.ResizeObserver === "function"
        ? globalThis.ResizeObserver
        : null;
  if (!Observer) {
    return () => {};
  }
  if (typeof Element !== "undefined" && !(target instanceof Element)) {
    return () => {};
  }
  const observer = new Observer(onResize);
  observer.observe(target as unknown as Element);
  return () => {
    observer.disconnect();
  };
}

function getResizeEventTarget(): Pick<
  Window,
  "addEventListener" | "removeEventListener"
> | null {
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function" &&
    typeof window.removeEventListener === "function"
  ) {
    return window;
  }
  if (
    typeof globalThis.addEventListener === "function" &&
    typeof globalThis.removeEventListener === "function"
  ) {
    return globalThis as unknown as Pick<Window, "addEventListener" | "removeEventListener">;
  }
  return null;
}

function normalizeCanvasDimension(value: number): number {
  return Math.max(1, Math.floor(Number.isFinite(value) ? value : 0));
}

export interface MountDitheredCanvasOptions {
  canvas: DitheredCanvasElement;
  pixelSize?: number;
  gap?: number;
  ramp?: readonly string[];
  gradient: DitherGradientFn;
  revealTrigger?: DitherRevealTrigger;
  revealDurationMs?: number;
  revealDelayMs?: number;
  idleBlink?: boolean;
  sweepCompletedRef?: { current: boolean };
}

/**
 * Mounts dithered canvas rendering, one-shot wave sweep playback (immediate or in-view),
 * subtle post-sweep idle blinking, reduced-motion bypass, and resize stability.
 */
export function mountDitheredCanvas({
  canvas,
  pixelSize = 6,
  gap = 1,
  ramp = DEFAULT_DARK_RAMP,
  gradient,
  revealTrigger = "static",
  revealDurationMs = DEFAULT_PIXEL_SWEEP_DURATION_MS,
  revealDelayMs = revealTrigger === "immediate" ? DEFAULT_PIXEL_SWEEP_DELAY_MS : 0,
  idleBlink = revealTrigger !== "static",
  sweepCompletedRef
}: MountDitheredCanvasOptions): () => void {
  let disposed = false;
  const isSweepTrigger = revealTrigger !== "static";
  const mql = queryReducedMotionMedia();
  let reducedMotion = Boolean(mql?.matches);
  const alreadyCompleted = Boolean(sweepCompletedRef?.current);
  let latestProgress = isSweepTrigger && !reducedMotion && !alreadyCompleted ? 0 : 1;
  let latestBlinkTimeMs: number | undefined;
  let paintBlinkFrame: ((timeMs: number) => void) | undefined;

  if (isSweepTrigger && (reducedMotion || alreadyCompleted) && sweepCompletedRef) {
    sweepCompletedRef.current = true;
  }

  const render = (
    progress: number = latestProgress,
    blinkTimeMs: number | undefined = latestBlinkTimeMs
  ) => {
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
    const options = { width: w, height: h, pixelSize, gap, ramp, gradient };
    if (progress >= 1 && idleBlink && !reducedMotion) {
      paintBlinkFrame = paintRestingDither(ctx, options);
      if (blinkTimeMs !== undefined) paintBlinkFrame(blinkTimeMs);
    } else {
      paintBlinkFrame = undefined;
      renderDitheredGrid(ctx, { ...options, sweepProgress: progress });
    }
  };

  let stopReveal: (() => void) | undefined;
  let stopBlink: (() => void) | undefined;

  const beginIdleBlink = () => {
    if (disposed || reducedMotion || !idleBlink || stopBlink) {
      return;
    }
    stopBlink = startIdlePixelBlink({
      onTick: (timeMs) => {
        if (disposed || reducedMotion) {
          return;
        }
        latestBlinkTimeMs = timeMs;
        if (paintBlinkFrame) paintBlinkFrame(timeMs);
        else render(1, timeMs);
      }
    });
  };

  if (isSweepTrigger && !reducedMotion && !alreadyCompleted) {
    stopReveal = scheduleDitherReveal({
      target: canvas,
      revealTrigger,
      durationMs: revealDurationMs,
      delayMs: revealDelayMs,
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
        if (sweepCompletedRef) {
          sweepCompletedRef.current = true;
        }
        beginIdleBlink();
      }
    });
  } else {
    render(1);
    if (idleBlink && !reducedMotion) {
      beginIdleBlink();
    }
  }

  const handleResize = () => {
    render(latestProgress, latestBlinkTimeMs);
  };

  const stopElementResize = observeElementResize(canvas, handleResize);
  const resizeTarget = getResizeEventTarget();
  resizeTarget?.addEventListener("resize", handleResize);

  const handleReducedMotionChange = (event: Pick<MediaQueryListEvent, "matches">) => {
    if (disposed) {
      return;
    }
    reducedMotion = event.matches;
    if (!event.matches) {
      return;
    }
    stopReveal?.();
    stopReveal = undefined;
    stopBlink?.();
    stopBlink = undefined;
    latestProgress = 1;
    latestBlinkTimeMs = undefined;
    if (isSweepTrigger && sweepCompletedRef) {
      sweepCompletedRef.current = true;
    }
    render(1, undefined);
  };
  mql?.addEventListener?.("change", handleReducedMotionChange);

  return () => {
    disposed = true;
    stopReveal?.();
    stopReveal = undefined;
    stopBlink?.();
    stopBlink = undefined;
    stopElementResize();
    resizeTarget?.removeEventListener("resize", handleResize);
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
  revealDelayMs?: number;
  idleBlink?: boolean;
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
  revealDelayMs,
  idleBlink,
  className,
  style
}: DitheredCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sweepCompletedRef = useRef(false);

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
      revealDelayMs,
      idleBlink,
      sweepCompletedRef
    });
  }, [pixelSize, gap, ramp, gradient, revealTrigger, revealDurationMs, revealDelayMs, idleBlink]);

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
