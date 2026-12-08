import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicFooter } from "../../src/client/components/PublicFooter.js";
import { AtmosphericSection } from "../../src/client/components/layout/index.js";
import { scheduleDitherReveal } from "../../src/client/components/ui/DitheredCanvas.js";
import {
  DEFAULT_DARK_RAMP,
  DitheredCanvas,
  bottomPixelGradient,
  ctaPixelGradient
} from "../../src/client/components/ui/index.js";
import { renderDitheredGrid } from "../../src/client/components/ui/pixelSweep.js";
import { FaqPage } from "../../src/client/pages/FaqPage.js";
import { LandingPage } from "../../src/client/pages/LandingPage.js";
import { PricingPage } from "../../src/client/pages/PricingPage.js";
import { PrivacyPage } from "../../src/client/pages/PrivacyPage.js";

function installFakeRaf() {
  let nextId = 1;
  const queue = new Map<number, (timestamp: number) => void>();
  const canceled: number[] = [];

  vi.stubGlobal("requestAnimationFrame", (cb: (timestamp: number) => void) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    canceled.push(id);
    queue.delete(id);
  });

  return {
    queue,
    canceled,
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

interface FakeObserverInstance {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  observed: Element[];
  disconnect: ReturnType<typeof vi.fn<() => void>>;
}

function installFakeIntersectionObserver() {
  const instances: FakeObserverInstance[] = [];

  class FakeIntersectionObserver {
    private record: FakeObserverInstance;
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

  return {
    instances,
    deliver(index: number, entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>) {
      const instance = instances[index]!;
      instance.callback(
        entries as unknown as IntersectionObserverEntry[],
        instance as unknown as IntersectionObserver
      );
    }
  };
}

function createRecordingCanvasContext() {
  const pixels: unknown[] = [];
  let fillStyle = "";
  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(value: string) {
      fillStyle = value;
    },
    clearRect: vi.fn(),
    fillRect: vi.fn((...args: unknown[]) => pixels.push(args))
  } as unknown as CanvasRenderingContext2D;

  return { ctx, pixels };
}

function createFakeTarget(id: string) {
  return {
    id,
    width: 0,
    height: 0,
    getBoundingClientRect: () => ({ width: 320, height: 140 }),
    getContext: () => null
  };
}

describe("viewport-triggered pixel sweep", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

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
    const raf = installFakeRaf();
    const observer = installFakeIntersectionObserver();
    const target = createFakeTarget("cta-pixel-gradient");
    const progressFrames: number[] = [];
    const onComplete = vi.fn();

    const cleanup = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (progress) => progressFrames.push(progress),
      onComplete
    });

    // Before entering viewport: rendered empty at 0, no RAF scheduled
    expect(observer.instances).toHaveLength(1);
    expect(observer.instances[0]!.observed).toEqual([target]);
    expect(progressFrames).toEqual([0]);
    expect(raf.queue.size).toBe(0);
    expect(observer.instances[0]!.disconnect).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();

    // Entering viewport starts the ~8.0s cubic ease-out sweep immediately and disconnects observer
    observer.deliver(0, [
      { target: target as unknown as Element, isIntersecting: true, intersectionRatio: 0.5 }
    ]);
    expect(observer.instances[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(1);

    // Advance sweep: first frame establishes t=0, then 4000ms -> 0.875, then 8000ms -> 1
    expect(raf.flushNext(500)).toBe(true);
    expect(raf.flushNext(4500)).toBe(true);
    expect(progressFrames[progressFrames.length - 1]).toBeCloseTo(0.875, 6);
    expect(onComplete).not.toHaveBeenCalled();

    // Scrolling away / duplicate intersection trigger while running or after completion must not replay
    observer.deliver(0, [
      { target: target as unknown as Element, isIntersecting: true, intersectionRatio: 1 }
    ]);
    expect(raf.queue.size).toBe(1);

    expect(raf.flushNext(8500)).toBe(true);
    expect(progressFrames[progressFrames.length - 1]).toBe(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(0);

    // Triggering intersection again after completion does not replay
    observer.deliver(0, [
      { target: target as unknown as Element, isIntersecting: true, intersectionRatio: 1 }
    ]);
    expect(raf.queue.size).toBe(0);
    expect(onComplete).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it("integrates with global IntersectionObserver, ignores non-intersecting entries, and handles fast bottom scroll for multiple canvases", () => {
    const raf = installFakeRaf();
    const observer = installFakeIntersectionObserver();
    const ctaTarget = createFakeTarget("cta-pixel-gradient");
    const bottomTarget = createFakeTarget("bottom-pixel-gradient");
    const ctaFrames: number[] = [];
    const bottomFrames: number[] = [];
    const ctaComplete = vi.fn();
    const bottomComplete = vi.fn();

    const stopCta = scheduleDitherReveal({
      target: ctaTarget,
      revealTrigger: "in-view",
      onProgress: (p) => ctaFrames.push(p),
      onComplete: ctaComplete
    });
    const stopBottom = scheduleDitherReveal({
      target: bottomTarget,
      revealTrigger: "in-view",
      onProgress: (p) => bottomFrames.push(p),
      onComplete: bottomComplete
    });

    expect(observer.instances).toHaveLength(2);
    expect(observer.instances[0]!.observed).toEqual([ctaTarget]);
    expect(observer.instances[1]!.observed).toEqual([bottomTarget]);
    expect(ctaFrames).toEqual([0]);
    expect(bottomFrames).toEqual([0]);
    expect(raf.queue.size).toBe(0);

    // Initial non-intersecting delivery on page load keeps both canvases empty
    observer.deliver(0, [
      { target: ctaTarget as unknown as Element, isIntersecting: false, intersectionRatio: 0 }
    ]);
    observer.deliver(1, [
      { target: bottomTarget as unknown as Element, isIntersecting: false, intersectionRatio: 0 }
    ]);
    expect(raf.queue.size).toBe(0);
    expect(observer.instances[0]!.disconnect).not.toHaveBeenCalled();
    expect(observer.instances[1]!.disconnect).not.toHaveBeenCalled();

    // Fast scroll to the bottom makes both canvases intersect
    observer.deliver(0, [
      { target: ctaTarget as unknown as Element, isIntersecting: false, intersectionRatio: 0 },
      { target: ctaTarget as unknown as Element, isIntersecting: true, intersectionRatio: 0.2 }
    ]);
    observer.deliver(1, [
      { target: bottomTarget as unknown as Element, isIntersecting: true, intersectionRatio: 0.4 }
    ]);

    expect(observer.instances[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(observer.instances[1]!.disconnect).toHaveBeenCalledTimes(1);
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

    const raf = installFakeRaf();
    const target = createFakeTarget("cta-pixel-gradient");
    const frames: number[] = [];
    const onComplete = vi.fn();

    const cleanup = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (p) => frames.push(p),
      onComplete
    });

    expect(frames).toEqual([0]);
    expect(raf.queue.size).toBe(1);

    raf.flushNext(100);
    raf.flushNext(8100);
    expect(frames[frames.length - 1]).toBe(1);
    expect(onComplete).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it("disconnects cleanly when IntersectionObserver fires synchronously during registration", () => {
    const raf = installFakeRaf();
    const target = createFakeTarget("cta-pixel-gradient");
    const disconnectCalls: number[] = [];

    class SyncObserveIntersectionObserver {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe(observedTarget: Element) {
        this.cb(
          [{ target: observedTarget, isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        );
      }
      disconnect() {
        disconnectCalls.push(1);
      }
    }

    vi.stubGlobal("IntersectionObserver", SyncObserveIntersectionObserver);
    const frames: number[] = [];
    const cleanup = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (p) => frames.push(p)
    });

    expect(frames).toEqual([0]);
    expect(disconnectCalls).toHaveLength(1);
    expect(raf.queue.size).toBe(1);
    cleanup();

    // Also handle synchronous callback inside constructor before observe() returns
    const ctorDisconnectCalls: number[] = [];
    class SyncCtorIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        cb(
          [{ target: target as unknown as Element, isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        );
      }
      observe() {}
      disconnect() {
        ctorDisconnectCalls.push(1);
      }
    }

    vi.stubGlobal("IntersectionObserver", SyncCtorIntersectionObserver);
    const ctorFrames: number[] = [];
    const ctorCleanup = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (p) => ctorFrames.push(p)
    });

    expect(ctorFrames).toEqual([0]);
    expect(ctorDisconnectCalls).toHaveLength(1);
    ctorCleanup();
  });

  it("contrasts static, immediate, and in-view scheduling and cancels observers/RAFs cleanly on unmount", () => {
    const raf = installFakeRaf();
    const observer = installFakeIntersectionObserver();
    const target = createFakeTarget("test-canvas");

    // Static: immediate progress=1, no observer, no RAF
    const staticFrames: number[] = [];
    const stopStatic = scheduleDitherReveal({
      target,
      revealTrigger: "static",
      onProgress: (p) => staticFrames.push(p)
    });
    expect(staticFrames).toEqual([1]);
    expect(observer.instances).toHaveLength(0);
    expect(raf.queue.size).toBe(0);
    stopStatic();

    // Immediate: holds empty at 0 for 200ms after landing without observer
    const immediateFrames: number[] = [];
    const stopImmediate = scheduleDitherReveal({
      target,
      revealTrigger: "immediate",
      onProgress: (p) => immediateFrames.push(p)
    });
    expect(immediateFrames).toEqual([0]);
    expect(observer.instances).toHaveLength(0);
    expect(raf.queue.size).toBe(1);
    expect(raf.flushNext(1000)).toBe(true);
    expect(raf.flushNext(1100)).toBe(true); // 100ms < 200ms landing delay -> still empty at 0
    expect(immediateFrames).toEqual([0]);
    stopImmediate();
    expect(raf.queue.size).toBe(0);
    expect(raf.canceled).toHaveLength(1);

    // In-view unmounted before entering viewport: disconnects observer and ignores late entry
    const inViewFrames: number[] = [];
    const stopInView = scheduleDitherReveal({
      target,
      revealTrigger: "in-view",
      onProgress: (p) => inViewFrames.push(p)
    });
    expect(observer.instances).toHaveLength(1);
    expect(inViewFrames).toEqual([0]);
    expect(raf.queue.size).toBe(0);
    stopInView();
    expect(observer.instances[0]!.disconnect).toHaveBeenCalledTimes(1);
    observer.deliver(0, [
      { target: target as unknown as Element, isIntersecting: true, intersectionRatio: 1 }
    ]);
    expect(raf.queue.size).toBe(0);
  });

  it("renders ctaPixelGradient and bottomPixelGradient empty at progress=0 and identical to resting static at progress=1", () => {
    for (const gradient of [ctaPixelGradient, bottomPixelGradient]) {
      const empty = createRecordingCanvasContext();
      renderDitheredGrid(empty.ctx, {
        width: 320,
        height: 140,
        pixelSize: 6,
        gap: 1,
        ramp: DEFAULT_DARK_RAMP,
        gradient,
        sweepProgress: 0
      });
      expect(empty.pixels).toHaveLength(0);

      const resting = createRecordingCanvasContext();
      renderDitheredGrid(resting.ctx, {
        width: 320,
        height: 140,
        pixelSize: 6,
        gap: 1,
        ramp: DEFAULT_DARK_RAMP,
        gradient
      });

      const completed = createRecordingCanvasContext();
      renderDitheredGrid(completed.ctx, {
        width: 320,
        height: 140,
        pixelSize: 6,
        gap: 1,
        ramp: DEFAULT_DARK_RAMP,
        gradient,
        sweepProgress: 1
      });

      expect(completed.pixels.length).toBeGreaterThan(0);
      expect(completed.pixels).toEqual(resting.pixels);
    }
  });
});
