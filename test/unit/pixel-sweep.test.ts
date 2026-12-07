import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicFooter } from "../../src/client/components/PublicFooter.js";
import { AtmosphericSection } from "../../src/client/components/layout/index.js";
import {
  DEFAULT_DARK_RAMP,
  DitheredCanvas,
  heroPixelGradient,
  studioAccentGradient
} from "../../src/client/components/ui/index.js";
import {
  DEFAULT_PIXEL_SWEEP_DURATION_MS,
  computeSweepProgress,
  easeOutCubic,
  renderDitheredGrid,
  startPixelSweep
} from "../../src/client/components/ui/pixelSweep.js";
import { FaqPage } from "../../src/client/pages/FaqPage.js";
import { LandingPage } from "../../src/client/pages/LandingPage.js";
import { PricingPage } from "../../src/client/pages/PricingPage.js";
import { PrivacyPage } from "../../src/client/pages/PrivacyPage.js";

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
  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(value: string) {
      fillStyle = value;
    },
    clearRect: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      pixels.push({ x, y, w, h, color: fillStyle });
    })
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    clearRect: ctx.clearRect,
    pixels
  };
}

function installFakeRaf() {
  let nextId = 1;
  const queue = new Map<number, (ts: number) => void>();
  const canceled: number[] = [];

  vi.stubGlobal("requestAnimationFrame", (cb: (ts: number) => void) => {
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
    flushFrame(ts: number) {
      const entry = queue.entries().next();
      if (entry.done) {
        return false;
      }
      const [id, cb] = entry.value;
      queue.delete(id);
      cb(ts);
      return true;
    }
  };
}

describe("pixel sweep progression", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("uses a 2400ms default duration and cubic ease-out deceleration clamped to [0, 1]", () => {
    expect(DEFAULT_PIXEL_SWEEP_DURATION_MS).toBe(2400);

    expect(easeOutCubic(-0.25)).toBe(0);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 6);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(1.5)).toBe(1);

    // Cubic ease-out covers more distance in the first half than the second half
    const q1 = computeSweepProgress(600);
    const half = computeSweepProgress(1200);
    const q3 = computeSweepProgress(1800);
    expect(computeSweepProgress(-100)).toBe(0);
    expect(computeSweepProgress(0)).toBe(0);
    expect(q1).toBeGreaterThan(0.25);
    expect(half).toBeCloseTo(0.875, 6);
    expect(q3).toBeGreaterThan(half);
    expect(q3 - half).toBeLessThan(half - q1);
    expect(computeSweepProgress(2400)).toBe(1);
    expect(computeSweepProgress(3000)).toBe(1);
  });

  it("starts completely empty at progress=0 and converges identically to the static resting layout at progress=1", () => {
    const heroEmpty = createRecordingCanvasContext();
    renderDitheredGrid(heroEmpty.ctx, {
      width: 300,
      height: 120,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 0
    });
    expect(heroEmpty.clearRect).toHaveBeenCalledWith(0, 0, 300, 120);
    expect(heroEmpty.pixels).toHaveLength(0);

    const studioEmpty = createRecordingCanvasContext();
    renderDitheredGrid(studioEmpty.ctx, {
      width: 256,
      height: 96,
      pixelSize: 5,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: studioAccentGradient,
      sweepProgress: 0
    });
    expect(studioEmpty.clearRect).toHaveBeenCalledWith(0, 0, 256, 96);
    expect(studioEmpty.pixels).toHaveLength(0);

    // At sweepProgress = 1, output must be bit-for-bit identical to static resting render
    const heroStatic = createRecordingCanvasContext();
    renderDitheredGrid(heroStatic.ctx, {
      width: 300,
      height: 120,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient
    });
    const heroCompleted = createRecordingCanvasContext();
    renderDitheredGrid(heroCompleted.ctx, {
      width: 300,
      height: 120,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 1
    });
    expect(heroCompleted.pixels.length).toBeGreaterThan(0);
    expect(heroCompleted.pixels).toEqual(heroStatic.pixels);

    const studioStatic = createRecordingCanvasContext();
    renderDitheredGrid(studioStatic.ctx, {
      width: 256,
      height: 96,
      pixelSize: 5,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: studioAccentGradient
    });
    const studioCompleted = createRecordingCanvasContext();
    renderDitheredGrid(studioCompleted.ctx, {
      width: 256,
      height: 96,
      pixelSize: 5,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: studioAccentGradient,
      sweepProgress: 1
    });
    expect(studioCompleted.pixels.length).toBeGreaterThan(0);
    expect(studioCompleted.pixels).toEqual(studioStatic.pixels);
  });

  it("emerges at the far left edge with dark-to-mid greens and sparse #8AC81D flecks while keeping the right edge unreached", () => {
    const DARK_TO_MID_GREENS = new Set(DEFAULT_DARK_RAMP.slice(0, 4));
    const BRIGHT_FLECK = DEFAULT_DARK_RAMP[4]!;
    const NEON_LIME = DEFAULT_DARK_RAMP[5]!;

    // Early sweep on heroPixelGradient (left side has ~0 resting intensity, yet wave blooms from x=0)
    const heroEarly = createRecordingCanvasContext();
    renderDitheredGrid(heroEarly.ctx, {
      width: 300,
      height: 120,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 0.08
    });

    const leftEdgePixels = heroEarly.pixels.filter((p) => p.x === 0);
    const rightHalfPixels = heroEarly.pixels.filter((p) => p.x >= 150);
    expect(leftEdgePixels.length).toBeGreaterThan(0);
    expect(rightHalfPixels).toHaveLength(0);

    // Early left-edge wave uses dark-to-mid greens + sparse #8AC81D flecks, never neon lime #B8F842
    const fleckCount = heroEarly.pixels.filter((p) => p.color === BRIGHT_FLECK).length;
    expect(heroEarly.pixels.some((p) => DARK_TO_MID_GREENS.has(p.color))).toBe(true);
    expect(heroEarly.pixels.every((p) => p.color !== NEON_LIME)).toBe(true);
    expect(fleckCount).toBeLessThanOrEqual(Math.ceil(heroEarly.pixels.length * 0.35));

    // Early sweep on studioAccentGradient also starts from left edge and leaves right edge unreached
    const studioEarly = createRecordingCanvasContext();
    renderDitheredGrid(studioEarly.ctx, {
      width: 256,
      height: 96,
      pixelSize: 5,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: studioAccentGradient,
      sweepProgress: 0.08
    });
    expect(studioEarly.pixels.some((p) => p.x === 0)).toBe(true);
    expect(studioEarly.pixels.filter((p) => p.x >= 128)).toHaveLength(0);

    // Mid-sweep: once the wavefront passes the left edge, transient wave at x=0 fades away
    // to preserve left-column copy contrast, while the far right remains unreached
    const heroStatic = createRecordingCanvasContext();
    renderDitheredGrid(heroStatic.ctx, {
      width: 300,
      height: 120,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient
    });
    const heroMid = createRecordingCanvasContext();
    renderDitheredGrid(heroMid.ctx, {
      width: 300,
      height: 120,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 0.55
    });
    const staticLeftEdge = heroStatic.pixels.filter((p) => p.x === 0);
    const midLeftEdge = heroMid.pixels.filter((p) => p.x === 0);
    expect(midLeftEdge).toEqual(staticLeftEdge);
    expect(heroMid.pixels.filter((p) => p.x >= 255)).toHaveLength(0);
    expect(heroMid.pixels.some((p) => p.x >= 120 && p.x < 240)).toBe(true);
  });

  it("drives a one-shot RAF sweep from 0 to 1 without looping and cancels cleanly on cleanup", () => {
    const raf = installFakeRaf();
    const frames: number[] = [];
    const onComplete = vi.fn();

    const stop = startPixelSweep({
      durationMs: 2400,
      onFrame: (progress) => frames.push(progress),
      onComplete
    });

    // Starts immediately at 0 before the first RAF callback
    expect(frames).toEqual([0]);
    expect(raf.queue.size).toBe(1);

    expect(raf.flushFrame(1000)).toBe(true);
    expect(raf.flushFrame(2200)).toBe(true); // elapsed 1200ms -> easeOutCubic(0.5) = 0.875
    expect(frames[frames.length - 1]).toBeCloseTo(0.875, 6);
    expect(onComplete).not.toHaveBeenCalled();

    expect(raf.flushFrame(3400)).toBe(true); // elapsed 2400ms -> 1
    expect(frames[frames.length - 1]).toBe(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(0); // no looping after completion

    // Cleanup while active cancels pending RAF
    const activeFrames: number[] = [];
    const stopEarly = startPixelSweep({
      durationMs: 2400,
      onFrame: (progress) => activeFrames.push(progress)
    });
    expect(raf.queue.size).toBe(1);
    stopEarly();
    expect(raf.queue.size).toBe(0);
    expect(raf.canceled).toHaveLength(1);
    stop();
  });

  it("opts in LandingPage sweep triggers while leaving other routes static", () => {
    const defaultCanvasHtml = renderToStaticMarkup(
      h(DitheredCanvas, { id: "static-test", gradient: heroPixelGradient })
    );
    expect(defaultCanvasHtml).toContain('data-reveal-trigger="static"');

    const immediateSectionHtml = renderToStaticMarkup(
      h(AtmosphericSection, {
        canvasId: "immediate-section",
        gradient: heroPixelGradient,
        revealTrigger: "immediate",
        children: "Hero"
      })
    );
    expect(immediateSectionHtml).toContain('id="immediate-section"');
    expect(immediateSectionHtml).toContain('data-reveal-trigger="immediate"');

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
      expect(html).not.toContain('data-reveal-trigger="immediate"');
      expect(html).not.toContain('data-reveal-trigger="in-view"');
    }
  });
});
