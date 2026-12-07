import { describe, expect, it, vi } from "vitest";
import { createFlappyLoop, type FlappyLoopEnv } from "../../src/client/lib/flappy-loop.js";
import { createFlappySimulation } from "../../src/client/lib/flappy-simulation.js";

function createFakeLoopEnv(initialHidden = false, initialReducedMotion = false) {
  let nowMs = 1000;
  let hidden = initialHidden;
  let reducedMotion = initialReducedMotion;
  let nextRafId = 1;

  const rafQueue = new Map<number, (ts: number) => void>();
  const canceledRafIds: number[] = [];
  const docListeners = new Map<string, Set<() => void>>();
  const mediaListeners = new Set<(event: { matches: boolean }) => void>();

  const env: FlappyLoopEnv = {
    now: () => nowMs,
    requestAnimationFrame: vi.fn((cb: (ts: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    }),
    cancelAnimationFrame: vi.fn((id: number) => {
      canceledRafIds.push(id);
      rafQueue.delete(id);
    }),
    isDocumentHidden: () => hidden,
    addVisibilityListener: vi.fn((listener: () => void) => {
      let set = docListeners.get("visibilitychange");
      if (!set) {
        set = new Set();
        docListeners.set("visibilitychange", set);
      }
      set.add(listener);
    }),
    removeVisibilityListener: vi.fn((listener: () => void) => {
      docListeners.get("visibilitychange")?.delete(listener);
    }),
    subscribeReducedMotion: vi.fn((listener: (matches: boolean) => void) => {
      const wrapped = (event: { matches: boolean }) => listener(event.matches);
      mediaListeners.add(wrapped);
      return () => {
        mediaListeners.delete(wrapped);
      };
    }),
    getInitialReducedMotion: () => reducedMotion
  };

  return {
    env,
    advanceTime(ms: number) {
      nowMs += ms;
    },
    flushNextFrame(overrideTs?: number) {
      const first = rafQueue.entries().next();
      if (first.done) {
        return false;
      }
      const [id, cb] = first.value;
      rafQueue.delete(id);
      cb(overrideTs ?? nowMs);
      return true;
    },
    setHidden(next: boolean) {
      hidden = next;
      for (const listener of docListeners.get("visibilitychange") ?? []) {
        listener();
      }
    },
    setReducedMotion(next: boolean) {
      reducedMotion = next;
      for (const listener of mediaListeners) {
        listener({ matches: next });
      }
    },
    get pendingRafCount() {
      return rafQueue.size;
    },
    get visibilityListenerCount() {
      return docListeners.get("visibilitychange")?.size ?? 0;
    },
    get reducedMotionListenerCount() {
      return mediaListeners.size;
    },
    canceledRafIds
  };
}

describe("flappy-loop", () => {
  it("pauses RAF on tab hide and resets/clamps delta-time on resume without teleporting", () => {
    const fake = createFakeLoopEnv(false, false);
    const dts: number[] = [];

    const loop = createFlappyLoop({
      env: fake.env,
      maxDt: 0.05,
      onFrame: (dt) => {
        dts.push(dt);
        return true;
      }
    });

    loop.start();
    expect(loop.isRunning()).toBe(true);
    expect(fake.pendingRafCount).toBe(1);

    // Normal 16ms frame
    fake.advanceTime(16);
    expect(fake.flushNextFrame()).toBe(true);
    expect(dts).toHaveLength(1);
    expect(dts[0]).toBeCloseTo(0.016, 6);
    expect(fake.pendingRafCount).toBe(1);

    // Hide browser tab -> cancels pending RAF and pauses loop
    fake.setHidden(true);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.canceledRafIds).toHaveLength(1);
    expect(loop.isRunning()).toBe(false);

    // 10 seconds pass while hidden -> zero frames execute
    fake.advanceTime(10_000);
    expect(fake.flushNextFrame()).toBe(false);
    expect(dts).toHaveLength(1);

    // Return to tab -> loop resumes with fresh timestamp so dt is ~0.016s (never 10s!)
    fake.setHidden(false);
    expect(loop.isRunning()).toBe(true);
    expect(fake.pendingRafCount).toBe(1);

    fake.advanceTime(16);
    expect(fake.flushNextFrame()).toBe(true);
    expect(dts).toHaveLength(2);
    expect(dts[1]).toBeCloseTo(0.016, 6);

    // Even if a single browser frame spikes by 2.0s, dt clamps to maxDt (0.05s)
    fake.advanceTime(2000);
    expect(fake.flushNextFrame()).toBe(true);
    expect(dts[2]).toBe(0.05);

    loop.dispose();
  });

  it("keeps Flappy simulation alive without ground/pipe teleport across a long tab hide", () => {
    const fake = createFakeLoopEnv(false, false);
    const sim = createFlappySimulation({
      firstPipeX: 460,
      rng: () => 0.5
    });

    const loop = createFlappyLoop({
      env: fake.env,
      canResume: () => sim.phase === "playing",
      onFrame: (dt) => {
        sim.step(dt);
        return sim.phase === "playing";
      }
    });

    sim.flap();
    loop.start();
    fake.advanceTime(16);
    fake.flushNextFrame();
    const birdYBeforeHide = sim.birdY;
    const scrollBeforeHide = sim.scrollOffset;

    // Hide tab for 15 seconds (far longer than normal ~0.6s fall-to-ground)
    fake.setHidden(true);
    fake.advanceTime(15_000);
    expect(sim.phase).toBe("playing");
    expect(sim.birdY).toBe(birdYBeforeHide);
    expect(sim.scrollOffset).toBe(scrollBeforeHide);

    // Resume tab and advance 1 normal frame -> still playing, no teleport crash
    fake.setHidden(false);
    fake.advanceTime(16);
    fake.flushNextFrame();
    expect(sim.phase).toBe("playing");
    expect(sim.scrollOffset - scrollBeforeHide).toBeCloseTo(sim.config.pipeSpeed * 0.016, 4);

    loop.dispose();
  });

  it("tracks prefers-reduced-motion changes and respects canResume and stop()", () => {
    const fake = createFakeLoopEnv(false, true);
    let canResume = true;
    const reducedChanges: boolean[] = [];

    const loop = createFlappyLoop({
      env: fake.env,
      canResume: () => canResume,
      onFrame: () => true,
      onReducedMotionChange: (matches) => reducedChanges.push(matches)
    });

    expect(loop.isReducedMotion()).toBe(true);
    fake.setReducedMotion(false);
    expect(loop.isReducedMotion()).toBe(false);
    expect(reducedChanges).toEqual([false]);

    // If stopped explicitly before hiding, returning visible does not auto-resume
    loop.start();
    loop.stop();
    fake.setHidden(true);
    fake.setHidden(false);
    expect(loop.isRunning()).toBe(false);

    // If canResume becomes false while hidden (e.g. job completed), returning visible does not resume
    loop.start();
    fake.setHidden(true);
    canResume = false;
    fake.setHidden(false);
    expect(loop.isRunning()).toBe(false);

    loop.dispose();
  });

  it("cancels pending RAF and removes all listeners on dispose()", () => {
    const fake = createFakeLoopEnv(false, false);
    const onFrame = vi.fn(() => true);
    const onReducedMotionChange = vi.fn();

    const loop = createFlappyLoop({
      env: fake.env,
      onFrame,
      onReducedMotionChange
    });

    expect(fake.visibilityListenerCount).toBe(1);
    expect(fake.reducedMotionListenerCount).toBe(1);

    loop.start();
    expect(fake.pendingRafCount).toBe(1);

    loop.dispose();
    expect(loop.isRunning()).toBe(false);
    expect(fake.pendingRafCount).toBe(0);
    expect(fake.canceledRafIds).toHaveLength(1);
    expect(fake.visibilityListenerCount).toBe(0);
    expect(fake.reducedMotionListenerCount).toBe(0);

    // Further calls and events after dispose are no-ops
    loop.start();
    fake.setHidden(true);
    fake.setHidden(false);
    fake.setReducedMotion(true);
    expect(fake.pendingRafCount).toBe(0);
    expect(onFrame).not.toHaveBeenCalled();
    expect(onReducedMotionChange).not.toHaveBeenCalled();
  });
});
