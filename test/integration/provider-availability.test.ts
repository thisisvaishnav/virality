import { describe, expect, it, vi } from "vitest";
import { MutableClock, StubBillingAdapter, StubSocialPublishAdapter } from "../../src/server/adapters/stubs.js";
import type { BillingSummaryDto, PublicConfigDto } from "../../src/shared/types.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

describe("Payment and social provider availability", () => {
  it("allows isolated local fixtures", async () => {
    const harness = await createPgAppHarness({ env: { NODE_ENV: "test" } });
    try {
      const response = await harness.instance.app.request("/api/public/config");
      const config = (await response.json()) as PublicConfigDto;
      expect(config.providerAvailability).toEqual({ billing: true, socialPublishing: true });
    } finally {
      harness.instance.close();
      await harness.ctx.cleanup();
    }
  });

  it("rejects deployed fixture writes without changing billing or social data", async () => {
    const clock = new MutableClock("2026-06-01T10:00:00.000Z");
    const billing = new StubBillingAdapter();
    const socialPublish = new StubSocialPublishAdapter(clock);
    const checkout = vi.spyOn(billing, "checkoutPlan");
    const topup = vi.spyOn(billing, "purchaseTopup");
    const seats = vi.spyOn(billing, "addExtraSeats");
    const connect = vi.spyOn(socialPublish, "connectAccount");
    const publish = vi.spyOn(socialPublish, "publishPost");
    const harness = await createPgAppHarness({
      clock, billing, socialPublish, env: { NODE_ENV: "production" }
    });

    try {
      const app = harness.instance.app;
      const account = await bootstrapPgOwner(harness, "provider-gates@example.com");
      const headers = { ...account.headers, "content-type": "application/json" };
      const cfg = (await (await app.request("/api/public/config")).json()) as PublicConfigDto;
      expect(cfg.providerAvailability).toEqual({ billing: false, socialPublishing: false });

      const summaryResponse = await app.request("/api/billing/summary", { headers });
      expect(summaryResponse.status).toBe(200);
      const before = (await summaryResponse.json()) as BillingSummaryDto;
      const checkPost = async (path: string, payload: object, code: string) => {
        const response = await app.request(path, {
          method: "POST", headers, body: JSON.stringify(payload)
        });
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ error: { code } });
      };
      await checkPost("/api/billing/checkout", { plan: "agency" }, "BILLING_UNAVAILABLE");
      await checkPost("/api/billing/topups", { packCode: "minutes-100" }, "BILLING_UNAVAILABLE");
      await checkPost("/api/billing/seats", { addSeats: 1 }, "BILLING_UNAVAILABLE");

      await checkPost(`/api/workspaces/${account.workspaceId}/connections`, { platform: "youtube" }, "SOCIAL_PUBLISHING_UNAVAILABLE");
      const clipPath = "/api/clips/00000000-0000-4000-a000-000000000001";
      const prepare = await app.request(`${clipPath}/publish-prepare`, { headers });
      expect(prepare.status).toBe(503);
      expect(await prepare.json()).toMatchObject({ error: { code: "SOCIAL_PUBLISHING_UNAVAILABLE" } });
      const targets = [{ platform: "youtube", title: "Audit clip", description: "" }];
      await checkPost(`${clipPath}/publish`, { targets }, "SOCIAL_PUBLISHING_UNAVAILABLE");
      await checkPost(`${clipPath}/publish`, { targets, scheduledFor: "2026-06-02T10:00:00.000Z" }, "SOCIAL_PUBLISHING_UNAVAILABLE");

      const after = (await (await app.request("/api/billing/summary", { headers })).json()) as BillingSummaryDto;
      expect(after).toEqual(before);
      expect((await app.request("/api/board", { headers })).status).toBe(200);
      expect(await harness.ctx.sql`SELECT id FROM social_connections`).toHaveLength(0);
      expect(await harness.ctx.sql`SELECT id FROM publish_jobs`).toHaveLength(0);
      for (const action of [checkout, topup, seats, connect, publish]) expect(action).not.toHaveBeenCalled();
    } finally {
      harness.instance.close();
      await harness.ctx.cleanup();
    }
  });
});
