import { describe, expect, it } from "vitest";
import { heroPixelGradient, paintRestingDither, renderDitheredGrid } from "../../src/client/components/ui/pixelSweep.js";

function recordingCanvas() {
  const pixels = new Map<string, string>();
  const key = (x: number, y: number) => `${x},${y}`;
  let calls = 0;
  const ctx = {
    fillStyle: "",
    fillRect(x: number, y: number) {
      calls++;
      pixels.set(key(x, y), this.fillStyle);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      calls++;
      if (w > 6 || h > 6) pixels.clear();
      else pixels.delete(key(x, y));
    }
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, pixels, calls: () => calls };
}

describe("idle background paint budget", () => {
  it.each([[1440, 1100], [390, 800]])("preserves the exact %d×%d frame at every tested blink without repainting static pixels", (width, height) => {
    const options = { width, height, pixelSize: 6, gap: 1, gradient: heroPixelGradient };
    const canvas = recordingCanvas();
    const tick = paintRestingDither(canvas.ctx, options);
    const initial = canvas.calls();
    const times = [0, 90, 180, 720, 1230, 1970, 3450, 6410, 6410, 12050];
    let fullPaintCalls = 0;
    for (const time of times) {
      const reference = recordingCanvas();
      renderDitheredGrid(reference.ctx, { ...options, blinkTimeMs: time });
      tick(time);
      expect(canvas.pixels).toEqual(reference.pixels);
      fullPaintCalls += reference.calls();
    }
    expect(canvas.calls() - initial).toBeLessThan(fullPaintCalls / 20);
    const beforeRepeatedTick = canvas.calls();
    tick(times[times.length - 1]!);
    expect(canvas.calls()).toBe(beforeRepeatedTick);
  });
});
