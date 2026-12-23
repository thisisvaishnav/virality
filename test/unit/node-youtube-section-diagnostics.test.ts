import { readFile, rm, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { AuthenticatedYouTubeSections } from "../../src/server/adapters/node-youtube-sections.js";
import { SegmentError } from "../../src/server/adapters/node-youtube-segment.js";
import { createYouTubeSectionsFixture } from "../helpers/youtube-sections-fixture.js";

const meter = vi.hoisted(() => ({ calls: 0, exceedTransfer: false }));
// The fake executable never uses the proxy; exercise the acquisition and error
// path without listening on a real socket or contacting YouTube.
vi.mock("../../src/server/adapters/youtube-transfer-proxy.js", () => ({
  createYouTubeTransferProxy: async () => {
    const isTransfer = ++meter.calls === 2;
    return { url: "http://127.0.0.1:12345", close: async () => {},
      incomingBytes: () => isTransfer && meter.exceedTransfer ? 16 * 1024 ** 2 + 1 : 0,
      exceeded: () => isTransfer && meter.exceedTransfer };
  }
}));

it.each([false, true])("reports a failed transfer without leaking provider stderr (budget exhausted: %s)", async exceedTransfer => {
  meter.calls = 0; meter.exceedTransfer = exceedTransfer;
  const f = await createYouTubeSectionsFixture();
  try {
    const script = await readFile(f.binary, "utf8");
    await writeFile(f.binary, script.replace("else { const audioOnly", "else { process.stderr.write('ERROR: ffmpeg exited with code 1 PRIVATE_SIGNED_URL');process.exit(1); const audioOnly"));
    const events: unknown[] = [];
    const provider = new AuthenticatedYouTubeSections({ binary: f.binary, cookieFile: f.cookieFile,
      tempRoot: f.root, onDiagnostic: event => events.push(event) });
    const acquisition = provider.fetchSection({ videoId: "BaW_jenozKc", startSec: 5, endSec: 7, quality: 480, purpose: "preview" });
    if (exceedTransfer) await expect(acquisition).rejects.toBeInstanceOf(SegmentError);
    else await expect(acquisition).rejects.toMatchObject({ diagnosticHint: "ffmpeg_failed" });
    expect(events).toContainEqual(expect.objectContaining({ stage: "transfer", status: "failed",
      reason: exceedTransfer ? "budget_exceeded" : "ffmpeg_failed" }));
    expect(JSON.stringify(events)).not.toContain("PRIVATE_SIGNED_URL");
    expect(JSON.stringify(events)).not.toContain("PRIVATE_TEST_SESSION");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
