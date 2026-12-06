import { Hono } from "hono";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  isOwnerActor,
  type MemberActor,
  type OwnerActor,
  type SessionActorDto
} from "../../src/shared/types.js";
import { getOwnerActor, type AppVariables } from "../../src/server/routes/middleware.js";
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

  it("requires SessionActorDto on social destination mutations", () => {
    expectTypeOf<
      Parameters<WorkspaceService["connectSocialDestination"]>[3]
    >().toEqualTypeOf<SessionActorDto>();
    expectTypeOf<
      Parameters<WorkspaceService["disconnectSocialDestination"]>[3]
    >().toEqualTypeOf<SessionActorDto>();
  });
});
