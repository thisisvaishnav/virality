import { describe, it, expect } from "vitest";
import { createPgClient } from "../../src/server/db/pg-client.js";

describe("createPgClient SSL resolution", () => {
  it("disables SSL for localhost and Cloudflare Hyperdrive hosts while requiring SSL for remote hosts", async () => {
    const localSql = createPgClient("postgresql://postgres:pass@127.0.0.1:5432/virality");
    const hyperdriveSql = createPgClient(
      "postgresql://postgres:pass@id123.hyperdrive.local:5432/postgres"
    );
    const remoteSql = createPgClient(
      "postgresql://postgres:pass@db.example.supabase.co:5432/postgres"
    );

    try {
      expect(localSql.options.ssl).toBe(false);
      expect(hyperdriveSql.options.ssl).toBe(false);
      expect(remoteSql.options.ssl).toBe("require");
    } finally {
      await Promise.all([localSql.end(), hyperdriveSql.end(), remoteSql.end()]);
    }
  });
});
