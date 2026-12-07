import { describe, expect, it, vi } from "vitest";
import {
  createFlappyAudio,
  type AudioContextLike,
  type GainNodeLike,
  type OscillatorNodeLike
} from "../../src/client/lib/flappy-audio.js";

function createFakeAudioContextFactory() {
  const createdContexts: Array<{
    ctx: AudioContextLike;
    oscillators: OscillatorNodeLike[];
    gains: GainNodeLike[];
    resumeCalls: number;
    suspendCalls: number;
    closeCalls: number;
    state: AudioContextState;
  }> = [];

  const createContext = vi.fn((): AudioContextLike => {
    const oscillators: OscillatorNodeLike[] = [];
    const gains: GainNodeLike[] = [];
    const record = {
      ctx: null as unknown as AudioContextLike,
      oscillators,
      gains,
      resumeCalls: 0,
      suspendCalls: 0,
      closeCalls: 0,
      state: "suspended" as AudioContextState
    };

    const ctx: AudioContextLike = {
      get currentTime() {
        return 1.5;
      },
      get state() {
        return record.state;
      },
      destination: {},
      createOscillator() {
        const osc: OscillatorNodeLike = {
          type: "sine",
          frequency: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn()
          },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
          onended: null
        };
        oscillators.push(osc);
        return osc;
      },
      createGain() {
        const gain: GainNodeLike = {
          gain: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn()
          },
          connect: vi.fn(),
          disconnect: vi.fn()
        };
        gains.push(gain);
        return gain;
      },
      async resume() {
        record.resumeCalls += 1;
        record.state = "running";
      },
      async suspend() {
        record.suspendCalls += 1;
        record.state = "suspended";
      },
      async close() {
        record.closeCalls += 1;
        record.state = "closed";
      }
    };

    record.ctx = ctx;
    createdContexts.push(record);
    return ctx;
  });

  return { createContext, createdContexts };
}

describe("flappy-audio", () => {
  it("starts muted and creates zero AudioContext instances while muted across cues", () => {
    const { createContext } = createFakeAudioContextFactory();
    const audio = createFlappyAudio({ createContext });

    expect(audio.isEnabled).toBe(false);
    expect(audio.hasContext).toBe(false);

    audio.playFlap();
    audio.playPoint();
    audio.playCrash();
    audio.setEnabled(false);

    expect(createContext).not.toHaveBeenCalled();
    expect(audio.hasContext).toBe(false);
  });

  it("defers AudioContext creation until both enabled and a sound cue plays, then reuses it across cues and toggles", async () => {
    const { createContext, createdContexts } = createFakeAudioContextFactory();
    const audio = createFlappyAudio({ createContext });

    // Toggling sound ON alone must NOT allocate an AudioContext before gameplay interaction
    audio.setEnabled(true);
    expect(audio.isEnabled).toBe(true);
    expect(audio.hasContext).toBe(false);
    expect(createContext).not.toHaveBeenCalled();

    // First gameplay cue lazily creates the single AudioContext and resumes it
    audio.playFlap();
    expect(audio.hasContext).toBe(true);
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(createdContexts[0]!.resumeCalls).toBe(1);

    await Promise.resolve();
    expect(createdContexts[0]!.state).toBe("running");

    // Repeated flap, point, crash cues reuse the single AudioContext without spawning more
    audio.playFlap();
    audio.playPoint();
    audio.playCrash();

    expect(createContext).toHaveBeenCalledTimes(1);
    expect(createdContexts[0]!.oscillators).toHaveLength(4);
    expect(createdContexts[0]!.gains).toHaveLength(4);

    // Oscillator & gain disconnect cleanly when onended fires
    for (let i = 0; i < 4; i++) {
      const osc = createdContexts[0]!.oscillators[i]!;
      const gain = createdContexts[0]!.gains[i]!;
      expect(osc.start).toHaveBeenCalledTimes(1);
      expect(osc.stop).toHaveBeenCalledTimes(1);
      osc.onended?.();
      expect(osc.disconnect).toHaveBeenCalledTimes(1);
      expect(gain.disconnect).toHaveBeenCalledTimes(1);
    }

    // Muting suspends without destroying; unmuting resumes the exact same context
    audio.setEnabled(false);
    expect(audio.isEnabled).toBe(false);
    expect(createdContexts[0]!.suspendCalls).toBe(1);
    audio.playFlap();
    expect(createdContexts[0]!.oscillators).toHaveLength(4);

    audio.setEnabled(true);
    await Promise.resolve();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(createdContexts[0]!.resumeCalls).toBe(2);
  });

  it("disposes the AudioContext cleanly on dispose() and skips cues afterwards", () => {
    const { createContext, createdContexts } = createFakeAudioContextFactory();
    const audio = createFlappyAudio({ createContext });

    // Calling dispose while muted is a safe no-op
    audio.dispose();
    expect(createContext).not.toHaveBeenCalled();

    audio.setEnabled(true);
    audio.playFlap();
    expect(audio.hasContext).toBe(true);
    expect(createdContexts).toHaveLength(1);

    audio.dispose();
    expect(audio.isEnabled).toBe(false);
    expect(audio.hasContext).toBe(false);
    expect(createdContexts[0]!.closeCalls).toBe(1);
    expect(createdContexts[0]!.state).toBe("closed");

    // Subsequent dispose or muted cue calls do not throw or create contexts
    audio.dispose();
    audio.playPoint();
    audio.playCrash();
    expect(createContext).toHaveBeenCalledTimes(1);
  });

  it("degrades to a safe no-op when AudioContext is unavailable or throws", () => {
    const missingCtxAudio = createFlappyAudio();
    missingCtxAudio.setEnabled(true);
    expect(missingCtxAudio.hasContext).toBe(false);
    expect(() => {
      missingCtxAudio.playFlap();
      missingCtxAudio.playPoint();
      missingCtxAudio.playCrash();
      missingCtxAudio.dispose();
    }).not.toThrow();

    const throwingAudio = createFlappyAudio({
      createContext: () => {
        throw new Error("AudioContext blocked");
      }
    });
    expect(() => {
      throwingAudio.setEnabled(true);
      throwingAudio.playFlap();
      throwingAudio.dispose();
    }).not.toThrow();
    expect(throwingAudio.hasContext).toBe(false);
  });
});
