import { chmod, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { getHostedNativeConfig } from "../../src/server/adapters/hosted-native-config.js";

it("allows a private hosted volume with real auth configuration and certificate-verified direct Postgres", async () => {
  const root = await mkdtemp(join(tmpdir(), "virality-hosted-config-"));
  const db = "postgresql://probe@db.example.test:5432/app?sslmode=verify-full";
  const env = {
    NODE_ENV: "production", APP_URL: "https://clip.example.test",
    SUPABASE_URL: "https://auth.example.test", SUPABASE_PUBLISHABLE_KEY: "sample",
    SUPABASE_SECRET_KEY: "sample-private", VIRALITY_MEDIA_ROOT: root
  };
  try {
    expect(await getHostedNativeConfig(env, db)).toEqual({
      appUrl: "https://clip.example.test", authUrl: "https://auth.example.test", mediaDirectory: root
    });
    const preMain = { ...env, VIRALITY_DATABASE_SCHEMA: "virality_pre_main", SUPABASE_SECRET_KEY: "" };
    expect(await getHostedNativeConfig(preMain, db)).toMatchObject({ mediaDirectory: root });
    await expect(getHostedNativeConfig({ ...preMain, SUPABASE_SECRET_KEY: "production-secret" }, db)).rejects.toThrow("admin");
    await expect(getHostedNativeConfig({ ...env, NODE_ENV: "development" }, db)).rejects.toThrow("production");
    await expect(getHostedNativeConfig({ ...env, NODE_TLS_REJECT_UNAUTHORIZED: "0" }, db)).rejects.toThrow("TLS");
    await expect(getHostedNativeConfig({ ...env, APP_URL: "http://clip.example.test" }, db)).rejects.toThrow("APP_URL");
    await expect(getHostedNativeConfig({ ...env, SUPABASE_URL: "https://auth.example.test/tenant" }, db)).rejects.toThrow("SUPABASE_URL");
    await expect(getHostedNativeConfig({ ...env, SUPABASE_SECRET_KEY: "" }, db)).rejects.toThrow("Supabase");
    await expect(getHostedNativeConfig(env, db.replace("verify-full", "require"))).rejects.toThrow("verify-full");
    await expect(getHostedNativeConfig(env, db.replace("5432", "6543"))).rejects.toThrow("direct");
    await expect(getHostedNativeConfig(env, db + "&host=/tmp")).rejects.toThrow("direct");
    await expect(getHostedNativeConfig({ ...env, VIRALITY_MEDIA_ROOT: "../uploads" }, db)).rejects.toThrow("absolute");
    const link = join(root, "alias");
    await symlink(root, link);
    await expect(getHostedNativeConfig({ ...env, VIRALITY_MEDIA_ROOT: link }, db)).rejects.toThrow("mode 0700");
    await chmod(root, 0o755);
    await expect(getHostedNativeConfig(env, db)).rejects.toThrow("mode 0700");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
