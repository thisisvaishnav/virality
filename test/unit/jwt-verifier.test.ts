import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { StubJwtVerifier } from "../../src/server/adapters/stubs.js";
import { SupabaseJwksJwtVerifier } from "../../src/server/adapters/supabase-auth.js";

async function startJwksServer(jwks: { keys: Record<string, unknown>[] }): Promise<{
  url: string;
  getHitCount: () => number;
  close: () => Promise<void>;
}> {
  let hits = 0;
  const server: Server = createServer((req, res) => {
    if (req.url === "/auth/v1/.well-known/jwks.json") {
      hits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(jwks));
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Expected ephemeral port address");
  }

  return {
    url: `http://127.0.0.1:${addr.port}`,
    getHitCount: () => hits,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

describe("SupabaseJwksJwtVerifier", () => {
  const servers: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await s.close();
    }
  });

  it("verifies ES256 tokens against remote JWKS, caches JWKS across calls, and extracts claims", async () => {
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = "test-es256-key-1";
    publicJwk.alg = "ES256";
    publicJwk.use = "sig";

    const jwksServer = await startJwksServer({ keys: [publicJwk] });
    servers.push(jwksServer);

    const verifier = new SupabaseJwksJwtVerifier({
      jwksUrl: `${jwksServer.url}/auth/v1/.well-known/jwks.json`,
      issuer: `${jwksServer.url}/auth/v1`,
      audience: "authenticated"
    });

    const authUserId = "11111111-1111-4111-8111-111111111111";
    const token = await new SignJWT({
      email: "Owner@Example.com",
      role: "authenticated"
    })
      .setProtectedHeader({ alg: "ES256", kid: "test-es256-key-1" })
      .setSubject(authUserId)
      .setIssuer(`${jwksServer.url}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

    const claims1 = await verifier.verify(token);
    expect(claims1).toEqual({
      authUserId,
      email: "owner@example.com",
      emailVerified: true
    });

    // Second verification reuses in-memory cached JWKS without hitting the HTTP server again
    const claims2 = await verifier.verify(token);
    expect(claims2.authUserId).toBe(authUserId);
    expect(jwksServer.getHitCount()).toBe(1);
  });

  it("rejects non-ES256 algorithms, expired tokens, wrong issuer/audience, anon role, and missing sub", async () => {
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = "test-es256-key-2";
    publicJwk.alg = "ES256";
    publicJwk.use = "sig";

    const jwksServer = await startJwksServer({ keys: [publicJwk] });
    servers.push(jwksServer);

    const verifier = new SupabaseJwksJwtVerifier({
      jwksUrl: `${jwksServer.url}/auth/v1/.well-known/jwks.json`,
      issuer: `${jwksServer.url}/auth/v1`,
      audience: "authenticated"
    });

    // HS256 token must be rejected
    const hsToken = await new SignJWT({ email: "a@example.com", role: "authenticated" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("11111111-1111-4111-8111-111111111111")
      .setIssuer(`${jwksServer.url}/auth/v1`)
      .setAudience("authenticated")
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("super-secret-hmac-key-for-test-only"));
    await expect(verifier.verify(hsToken)).rejects.toThrow();

    // Expired ES256 token must be rejected
    const expiredToken = await new SignJWT({ email: "a@example.com", role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "test-es256-key-2" })
      .setSubject("11111111-1111-4111-8111-111111111111")
      .setIssuer(`${jwksServer.url}/auth/v1`)
      .setAudience("authenticated")
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(privateKey);
    await expect(verifier.verify(expiredToken)).rejects.toThrow();

    // Wrong issuer
    const wrongIssToken = await new SignJWT({ email: "a@example.com", role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "test-es256-key-2" })
      .setSubject("11111111-1111-4111-8111-111111111111")
      .setIssuer("https://evil.example.com/auth/v1")
      .setAudience("authenticated")
      .setExpirationTime("5m")
      .sign(privateKey);
    await expect(verifier.verify(wrongIssToken)).rejects.toThrow();

    // Anon role must be rejected
    const anonToken = await new SignJWT({ role: "anon" })
      .setProtectedHeader({ alg: "ES256", kid: "test-es256-key-2" })
      .setSubject("11111111-1111-4111-8111-111111111111")
      .setIssuer(`${jwksServer.url}/auth/v1`)
      .setAudience("authenticated")
      .setExpirationTime("5m")
      .sign(privateKey);
    await expect(verifier.verify(anonToken)).rejects.toThrow();

    // Missing sub must be rejected
    const noSubToken = await new SignJWT({ email: "a@example.com", role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "test-es256-key-2" })
      .setIssuer(`${jwksServer.url}/auth/v1`)
      .setAudience("authenticated")
      .setExpirationTime("5m")
      .sign(privateKey);
    await expect(verifier.verify(noSubToken)).rejects.toThrow();
  });
});

describe("StubJwtVerifier", () => {
  it("resolves registered tokens and rejects unknown or revoked tokens", async () => {
    const stub = new StubJwtVerifier();
    stub.registerToken("tok-owner", {
      authUserId: "11111111-1111-4111-8111-111111111111",
      email: "Owner@Example.com",
      emailVerified: true
    });

    await expect(stub.verify("tok-owner")).resolves.toEqual({
      authUserId: "11111111-1111-4111-8111-111111111111",
      email: "owner@example.com",
      emailVerified: true
    });

    stub.revokeToken("tok-owner");
    await expect(stub.verify("tok-owner")).rejects.toThrow();
    await expect(stub.verify("missing")).rejects.toThrow();
  });
});
