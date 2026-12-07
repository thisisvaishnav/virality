import { useEffect, useState } from "react";
import type { VerifyEmailResultDto } from "../../shared/types.js";
import { PublicHeader } from "../components/PublicHeader.js";
import {
  Banner,
  DitheredCanvas,
  HardwareChassis,
  LoadingChassis,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  SuspendedState,
  Typography,
  heroPixelGradient
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { parseAuthCallbackParams, resolvePostAuthRedirect } from "../lib/auth-helpers.js";
import {
  readPendingAuthIntent,
  readStoredPendingSource
} from "../lib/pending-source.js";
import { navigate, useLocation } from "../lib/router.js";
import { getSupabaseClient, resolveCallbackSession } from "../lib/supabase.js";

const inFlightCallbacks = new Map<string, Promise<CallbackOutcome>>();

type CallbackOutcome =
  | { kind: "recovery" }
  | {
      kind: "session";
      session: VerifyEmailResultDto;
      redirectTo: "/app/configure" | "/app";
    };

async function processCallbackOnce(key: string, search: string, hash: string): Promise<CallbackOutcome> {
  const existing = inFlightCallbacks.get(key);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<CallbackOutcome> => {
    const params = parseAuthCallbackParams(search, hash);
    if (params.errorMessage) {
      throw new Error(params.errorMessage);
    }

    const supabase = await getSupabaseClient();
    const session = await resolveCallbackSession(supabase, params.code);
    if (!session) {
      throw new Error("Verification session was not found. Please sign in again.");
    }

    if (params.type === "recovery") {
      return { kind: "recovery" };
    }

    const pendingSource = readStoredPendingSource();
    const pendingIntent = readPendingAuthIntent();
    const bootstrapped = await api.bootstrap({ pendingSource });
    const mergedSession: VerifyEmailResultDto = {
      ...bootstrapped,
      pendingSource: bootstrapped.pendingSource ?? pendingSource
    };
    const redirectTo = resolvePostAuthRedirect({
      isRecovery: false,
      bootstrapRedirectTo: bootstrapped.redirectTo,
      pendingSource: mergedSession.pendingSource,
      pendingIntent
    });

    return {
      kind: "session",
      session: mergedSession,
      redirectTo: redirectTo === "/app/configure" ? "/app/configure" : "/app"
    };
  })();

  inFlightCallbacks.set(key, promise);
  return promise;
}

export function AuthCallbackPage() {
  const { search } = useLocation();
  const hash = typeof window !== "undefined" ? window.location.hash : "";
  const { setSession, logout } = useAuth();

  const [status, setStatus] = useState<"verifying" | "verified" | "suspended" | "error">(
    "verifying"
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyEmailResultDto | null>(null);

  useEffect(() => {
    let active = true;
    const key = `${search}|${hash}`;

    processCallbackOnce(key, search, hash)
      .then((outcome) => {
        if (!active) {
          return;
        }
        if (outcome.kind === "recovery") {
          navigate("/reset-password", { replace: true });
          return;
        }
        setResult(outcome.session);
        setSession({
          user: outcome.session.user,
          actor: outcome.session.actor,
          activeWorkspace: outcome.session.activeWorkspace,
          workspaces: outcome.session.workspaces,
          pendingSource: outcome.session.pendingSource,
          trial: outcome.session.trial,
          activeWorkspaceConnections: outcome.session.activeWorkspaceConnections
        });
        setStatus("verified");
        navigate(outcome.redirectTo, { replace: true });
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        if (error instanceof ApiClientError && error.code === "SEAT_SUSPENDED") {
          setStatus("suspended");
          setErrorMessage(error.message);
          return;
        }
        setStatus("error");
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Authentication callback failed. Please try signing in again."
        );
      });

    return () => {
      active = false;
    };
  }, [search, hash, setSession]);

  return (
    <div className="sv-root">
      <PublicHeader />
      <main className="sv-auth-wrap" style={{ position: "relative", overflowX: "clip" }}>
        <DitheredCanvas
          pixelSize={6}
          gap={1}
          gradient={heroPixelGradient}
          className="sv-atmospheric-canvas"
          style={{ opacity: 0.4 }}
        />

        {status === "verifying" ? (
          <div style={{ position: "relative", zIndex: 10, width: "100%", maxWidth: 480 }}>
            <LoadingChassis
              label="Completing sign-in..."
              detail="Provisioning your Workspace and restoring any pending video."
            />
          </div>
        ) : null}

        {status === "suspended" ? (
          <div style={{ position: "relative", zIndex: 10, width: "100%", maxWidth: 520 }}>
            <SuspendedState
              testId="seat-suspended-screen"
              badge="Seat suspended"
              title="Team Seat suspended"
              message={
                errorMessage ??
                "Your team Seat is currently suspended. Ask the Account Owner to reactivate Agency seats."
              }
              action={
                <SkeuoButton
                  variant="lime"
                  onClick={() => {
                    void logout().then(() => navigate("/login", { replace: true }));
                  }}
                >
                  Sign out
                </SkeuoButton>
              }
            />
          </div>
        ) : null}

        {status === "verified" && result ? (
          <HardwareChassis
            showScrews
            screwSize="md"
            className="sv-auth-card sv-stack-md"
            style={{ position: "relative", zIndex: 10 }}
          >
            <div className="sv-cluster" style={{ gap: 8 }}>
              <StatusLed size={8} tone="success" />
              <SkeuoBadge variant="lime">Signed in</SkeuoBadge>
            </div>
            <Typography as="h1" variant="headline-md" tone="default">
              Your Workspace is ready
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              Workspace{" "}
              <strong className="sv-tone-default">{result.activeWorkspace.name}</strong> is
              ready.
            </Typography>
            <SkeuoButton variant="lime" size="lg" to={result.redirectTo}>
              Continue to Virality
            </SkeuoButton>
          </HardwareChassis>
        ) : null}

        {status === "error" ? (
          <HardwareChassis
            showScrews
            screwSize="md"
            className="sv-auth-card sv-stack-md"
            style={{ position: "relative", zIndex: 10 }}
          >
            <Banner tone="danger" role="alert" title="Verification error">
              {errorMessage ?? "Authentication link is invalid or expired."}
            </Banner>
            <div className="sv-cluster">
              <SkeuoButton variant="lime" to="/login">
                Go to sign in
              </SkeuoButton>
              <SkeuoButton variant="tab" to="/signup">
                Back to signup
              </SkeuoButton>
            </div>
          </HardwareChassis>
        ) : null}
      </main>
    </div>
  );
}
