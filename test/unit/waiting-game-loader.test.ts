import { describe, expect, it, vi } from "vitest";
import {
  createWaitingGameLoader,
  type WaitingGameModule
} from "../../src/client/lib/waiting-game-loader.js";

function makeFakeModule(): WaitingGameModule {
  return {
    default: () => null
  };
}

describe("waiting-game-loader", () => {
  it("preloads the module once when waiting game is not hidden and reuses the cached promise on load", async () => {
    const fakeModule = makeFakeModule();
    const importer = vi.fn(async () => fakeModule);
    const loader = createWaitingGameLoader(importer);

    const firstPreload = await loader.preload({ hideWaitingGame: false });
    const secondPreload = await loader.preload({ hideWaitingGame: false });
    const loaded = await loader.load();

    expect(firstPreload).toBe(true);
    expect(secondPreload).toBe(true);
    expect(loaded).toBe(fakeModule);
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("skips preloading when the Actor has permanently hidden the waiting game", async () => {
    const fakeModule = makeFakeModule();
    const importer = vi.fn(async () => fakeModule);
    const loader = createWaitingGameLoader(importer);

    const skipped = await loader.preload({ hideWaitingGame: true });

    expect(skipped).toBe(false);
    expect(importer).not.toHaveBeenCalled();

    // If preference flips to visible later (or direct load happens), importer runs then
    const loaded = await loader.preload({ hideWaitingGame: false });
    expect(loaded).toBe(true);
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent in-flight preload and load calls", async () => {
    const fakeModule = makeFakeModule();
    let resolveImport!: (mod: WaitingGameModule) => void;
    const importer = vi.fn(
      () =>
        new Promise<WaitingGameModule>((resolve) => {
          resolveImport = resolve;
        })
    );
    const loader = createWaitingGameLoader(importer);

    const preloadPromise = loader.preload({ hideWaitingGame: false });
    const loadPromise = loader.load();
    expect(importer).toHaveBeenCalledTimes(1);

    resolveImport(fakeModule);
    await expect(preloadPromise).resolves.toBe(true);
    await expect(loadPromise).resolves.toBe(fakeModule);
  });

  it("recovers after a transient preload error so a later load or preload can retry", async () => {
    const fakeModule = makeFakeModule();
    const importer = vi
      .fn<() => Promise<WaitingGameModule>>()
      .mockRejectedValueOnce(new Error("network timeout"))
      .mockResolvedValueOnce(fakeModule);
    const loader = createWaitingGameLoader(importer);

    const failedPreload = await loader.preload({ hideWaitingGame: false });
    expect(failedPreload).toBe(false);
    expect(importer).toHaveBeenCalledTimes(1);

    const loaded = await loader.load();
    expect(loaded).toBe(fakeModule);
    expect(importer).toHaveBeenCalledTimes(2);
  });
});
