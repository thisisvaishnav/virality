import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountDitheredCanvas } from "../../src/client/components/ui/DitheredCanvas.js";
import {
  DEFAULT_DARK_RAMP,
  bottomPixelGradient,
  ctaPixelGradient,
  heroPixelGradient,
  studioAccentGradient
} from "../../src/client/components/ui/index.js";
import {
  REDUCED_MOTION_MEDIA_QUERY,
  prefersReducedMotion,
  renderDitheredGrid
} from "../../src/client/components/ui/pixelSweep.js";
import { LandingPage } from "../../src/client/pages/LandingPage.js";

interface DrawnPixel {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

function createRecordingCanvasContext() {
  const pixels: DrawnPixel[] = [];
  let fillStyle = "";
  const clearRect = vi.fn(() => {
    pixels.length = 0;
  });
  const fillRect = vi.fn((x: number, y: number, w: number, h: number) => {
    pixels.push({ x, y, w, h, color: fillStyle });
  });

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(value: string) {
      fillStyle = value;
    },
    clearRect,
    fillRect
  } as unknown as CanvasRenderingContext2D;

  return { ctx, pixels, clearRect, fillRect };
}

function createFakeCanvasEnvironment(options?: {
  width?: number;
  height?: number;
  reducedMotion?: boolean;
}) {
  let width = options?.width ?? 300;
  let height = options?.height ?? 120;
  let reducedMotion = options?.reducedMotion ?? false;
  let nextRafId = 1;

  const { ctx, pixels, clearRect, fillRect } = createRecordingCanvasContext();
  const canvas = {
    width: 0,
    height: 0,
    getBoundingClientRect: () => ({ width, height }),
    getContext: (type: "2d") => (type === "2d" ? ctx : null)
  };

  const rafQueue = new Map<number, (ts: number) => void>();
  const canceledRafIds: number[] = [];
  const resizeObserverCallbacks = new Set<() => void>();
  const windowResizeListeners = new Set<() => void>();
  const mediaChangeListeners = new Set<(event: { matches: boolean }) => void>();

  const requestAnimationFrame = vi.fn((cb: (ts: number) => void) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  });
  const cancelAnimationFrame = vi.fn((id: number) => {
    canceledRafIds.push(id);
    rafQueue.delete(id);
  });

  vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
  vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      expect(query).toBe(REDUCED_MOTION_MEDIA_QUERY);
      return {
        get matches() {
          return reducedMotion;
        },
        addEventListener: (_type: "change", listener: (event: { matches: boolean }) => void) => {
          mediaChangeListeners.add(listener);
        },
        removeEventListener: (
          _type: "change",
          listener: (event: { matches: boolean }) => void
        ) => {
          mediaChangeListeners.delete(listener);
        }
      };
    })
  );
  vi.stubGlobal(
    "ResizeObserver",
    class FakeResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        resizeObserverCallbacks.add(this.cb);
      }
      disconnect() {
        resizeObserverCallbacks.delete(this.cb);
      }
    }
  );
  vi.stubGlobal(
    "addEventListener",
    vi.fn((event: string, listener: () => void) => {
      if (event === "resize") {
        windowResizeListeners.add(listener);
      }
    })
  );
  vi.stubGlobal(
    "removeEventListener",
    vi.fn((event: string, listener: () => void) => {
      if (event === "resize") {
        windowResizeListeners.delete(listener);
      }
    })
  );

  return {
    canvas,
    pixels,
    clearRect,
    fillRect,
    requestAnimationFrame,
    cancelAnimationFrame,
    canceledRafIds,
    flushFrame(ts: number) {
      const next = rafQueue.entries().next();
      if (next.done) {
        return false;
      }
      const [id, cb] = next.value;
      rafQueue.delete(id);
      cb(ts);
      return true;
    },
    resizeContainer(nextWidth: number, nextHeight: number) {
      width = nextWidth;
      height = nextHeight;
      for (const cb of resizeObserverCallbacks) {
        cb();
      }
    },
    resizeWindow(nextWidth: number, nextHeight: number) {
      width = nextWidth;
      height = nextHeight;
      for (const listener of windowResizeListeners) {
        listener();
      }
    },
    setReducedMotion(next: boolean) {
      reducedMotion = next;
      for (const listener of mediaChangeListeners) {
        listener({ matches: next });
      }
    },
    get pendingRafCount() {
      return rafQueue.size;
    },
    get resizeObserverCount() {
      return resizeObserverCallbacks.size;
    },
    get windowResizeListenerCount() {
      return windowResizeListeners.size;
    },
    get mediaChangeListenerCount() {
      return mediaChangeListeners.size;
    }
  };
}

