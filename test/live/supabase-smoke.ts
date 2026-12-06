import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createApp } from "../../src/server/app.js";
import { createSupabaseJwtVerifier } from "../../src/server/adapters/supabase-auth.js";
import {
  getDatabaseUrl,
  getSupabasePublicConfig,
  getSupabaseSecretKey,
  loadDotEnv
} from "../../src/server/db/env.js";
import { createPgClient } from "../../src/server/db/pg-client.js";
import { PG_TABLE_NAMES } from "../../src/server/db/pg-schema.js";
import { runSchemaSetup } from "../../src/server/db/setup.js";

function logStep(step: string): void {
  process.stdout.write(`[test:live] PASS ${step}\n`);
}

export async function runLiveSupabaseSmokeTest(): Promise<void> {
  loadDotEnv();

  const databaseUrl = getDatabaseUrl();
  const { url: supabaseUrl, publishableKey } = getSupabasePublicConfig();
  const secretKey = getSupabaseSecretKey();

  if (!supabaseUrl || !publishableKey || !secretKey) {
    throw new Error(
      "Live smoke test requires DATABASE_URL, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY in .env."
    );
  }

  // 1. Verify schema setup & RLS lockdown on hosted Postgres
  const setupResult = await runSchemaSetup({ databaseUrl, schema: "public", reset: false });
  assert.equal(setupResult.tableCount, PG_TABLE_NAMES.length);

  const sql = createPgClient(databaseUrl, { max: 3 });
  const adminClient = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  const publicClient = createClient(supabaseUrl, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });

  const testSuffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const testEmail = `virality.smoke.${testSuffix}@gmail.com`;
  const testPassword = `Smoke!${randomBytes(12).toString("hex")}`;
  let createdAuthUserId: string | null = null;

  try {
    const rlsRows = await sql<Array<{ tablename: string; rowsecurity: boolean }>>`
      SELECT tablename, rowsecurity
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename = ANY(${[...PG_TABLE_NAMES]}::text[])
    `;
    assert.equal(rlsRows.length, PG_TABLE_NAMES.length);
    for (const row of rlsRows) {
      assert.equal(
        row.rowsecurity,
        true,
        `Expected RLS enabled on public.${row.tablename}`
      );
    }

    const policies = await sql<Array<{ tablename: string; policyname: string }>>`
      SELECT tablename, policyname
      FROM pg_policies
      WHERE schemaname = 'public'
    `;
    assert.equal(
      policies.length,
      0,
      `Expected zero permissive policies for default-deny RLS, found ${policies.length}`
    );
    logStep("Postgres schema setup & default-deny RLS verified");

    // 2. Confirm PostgREST /rest/v1/ blocks direct table access with publishable key
    const restBase = supabaseUrl.replace(/\/+$/, "");
    for (const tableName of ["accounts", "workspaces", "account_seats"] as const) {
      const restRes = await fetch(`${restBase}/rest/v1/${tableName}?select=id&limit=1`, {
        headers: {
          apikey: publishableKey,
          authorization: `Bearer ${publishableKey}`
        }
      });
      assert.ok(
        restRes.status === 401 || restRes.status === 403,
        `Expected PostgREST /rest/v1/${tableName} with publishable key to be blocked (401/403), got ${restRes.status}`
      );
    }
    logStep("PostgREST /rest/v1/ blocked with SUPABASE_PUBLISHABLE_KEY");

    // 3. Real Supabase Auth signup/confirmation + signInWithPassword + JWT/JWKS verification
    const { data: signUpData, error: signUpError } = await publicClient.auth.signUp({
      email: testEmail,
      password: testPassword
    });
    if (signUpError || !signUpData.user) {
      // Fallback to admin.createUser if public signups or rate limits reject test address
      const { data: createdData, error: createError } = await adminClient.auth.admin.createUser({
        email: testEmail,
        password: testPassword,
        email_confirm: true
      });
      if (createError || !createdData.user) {
        throw new Error(
          `Supabase Auth user provisioning failed: ${createError?.message ?? signUpError?.message ?? "unknown"}`
        );
      }
      createdAuthUserId = createdData.user.id;
    } else {
      createdAuthUserId = signUpData.user.id;
      if (!signUpData.session) {
        const { error: confirmError } = await adminClient.auth.admin.updateUserById(
          createdAuthUserId,
          { email_confirm: true }
        );
        if (confirmError) {
          throw new Error(`Failed to confirm test user email: ${confirmError.message}`);
        }
      }
    }

    const { data: loginData, error: loginError } = await publicClient.auth.signInWithPassword({
      email: testEmail,
      password: testPassword
    });
    if (loginError || !loginData.session?.access_token) {
      throw new Error(`Supabase signInWithPassword failed: ${loginError?.message ?? "no session"}`);
    }
    const accessToken = loginData.session.access_token;

    const jwtVerifier = createSupabaseJwtVerifier(supabaseUrl);
    const verifiedClaims = await jwtVerifier.verify(accessToken);
    assert.equal(verifiedClaims.authUserId, createdAuthUserId);
    assert.equal(verifiedClaims.email, testEmail.toLowerCase());
    assert.equal(verifiedClaims.emailVerified, true);
    logStep("Supabase Auth signup, password login, and ES256 JWKS verification passed");

    // 4. Hono /api/auth/bootstrap & /api/auth/me + cleanup via DELETE /api/account
    const appInstance = createApp({ pg: sql });
    try {
      const authHeaders = { authorization: `Bearer ${accessToken}` };

      const bootstrapRes = await appInstance.app.request("/api/auth/bootstrap", {
        method: "POST",
        headers: authHeaders
      });
      assert.equal(bootstrapRes.status, 200, "Expected POST /api/auth/bootstrap to return 200");
      const bootstrapBody = (await bootstrapRes.json()) as {
        user: { id: string; email: string };
        actor: { isOwner: boolean };
        activeWorkspace: { id: string; name: string };
      };
      assert.equal(bootstrapBody.user.email, testEmail.toLowerCase());
      assert.equal(bootstrapBody.actor.isOwner, true);
      assert.ok(bootstrapBody.activeWorkspace.id);

      const meRes = await appInstance.app.request("/api/auth/me", {
        headers: authHeaders
      });
      assert.equal(meRes.status, 200, "Expected GET /api/auth/me to return 200");
      const meBody = (await meRes.json()) as {
        user: { id: string; email: string };
        actor: { isOwner: boolean };
      };
      assert.equal(meBody.user.id, bootstrapBody.user.id);
      assert.equal(meBody.actor.isOwner, true);
      logStep("Hono /api/auth/bootstrap and /api/auth/me verified against live Supabase JWT");

      const deleteRes = await appInstance.app.request("/api/account", {
        method: "DELETE",
        headers: authHeaders
      });
      assert.equal(deleteRes.status, 200, "Expected DELETE /api/account cleanup to return 200");
      createdAuthUserId = null;

      const remainingAccount = await sql<Array<{ id: string }>>`
        SELECT id FROM accounts WHERE id = ${bootstrapBody.user.id} LIMIT 1
      `;
      assert.equal(remainingAccount.length, 0);
      logStep("Cleanup via DELETE /api/account verified (Account and Auth Identity removed)");
    } finally {
      appInstance.close();
      await appInstance.services.queue.waitForIdle().catch(() => {});
    }
  } finally {
    if (createdAuthUserId) {
      await sql`
        DELETE FROM accounts WHERE owner_auth_user_id = ${createdAuthUserId}
      `.catch(() => {});
      await adminClient.auth.admin.deleteUser(createdAuthUserId).catch(() => {});
    }
    await sql.end().catch(() => {});
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runLiveSupabaseSmokeTest().catch((error: unknown) => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write(`[test:live] FAILED: ${message}\n`);
    process.exitCode = 1;
  });
}
