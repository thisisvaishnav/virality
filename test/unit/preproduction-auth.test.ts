import { describe, expect, it, vi } from "vitest";
import { protectSharedAuthIdentities } from "../../src/server/adapters/preproduction-auth.js";

describe("pre-production shared identity boundary", () => {
  it("permits identity lookups but blocks invitations and deletion before contacting Supabase", async () => {
    const identity = { id: "shared-user", email: "owner@example.com", emailConfirmedAt: "2026-01-01T00:00:00Z", invitedAt: null, createdAt: "2026-01-01T00:00:00Z" };
    const deleteUser = vi.fn(async () => {});
    const inviteUserByEmail = vi.fn(async () => identity);
    const adapter = protectSharedAuthIdentities({ getUserById: async () => identity,
      findUserByEmail: async () => identity, deleteUser, inviteUserByEmail });
    expect(await adapter.getUserById(identity.id)).toEqual(identity);
    expect(await adapter.findUserByEmail(identity.email)).toEqual(identity);
    await expect(adapter.deleteUser(identity.id)).rejects.toMatchObject({ status: 403, code: "PREPRODUCTION_IDENTITY_READ_ONLY" });
    await expect(adapter.inviteUserByEmail({ email: "member@example.com" })).rejects.toMatchObject({ status: 403 });
    expect(deleteUser).not.toHaveBeenCalled();
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });
});
