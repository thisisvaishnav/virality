import { useMemo, useState, type FormEvent } from "react";
import type { PendingSource, PendingSourceMeta } from "../../shared/types.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { api, ApiClientError } from "../lib/api.js";
import { Link, useLocation } from "../lib/router.js";

const PENDING_STORAGE_KEY = "virality.pendingSource";

function readPendingSourceFromContext(search: string): PendingSource | null {
  const params = new URLSearchParams(search);
  const queryUrl = params.get("source")?.trim();
  if (queryUrl) {
    const title = params.get("title")?.trim();
    const durationRaw = params.get("duration");
    const durationSec = durationRaw ? Number(durationRaw) : undefined;
    const meta: PendingSourceMeta | null =
      title || Number.isFinite(durationSec)
        ? {
            ...(title ? { title } : {}),
            ...(Number.isFinite(durationSec) ? { durationSec } : {})
          }
        : null;
    return { url: queryUrl, meta };
  }

  try {
    const raw = sessionStorage.getItem(PENDING_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as { url?: unknown; meta?: PendingSourceMeta | null };
    if (typeof parsed.url === "string" && parsed.url.trim()) {
      return { url: parsed.url.trim(), meta: parsed.meta ?? null };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function SignupPage() {
  const { search } = useLocation();
  const initialPending = useMemo(() => readPendingSourceFromContext(search), [search]);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pendingSource, setPendingSource] = useState<PendingSource | null>(initialPending);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [verificationSentTo, setVerificationSentTo] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      const result = await api.signup({
        email,
        password,
        ...(pendingSource
          ? {
              pendingSourceUrl: pendingSource.url,
              ...(pendingSource.meta ? { pendingSourceMeta: pendingSource.meta } : {})
            }
          : {})
      });
      try {
        sessionStorage.removeItem(PENDING_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      setVerificationSentTo(result.user.email);
      setPendingSource(result.pendingSource);
    } catch (error) {
      if (error instanceof ApiClientError) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage("Could not create account. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <PublicHeader />
      <main className="auth-page">
        <div className="card auth-card stack-md">
          {verificationSentTo ? (
            <div className="stack-md" data-testid="verification-pending">
              <span className="badge badge-lime">Email verification required</span>
              <h1 style={{ margin: 0, fontSize: "1.75rem" }}>Check your inbox</h1>
              <p className="muted" style={{ margin: 0 }}>
                We sent a verification link to <strong>{verificationSentTo}</strong>. Verify
                your email before any processing begins.
              </p>
              {pendingSource ? (
                <div className="pending-source-banner" data-testid="pending-source-card">
                  <strong>Saved video will resume right after verification</strong>
                  <span className="pending-source-url">{pendingSource.url}</span>
                </div>
              ) : null}
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Once verified, your default workspace (Viral Clips · 9:16) will open
                automatically.
              </p>
            </div>
          ) : (
            <>
              <div className="stack-sm">
                <h1 style={{ margin: 0, fontSize: "1.75rem" }}>Create your account</h1>
                <p className="muted" style={{ margin: 0 }}>
                  One free trial attempt. No card required. Email verification required
                  before processing starts.
                </p>
              </div>

              {pendingSource ? (
                <div className="pending-source-banner" data-testid="pending-source-card">
                  <strong>Pending video saved</strong>
                  <span className="pending-source-url">{pendingSource.url}</span>
                  {pendingSource.meta?.title ? (
                    <span style={{ fontSize: "0.8125rem" }}>
                      {pendingSource.meta.title}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {errorMessage ? (
                <div className="error-banner" role="alert">
                  {errorMessage}
                </div>
              ) : null}

              <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
                <div className="field">
                  <label htmlFor="signup-email">Work email</label>
                  <input
                    id="signup-email"
                    type="email"
                    required
                    autoComplete="email"
                    className="input"
                    placeholder="you@agency.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </div>

                <div className="field">
                  <label htmlFor="signup-password">Password</label>
                  <input
                    id="signup-password"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    className="input"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                >
                  {submitting ? "Creating account..." : "Create account & send verification"}
                </button>
              </form>

              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Already verified?{" "}
                <Link to="/login" style={{ color: "var(--lime)", fontWeight: 600 }}>
                  Sign in
                </Link>
              </p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
