import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicFooter } from "../../src/client/components/PublicFooter.js";
import { AtmosphericSection } from "../../src/client/components/layout/index.js";
import {
  DEFAULT_DARK_RAMP,
  DitheredCanvas,
  bottomPixelGradient,
  ctaPixelGradient,
  renderDitheredGrid,
  scheduleDitherReveal
} from "../../src/client/components/ui/index.js";
import { FaqPage } from "../../src/client/pages/FaqPage.js";
import { LandingPage } from "../../src/client/pages/LandingPage.js";
import { PricingPage } from "../../src/client/pages/PricingPage.js";
import { PrivacyPage } from "../../src/client/pages/PrivacyPage.js";

function createFakeRaf() {
  let nextId = 1;
  const queue = new Map<number, (timestamp: number) => void>();
  const canceled: number[] = [];

  return {
    queue,
    canceled,
    requestFrame: (cb: (timestamp: number) => void) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    },
    cancelFrame: (id: number) => {
      canceled.push(id);
      queue.delete(id);
    },
    flushNext: (timestamp: number) => {
      const entry = queue.entries().next();
      if (entry.done) {
        return false;
      }
      const [id, cb] = entry.value;
      queue.delete(id);
      cb(timestamp);
      return true;
    }
  };
}

describe("viewport-triggered pixel sweep", () => {
  it("opts cta-pixel-gradient and bottom-pixel-gradient into in-view on LandingPage while leaving other routes static", () => {
    const inViewCanvasHtml = renderToStaticMarkup(
      h(DitheredCanvas, {
        id: "in-view-test",
        gradient: ctaPixelGradient,
        revealTrigger: "in-view"
      })
    );
    expect(inViewCanvasHtml).toContain('data-reveal-trigger="in-view"');

    const inViewSectionHtml = renderToStaticMarkup(
      h(AtmosphericSection, {
        canvasId: "in-view-section",
        gradient: bottomPixelGradient,
        revealTrigger: "in-view",
        children: "Footer"
      })
    );
    expect(inViewSectionHtml).toContain('id="in-view-section"');
    expect(inViewSectionHtml).toContain('data-reveal-trigger="in-view"');

    const landingHtml = renderToStaticMarkup(h(LandingPage));
    expect(landingHtml).toMatch(/id="hero-pixel-gradient"[^>]*data-reveal-trigger="immediate"/);
    expect(landingHtml).toMatch(/id="studio-pixel-accent"[^>]*data-reveal-trigger="immediate"/);
    expect(landingHtml).toMatch(/id="cta-pixel-gradient"[^>]*data-reveal-trigger="in-view"/);
    expect(landingHtml).toMatch(/id="bottom-pixel-gradient"[^>]*data-reveal-trigger="in-view"/);

    for (const staticElement of [
      h(PricingPage),
      h(FaqPage),
      h(PrivacyPage),
      h(PublicFooter)
    ]) {
      const html = renderToStaticMarkup(staticElement);
      expect(html).not.toContain('data-reveal-trigger="in-view"');
    }
  });

  it("keeps in-view canvases unrendered at progress=0 until entering viewport, then runs one-time sweep without replaying", () => {
    const raf = createFakeRaf();
    const target = { id: "cta-pixel-gradient" } as unknown as Element;
    const progressFrames: number[] = [];
    const onComplete = vi.fn();
    const disconnect = vi.fn();
    let triggerIntersection: (() => void) | null = null;

    const cleanup = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (progress) => progressFrames.push(progress),
      onComplete,
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
      observeViewport: (observedTarget, onEnterViewport) => {
        expect(observedTarget).toBe(target);
        triggerIntersection = onEnterViewport;
        return { disconnect };
      }
    });

    // Before entering viewport: rendered empty at 0, no RAF scheduled
    expect(progressFrames).toEqual([0]);
    expect(raf.queue.size).toBe(0);
    expect(disconnect).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();

    // Entering viewport starts the ~2.4s cubic ease-out sweep and disconnects observer
    triggerIntersection!();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(1);

    // Advance sweep: first frame establishes t=0, then 1200ms -> 0.875, then 2400ms -> 1
    expect(raf.flushNext(500)).toBe(true);
    expect(raf.flushNext(1700)).toBe(true);
    expect(progressFrames[progressFrames.length - 1]).toBeCloseTo(0.875, 6);
    expect(onComplete).not.toHaveBeenCalled();

    // Scrolling away / duplicate intersection trigger while running or after completion must not replay
    triggerIntersection!();
    expect(raf.queue.size).toBe(1);

    expect(raf.flushNext(2900)).toBe(true);
    expect(progressFrames[progressFrames.length - 1]).toBe(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(0);

    // Triggering intersection again after completion does not replay
    triggerIntersection!();
    expect(raf.queue.size).toBe(0);
    expect(onComplete).toHaveBeenCalledTimes(1);

    cleanup();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("integrates with global IntersectionObserver, ignores non-intersecting entries, and handles fast bottom scroll for multiple canvases", () => {
    interface ObserverInstance {
      callback: IntersectionObserverCallback;
      options: IntersectionObserverInit | undefined;
      observed: Element[];
      disconnect: ReturnType<typeof vi.fn<() => void>>;
    }
    const instances: ObserverInstance[] = [];

    class FakeIntersectionObserver {
      private record: ObserverInstance;
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.record = {
          callback,
          options,
          observed: [],
          disconnect: vi.fn()
        };
        instances.push(this.record);
      }
      observe(target: Element) {
        this.record.observed.push(target);
      }
      disconnect() {
        this.record.disconnect();
      }
    }

    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

    const raf = createFakeRaf();
    const ctaTarget = { id: "cta-pixel-gradient" } as unknown as Element;
    const bottomTarget = { id: "bottom-pixel-gradient" } as unknown as Element;
    const ctaFrames: number[] = [];
    const bottomFrames: number[] = [];
    const ctaComplete = vi.fn();
    const bottomComplete = vi.fn();

    const stopCta = scheduleDitherReveal({
      target: ctaTarget,
      revealTrigger: "in-view",
      onProgress: (p) => ctaFrames.push(p),
      onComplete: ctaComplete,
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame
    });
    const stopBottom = scheduleDitherReveal({
      target: bottomTarget,
      revealTrigger: "in-view",
      onProgress: (p) => bottomFrames.push(p),
      onComplete: bottomComplete,
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame
    });

    expect(instances).toHaveLength(2);
    expect(instances[0]!.observed).toEqual([ctaTarget]);
    expect(instances[1]!.observed).toEqual([bottomTarget]);
    expect(ctaFrames).toEqual([0]);
    expect(bottomFrames).toEqual([0]);
    expect(raf.queue.size).toBe(0);

    // Initial non-intersecting delivery on page load keeps both canvases empty
    instances[0]!.callback(
      [{ target: ctaTarget, isIntersecting: false, intersectionRatio: 0 } as unknown as IntersectionObserverEntry],
      instances[0] as unknown as IntersectionObserver
    );
    instances[1]!.callback(
      [{ target: bottomTarget, isIntersecting: false, intersectionRatio: 0 } as unknown as IntersectionObserverEntry],
      instances[1] as unknown as IntersectionObserver
    );
    expect(raf.queue.size).toBe(0);
    expect(instances[0]!.disconnect).not.toHaveBeenCalled();
    expect(instances[1]!.disconnect).not.toHaveBeenCalled();

    // Fast scroll to the bottom makes both canvases intersect
    instances[0]!.callback(
      [
        { target: ctaTarget, isIntersecting: false, intersectionRatio: 0 } as unknown as IntersectionObserverEntry,
        { target: ctaTarget, isIntersecting: true, intersectionRatio: 0.2 } as unknown as IntersectionObserverEntry
      ],
      instances[0] as unknown as IntersectionObserver
    );
    instances[1]!.callback(
      [{ target: bottomTarget, isIntersecting: true, intersectionRatio: 0.4 } as unknown as IntersectionObserverEntry],
      instances[1] as unknown as IntersectionObserver
    );

    expect(instances[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(instances[1]!.disconnect).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(2);

    // Drive both RAF loops to completion with monotonic timestamps
    let ts = 1000;
    while (raf.queue.size > 0) {
      raf.flushNext(ts);
      ts += 1200;
    }

    expect(ctaFrames[ctaFrames.length - 1]).toBe(1);
    expect(bottomFrames[bottomFrames.length - 1]).toBe(1);
    expect(ctaComplete).toHaveBeenCalledTimes(1);
    expect(bottomComplete).toHaveBeenCalledTimes(1);

    stopCta();
    stopBottom();
  });

  it("falls back cleanly to sweeping immediately when IntersectionObserver is unavailable", () => {
    vi.stubGlobal("IntersectionObserver", undefined);

    const raf = createFakeRaf();
    const target = { id: "cta-pixel-gradient" } as unknown as Element;
    const frames: number[] = [];
    const onComplete = vi.fn();

    const cleanup = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (p) => frames.push(p),
      onComplete,
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame
    });

    expect(frames).toEqual([0]);
    expect(raf.queue.size).toBe(1);

    raf.flushNext(100);
    raf.flushNext(2500);
    expect(frames[frames.length - 1]).toBe(1);
    expect(onComplete).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it("contrasts static, immediate, and in-view scheduling and cancels observers/RAFs cleanly on unmount", () => {
    const raf = createFakeRaf();
    const observeViewport = vi.fn<
      (target: Element, onEnter: () => void) => { disconnect: () => void }
    >(() => ({ disconnect: vi.fn() }));
    const target = { id: "test-canvas" } as unknown as Element;

    // Static: immediate progress=1, no observer, no RAF
    const staticFrames: number[] = [];
    const stopStatic = scheduleDitherReveal({
      target,
      revealTrigger: "static",
      onProgress: (p) => staticFrames.push(p),
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
      observeViewport
    });
    expect(staticFrames).toEqual([1]);
    expect(observeViewport).not.toHaveBeenCalled();
    expect(raf.queue.size).toBe(0);
    stopStatic();

    // Immediate: starts RAF at 0 without observer
    const immediateFrames: number[] = [];
    const stopImmediate = scheduleDitherReveal({
      target,
      revealTrigger: "immediate",
      onProgress: (p) => immediateFrames.push(p),
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
      observeViewport
    });
    expect(immediateFrames).toEqual([0]);
    expect(observeViewport).not.toHaveBeenCalled();
    expect(raf.queue.size).toBe(1);
    stopImmediate();
    expect(raf.queue.size).toBe(0);
    expect(raf.canceled).toHaveLength(1);

    // In-view unmounted before entering viewport: disconnects observer and ignores late entry
    const disconnect = vi.fn();
    let lateEnter: (() => void) | null = null;
    const inViewFrames: number[] = [];
    const stopInView = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (p) => inViewFrames.push(p),
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
      observeViewport: (_target, onEnter) => {
        lateEnter = onEnter;
        return { disconnect };
      }
    });
    expect(inViewFrames).toEqual([0]);
    expect(raf.queue.size).toBe(0);
    stopInView();
    expect(disconnect).toHaveBeenCalledTimes(1);
    lateEnter!();
    expect(raf.queue.size).toBe(0);
  });

  it("renders ctaPixelGradient and bottomPixelGradient empty at progress=0 and identical to resting static at progress=1", () => {
    for (const gradient of [ctaPixelGradient, bottomPixelGradient]) {
      const emptyPixels: unknown[] = [];
      const emptyCtx = {
        fillStyle: "",
        clearRect: vi.fn(),
        fillRect: vi.fn((...args: unknown[]) => emptyPixels.push(args))
      } as unknown as CanvasRenderingContext2D;

      renderDitheredGrid(emptyCtx, {
        width: 320,
        height: 140,
        pixelSize: 6,
        gap: 1,
        ramp: DEFAULT_DARK_RAMP,
        gradient,
        sweepProgress: 0
      });
      expect(emptyPixels).toHaveLength(0);

      const staticPixels: unknown[] = [];
      const staticCtx = {
        fillStyle: "",
        clearRect: vi.fn(),
        fillRect: vi.fn((...args: unknown[]) => staticPixels.push(args))
      } as unknown as CanvasRenderingContext2D;
      renderDitheredGrid(staticCtx, {
        width: 320,
        height: 140,
        pixelSize: 6,
        gap: 1,
        ramp: DEFAULT_DARK_RAMP,
        gradient
      });

      const completedPixels: unknown[] = [];
      const completedCtx = {
        fillStyle: "",
        clearRect: vi.fn(),
        fillRect: vi.fn((...args: unknown[]) => completedPixels.push(args))
      } as unknown as CanvasRenderingContext2D;
      renderDitheredGrid(completedCtx, {
        width: 320,
        height: 140,
        pixelSize: 6,
        gap: 1,
        ramp: DEFAULT_DARK_RAMP,
        gradient,
        sweepProgress: 1
      });

      expect(completedPixels.length).toBeGreaterThan(0);
      expect(completedPixels).toEqual(staticPixels);
    }
  });
});
