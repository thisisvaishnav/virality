import { describe, expect, it, vi } from "vitest";
import { getHostedPublisherCanary, createPublisherCanaryScope } from "../../src/server/adapters/hosted-publisher-canary.js";
import type { PgSql } from "../../src/server/db/pg-client.js";
import type { SessionActorDto } from "../../src/shared/types.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const ownerAuthUserId = "00000000-0000-4000-8000-000000000002";
const base = "https://publisher.example/source/";
const settings = { VIRALITY_ENABLE_HOSTED_PUBLISHER_CANARY: "1", VIRALITY_PUBLISHER_DESCRIPTOR_BASE: base,
  VIRALITY_PUBLISHER_CANARY_ACCOUNT_ID: accountId, VIRALITY_PUBLISHER_CANARY_OWNER_AUTH_ID: ownerAuthUserId };
const owner = { type: "owner", userId: accountId, authUserId: ownerAuthUserId, seatId: null, isOwner: true, email: "", name: "" } as const;

describe("hosted publisher canary", () => {
  it("is absent by default and needs explicit hosted production opt-in with both IDs", () => {
    expect(getHostedPublisherCanary("hosted", { NODE_ENV: "production" })).toBeUndefined();
    expect(getHostedPublisherCanary("hosted", { ...settings, NODE_ENV: "production" }))
      .toEqual({ accountId, ownerAuthUserId });
    expect(() => getHostedPublisherCanary("staging", { ...settings, NODE_ENV: "staging" })).toThrow();
    expect(() => getHostedPublisherCanary("hosted", { ...settings, NODE_ENV: "production", VIRALITY_PUBLISHER_CANARY_OWNER_AUTH_ID: "" })).toThrow();
    expect(() => getHostedPublisherCanary("hosted", { ...settings, NODE_ENV: "production", VIRALITY_AUTHORIZED_YOUTUBE_CATALOG: "catalog" })).toThrow();
  });

  it("never reaches the database for a seat, other account, or mismatched JWT", async () => {
    const db = vi.fn().mockResolvedValue([{ allowed: true }]);
    const scope = createPublisherCanaryScope(db as unknown as PgSql, { accountId, ownerAuthUserId });
    const member: SessionActorDto = { ...owner, type: "member", seatId: accountId, isOwner: false };
    expect(await scope.allowsActor(member, ownerAuthUserId)).toBe(false);
    expect(await scope.allowsActor({ ...owner, userId: ownerAuthUserId }, ownerAuthUserId)).toBe(false);
    expect(await scope.allowsActor(owner, accountId)).toBe(false);
    expect(await scope.allowsAccount(ownerAuthUserId)).toBe(false);
    expect(db).not.toHaveBeenCalled();
    expect(await scope.allowsActor(owner, ownerAuthUserId)).toBe(true);
    expect(db.mock.calls[0]?.[0].join("")).toContain("NOT EXISTS");
    expect(db.mock.calls[0]?.[0].join("")).toContain("email_confirmed_at IS NOT NULL");
    db.mockResolvedValue([]);
    expect(await scope.allowsAccount(accountId)).toBe(false);
  });
});

import { createSourceRoutes } from "../../src/server/routes/sources.js";
import type { PgAuthService } from "../../src/server/services/pg-auth.js";
import type { SourceService } from "../../src/server/services/source.js";
import type { JwtVerifier } from "../../src/server/adapters/ports.js";
import { AppError } from "../../src/server/services/errors.js";
import { makeAuthorizedYouTubeSourceLookup } from "../../src/server/adapters/node-source-resolver.js";

describe("publisher canary enforcement", () => {
  it("denies other verified callers before metadata or ingestion and never caches the capability", async () => {
    const inspectYouTubeOnly = vi.fn().mockResolvedValue({ ok: false });
    const ingestYouTube = vi.fn().mockResolvedValue({});
    const db = vi.fn().mockResolvedValue([{ allowed: true }]);
    const scope = createPublisherCanaryScope(db as unknown as PgSql, { accountId, ownerAuthUserId });
    const router = createSourceRoutes({
      jwtVerifier: { verify: async (token: string) => ({ authUserId: token }) } as JwtVerifier,
      pgAuth: { resolveActorByAuthUserId: async (id: string) => ({
        actor: { ...owner, authUserId: id }, user: { id: accountId }, activeWorkspace: { id: accountId }
      }) } as unknown as PgAuthService
    }, { inspectYouTubeOnly, ingestYouTube } as unknown as SourceService, scope);
    router.onError((error, c) => c.text(error.message, error instanceof AppError ? error.status as 403 : 500));
    const headers = (id: string) => ({ authorization: `Bearer ${id}` });
    for (const path of ["/youtube/inspect", "/youtube"]) {
      const denied = await router.request(path, { method: "POST", headers: headers(accountId) });
      expect(denied.status).toBe(403);
    }
    expect(inspectYouTubeOnly).not.toHaveBeenCalled();
    expect(ingestYouTube).not.toHaveBeenCalled();
    const allowed = await router.request("/publisher-capability", { headers: headers(ownerAuthUserId) });
    expect(allowed.headers.get("cache-control")).toBe("private, no-store");
    expect(await allowed.json()).toEqual({ publisherSourceAvailable: true });
    const denied = await router.request("/publisher-capability", { headers: headers(accountId) });
    expect(await denied.json()).toEqual({ publisherSourceAvailable: false });
  });

  it("rejects durable source resolution before a source query or upstream permission check", async () => {
    const db = vi.fn();
    const permission = vi.fn();
    const allowsAccount = vi.fn().mockResolvedValue(false);
    const lookup = makeAuthorizedYouTubeSourceLookup(db as unknown as PgSql, {
      isVideoPermitted: permission
    }, () => new Date(), allowsAccount);
    expect(await lookup({ accountId, workspaceId: accountId, sourceId: accountId })).toBeNull();
    expect(db).not.toHaveBeenCalled();
    expect(permission).not.toHaveBeenCalled();
  });
});
