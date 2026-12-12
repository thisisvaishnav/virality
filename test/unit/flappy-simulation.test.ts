import { describe, expect, it } from "vitest";
import {
  FLAPPY_PIPE_POOL_SIZE,
  createFlappySimulation
} from "../../src/client/lib/flappy-simulation.js";

describe("flappy-simulation", () => {
  it("uses a 9:16 field and keeps randomized gaps within a playable vertical band", () => {
    let next = 0;
    const sim = createFlappySimulation({ rng: () => { next = 1 - next; return next; } });
    expect(sim.config.worldWidth * 16).toBe(sim.config.worldHeight * 9);
    expect(sim.pipes[0]!.x).toBeGreaterThan(sim.config.worldWidth);
    expect(sim.birdX).toBeLessThan(sim.config.worldWidth / 2);
    const gapCenters = sim.pipes.map((pipe) => pipe.gapCenterY);
    expect(Math.max(...gapCenters) - Math.min(...gapCenters)).toBeLessThanOrEqual(150);
  });
  it("starts in ready phase with a pre-allocated obstacle pool and ignores gravity before first flap", () => {
    const sim = createFlappySimulation();
    const initialY = sim.birdY;

    expect(sim.phase).toBe("ready");
    expect(sim.score).toBe(0);
    expect(sim.bestScore).toBe(0);
    expect(sim.birdVelocity).toBe(0);
    expect(sim.pipes).toHaveLength(FLAPPY_PIPE_POOL_SIZE);

    sim.step(0.016);
    sim.step(0.016);

    expect(sim.phase).toBe("ready");
    expect(sim.birdY).toBe(initialY);
    expect(sim.birdVelocity).toBe(0);
  });

  it("applies flap impulse to start playing, integrates gravity over dt, and clamps large dt", () => {
    let flaps = 0;
    const sim = createFlappySimulation({
      gravity: 800,
      flapVelocity: -240,
      maxDt: 0.05,
      callbacks: { onFlap: () => { flaps += 1; } }
    });
    const startY = sim.birdY;

    expect(sim.flap()).toBe(true);
    expect(flaps).toBe(1);
    expect(sim.phase).toBe("playing");
    expect(sim.birdVelocity).toBe(-240);
    expect(sim.birdTilt).toBeLessThan(0);

    // Non-positive or non-finite dt is ignored safely
    sim.step(0);
    sim.step(-0.1);
    sim.step(Number.NaN);
    expect(sim.birdY).toBe(startY);

    // Step with huge dt=1.0 must clamp to maxDt=0.05:
    // vy = -240 + 800 * 0.05 = -200, y = startY + (-200) * 0.05 = startY - 10
    sim.step(1.0);
    expect(sim.birdVelocity).toBeCloseTo(-200, 6);
    expect(sim.birdY).toBeCloseTo(startY - 10, 6);
    expect(sim.wingPhase).toBeGreaterThan(0);

    // After several more steps without flapping, velocity becomes positive and bird pitches downward
    for (let i = 0; i < 8; i++) {
      sim.step(0.05);
    }
    expect(sim.birdVelocity).toBeGreaterThan(0);
    expect(sim.birdTilt).toBeGreaterThan(0);
  });

  it("scores pipe gap passages and recycles the fixed obstacle pool in place across thousands of ticks", () => {
    const scoredEvents: number[] = [];
    let rngToggle = 0;
    const sim = createFlappySimulation({
      gravity: 0,
      flapVelocity: 0,
      pipeSpeed: 150,
      pipeGap: 140,
      pipeSpacing: 195,
      firstPipeX: 250,
      rng: () => {
        rngToggle = (rngToggle + 1) % 3;
        return 0.4 + rngToggle * 0.1;
      },
      callbacks: {
        onScore: (score) => scoredEvents.push(score)
      }
    });

    const initialPipesRef = sim.pipes;
    const initialSlotRefs = sim.pipes.map((pipe) => pipe);

    sim.flap();
    for (let tick = 0; tick < 3000; tick++) {
      sim.step(0.016);
      expect(sim.pipes).toBe(initialPipesRef);
      expect(sim.pipes).toHaveLength(FLAPPY_PIPE_POOL_SIZE);
    }

    for (let i = 0; i < FLAPPY_PIPE_POOL_SIZE; i++) {
      expect(sim.pipes[i]).toBe(initialSlotRefs[i]);
    }

    // 3000 * 0.016 * 150 = 7200 px traveled => ~36 pipes passed
    expect(sim.phase).toBe("playing");
    expect(sim.score).toBeGreaterThanOrEqual(30);
    expect(sim.bestScore).toBe(sim.score);
    expect(scoredEvents.length).toBe(sim.score);
    expect(scoredEvents[0]).toBe(1);
    expect(scoredEvents[scoredEvents.length - 1]).toBe(sim.score);
  });

  it("detects ground and ceiling collisions, freezes game-over state, and resets cleanly while preserving bestScore", () => {
    let crashes = 0;
    const sim = createFlappySimulation({
      gravity: 900,
      flapVelocity: -360,
      worldHeight: 240,
      firstPipeX: 900,
      callbacks: { onCrash: () => { crashes += 1; } }
    });

    // Ground collision when falling without flapping
    sim.flap();
    for (let i = 0; i < 60 && sim.phase === "playing"; i++) {
      sim.step(0.05);
    }
    expect(sim.phase).toBe("game-over");
    expect(crashes).toBe(1);
    expect(sim.birdY).toBeCloseTo(
      sim.config.worldHeight - sim.config.groundHeight - sim.birdRadius,
      5
    );
    expect(sim.flap()).toBe(false);

    // Stepping after game-over is a no-op
    const frozenY = sim.birdY;
    sim.step(0.05);
    expect(sim.birdY).toBe(frozenY);
    expect(crashes).toBe(1);

    // Reset restores ready state and repositions pipes in place
    const pipesRef = sim.pipes;
    const firstSlotRef = sim.pipes[0];
    sim.reset();
    expect(sim.phase).toBe("ready");
    expect(sim.score).toBe(0);
    expect(sim.birdVelocity).toBe(0);
    expect(sim.pipes).toBe(pipesRef);
    expect(sim.pipes[0]).toBe(firstSlotRef);
    expect(sim.pipes[0]!.x).toBe(900);

    // Ceiling collision when flapping repeatedly
    sim.flap();
    for (let i = 0; i < 20 && sim.phase === "playing"; i++) {
      sim.flap();
      sim.step(0.05);
    }
    expect(sim.phase).toBe("game-over");
    expect(crashes).toBe(2);
    expect(sim.birdY).toBeCloseTo(sim.birdRadius, 5);
  });

  it("detects top and bottom pipe collisions and preserves session bestScore across resets", () => {
    // Bird hits the top pipe when the gap is near the bottom (rng -> 1)
    const topCrashSim = createFlappySimulation({
      gravity: 0,
      flapVelocity: 0,
      pipeSpeed: 200,
      pipeGap: 60,
      firstPipeX: 160,
      birdX: 132,
      worldHeight: 240,
      rng: () => 1
    });
    topCrashSim.flap();
    for (let i = 0; i < 15 && topCrashSim.phase === "playing"; i++) {
      topCrashSim.step(0.02);
    }
    expect(topCrashSim.phase).toBe("game-over");

    // Score 1 pipe with wide gap, then crash on reset/next pipe and verify bestScore preserved
    let call = 0;
    const sim = createFlappySimulation({
      gravity: 0,
      flapVelocity: 0,
      pipeSpeed: 200,
      pipeGap: 70,
      pipeSpacing: 150,
      firstPipeX: 160,
      birdX: 132,
      worldHeight: 240,
      rng: () => {
        call += 1;
        // First pipe centered (0.5 -> bird clears it), second pipe at top (0 -> bird hits bottom pipe)
        return call === 1 ? 0.5 : 0;
      }
    });

    sim.flap();
    for (let i = 0; i < 60 && sim.phase === "playing"; i++) {
      sim.step(0.02);
    }
    expect(sim.phase).toBe("game-over");
    expect(sim.score).toBe(1);
    expect(sim.bestScore).toBe(1);

    sim.reset();
    expect(sim.score).toBe(0);
    expect(sim.bestScore).toBe(1);
  });
});
