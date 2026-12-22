import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../src/client/lib/api.js";

describe("analysis enqueue over a remote database", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), milliseconds);
      return controller.signal;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("keeps waiting for an accepted job when authentication and commit take 45 seconds", async () => {
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      setTimeout(() => resolve(Response.json({ job: { id: "request-id" } }, { status: 202 })), 45_000);
    })));
    const result = api.enqueueAnalysis("project-id", "request-id");
    const outcome = result.then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await outcome).toMatchObject({ value: { job: { id: "request-id" } } });
  });

  it("still aborts an unresponsive enqueue so idempotent recovery can run", async () => {
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    })));
    const outcome = api.enqueueAnalysis("project-id", "request-id").then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await outcome).toMatchObject({ error: { name: "TimeoutError" } });
  });
});
