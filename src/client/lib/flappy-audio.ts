export interface AudioParamLike {
  setValueAtTime(value: number, startTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
}

export interface OscillatorNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  connect(destination: AudioNodeLike): unknown;
  start(when?: number): void;
  stop(when?: number): void;
  disconnect?(): void;
  onended?: (() => void) | null;
}

export interface GainNodeLike {
  gain: AudioParamLike;
  connect(destination: AudioNodeLike): unknown;
  disconnect?(): void;
}

export type AudioNodeLike = object;

export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: AudioContextState;
  readonly destination: AudioNodeLike;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
  resume(): Promise<void>;
  suspend?(): Promise<void>;
  close(): Promise<void>;
}

export interface FlappyAudioOptions {
  createContext?: () => AudioContextLike | null;
}

export interface FlappyAudio {
  readonly isEnabled: boolean;
  readonly hasContext: boolean;
  setEnabled: (enabled: boolean) => void;
  playFlap: () => void;
  playPoint: () => void;
  playCrash: () => void;
  dispose: () => void;
}

function defaultCreateContext(): AudioContextLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as Window & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = win.AudioContext ?? win.webkitAudioContext;
  if (typeof Ctor !== "function") {
    return null;
  }
  try {
    return new Ctor() as unknown as AudioContextLike;
  } catch {
    return null;
  }
}

interface ToneSpec {
  type: OscillatorType;
  startFreq: number;
  endFreq: number;
  midFreq?: { atOffset: number; value: number };
  peakGain: number;
  durationSec: number;
}

const FLAP_TONE: ToneSpec = {
  type: "triangle",
  startFreq: 320,
  endFreq: 520,
  peakGain: 0.06,
  durationSec: 0.065
};

const POINT_TONE: ToneSpec = {
  type: "sine",
  startFreq: 660,
  midFreq: { atOffset: 0.045, value: 990 },
  endFreq: 990,
  peakGain: 0.07,
  durationSec: 0.12
};

const CRASH_TONE: ToneSpec = {
  type: "triangle",
  startFreq: 210,
  endFreq: 72,
  peakGain: 0.08,
  durationSec: 0.16
};

/**
 * Lazily-created, single-reusable Web Audio oscillator synthesizer for Flappy Virality.
 * Creates zero AudioContext instances while muted or before a cue plays, reuses at most
 * one AudioContext once enabled and a cue fires, and closes the context on dispose().
 */
export function createFlappyAudio(options: FlappyAudioOptions = {}): FlappyAudio {
  const createContext = options.createContext ?? defaultCreateContext;
  let enabled = false;
  let ctx: AudioContextLike | null = null;

  function ensureContext(): AudioContextLike | null {
    if (ctx && ctx.state === "closed") {
      ctx = null;
    }
    if (!ctx) {
      try {
        ctx = createContext();
      } catch {
        ctx = null;
      }
    }
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function playTone(spec: ToneSpec): void {
    if (!enabled) {
      return;
    }
    const audioCtx = ensureContext();
    if (!audioCtx) {
      return;
    }

    const start = audioCtx.currentTime;
    const end = start + spec.durationSec;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = spec.type;
    osc.frequency.setValueAtTime(spec.startFreq, start);
    if (spec.midFreq) {
      osc.frequency.setValueAtTime(spec.midFreq.value, start + spec.midFreq.atOffset);
    } else {
      osc.frequency.exponentialRampToValueAtTime(spec.endFreq, end);
    }

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(spec.peakGain, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    osc.onended = () => {
      osc.onended = null;
      osc.disconnect?.();
      gain.disconnect?.();
    };

    osc.start(start);
    osc.stop(end);
  }

  function dispose(): void {
    enabled = false;
    const current = ctx;
    ctx = null;
    if (current && current.state !== "closed") {
      void current.close().catch(() => {});
    }
  }

  return {
    get isEnabled() {
      return enabled;
    },
    get hasContext() {
      return ctx !== null && ctx.state !== "closed";
    },
    setEnabled(next: boolean) {
      enabled = next;
      if (next) {
        if (ctx && ctx.state === "closed") {
          ctx = null;
        } else if (ctx && ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }
        return;
      }
      if (ctx && ctx.state === "running" && typeof ctx.suspend === "function") {
        void ctx.suspend().catch(() => {});
      }
    },
    playFlap() {
      playTone(FLAP_TONE);
    },
    playPoint() {
      playTone(POINT_TONE);
    },
    playCrash() {
      playTone(CRASH_TONE);
    },
    dispose
  };
}
