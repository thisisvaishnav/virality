import { randomUUID } from "node:crypto";
import { createApp, type AppInstance, type AppOverrides } from "../../src/server/app.js";
import {
  MutableClock,
  StubAuthAdminAdapter,
  StubEmailAdapter,
  StubJwtVerifier
} from "../../src/server/adapters/stubs.js";
import type { VerifyEmailResultDto } from "../../src/shared/types.js";
import { createPgTestContext, type PgTestContext } from "./pg-test.js";

export interface PgAppHarness {
  ctx: PgTestContext;
  clock: MutableClock;
  email: StubEmailAdapter;
  jwtVerifier: StubJwtVerifier;
  authAdmin: StubAuthAdminAdapter;
  instance: AppInstance;
}

export interface BootstrappedOwner {
  authUserId: string;
  userId: string;
  email: string;
  token: string;
  headers: { authorization: string };
  defaultWorkspaceId: string;
  workspaceId: string;
  bootstrapBody: VerifyEmailResultDto;
}

export async function createPgAppHarness(
  overrides: Omit<AppOverrides, "pg"> & { initialIso?: string } = {}
): Promise<PgAppHarness> {
  const { initialIso, ...appOverrides } = overrides;
  const ctx = await createPgTestContext();
  const clock =
    appOverrides.clock instanceof MutableClock
      ? appOverrides.clock
      : new MutableClock(initialIso ?? "2026-06-01T10:00:00.000Z");
  const email =
    appOverrides.email instanceof StubEmailAdapter
      ? appOverrides.email
      : new StubEmailAdapter(clock);
  const jwtVerifier =
    appOverrides.jwtVerifier instanceof StubJwtVerifier
      ? appOverrides.jwtVerifier
      : new StubJwtVerifier();
  const authAdmin =
    appOverrides.authAdmin instanceof StubAuthAdminAdapter
      ? appOverrides.authAdmin
      : new StubAuthAdminAdapter(clock, {
          onUserCreated: async (user) => {
            await ctx.insertAuthUser(user.id, user.email);
          },
          onUserDeleted: async (authUserId) => {
            await ctx.deleteAuthUser(authUserId);
          }
        });

  const instance = createApp({
    pg: ctx.sql,
    clock,
    email,
    jwtVerifier,
    authAdmin,
    supabaseConfig: {
      url: "https://example.supabase.co",
      publishableKey: "sb_publishable_test_key"
    },
    ...appOverrides
  });

  return {
    ctx,
    clock,
    email,
    jwtVerifier,
    authAdmin,
    instance
  };
}

export async function bootstrapPgOwner(
  harness: PgAppHarness,
  emailAddress: string,
  options?: {
    headers?: Record<string, string>;
    pendingSource?: {
      url: string;
      meta?: {
        videoId?: string;
        title?: string;
        thumbnailUrl?: string;
        durationSec?: number;
        requiredMinutes?: number;
      };
    };
  }
): Promise<BootstrappedOwner> {
  const { ctx, jwtVerifier, authAdmin, instance } = harness;
  const authUser = await ctx.insertAuthUser(undefined, emailAddress);
  authAdmin.seedUser({ id: authUser.id, email: authUser.email });
  const token = `tok-${randomUUID()}`;
  jwtVerifier.registerToken(token, {
    authUserId: authUser.id,
    email: authUser.email,
    emailVerified: true
  });

  const res = await instance.app.request("/api/auth/bootstrap", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(options?.pendingSource ? { "content-type": "application/json" } : {}),
      ...(options?.headers ?? {})
    },
    ...(options?.pendingSource
      ? { body: JSON.stringify({ pendingSource: options.pendingSource }) }
      : {})
  });
  if (res.status !== 200) {
    throw new Error(`Expected /api/auth/bootstrap 200 for ${emailAddress}, got ${res.status}`);
  }

  const body = (await res.json()) as VerifyEmailResultDto;

  return {
    authUserId: authUser.id,
    userId: body.user.id,
    email: body.user.email,
    token,
    headers: { authorization: `Bearer ${token}` },
    defaultWorkspaceId: body.activeWorkspace.id,
    workspaceId: body.activeWorkspace.id,
    bootstrapBody: body
  };
}
