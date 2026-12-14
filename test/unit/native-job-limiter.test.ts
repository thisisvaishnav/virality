import { describe, expect, it } from "vitest";
import { NativeJobLimiter } from "../../src/server/adapters/native-job-limiter.js";

describe("native media worker budget", () => {
  it("serializes analysis and export, skipping cancelled jobs without leaking the permit", async () => {
    const budget = new NativeJobLimiter(2);
    const order: string[] = [];
    let unblock!: () => void;
    const hold = new Promise<void>(resolve => { unblock = resolve; });
    const first = budget.run(async () => { order.push("analysis"); await hold; });
    const cancel = new AbortController();
    const removed = budget.run(async () => { order.push("cancelled"); }, cancel.signal);
    const exportJob = budget.run(async () => { order.push("export"); });
    await expect(budget.run(async () => undefined)).rejects.toThrow("busy");
    cancel.abort(new Error("cancelled"));
    await expect(removed).rejects.toThrow("cancelled");
    expect(order).toEqual(["analysis"]);
    unblock();
    await Promise.all([first, exportJob]);
    expect(order).toEqual(["analysis", "export"]);
    await expect(budget.run(async () => { throw new Error("failed render"); })).rejects.toThrow("failed render");
    await expect(budget.run(async () => "next")).resolves.toBe("next");
  });
});
