import { describe, it, expect } from "vitest";
import { createPgClient } from "../../src/server/db/pg-client.js";

describe("createPgClient SSL and Worker option resolution", () => {
  it("disables SSL for localhost (IPv4, hostname, IPv6 [::1]) and *.hyperdrive.local while requiring SSL for remote hosts", async () => {
    const ipv4Sql = createPgClient("postgresql://postgres:pass@127.0.0.1:5432/virality");
    const localhostSql = createPgClient("postgresql://postgres:pass@localhost:5432/virality");
    const ipv6Sql = createPgClient("postgresql://postgres:pass@[::1]:5432/virality");
    const hyperdriveSql = createPgClient(
      "postgresql://postgres:pass@id123.hyperdrive.local:5432/postgres"
    );
    const remoteSql = createPgClient(
      "postgresql://postgres:pass@db.example.supabase.co:5432/postgres"
    );

    try {
      expect(ipv4Sql.options.ssl).toBe(false);
      expect(localhostSql.options.ssl).toBe(false);
      expect(ipv6Sql.options.ssl).toBe(false);
      expect(hyperdriveSql.options.ssl).toBe(false);
      expect(remoteSql.options.ssl).toBe("require");
      expect(remoteSql.options.prepare).toBe(true);
      expect(remoteSql.options.fetch_types).toBe(true);
    } finally {
      await Promise.all([
        ipv4Sql.end(),
        localhostSql.end(),
        ipv6Sql.end(),
        hyperdriveSql.end(),
        remoteSql.end()
      ]);
    }
  });

  it("preserves explicit sslmode on direct URLs without disabling certificate verification", async () => {
    const verifyFullSql = createPgClient(
      "postgresql://postgres:pass@db.example.supabase.co:5432/postgres?sslmode=verify-full"
    );
    const requireSql = createPgClient(
      "postgresql://postgres:pass@db.example.supabase.co:5432/postgres?sslmode=require"
    );

    try {
      expect(verifyFullSql.options.ssl).toBe("verify-full");
      expect(requireSql.options.ssl).toBe("require");
    } finally {
      await Promise.all([verifyFullSql.end(), requireSql.end()]);
    }
  });

  it("forces ssl=false only when isHyperdrive is true and supports fetchTypes=false while keeping prepare=true", async () => {
    const hyperdriveProxySql = createPgClient(
      "postgresql://hd:pass@proxy.internal:5432/postgres?sslmode=require",
      { isHyperdrive: true, fetchTypes: false }
    );
    const directRemoteSql = createPgClient(
      "postgresql://postgres:pass@db.example.supabase.co:5432/postgres",
      { isHyperdrive: false, fetchTypes: false }
    );

    try {
      expect(hyperdriveProxySql.options.ssl).toBe(false);
      expect(hyperdriveProxySql.options.prepare).toBe(true);
      expect(hyperdriveProxySql.options.fetch_types).toBe(false);

      expect(directRemoteSql.options.ssl).toBe("require");
      expect(directRemoteSql.options.prepare).toBe(true);
      expect(directRemoteSql.options.fetch_types).toBe(false);
    } finally {
      await Promise.all([hyperdriveProxySql.end(), directRemoteSql.end()]);
    }
  });
});
