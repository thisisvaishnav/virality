/** Poll without accumulating requests when a remote service responds slowly. */
export function startSequentialPolling(
  task: (signal: AbortSignal) => Promise<void>,
  intervalMs: number
): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const run = async () => {
    try {
      await task(controller.signal);
    } catch {
      // The next poll can recover a transient failure while the view is mounted.
    } finally {
      if (!controller.signal.aborted) timer = setTimeout(() => void run(), intervalMs);
    }
  };
  timer = setTimeout(() => void run(), intervalMs);
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
