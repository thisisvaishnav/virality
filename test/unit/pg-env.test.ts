import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  getDatabaseUrl,
  getDatabaseSchema,
  getSupabasePublicConfig,
  getSupabaseSecretKey,
  getTestDatabaseUrl,
  loadDotEnv
} from "../../src/server/db/env.js";

describe("Postgres environment configuration", () => {
  it("loads .env without overwriting already-set environment variables", () => {
    const dir = mkdtempSync(join(tmpdir(), "virality-env-"));
    const envPath = join(dir, ".env");
    writeFileSync(
      envPath,
      "VIRALITY_ENV_TEST_A=from_dotenv\nVIRALITY_ENV_TEST_B=only_dotenv\n",
      "utf8"
    );

    const prevA = process.env.VIRALITY_ENV_TEST_A;
    const prevB = process.env.VIRALITY_ENV_TEST_B;
    process.env.VIRALITY_ENV_TEST_A = "already_set";
    delete process.env.VIRALITY_ENV_TEST_B;

    try {
      expect(loadDotEnv(envPath)).toBe(true);
      expect(process.env.VIRALITY_ENV_TEST_A).toBe("already_set");
      expect(process.env.VIRALITY_ENV_TEST_B).toBe("only_dotenv");
      expect(loadDotEnv(join(dir, ".env.missing"))).toBe(false);
    } finally {
      if (prevA === undefined) delete process.env.VIRALITY_ENV_TEST_A;
      else process.env.VIRALITY_ENV_TEST_A = prevA;
      if (prevB === undefined) delete process.env.VIRALITY_ENV_TEST_B;
      else process.env.VIRALITY_ENV_TEST_B = prevB;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("selects an isolated application schema without accepting SQL fragments", () => {
    expect(getDatabaseSchema({})).toBe("public");
    expect(getDatabaseSchema({ VIRALITY_DATABASE_SCHEMA: "virality_pre_main" })).toBe("virality_pre_main");
    for (const value of ["", "public,auth", "public; DROP SCHEMA public", "../public", "auth"]) {
      expect(() => getDatabaseSchema({ VIRALITY_DATABASE_SCHEMA: value })).toThrow();
    }
  });
  it("reads direct DATABASE_URL and TEST_DATABASE_URL and rejects :6543 pooler URLs", () => {
    expect(
      getDatabaseUrl({
        DATABASE_URL: "postgresql://postgres:pass@db.example.supabase.co:5432/postgres"
      })
    ).toBe("postgresql://postgres:pass@db.example.supabase.co:5432/postgres");

    expect(() =>
      getDatabaseUrl({
        DATABASE_URL: "postgresql://postgres:pass@pooler.supabase.com:6543/postgres"
      })
    ).toThrow(/6543/);

    expect(() => getDatabaseUrl({})).toThrow(/DATABASE_URL/);

    expect(
      getTestDatabaseUrl({
        TEST_DATABASE_URL: "postgresql://bombermac@localhost:5432/virality_test"
      })
    ).toBe("postgresql://bombermac@localhost:5432/virality_test");

    expect(() => getTestDatabaseUrl({})).toThrow(/TEST_DATABASE_URL/);
  });

  it("reads SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY safely", () => {
    expect(
      getSupabasePublicConfig({
        SUPABASE_URL: " https://demo.supabase.co ",
        SUPABASE_PUBLISHABLE_KEY: " sb_pub_123 "
      })
    ).toEqual({
      url: "https://demo.supabase.co",
      publishableKey: "sb_pub_123"
    });

    expect(getSupabasePublicConfig({})).toEqual({
      url: "",
      publishableKey: ""
    });

    expect(
      getSupabaseSecretKey({ SUPABASE_SECRET_KEY: " sb_sec_123 " })
    ).toBe("sb_sec_123");
    expect(getSupabaseSecretKey({})).toBe("");
  });
});
