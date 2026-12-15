type Waiter = () => void;

/** Share the native CPU/RAM budget between analysis and exports on a small worker. */
export class NativeJobLimiter {
  private active = false;
  private readonly waiting: Waiter[] = [];

  constructor(private readonly maxWaiting = 32) {}

  async run<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.active) {
      if (this.waiting.length >= this.maxWaiting) throw new Error("The native media worker is busy.");
      await new Promise<void>((resolve, reject) => {
        const acquire = () => {
          signal?.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          const index = this.waiting.indexOf(acquire);
          if (index < 0) return;
          this.waiting.splice(index, 1);
          reject(signal?.reason);
        };
        this.waiting.push(acquire);
        signal?.addEventListener("abort", abort, { once: true });
      });
    } else {
      this.active = true;
    }
    try {
      signal?.throwIfAborted();
      return await run();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active = false;
    }
  }
}
