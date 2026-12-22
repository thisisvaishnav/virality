import { afterEach, expect, it, vi } from "vitest";
import { startSequentialPolling } from "../../src/client/lib/polling.js";

afterEach(() => vi.useRealTimers());

it("waits for each slow request to finish before scheduling the next poll", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const task = vi.fn(async () => pending);
  const stop = startSequentialPolling(task, 1_000);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(task).toHaveBeenCalledTimes(1);
  release();
  await vi.advanceTimersByTimeAsync(999);
  expect(task).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(task).toHaveBeenCalledTimes(2);
  stop();
});

it("aborts an active request and never polls again after cleanup", async () => {
  vi.useFakeTimers();
  let signal!: AbortSignal;
  const task = vi.fn(async (input: AbortSignal) => {
    signal = input;
    await new Promise<void>((_resolve, reject) => input.addEventListener("abort", () => reject(input.reason)));
  });
  const stop = startSequentialPolling(task, 1_000);
  await vi.advanceTimersByTimeAsync(1_000);
  stop();
  expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(task).toHaveBeenCalledTimes(1);
});

it("retries a transient failure after the interval", async () => {
  vi.useFakeTimers();
  const task = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue(undefined);
  const stop = startSequentialPolling(task, 1_000);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(task).toHaveBeenCalledTimes(2);
  stop();
});
