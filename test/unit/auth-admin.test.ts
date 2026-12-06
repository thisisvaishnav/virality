import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { MutableClock, StubAuthAdminAdapter } from "../../src/server/adapters/stubs.js";
import { SupabaseAuthAdminAdapter } from "../../src/server/adapters/supabase-auth.js";

describe("StubAuthAdminAdapter", () => {
  it("supports seeding, lookup by id/email, inviting, and deleting identities", async () => {
    const clock = new MutableClock("2026-06-01T10:00:00.000Z");
    const admin = new StubAuthAdminAdapter(clock);

    const owner = admin.seedUser({
      email: "Owner@Agency.com"
    });
    expect(owner.email).toBe("owner@agency.com");
    expect(owner.emailConfirmedAt).toBe("2026-06-01T10:00:00.000Z");

    await expect(admin.getUserById(owner.id)).resolves.toEqual(owner);
    await expect(admin.findUserByEmail("OWNER@agency.com")).resolves.toEqual(owner);

    const invited = await admin.inviteUserByEmail({
      email: "Teammate@Agency.com",
      redirectTo: "http://localhost:5173/accept-invite",
      data: { name: "Alex" }
    });
    expect(invited.email).toBe("teammate@agency.com");
    expect(invited.emailConfirmedAt).toBeNull();
    expect(invited.invitedAt).toBe("2026-06-01T10:00:00.000Z");
    expect(admin.invites).toHaveLength(1);
    expect(admin.invites[0]?.redirectTo).toBe("http://localhost:5173/accept-invite");

    await admin.deleteUser(invited.id);
    await expect(admin.getUserById(invited.id)).resolves.toBeNull();
    await expect(admin.findUserByEmail("teammate@agency.com")).resolves.toBeNull();
  });
});

describe("SupabaseAuthAdminAdapter", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((resolve, reject) => {
          s.close((err) => (err ? reject(err) : resolve()));
        });
      }
    }
  });

  it("calls Supabase GoTrue admin endpoints with SUPABASE_SECRET_KEY authorization", async () => {
    const requests: Array<{ method: string; url: string; authHeader: string | undefined }> = [];
    const userId = "22222222-2222-4222-8222-222222222222";

    const server = createServer((req, res) => {
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authHeader: req.headers.authorization
      });

      if (req.method === "GET" && req.url === `/auth/v1/admin/users/${userId}`) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: userId,
            email: "admin-check@example.com",
            email_confirmed_at: "2026-06-01T10:00:00.000Z",
            invited_at: null,
            created_at: "2026-06-01T09:55:00.000Z"
          })
        );
        return;
      }

      if (req.method === "GET" && req.url === `/auth/v1/admin/users/33333333-3333-4333-8333-333333333333`) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "User not found" }));
        return;
      }

      if (req.method === "DELETE" && req.url === `/auth/v1/admin/users/${userId}`) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({}));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Expected ephemeral port");
    }

    const adapter = new SupabaseAuthAdminAdapter(
      `http://127.0.0.1:${addr.port}`,
      "sb_secret_test_only_key"
    );

    const found = await adapter.getUserById(userId);
    expect(found).toEqual({
      id: userId,
      email: "admin-check@example.com",
      emailConfirmedAt: "2026-06-01T10:00:00.000Z",
      invitedAt: null,
      createdAt: "2026-06-01T09:55:00.000Z"
    });

    await expect(
      adapter.getUserById("33333333-3333-4333-8333-333333333333")
    ).resolves.toBeNull();
    await expect(adapter.getUserById("not-a-uuid")).resolves.toBeNull();
    await adapter.deleteUser(userId);

    expect(requests.every((r) => r.authHeader === "Bearer sb_secret_test_only_key")).toBe(
      true
    );
  });
});