function installFakeIntersectionObserver() {
  let activeCallback: IntersectionObserverCallback | null = null;
  let observeCount = 0;
  const disconnect = vi.fn();

  vi.stubGlobal(
    "IntersectionObserver",
    class FakeIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        activeCallback = cb;
      }
      observe() {
        observeCount++;
      }
      disconnect() {
        disconnect();
      }
    }
  );

  return {
    disconnect,
    get observeCount() {
      return observeCount;
    },
    triggerEntry() {
      activeCallback?.(
        [{ isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    }
  };
}

function renderExpectedRestingPixels(
  gradient: typeof heroPixelGradient,
  width: number,
  height: number,
  pixelSize = 6,
  gap = 1
): DrawnPixel[] {
  const { ctx, pixels } = createRecordingCanvasContext();
  renderDitheredGrid(ctx, {
    width,
    height,
    pixelSize,
    gap,
    ramp: DEFAULT_DARK_RAMP,
    gradient,
    sweepProgress: 1
  });
  return pixels;
}

describe("pixel sweep reduced motion and resize stability", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("detects prefers-reduced-motion safely across matchMedia variants and missing window", () => {
    expect(REDUCED_MOTION_MEDIA_QUERY).toBe("(prefers-reduced-motion: reduce)");

    vi.stubGlobal("matchMedia", undefined);
    expect(prefersReducedMotion()).toBe(false);

    vi.stubGlobal("matchMedia", () => null);
    expect(prefersReducedMotion()).toBe(false);

    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === REDUCED_MOTION_MEDIA_QUERY
    }));
    expect(prefersReducedMotion()).toBe(true);

    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(prefersReducedMotion()).toBe(false);
  });

  it("bypasses RAF sweep and renders the final resting frame immediately for all landing gradients when prefers-reduced-motion: reduce matches", () => {
    for (const [gradient, pixelSize, width, height] of [
      [heroPixelGradient, 6, 300, 120],
      [studioAccentGradient, 5, 256, 96],
      [ctaPixelGradient, 6, 420, 180],
      [bottomPixelGradient, 6, 480, 200]
    ] as const) {
      const fake = createFakeCanvasEnvironment({ width, height, reducedMotion: true });
      const sweepCompletedRef = { current: false };

      const cleanup = mountDitheredCanvas({
        canvas: fake.canvas,
        pixelSize,
        gap: 1,
        ramp: DEFAULT_DARK_RAMP,
        gradient,
        revealTrigger: "immediate",
        sweepCompletedRef
      });

      expect(fake.requestAnimationFrame).not.toHaveBeenCalled();
      expect(fake.pendingRafCount).toBe(0);
      expect(sweepCompletedRef.current).toBe(true);
      expect(fake.pixels).toEqual(
        renderExpectedRestingPixels(gradient, width, height, pixelSize, 1)
      );

      // Resizing while reduced motion is active redraws resting gradient at updated dimensions without RAF
      fake.resizeContainer(width + 120, height + 60);
      expect(fake.canvas.width).toBe(width + 120);
      expect(fake.canvas.height).toBe(height + 60);
      expect(fake.requestAnimationFrame).not.toHaveBeenCalled();
      expect(fake.pixels).toEqual(
        renderExpectedRestingPixels(gradient, width + 120, height + 60, pixelSize, 1)
      );

      cleanup();
    }
  });

  it("preserves completed state and redraws static resting gradient on container/window resize and remount without replaying sweep", () => {
    const fake = createFakeCanvasEnvironment({ width: 300, height: 120, reducedMotion: false });
    const sweepCompletedRef = { current: false };

    const cleanup = mountDitheredCanvas({
      canvas: fake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      revealTrigger: "immediate",
      revealDurationMs: 4800,
      sweepCompletedRef
    });

    // Complete the one-shot sweep
    expect(fake.flushFrame(1000)).toBe(true);
    expect(fake.flushFrame(5800)).toBe(true);
    expect(sweepCompletedRef.current).toBe(true);
    expect(fake.pendingRafCount).toBe(0);
    const rafCallsAfterComplete = fake.requestAnimationFrame.mock.calls.length;

    // Container ResizeObserver resize after completion redraws static resting frame at new size
    fake.resizeContainer(480, 180);
    expect(fake.canvas.width).toBe(480);
    expect(fake.canvas.height).toBe(180);
    expect(fake.requestAnimationFrame.mock.calls.length).toBe(rafCallsAfterComplete);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(heroPixelGradient, 480, 180, 6, 1)
    );

    // Window resize event after completion redraws static resting frame at new size without replay
    fake.resizeWindow(640, 240);
    expect(fake.canvas.width).toBe(640);
    expect(fake.canvas.height).toBe(240);
    expect(fake.requestAnimationFrame.mock.calls.length).toBe(rafCallsAfterComplete);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(heroPixelGradient, 640, 240, 6, 1)
    );

    cleanup();

    // If effect re-runs after completion (e.g. parent re-render on resize), sweep does NOT replay
    const remountCleanup = mountDitheredCanvas({
      canvas: fake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      revealTrigger: "immediate",
      revealDurationMs: 4800,
      sweepCompletedRef
    });
    expect(fake.requestAnimationFrame.mock.calls.length).toBe(rafCallsAfterComplete);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(heroPixelGradient, 640, 240, 6, 1)
    );
    remountCleanup();
  });

  it("adapts dimensions cleanly during an in-progress sweep without crashing or leaking frames/observers", () => {
    const fake = createFakeCanvasEnvironment({ width: 300, height: 120, reducedMotion: false });
    const sweepCompletedRef = { current: false };

    const cleanup = mountDitheredCanvas({
      canvas: fake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      revealTrigger: "immediate",
      revealDurationMs: 4800,
      sweepCompletedRef
    });

    expect(fake.resizeObserverCount).toBe(1);
    expect(fake.windowResizeListenerCount).toBe(1);
    expect(fake.mediaChangeListenerCount).toBe(1);
    expect(fake.pendingRafCount).toBe(1);

    // Advance partway through the sweep (2400ms -> easeOutCubic(0.5) = 0.875)
    expect(fake.flushFrame(1000)).toBe(true);
    expect(fake.flushFrame(3400)).toBe(true);
    expect(sweepCompletedRef.current).toBe(false);
    expect(fake.pendingRafCount).toBe(1);
    const rafCountBeforeResize = fake.requestAnimationFrame.mock.calls.length;

    // Resize while sweep is in progress -> updates dimensions at current progress without starting a second RAF loop
    fake.resizeContainer(420, 160);
    expect(fake.canvas.width).toBe(420);
    expect(fake.canvas.height).toBe(160);
    expect(fake.requestAnimationFrame.mock.calls.length).toBe(rafCountBeforeResize);
    expect(fake.pendingRafCount).toBe(1);

    // Degenerate zero or non-finite dimensions do not crash
    fake.resizeWindow(0, Number.NaN);
    expect(fake.canvas.width).toBe(1);
    expect(fake.canvas.height).toBe(1);
    expect(fake.pendingRafCount).toBe(1);

    // Recover to normal size and finish sweep cleanly
    fake.resizeContainer(360, 140);
    expect(fake.flushFrame(5800)).toBe(true);
    expect(sweepCompletedRef.current).toBe(true);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(heroPixelGradient, 360, 140, 6, 1)
    );

    // Cleanup removes all observers and listeners
    cleanup();
    expect(fake.resizeObserverCount).toBe(0);
    expect(fake.windowResizeListenerCount).toBe(0);
    expect(fake.mediaChangeListenerCount).toBe(0);
    expect(fake.pendingRafCount).toBe(0);
  });

  it("cancels an active sweep on unmount or dynamic reduced-motion toggle and ignores late callbacks", () => {
    const fake = createFakeCanvasEnvironment({ width: 300, height: 120, reducedMotion: false });
    const sweepCompletedRef = { current: false };

    const cleanupDynamic = mountDitheredCanvas({
      canvas: fake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: studioAccentGradient,
      revealTrigger: "immediate",
      revealDurationMs: 4800,
      sweepCompletedRef
    });

    expect(fake.flushFrame(1000)).toBe(true);
    expect(fake.pendingRafCount).toBe(1);

    // Toggling reduced-motion ON mid-sweep cancels RAF immediately and draws resting frame
    fake.setReducedMotion(true);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.canceledRafIds).toHaveLength(1);
    expect(sweepCompletedRef.current).toBe(true);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(studioAccentGradient, 300, 120, 6, 1)
    );
    cleanupDynamic();

    // Unmounting mid-sweep cancels pending RAF and ignores late resize or null-context draws
    const midUnmount = createFakeCanvasEnvironment({ width: 240, height: 100, reducedMotion: false });
    const cleanupMid = mountDitheredCanvas({
      canvas: midUnmount.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      revealTrigger: "immediate"
    });
    expect(midUnmount.pendingRafCount).toBe(1);
    cleanupMid();
    expect(midUnmount.pendingRafCount).toBe(0);
    expect(midUnmount.canceledRafIds).toHaveLength(1);
    expect(midUnmount.resizeObserverCount).toBe(0);
    expect(midUnmount.windowResizeListenerCount).toBe(0);
    expect(midUnmount.mediaChangeListenerCount).toBe(0);

    // Null 2D context does not throw on mount or resize
    const nullCtxCleanup = mountDitheredCanvas({
      canvas: {
        width: 0,
        height: 0,
        getBoundingClientRect: () => ({ width: 200, height: 100 }),
        getContext: () => null
      },
      gradient: heroPixelGradient,
      revealTrigger: "immediate"
    });
    expect(() => midUnmount.resizeContainer(300, 150)).not.toThrow();
    nullCtxCleanup();

    // SSR / Node render of LandingPage with all 4 canvases does not crash without window
    vi.unstubAllGlobals();
    const landingHtml = renderToStaticMarkup(h(LandingPage));
    expect(landingHtml).toContain('id="hero-pixel-gradient"');
    expect(landingHtml).toContain('id="studio-pixel-accent"');
    expect(landingHtml).toContain('id="cta-pixel-gradient"');
    expect(landingHtml).toContain('id="bottom-pixel-gradient"');
  });

  it("integrates in-view IntersectionObserver scheduling with reduced-motion bypass, resize stability, and cleanup", () => {
    // Reduced-motion active bypasses viewport observer and RAF for in-view canvases
    const reducedFake = createFakeCanvasEnvironment({ width: 420, height: 180, reducedMotion: true });
    const reducedObserver = installFakeIntersectionObserver();
    const reducedCompleted = { current: false };
    const stopReduced = mountDitheredCanvas({
      canvas: reducedFake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: ctaPixelGradient,
      revealTrigger: "in-view",
      sweepCompletedRef: reducedCompleted
    });
    expect(reducedObserver.observeCount).toBe(0);
    expect(reducedFake.requestAnimationFrame).not.toHaveBeenCalled();
    expect(reducedCompleted.current).toBe(true);
    expect(reducedFake.pixels).toEqual(
      renderExpectedRestingPixels(ctaPixelGradient, 420, 180, 6, 1)
    );
    reducedFake.resizeContainer(520, 200);
    expect(reducedFake.pixels).toEqual(
      renderExpectedRestingPixels(ctaPixelGradient, 520, 200, 6, 1)
    );
    stopReduced();

    // Normal motion: stays empty across resizes until viewport entry, completes once, and does not re-observe on remount
    const fake = createFakeCanvasEnvironment({ width: 420, height: 180, reducedMotion: false });
    const observer = installFakeIntersectionObserver();
    const sweepCompletedRef = { current: false };

    const stopInView = mountDitheredCanvas({
      canvas: fake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: ctaPixelGradient,
      revealTrigger: "in-view",
      revealDurationMs: 4800,
      sweepCompletedRef
    });

    expect(observer.observeCount).toBe(1);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.pixels).toHaveLength(0);

    // Resizing before entering viewport keeps canvas empty at updated dimensions
    fake.resizeContainer(480, 200);
    expect(fake.canvas.width).toBe(480);
    expect(fake.canvas.height).toBe(200);
    expect(fake.pixels).toHaveLength(0);
    expect(fake.pendingRafCount).toBe(0);

    // Entering viewport disconnects observer and runs one-shot sweep
    observer.triggerEntry();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    expect(fake.pendingRafCount).toBe(1);
    expect(fake.flushFrame(1000)).toBe(true);
    expect(fake.flushFrame(5800)).toBe(true);
    expect(sweepCompletedRef.current).toBe(true);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(ctaPixelGradient, 480, 200, 6, 1)
    );

    // Resizing or remounting after completion keeps resting frame without re-observing or replaying
    fake.resizeWindow(540, 220);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(ctaPixelGradient, 540, 220, 6, 1)
    );
    stopInView();

    const remountStop = mountDitheredCanvas({
      canvas: fake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: bottomPixelGradient,
      revealTrigger: "in-view",
      sweepCompletedRef
    });
    expect(observer.observeCount).toBe(1);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.pixels).toEqual(
      renderExpectedRestingPixels(bottomPixelGradient, 540, 220, 6, 1)
    );
    remountStop();

    // Toggling reduced-motion ON while still waiting out-of-view disconnects observer and draws resting frame
    const waitingFake = createFakeCanvasEnvironment({ width: 320, height: 140, reducedMotion: false });
    const waitingObserver = installFakeIntersectionObserver();
    const waitingCompleted = { current: false };
    const stopWaiting = mountDitheredCanvas({
      canvas: waitingFake.canvas,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: bottomPixelGradient,
      revealTrigger: "in-view",
      sweepCompletedRef: waitingCompleted
    });
    expect(waitingFake.pixels).toHaveLength(0);
    waitingFake.setReducedMotion(true);
    expect(waitingObserver.disconnect).toHaveBeenCalledTimes(1);
    expect(waitingCompleted.current).toBe(true);
    expect(waitingFake.pixels).toEqual(
      renderExpectedRestingPixels(bottomPixelGradient, 320, 140, 6, 1)
    );
    stopWaiting();
  });
});
