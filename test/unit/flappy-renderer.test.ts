import { describe, expect, it, vi } from "vitest";
import {
  FLAPPY_MAX_DPR,
  clearFlappyCanvas,
  drawFlappyFrame,
  drawPipeSegment
} from "../../src/client/lib/flappy-renderer.js";
import { createFlappySimulation } from "../../src/client/lib/flappy-simulation.js";

function createFakeCanvasContext() {
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    font: "",
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    roundRect: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    restore: vi.fn(),
    fillText: vi.fn()
  };
  return ctx as unknown as CanvasRenderingContext2D & typeof ctx;
}

describe("flappy-renderer", () => {
  it("clears canvas backing dimensions and resets transform safely", () => {
    clearFlappyCanvas(null);

    const ctx = createFakeCanvasContext();
    const canvas = {
      width: 1280,
      height: 480,
      getContext: vi.fn(() => ctx)
    } as unknown as HTMLCanvasElement;

    clearFlappyCanvas(canvas);
    expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 1280, 480);
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
  });

  it("draws pipe shaft and rounded neon-lime cap only when shaft height is positive", () => {
    const ctx = createFakeCanvasContext();
    drawPipeSegment(ctx, 100, 46, 0, 0, 0, 12, 3);
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(ctx.roundRect).toHaveBeenCalledWith(97, 0, 52, 12, 5);

    const ctxWithShaft = createFakeCanvasContext();
    drawPipeSegment(ctxWithShaft, 200, 46, 0, 50, 50, 12, 3);
    expect(ctxWithShaft.strokeRect).toHaveBeenCalledTimes(1);
    expect(ctxWithShaft.roundRect).toHaveBeenCalledWith(197, 50, 52, 12, 5);
  });

  it("renders a full Flappy frame with DPR transform, playing score, and reduced-motion stillness", () => {
    expect(FLAPPY_MAX_DPR).toBe(2);

    const sim = createFlappySimulation({ rng: () => 0.5 });
    const readyCtx = createFakeCanvasContext();
    drawFlappyFrame(readyCtx, sim, 2, false);
    expect(readyCtx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(readyCtx.fillText).not.toHaveBeenCalled();

    sim.flap();
    sim.step(0.05);
    const playingCtx = createFakeCanvasContext();
    drawFlappyFrame(playingCtx, sim, 1.5, false);
    expect(playingCtx.setTransform).toHaveBeenCalledWith(1.5, 0, 0, 1.5, 0, 0);
    expect(playingCtx.fillText).toHaveBeenCalledWith("0", sim.config.worldWidth / 2, 12);

    const reducedCtx = createFakeCanvasContext();
    drawFlappyFrame(reducedCtx, sim, 1, true);
    expect(reducedCtx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
    expect(reducedCtx.save).toHaveBeenCalledTimes(1);
    expect(reducedCtx.restore).toHaveBeenCalledTimes(1);
  });
});
