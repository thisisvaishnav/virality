import { useMemo, useState, type FormEvent } from "react";
import type { PendingSource } from "../../shared/types.js";
import { PendingSourceSummary } from "../components/PendingSourceSummary.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { api, ApiClientError } from "../lib/api.js";
import {
  clearStoredPendingSource,
  readPendingSourceFromContext
} from "../lib/pending-source.js";
import { Link, useLocation } from "../lib/router.js";

export function SignupPage() {
  const { search } = useLocation();
  const initialPending = useMemo(() => readPendingSourceFromContext(search), [search]);
  const isManualUploadIntent = useMemo(
    () => new URLSearchParams(search).get("mode") === "upload",
    [search]
  );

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
      clearStoredPendingSource();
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
                <PendingSourceSummary
                  pendingSource={pendingSource}
                  heading="Saved video will resume right after verification"
                  testId="pending-source-card"
                />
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
                <PendingSourceSummary
                  pendingSource={pendingSource}
                  heading="Pending video saved"
                  testId="pending-source-card"
                />
              ) : isManualUploadIntent ? (
                <div className="pending-source-banner" data-testid="manual-upload-intent">
                  <strong>Manual video upload selected</strong>
                  <span style={{ fontSize: "0.8125rem" }}>
                    Verify your email to upload client footage directly in Configure.
                  </span>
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
