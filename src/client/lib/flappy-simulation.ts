export const FLAPPY_WORLD_WIDTH = 360;
export const FLAPPY_WORLD_HEIGHT = 640;
export const FLAPPY_GROUND_HEIGHT = 26;
export const FLAPPY_PIPE_POOL_SIZE = 4;
export const FLAPPY_MAX_DT = 0.05;

export type FlappyPhase = "ready" | "playing" | "game-over";

export interface FlappyPipe {
  x: number;
  width: number;
  gapCenterY: number;
  gapHeight: number;
  passed: boolean;
}

export interface FlappyCallbacks {
  onFlap?: () => void;
  onScore?: (score: number) => void;
  onCrash?: () => void;
}

export interface FlappyConfig {
  worldWidth?: number;
  worldHeight?: number;
  groundHeight?: number;
  pipePoolSize?: number;
  gravity?: number;
  flapVelocity?: number;
  pipeSpeed?: number;
  pipeWidth?: number;
  pipeGap?: number;
  pipeSpacing?: number;
  firstPipeX?: number;
  birdX?: number;
  birdRadius?: number;
  maxDt?: number;
  rng?: () => number;
  callbacks?: FlappyCallbacks;
}

export interface ResolvedFlappyConfig {
  readonly worldWidth: number;
  readonly worldHeight: number;
  readonly groundHeight: number;
  readonly pipePoolSize: number;
  readonly gravity: number;
  readonly flapVelocity: number;
  readonly pipeSpeed: number;
  readonly pipeWidth: number;
  readonly pipeGap: number;
  readonly pipeSpacing: number;
  readonly firstPipeX: number;
  readonly birdX: number;
  readonly birdRadius: number;
  readonly maxDt: number;
}

export interface FlappySimulation {
  readonly phase: FlappyPhase;
  readonly birdX: number;
  readonly birdY: number;
  readonly birdVelocity: number;
  readonly birdTilt: number;
  readonly birdRadius: number;
  readonly wingPhase: number;
  readonly scrollOffset: number;
  readonly score: number;
  readonly bestScore: number;
  readonly pipes: readonly FlappyPipe[];
  readonly config: ResolvedFlappyConfig;
  flap: () => boolean;
  step: (dtSeconds: number) => void;
  reset: () => void;
}

/**
 * Creates a framework-free Flappy Bird simulation backed by a fixed-size,
 * pre-allocated pipe pool recycled in place with zero per-frame allocations.
 */
