import type { ComponentType } from "react";
import type { WaitingGameProps } from "../components/WaitingGame.js";

export type WaitingGameModule = {
  default: ComponentType<WaitingGameProps>;
};

export interface WaitingGamePreloadOptions {
  hideWaitingGame: boolean;
}

export interface WaitingGameLoader {
  load: () => Promise<WaitingGameModule>;
  preload: (options: WaitingGamePreloadOptions) => Promise<boolean>;
}

/**
 * Creates a memoized, idempotent loader/preloader pair for the lazy waiting game chunk.
 * Concurrent or repeated calls share the same in-flight promise, while transient failures
 * reset the cache so subsequent navigation can retry.
 */
export function createWaitingGameLoader(
  importModule: () => Promise<WaitingGameModule>
): WaitingGameLoader {
  let cachedPromise: Promise<WaitingGameModule> | null = null;

  const load = (): Promise<WaitingGameModule> => {
    if (!cachedPromise) {
      cachedPromise = importModule().catch((err: unknown) => {
        cachedPromise = null;
        throw err;
      });
    }
    return cachedPromise;
  };

  const preload = (options: WaitingGamePreloadOptions): Promise<boolean> => {
    if (options.hideWaitingGame) {
      return Promise.resolve(false);
    }
    return load().then(
      () => true,
      () => false
    );
  };

  return { load, preload };
}

const defaultWaitingGameLoader = createWaitingGameLoader(() =>
  import("../components/WaitingGame.js").then((mod) => ({
    default: mod.WaitingGame
  }))
);

/**
 * Loads the lazy waiting game component module for React.lazy consumption.
 */
export function loadWaitingGame(): Promise<WaitingGameModule> {
  return defaultWaitingGameLoader.load();
}

/**
 * Preloads the waiting game chunk in the background unless the Actor has permanently hidden it.
 */
export function preloadWaitingGame(options: WaitingGamePreloadOptions): Promise<boolean> {
  return defaultWaitingGameLoader.preload(options);
}
