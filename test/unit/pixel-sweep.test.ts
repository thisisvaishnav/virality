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
  DEFAULT_PIXEL_SWEEP_DELAY_MS,
  DEFAULT_PIXEL_SWEEP_DURATION_MS,
  IDLE_BLINK_INTERVAL_MS,
  computeSweepProgress,
  easeOutCubic,
  renderDitheredGrid,
  startIdlePixelBlink,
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
  it("uses an 8000ms default duration, 200ms landing delay, and cubic ease-out deceleration clamped to [0, 1]", () => {
    expect(DEFAULT_PIXEL_SWEEP_DURATION_MS).toBe(8000);
    expect(DEFAULT_PIXEL_SWEEP_DELAY_MS).toBe(200);

    expect(easeOutCubic(-0.25)).toBe(0);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 6);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(1.5)).toBe(1);

    // Cubic ease-out covers more distance in the first half than the second half
    const q1 = computeSweepProgress(2000);
    const half = computeSweepProgress(4000);
    const q3 = computeSweepProgress(6000);
    expect(computeSweepProgress(-100)).toBe(0);
    expect(computeSweepProgress(0)).toBe(0);
    expect(q1).toBeGreaterThan(0.25);
    expect(half).toBeCloseTo(0.875, 6);
    expect(q3).toBeGreaterThan(half);
    expect(q3 - half).toBeLessThan(half - q1);
    expect(computeSweepProgress(8000)).toBe(1);
    expect(computeSweepProgress(10000)).toBe(1);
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

  it("sweeps from right to left as an irregular wave contour with dark-to-mid greens and sparse #8AC81D flecks", () => {
    const DARK_TO_MID_GREENS = new Set(DEFAULT_DARK_RAMP.slice(0, 4));
    const BRIGHT_FLECK = DEFAULT_DARK_RAMP[4]!;
    const NEON_LIME = DEFAULT_DARK_RAMP[5]!;

    // Early bloom on heroPixelGradient emerges along right edge while left half remains empty
    const heroEarly = createRecordingCanvasContext();
    renderDitheredGrid(heroEarly.ctx, {
      width: 300,
      height: 120,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 0.04
    });

    const rightEdgePixels = heroEarly.pixels.filter((p) => p.x === 294);
    const leftHalfPixels = heroEarly.pixels.filter((p) => p.x < 150);
    expect(rightEdgePixels.length).toBeGreaterThan(0);
    expect(leftHalfPixels).toHaveLength(0);

    // Early right-edge wave uses dark-to-mid greens + sparse #8AC81D flecks, never neon lime #B8F842
    const fleckCount = heroEarly.pixels.filter((p) => p.color === BRIGHT_FLECK).length;
    expect(heroEarly.pixels.some((p) => DARK_TO_MID_GREENS.has(p.color))).toBe(true);
    expect(heroEarly.pixels.every((p) => p.color !== NEON_LIME)).toBe(true);
    expect(fleckCount).toBeLessThanOrEqual(Math.ceil(heroEarly.pixels.length * 0.35));

    // Active wavefront is an undulating irregular wave across rows, not a straight vertical line
    const heroWave = createRecordingCanvasContext();
    renderDitheredGrid(heroWave.ctx, {
      width: 360,
      height: 180,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 0.35
    });
    const leftmostByRow = new Map<number, number>();
    for (const px of heroWave.pixels) {
      const prev = leftmostByRow.get(px.y);
      if (prev === undefined || px.x < prev) {
        leftmostByRow.set(px.y, px.x);
      }
    }
    const rowFronts = [...leftmostByRow.values()];
    const waveSpreadPx = Math.max(...rowFronts) - Math.min(...rowFronts);
    expect(waveSpreadPx).toBeGreaterThanOrEqual(6 * 4);

    // Early sweep on studioAccentGradient also starts from right edge and leaves left edge unreached
    const studioEarly = createRecordingCanvasContext();
    renderDitheredGrid(studioEarly.ctx, {
      width: 256,
      height: 96,
      pixelSize: 5,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: studioAccentGradient,
      sweepProgress: 0.04
    });
    expect(studioEarly.pixels.some((p) => p.x === 255)).toBe(true);
    expect(studioEarly.pixels.filter((p) => p.x < 128)).toHaveLength(0);

    // Mid-sweep: once the wavefront passes the right edge, right edge settles into its resting state
    // while the far left remains unreached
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
    const staticRightEdge = heroStatic.pixels.filter((p) => p.x === 294);
    const midRightEdge = heroMid.pixels.filter((p) => p.x === 294);
    expect(midRightEdge).toEqual(staticRightEdge);
    expect(heroMid.pixels.filter((p) => p.x === 0)).toHaveLength(0);
    expect(heroMid.pixels.some((p) => p.x >= 60 && p.x < 180)).toBe(true);
  });

  it("drives a one-shot RAF sweep with an initial delay without looping and cancels cleanly on cleanup", () => {
    const raf = installFakeRaf();
    const frames: number[] = [];
    const onComplete = vi.fn();

    const stop = startPixelSweep({
      delayMs: DEFAULT_PIXEL_SWEEP_DELAY_MS,
      onFrame: (progress) => frames.push(progress),
      onComplete
    });

    // Starts immediately at 0 before the first RAF callback
    expect(frames).toEqual([0]);
    expect(raf.queue.size).toBe(1);

    // First frame establishes t=0, stays blank at 0 during the 200ms delay
    expect(raf.flushFrame(1000)).toBe(true);
    expect(raf.flushFrame(1100)).toBe(true); // 100ms < 200ms
    expect(frames).toEqual([0]);
    expect(raf.flushFrame(1200)).toBe(true); // delay completes cleanly -> sweepElapsed = 0
    expect(frames).toEqual([0, 0]);

    expect(raf.flushFrame(5200)).toBe(true); // sweepElapsed 4000ms -> easeOutCubic(0.5) = 0.875
    expect(frames[frames.length - 1]).toBeCloseTo(0.875, 6);
    expect(onComplete).not.toHaveBeenCalled();

    expect(raf.flushFrame(9200)).toBe(true); // sweepElapsed 8000ms -> 1
    expect(frames[frames.length - 1]).toBe(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(0); // no looping after completion

    // Cleanup while waiting in delay cancels pending RAF cleanly
    const activeFrames: number[] = [];
    const stopEarly = startPixelSweep({
      delayMs: DEFAULT_PIXEL_SWEEP_DELAY_MS,
      onFrame: (progress) => activeFrames.push(progress)
    });
    expect(raf.queue.size).toBe(1);
    stopEarly();
    expect(raf.queue.size).toBe(0);
    expect(raf.canceled).toHaveLength(1);
    stop();
  });

  it("keeps a tiny sparse subset of resting pixels subtly blinking post-sweep without touching empty background", () => {
    const resting = createRecordingCanvasContext();
    renderDitheredGrid(resting.ctx, {
      width: 600,
      height: 240,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 1
    });

    const restingMap = new Map(resting.pixels.map((p) => [`${p.x},${p.y}`, p.color]));

    const blinking = createRecordingCanvasContext();
    renderDitheredGrid(blinking.ctx, {
      width: 600,
      height: 240,
      pixelSize: 6,
      gap: 1,
      ramp: DEFAULT_DARK_RAMP,
      gradient: heroPixelGradient,
      sweepProgress: 1,
      blinkTimeMs: 1200
    });

    // Never adds extra pixels outside resting lit locations (preserves left headline contrast)
    const blinkingMap = new Map(blinking.pixels.map((p) => [`${p.x},${p.y}`, p.color]));
    for (const key of blinkingMap.keys()) {
      expect(restingMap.has(key)).toBe(true);
    }

    // Only a tiny sparse subset (< 5%) differs (winked off or gently pulsed) at any given timestamp
    let diffCount = 0;
    for (const [key, color] of restingMap.entries()) {
      if (blinkingMap.get(key) !== color) {
        diffCount++;
      }
    }
    expect(diffCount).toBeGreaterThan(0);
    expect(diffCount / restingMap.size).toBeLessThan(0.05);

    // Idle blink scheduler throttles ticks cleanly and stops on cleanup
    const raf = installFakeRaf();
    const ticks: number[] = [];
    const stopBlink = startIdlePixelBlink({
      intervalMs: IDLE_BLINK_INTERVAL_MS,
      onTick: (timeMs) => ticks.push(timeMs)
    });

    expect(raf.flushFrame(100)).toBe(true);
    expect(ticks).toEqual([0]);
    expect(raf.flushFrame(130)).toBe(true); // throttled under 90ms
    expect(ticks).toEqual([0]);
    expect(raf.flushFrame(200)).toBe(true); // >= 90ms fires
    expect(ticks).toEqual([0, 100]);
    stopBlink();
    expect(raf.queue.size).toBe(0);
    expect(raf.canceled).toHaveLength(1);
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