export function createFlappySimulation(userConfig: FlappyConfig = {}): FlappySimulation {
  const worldWidth = userConfig.worldWidth ?? FLAPPY_WORLD_WIDTH;
  const config: ResolvedFlappyConfig = {
    worldWidth,
    worldHeight: userConfig.worldHeight ?? FLAPPY_WORLD_HEIGHT,
    groundHeight: userConfig.groundHeight ?? FLAPPY_GROUND_HEIGHT,
    pipePoolSize: userConfig.pipePoolSize ?? FLAPPY_PIPE_POOL_SIZE,
    gravity: userConfig.gravity ?? 760,
    flapVelocity: userConfig.flapVelocity ?? -245,
    pipeSpeed: userConfig.pipeSpeed ?? 145,
    pipeWidth: userConfig.pipeWidth ?? 46,
    pipeGap: userConfig.pipeGap ?? 150,
    pipeSpacing: userConfig.pipeSpacing ?? 195,
    firstPipeX: userConfig.firstPipeX ?? worldWidth + 15,
    birdX: userConfig.birdX ?? Math.round(worldWidth * 0.25),
    birdRadius: userConfig.birdRadius ?? 11,
    maxDt: userConfig.maxDt ?? FLAPPY_MAX_DT
  };

  const rng = userConfig.rng ?? Math.random;
  const callbacks = userConfig.callbacks;
  const groundTopY = config.worldHeight - config.groundHeight;
  const readyBirdY = groundTopY * 0.46;

  function computeTilt(velocity: number): number {
    // Map downward/upward velocity into [-0.45 rad, +1.05 rad]
    if (velocity < 0) {
      return Math.max(-0.45, (velocity / Math.abs(config.flapVelocity)) * 0.42);
    }
    return Math.min(1.05, (velocity / 420) * 1.05);
  }

  function circleIntersectsRect(
    cx: number,
    cy: number,
    radius: number,
    rx: number,
    ry: number,
    rw: number,
    rh: number
  ): boolean {
    if (rw <= 0 || rh <= 0) {
      return false;
    }
    const closestX = cx < rx ? rx : cx > rx + rw ? rx + rw : cx;
    const closestY = cy < ry ? ry : cy > ry + rh ? ry + rh : cy;
    const dx = cx - closestX;
    const dy = cy - closestY;
    return dx * dx + dy * dy <= radius * radius;
  }

  function resetPipeSlot(pipe: FlappyPipe, index: number): void {
    pipe.x = config.firstPipeX + index * config.pipeSpacing;
    pipe.width = config.pipeWidth;
    pipe.gapCenterY = sampleGapCenterY();
    pipe.gapHeight = config.pipeGap;
    pipe.passed = false;
  }

  function sampleGapCenterY(): number {
    // Keep neighboring gaps within a playable climb on the taller field.
    const maxCenterTravel = 150;
    const minMargin = Math.max(24, (groundTopY - config.pipeGap - maxCenterTravel) * 0.5);
    const halfGap = config.pipeGap * 0.5;
    const minCenter = minMargin + halfGap;
    const maxCenter = Math.max(minCenter, groundTopY - minMargin - halfGap);
    const ratio = Math.max(0, Math.min(1, rng()));
    return minCenter + ratio * (maxCenter - minCenter);
  }

  const pipePool: FlappyPipe[] = Array.from({ length: config.pipePoolSize }, (_, index) => {
    const slot: FlappyPipe = {
      x: 0,
      width: config.pipeWidth,
      gapCenterY: 0,
      gapHeight: config.pipeGap,
      passed: false
    };
    resetPipeSlot(slot, index);
    return slot;
  });

  const sim: {
    phase: FlappyPhase;
    birdX: number;
    birdY: number;
    birdVelocity: number;
    birdTilt: number;
    birdRadius: number;
    wingPhase: number;
    scrollOffset: number;
    score: number;
    bestScore: number;
    readonly pipes: readonly FlappyPipe[];
    readonly config: ResolvedFlappyConfig;
    flap: () => boolean;
    step: (dtSeconds: number) => void;
    reset: () => void;
  } = {
    phase: "ready",
    birdX: config.birdX,
    birdY: readyBirdY,
    birdVelocity: 0,
    birdTilt: 0,
    birdRadius: config.birdRadius,
    wingPhase: 0,
    scrollOffset: 0,
    score: 0,
    bestScore: 0,
    pipes: pipePool,
    config,
    flap() {
      if (sim.phase === "game-over") {
        return false;
      }
      if (sim.phase === "ready") {
        sim.phase = "playing";
      }
      sim.birdVelocity = config.flapVelocity;
      sim.birdTilt = computeTilt(sim.birdVelocity);
      sim.wingPhase += 1.4;
      callbacks?.onFlap?.();
      return true;
    },
    step(dtSeconds: number) {
      if (sim.phase !== "playing") {
        return;
      }
      if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return;
      }
      const dt = Math.min(config.maxDt, dtSeconds);
      sim.birdVelocity += config.gravity * dt;
      sim.birdY += sim.birdVelocity * dt;
      sim.birdTilt = computeTilt(sim.birdVelocity);
      sim.wingPhase += dt * (sim.birdVelocity < 0 ? 18 : 10);
      const dx = config.pipeSpeed * dt;
      sim.scrollOffset += dx;

      if (sim.birdY - config.birdRadius <= 0) {
        sim.birdY = config.birdRadius;
        sim.phase = "game-over";
        callbacks?.onCrash?.();
        return;
      }

      if (sim.birdY + config.birdRadius >= groundTopY) {
        sim.birdY = groundTopY - config.birdRadius;
        sim.phase = "game-over";
        callbacks?.onCrash?.();
        return;
      }

      const hitRadius = config.birdRadius * 0.85;
      for (let i = 0; i < pipePool.length; i++) {
        const pipe = pipePool[i]!;
        pipe.x -= dx;

        const halfGap = pipe.gapHeight * 0.5;
        const gapTop = pipe.gapCenterY - halfGap;
        const gapBottom = pipe.gapCenterY + halfGap;
        const hitTop = circleIntersectsRect(
          sim.birdX,
          sim.birdY,
          hitRadius,
          pipe.x,
          0,
          pipe.width,
          gapTop
        );
        const hitBottom = circleIntersectsRect(
          sim.birdX,
          sim.birdY,
          hitRadius,
          pipe.x,
          gapBottom,
          pipe.width,
          groundTopY - gapBottom
        );
        if (hitTop || hitBottom) {
          sim.phase = "game-over";
          callbacks?.onCrash?.();
          return;
        }

        if (!pipe.passed && pipe.x + pipe.width * 0.5 < sim.birdX) {
          pipe.passed = true;
          sim.score += 1;
          if (sim.score > sim.bestScore) {
            sim.bestScore = sim.score;
          }
          callbacks?.onScore?.(sim.score);
        }
      }

      for (let i = 0; i < pipePool.length; i++) {
        const pipe = pipePool[i]!;
        if (pipe.x + pipe.width < 0) {
          let maxX = pipe.x;
          for (let j = 0; j < pipePool.length; j++) {
            const candidate = pipePool[j]!;
            if (candidate.x > maxX) {
              maxX = candidate.x;
            }
          }
          pipe.x = maxX + config.pipeSpacing;
          pipe.gapCenterY = sampleGapCenterY();
          pipe.gapHeight = config.pipeGap;
          pipe.passed = false;
        }
      }
    },
    reset() {
      sim.phase = "ready";
      sim.birdY = readyBirdY;
      sim.birdVelocity = 0;
      sim.birdTilt = 0;
      sim.wingPhase = 0;
      sim.score = 0;
      for (let i = 0; i < pipePool.length; i++) {
        resetPipeSlot(pipePool[i]!, i);
      }
    }
  };

  return sim;
}
