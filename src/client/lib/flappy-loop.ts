import { FLAPPY_MAX_DT } from "./flappy-simulation.js";

export interface FlappyLoopEnv {
  now: () => number;
  requestAnimationFrame: (callback: (timestamp: number) => void) => number;
  cancelAnimationFrame: (handle: number) => void;
  isDocumentHidden: () => boolean;
  addVisibilityListener: (listener: () => void) => void;
  removeVisibilityListener: (listener: () => void) => void;
  getInitialReducedMotion: () => boolean;
  subscribeReducedMotion: (listener: (matches: boolean) => void) => () => void;
}

export interface FlappyLoopOptions {
  env?: FlappyLoopEnv;
  maxDt?: number;
  canResume?: () => boolean;
  onFrame: (dtSeconds: number, reducedMotion: boolean) => boolean;
  onReducedMotionChange?: (reducedMotion: boolean) => void;
}

export interface FlappyLoop {
  start: () => void;
  stop: () => void;
  isRunning: () => boolean;
  isHidden: () => boolean;
  isReducedMotion: () => boolean;
  dispose: () => void;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function createBrowserLoopEnv(): FlappyLoopEnv {
  return {
    now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
    requestAnimationFrame: (callback) => {
      if (typeof window === "undefined") {
        return 0;
      }
      return window.requestAnimationFrame(callback);
    },
    cancelAnimationFrame: (handle) => {
      if (typeof window !== "undefined") {
        window.cancelAnimationFrame(handle);
      }
    },
    isDocumentHidden: () => (typeof document !== "undefined" ? document.hidden : false),
    addVisibilityListener: (listener) => {
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", listener);
      }
    },
    removeVisibilityListener: (listener) => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", listener);
      }
    },
    getInitialReducedMotion: () => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return false;
      }
      return window.matchMedia(REDUCED_MOTION_QUERY).matches;
    },
    subscribeReducedMotion: (listener) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => {};
      }
      const mql = window.matchMedia(REDUCED_MOTION_QUERY);
      const handler = (event: MediaQueryListEvent) => {
        listener(event.matches);
      };
      mql.addEventListener("change", handler);
      return () => {
        mql.removeEventListener("change", handler);
      };
    }
  };
}

/**
 * Manages the Flappy Bird animation frame loop, tab-visibility pause/resume,
 * delta-time clamping on resume, prefers-reduced-motion tracking, and teardown.
 */
export function createFlappyLoop(options: FlappyLoopOptions): FlappyLoop {
  const env = options.env ?? createBrowserLoopEnv();
  const maxDt = options.maxDt ?? FLAPPY_MAX_DT;

  let rafId: number | null = null;
  let lastTs = 0;
  let disposed = false;
  let pausedByVisibility = false;
  let reducedMotion = env.getInitialReducedMotion();

  function cancelPendingRaf(): void {
    if (rafId !== null) {
      const handle = rafId;
      rafId = null;
      env.cancelAnimationFrame(handle);
    }
  }

  function scheduleFrame(): void {
    if (disposed || rafId !== null || env.isDocumentHidden()) {
      return;
    }
    lastTs = env.now();
    rafId = env.requestAnimationFrame(tick);
  }

  function tick(frameNow: number): void {
    rafId = null;
    if (disposed) {
      return;
    }
    if (env.isDocumentHidden()) {
      pausedByVisibility = true;
      return;
    }
    const rawDt = Math.max(0, (frameNow - lastTs) / 1000);
    const dt = Math.min(maxDt, rawDt);
    lastTs = frameNow;

    const shouldContinue = options.onFrame(dt, reducedMotion);
    if (shouldContinue && !disposed && !env.isDocumentHidden()) {
      rafId = env.requestAnimationFrame(tick);
    }
  }

  const handleVisibilityChange = () => {
    if (disposed) {
      return;
    }
    if (env.isDocumentHidden()) {
      if (rafId !== null) {
        pausedByVisibility = true;
        cancelPendingRaf();
      }
      return;
    }

    if (pausedByVisibility) {
      pausedByVisibility = false;
      if (options.canResume?.() ?? true) {
        scheduleFrame();
      }
    }
  };

  env.addVisibilityListener(handleVisibilityChange);
  const unsubscribeReducedMotion = env.subscribeReducedMotion((matches) => {
    if (disposed) {
      return;
    }
    reducedMotion = matches;
    options.onReducedMotionChange?.(matches);
  });

  return {
    start() {
      if (disposed) {
        return;
      }
      if (env.isDocumentHidden()) {
        pausedByVisibility = true;
        return;
      }
      pausedByVisibility = false;
      scheduleFrame();
    },
    stop() {
      pausedByVisibility = false;
      cancelPendingRaf();
    },
    isRunning() {
      return rafId !== null;
    },
    isHidden() {
      return env.isDocumentHidden();
    },
    isReducedMotion() {
      return reducedMotion;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      pausedByVisibility = false;
      cancelPendingRaf();
      env.removeVisibilityListener(handleVisibilityChange);
      unsubscribeReducedMotion();
    }
  };
}
