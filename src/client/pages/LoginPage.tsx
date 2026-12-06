import { useState, type FormEvent } from "react";
import { PublicHeader } from "../components/PublicHeader.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { resolvePostAuthRedirect } from "../lib/auth-helpers.js";
import { readPendingAuthIntent, readStoredPendingSource } from "../lib/pending-source.js";
import { Link, navigate } from "../lib/router.js";
import { getSupabaseClient } from "../lib/supabase.js";

export function LoginPage() {
  const { setSession } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [oauthSubmitting, setOauthSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const supabase = await getSupabaseClient();
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      if (error) {
        setErrorMessage(error.message);
        return;
      }

      const pendingSource = readStoredPendingSource();
      const pendingIntent = readPendingAuthIntent();

      let session;
      try {
        session = await api.getMe();
      } catch (err: unknown) {
        if (err instanceof ApiClientError && err.status === 401) {
          session = await api.bootstrap({ pendingSource });
        } else {
          throw err;
        }
      }

      setSession({
        ...session,
        pendingSource: session.pendingSource ?? pendingSource
      });
      const nextRoute = resolvePostAuthRedirect({
        pendingSource: session.pendingSource ?? pendingSource,
        pendingIntent
      });
      navigate(nextRoute);
    } catch (error) {
      if (error instanceof ApiClientError) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage(
          error instanceof Error ? error.message : "Could not sign in. Please try again."
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMessage(null);
    setOauthSubmitting(true);
    try {
      const supabase = await getSupabaseClient();
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`
        }
      });
      if (error) {
        setErrorMessage(error.message);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not start Google sign-in."
      );
    } finally {
      setOauthSubmitting(false);
    }
  };

  const handleForgotSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setResetSubmitting(true);
    try {
      const supabase = await getSupabaseClient();
      const targetEmail = resetEmail.trim();
      const { error } = await supabase.auth.resetPasswordForEmail(targetEmail, {
        redirectTo: `${window.location.origin}/reset-password`
      });
      if (error) {
        setErrorMessage(error.message);
        return;
      }
      setResetSentTo(targetEmail);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Could not send password reset email. Please try again."
      );
    } finally {
      setResetSubmitting(false);
    }
  };

  return (
    <div>
      <PublicHeader />
      <main className="auth-page">
        <div className="card auth-card stack-md">
          <div className="stack-sm">
            <h1 style={{ margin: 0, fontSize: "1.75rem" }}>Sign in to Virality</h1>
            <p className="muted" style={{ margin: 0 }}>
              Continue into your active creator workspace.
            </p>
          </div>

          {errorMessage ? (
            <div className="error-banner" role="alert">
              {errorMessage}
            </div>
          ) : null}

          {showForgotPassword ? (
            <div className="stack-md" data-testid="forgot-password-panel">
              {resetSentTo ? (
                <div className="card-subtle stack-sm" data-testid="reset-email-sent">
                  <span className="badge badge-lime">Reset email sent</span>
                  <p className="muted" style={{ margin: 0 }}>
                    We sent a password reset link to <strong>{resetSentTo}</strong>.
                  </p>
                </div>
              ) : (
                <form className="form-stack" onSubmit={(e) => void handleForgotSubmit(e)}>
                  <div className="field">
                    <label htmlFor="reset-email">Account email</label>
                    <input
                      id="reset-email"
                      type="email"
                      required
                      autoComplete="email"
                      className="input"
                      placeholder="you@agency.com"
                      value={resetEmail}
                      onChange={(event) => setResetEmail(event.target.value)}
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    data-testid="send-reset-link-button"
                    disabled={resetSubmitting}
                  >
                    {resetSubmitting ? "Sending link..." : "Send password reset link"}
                  </button>
                </form>
              )}

              <button
                type="button"
                className="text-link"
                onClick={() => {
                  setShowForgotPassword(false);
                  setResetSentTo(null);
                  setErrorMessage(null);
                }}
              >
                Back to sign in
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                data-testid="google-oauth-button"
                disabled={submitting || oauthSubmitting}
                onClick={() => void handleGoogleLogin()}
              >
                {oauthSubmitting ? "Redirecting to Google..." : "Continue with Google"}
              </button>

              <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
                <div className="field">
                  <label htmlFor="login-email">Email</label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    autoComplete="email"
                    className="input"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </div>

                <div className="field">
                  <label htmlFor="login-password">Password</label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    className="input"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting || oauthSubmitting}
                >
                  {submitting ? "Signing in..." : "Sign in"}
                </button>
              </form>

              <div className="row-between" style={{ fontSize: "0.875rem" }}>
                <button
                  type="button"
                  className="text-link"
                  data-testid="forgot-password-toggle"
                  onClick={() => {
                    setResetEmail(email);
                    setShowForgotPassword(true);
                    setErrorMessage(null);
                  }}
                >
                  Forgot password?
                </button>

                <span className="muted">
                  Need an account?{" "}
                  <Link to="/signup" style={{ color: "var(--lime)", fontWeight: 600 }}>
                    Create one
                  </Link>
                </span>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
