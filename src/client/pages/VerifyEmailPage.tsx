import { useEffect, useState } from "react";
import type { VerifyEmailResultDto } from "../../shared/types.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { api, ApiClientError } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate, useLocation } from "../lib/router.js";

const inFlightVerifications = new Map<string, Promise<VerifyEmailResultDto>>();

function verifyOnce(token: string): Promise<VerifyEmailResultDto> {
  const existing = inFlightVerifications.get(token);
  if (existing) {
    return existing;
  }
  const promise = api.verifyEmail(token);
  inFlightVerifications.set(token, promise);
  return promise;
}

export function VerifyEmailPage() {
  const { search } = useLocation();
  const { setSession } = useAuth();
  const token = new URLSearchParams(search).get("token")?.trim() ?? "";

  const [status, setStatus] = useState<"verifying" | "verified" | "error">(
    token ? "verifying" : "error"
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(
    token ? null : "Missing verification token."
  );
  const [result, setResult] = useState<VerifyEmailResultDto | null>(null);

  useEffect(() => {
    if (!token) {
      return;
    }
    let active = true;

    verifyOnce(token)
      .then((res) => {
        if (!active) {
          return;
        }
        setResult(res);
        setSession({
          user: res.user,
          actor: res.actor,
          activeWorkspace: res.activeWorkspace,
          workspaces: res.workspaces,
          pendingSource: res.pendingSource,
          trial: res.trial,
          activeWorkspaceConnections: res.activeWorkspaceConnections
        });
        setStatus("verified");
        navigate(res.redirectTo, { replace: true });
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        setStatus("error");
        setErrorMessage(
          error instanceof ApiClientError
            ? error.message
            : "Verification failed. Please sign up again."
        );
      });

    return () => {
      active = false;
    };
  }, [token, setSession]);

  return (
    <div>
      <PublicHeader />
      <main className="auth-page">
        <div className="card auth-card stack-md">
          {status === "verifying" ? (
            <div className="stack-sm">
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Verifying your email...</h1>
              <p className="muted" style={{ margin: 0 }}>
                Provisioning your default workspace and restoring any pending video.
              </p>
            </div>
          ) : null}

          {status === "verified" && result ? (
            <div className="stack-md">
              <span className="badge badge-lime">Email verified</span>
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>
                Your workspace is ready
              </h1>
              <p className="muted" style={{ margin: 0 }}>
                Default workspace <strong>{result.activeWorkspace.name}</strong> has been
                created.
              </p>
              <Link to={result.redirectTo} className="btn btn-primary">
                Continue to Virality
              </Link>
            </div>
          ) : null}

          {status === "error" ? (
            <div className="stack-md">
              <div className="error-banner" role="alert">
                {errorMessage ?? "Verification link is invalid or expired."}
              </div>
              <Link to="/signup" className="btn btn-primary">
                Back to signup
              </Link>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
