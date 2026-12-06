import { useEffect, useState } from "react";
import type { VerifyEmailResultDto } from "../../shared/types.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { parseAuthCallbackParams, resolvePostAuthRedirect } from "../lib/auth-helpers.js";
import {
  readPendingAuthIntent,
  readStoredPendingSource
} from "../lib/pending-source.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { getSupabaseClient } from "../lib/supabase.js";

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
    if (params.code) {
      const { error } = await supabase.auth.exchangeCodeForSession(params.code);
      if (error) {
        throw new Error(error.message);
      }
    }

    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) {
      throw new Error(sessionError.message);
    }
    if (!data.session) {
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
    <div>
      <PublicHeader />
      <main className="auth-page">
        <div className="card auth-card stack-md">
          {status === "verifying" ? (
            <div className="stack-sm">
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Completing sign-in...</h1>
              <p className="muted" style={{ margin: 0 }}>
                Provisioning your workspace and restoring any pending video.
              </p>
            </div>
          ) : null}

          {status === "verified" && result ? (
            <div className="stack-md">
              <span className="badge badge-lime">Signed in</span>
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Your workspace is ready</h1>
              <p className="muted" style={{ margin: 0 }}>
                Workspace <strong>{result.activeWorkspace.name}</strong> is ready.
              </p>
              <Link to={result.redirectTo} className="btn btn-primary">
                Continue to Virality
              </Link>
            </div>
          ) : null}

          {status === "suspended" ? (
            <div className="stack-md" data-testid="seat-suspended-screen">
              <span className="badge badge-warn">Seat suspended</span>
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Team seat suspended</h1>
              <div className="error-banner" role="alert">
                {errorMessage ??
                  "Your team seat is currently suspended. Ask the account owner to reactivate Agency seats."}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void logout().then(() => navigate("/login", { replace: true }));
                }}
              >
                Sign out
              </button>
            </div>
          ) : null}

          {status === "error" ? (
            <div className="stack-md">
              <div className="error-banner" role="alert">
                {errorMessage ?? "Authentication link is invalid or expired."}
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <Link to="/login" className="btn btn-primary">
                  Go to sign in
                </Link>
                <Link to="/signup" className="btn">
                  Back to signup
                </Link>
              </div>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
