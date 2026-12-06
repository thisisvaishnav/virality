import { Hono } from "hono";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  isOwnerActor,
  type MemberActor,
  type OwnerActor,
  type SessionActorDto
} from "../../src/shared/types.js";
import { createApp } from "../../src/server/app.js";
import { StubEmailAdapter } from "../../src/server/adapters/stubs.js";
import { getOwnerActor, type AppVariables } from "../../src/server/routes/middleware.js";
import {
  resolveActorPreferencesTarget,
  type ActorPreferencesTarget
} from "../../src/server/services/auth.js";
import type { WorkspaceService } from "../../src/server/services/workspace.js";
import { AppError } from "../../src/server/services/errors.js";

describe("Typed Owner & Actor abstractions", () => {
  const ownerActor: OwnerActor = {
    type: "owner",
    userId: "user_1",
    seatId: null,
    email: "owner@example.com",
    name: "Account Owner",
    isOwner: true
  };

  const memberActor: MemberActor = {
    type: "member",
    userId: "user_1",
    seatId: "seat_1",
    email: "member@example.com",
    name: "Member One",
    isOwner: false
  };

  it("narrows OwnerActor vs MemberActor via isOwnerActor", () => {
    const actor: SessionActorDto = ownerActor;
    expect(isOwnerActor(actor)).toBe(true);
    if (isOwnerActor(actor)) {
      expectTypeOf(actor).toEqualTypeOf<OwnerActor>();
      expectTypeOf(actor.type).toEqualTypeOf<"owner">();
      expectTypeOf(actor.isOwner).toEqualTypeOf<true>();
      expectTypeOf(actor.seatId).toEqualTypeOf<null>();
    }

    expect(isOwnerActor(memberActor)).toBe(false);
  });

  it("extracts OwnerActor with getOwnerActor(c) and rejects missing or Member actors", async () => {
    const app = new Hono<{ Variables: AppVariables }>();

    app.onError((err, c) => {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 401 | 403);
      }
      throw err;
    });

    app.get("/missing-auth", (c) => {
      const owner = getOwnerActor(c);
      return c.json({ owner });
    });

    app.get("/member-auth", (c) => {
      c.set("auth", { actor: memberActor } as AppVariables["auth"]);
      const owner = getOwnerActor(c);
      return c.json({ owner });
    });

    app.get("/owner-auth", (c) => {
      c.set("auth", { actor: ownerActor } as AppVariables["auth"]);
      const owner = getOwnerActor(c);
      expectTypeOf(owner).toEqualTypeOf<OwnerActor>();
      return c.json({ owner });
    });

    const missingRes = await app.request("/missing-auth");
    expect(missingRes.status).toBe(401);
    expect(((await missingRes.json()) as { error: { code: string } }).error.code).toBe(
      "UNAUTHORIZED"
    );

    const memberRes = await app.request("/member-auth");
    expect(memberRes.status).toBe(403);
    expect(((await memberRes.json()) as { error: { code: string } }).error.code).toBe(
      "OWNER_REQUIRED"
    );

    const ownerRes = await app.request("/owner-auth");
    expect(ownerRes.status).toBe(200);
    expect(((await ownerRes.json()) as { owner: OwnerActor }).owner).toEqual(ownerActor);
  });

  it("resolves preference targets for Owner vs Member and rejects corrupted actor state", () => {
    const ownerTarget = resolveActorPreferencesTarget(ownerActor);
    expectTypeOf(ownerTarget).toEqualTypeOf<ActorPreferencesTarget>();
    expect(ownerTarget).toEqual({
      type: "owner",
      userId: "user_1",
      seatId: null
    });

    const memberTarget = resolveActorPreferencesTarget(memberActor);
    expect(memberTarget).toEqual({
      type: "member",
      userId: "user_1",
      seatId: "seat_1"
    });

    if (memberTarget.type === "member") {
      expectTypeOf(memberTarget.seatId).toEqualTypeOf<string>();
    }

    // Corrupted runtime states (bypassing TS types) must fail loudly instead of mutating Owner rows
    expect(() =>
      resolveActorPreferencesTarget({
        type: "member",
        userId: "user_1",
        seatId: null,
        email: "bad@example.com",
        name: "Bad",
        isOwner: false
      } as unknown as SessionActorDto)
    ).toThrow(AppError);

    expect(() =>
      resolveActorPreferencesTarget({
        type: "owner",
        userId: "user_1",
        seatId: "seat_1",
        email: "bad@example.com",
        name: "Bad",
        isOwner: true
      } as unknown as SessionActorDto)
    ).toThrow(AppError);
  });

  it("reads/updates actor hideWaitingGame via AuthService and delegates QueueService.getJobStatus", async () => {
    const email = new StubEmailAdapter();
    const instance = createApp({ email, queueOptions: { autoStart: false } });

    try {
      const signup = await instance.services.auth.signup({
        email: "actor.prefs.owner@example.com",
        password: "owner-password-123"
      });
      const verification = email.outbox.find(
        (m) => m.kind === "verification" && m.to === "actor.prefs.owner@example.com"
      );
      if (!verification || verification.kind !== "verification") {
        throw new Error("Expected verification email");
      }
      const verified = instance.services.auth.verifyEmail(verification.token);
      const ownerActor = verified.result.actor;
      const workspaceId = verified.result.activeWorkspace?.id ?? signup.user.id;
      expect(isOwnerActor(ownerActor)).toBe(true);

      await instance.services.billingService.checkoutPlan({
        userId: ownerActor.userId,
        workspaceId,
        plan: "agency",
        interval: "monthly"
      });
      await instance.services.workspaces.addTeamSeat(ownerActor.userId, {
        email: "actor.prefs.member@example.com",
        name: "Member Actor"
      });
      const invite = email.outbox.find(
        (m) => m.kind === "team_invite" && m.to === "actor.prefs.member@example.com"
      );
      if (!invite || invite.kind !== "team_invite") {
        throw new Error("Expected invite email");
      }
      const accepted = instance.services.auth.acceptInvite({
        token: invite.token,
        email: "actor.prefs.member@example.com",
        password: "member-password-123"
      });
      const memberActor = accepted.session.actor;
      expect(memberActor.type).toBe("member");

      // Both start with hideWaitingGame = false
      expect(instance.services.auth.getHideWaitingGame(ownerActor)).toBe(false);
      expect(instance.services.auth.getHideWaitingGame(memberActor)).toBe(false);

      // Member toggle isolates to member seat and leaves Owner false
      const memberUpdated = instance.services.auth.setHideWaitingGame(memberActor, true);
      expect(memberUpdated.hideWaitingGame).toBe(true);
      expect(instance.services.auth.getHideWaitingGame(memberActor)).toBe(true);
      expect(instance.services.auth.getHideWaitingGame(ownerActor)).toBe(false);

      // Owner toggle updates Owner user row cleanly
      const ownerUpdated = instance.services.auth.setHideWaitingGame(ownerActor, true);
      expect(ownerUpdated.hideWaitingGame).toBe(true);
      expect(instance.services.auth.getHideWaitingGame(ownerActor)).toBe(true);

      // Missing seat / missing user throw typed 404 AppErrors
      expect(() =>
        instance.services.auth.setHideWaitingGame(
          { ...memberActor, seatId: "seat_missing" } as MemberActor,
          true
        )
      ).toThrowError(expect.objectContaining({ code: "SEAT_NOT_FOUND", status: 404 }));

      expect(() =>
        instance.services.auth.setHideWaitingGame(
          { ...ownerActor, userId: "user_missing" } as OwnerActor,
          true
        )
      ).toThrowError(expect.objectContaining({ code: "USER_NOT_FOUND", status: 404 }));

      // Toggle member back to false so owner=true, member=false diverge
      instance.services.auth.setHideWaitingGame(memberActor, false);

      const ingested = await instance.services.source.ingestYouTube({
        userId: ownerActor.userId,
        workspaceId,
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      });
      const queued = instance.services.queue.enqueueJob({
        projectId: ingested.project.id,
        userId: ownerActor.userId
      });

      const getHideSpy = vi.spyOn(instance.services.auth, "getHideWaitingGame");
      const memberStatus = instance.services.queue.getJobStatus(queued.job.id, memberActor);
      const ownerStatus = instance.services.queue.getJobStatus(queued.job.id, ownerActor);

      expect(memberStatus.hideWaitingGame).toBe(false);
      expect(ownerStatus.hideWaitingGame).toBe(true);
      expect(getHideSpy).toHaveBeenCalledWith(memberActor);
      expect(getHideSpy).toHaveBeenCalledWith(ownerActor);
    } finally {
      instance.close();
    }
  });

  it("requires SessionActorDto on social destination mutations so actor audit/alerts cannot be omitted", async () => {
    expectTypeOf<
      Parameters<WorkspaceService["connectSocialDestination"]>[3]
    >().toEqualTypeOf<SessionActorDto>();
    expectTypeOf<
      Parameters<WorkspaceService["disconnectSocialDestination"]>[3]
    >().toEqualTypeOf<SessionActorDto>();

    const email = new StubEmailAdapter();
    const instance = createApp({ email, queueOptions: { autoStart: false } });

    try {
      const signup = await instance.services.auth.signup({
        email: "social.actor.owner@example.com",
        password: "owner-password-123"
      });
      const verification = email.outbox.find(
        (m) => m.kind === "verification" && m.to === "social.actor.owner@example.com"
      );
      if (!verification || verification.kind !== "verification") {
        throw new Error("Expected verification email");
      }
      const verified = instance.services.auth.verifyEmail(verification.token);
      const ownerActor = verified.result.actor;
      const workspaceId = verified.result.activeWorkspace?.id ?? signup.user.id;

      await instance.services.billingService.checkoutPlan({
        userId: ownerActor.userId,
        workspaceId,
        plan: "agency",
        interval: "monthly"
      });
      await instance.services.workspaces.addTeamSeat(ownerActor.userId, {
        email: "social.actor.member@example.com",
        name: "Social Member"
      });
      const invite = email.outbox.find(
        (m) => m.kind === "team_invite" && m.to === "social.actor.member@example.com"
      );
      if (!invite || invite.kind !== "team_invite") {
        throw new Error("Expected invite email");
      }
      const accepted = instance.services.auth.acceptInvite({
        token: invite.token,
        email: "social.actor.member@example.com",
        password: "member-password-123"
      });
      const memberActor = accepted.session.actor;

      await instance.services.workspaces.connectSocialDestination(
        ownerActor.userId,
        workspaceId,
        { platform: "youtube" },
        memberActor
      );
      expect(email.outbox.filter((m) => m.kind === "social_connection_alert")).toHaveLength(1);

      await instance.services.workspaces.disconnectSocialDestination(
        ownerActor.userId,
        workspaceId,
        "youtube",
        memberActor
      );
      expect(email.outbox.filter((m) => m.kind === "social_connection_alert")).toHaveLength(2);

      // Owner mutations do not trigger member-action alerts
      await instance.services.workspaces.connectSocialDestination(
        ownerActor.userId,
        workspaceId,
        { platform: "instagram" },
        ownerActor
      );
      expect(email.outbox.filter((m) => m.kind === "social_connection_alert")).toHaveLength(2);
    } finally {
      instance.close();
    }
  });
});
