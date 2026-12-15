import { describe, expect, it } from "vitest";
import { assertLocalNodeMediaEnvironment } from "../../src/server/adapters/node-real-media.js";

describe("native Node upload startup", () => {
  const pg = "postgresql://test@127.0.0.1:5432/local";
  const auth = "http://127.0.0.1:54321";
  const web = "http://localhost:5173";

  it("accepts local-only configuration", () => {
    expect(() => assertLocalNodeMediaEnvironment(pg, auth, web)).not.toThrow();
    expect(() => assertLocalNodeMediaEnvironment("postgresql://test@[::1]:5432/local", "", web)).not.toThrow();
  });

  it("rejects remote app, auth, database and postgres driver host overrides without connecting", () => {
    expect(() => assertLocalNodeMediaEnvironment(pg, auth, "https://app.invalid")).toThrow("APP_URL");
    expect(() => assertLocalNodeMediaEnvironment(pg, "https://auth.invalid", web)).toThrow("SUPABASE_URL");
    expect(() => assertLocalNodeMediaEnvironment("postgresql://test@db.invalid:5432/local", auth, web)).toThrow("DATABASE_URL");
    expect(() => assertLocalNodeMediaEnvironment(pg + "?host=db.invalid", auth, web)).toThrow("host override");
  });
});
