import { useEffect, useState, type FormEvent } from "react";
import { PublicHeader } from "../components/PublicHeader.js";
import { useAuth } from "../lib/auth-context.js";
import { parseAuthCallbackParams } from "../lib/auth-helpers.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { getSupabaseClient } from "../lib/supabase.js";

const inFlightExchanges = new Map<string, Promise<void>>();

export function ResetPasswordPage() {
  const { search } = useLocation();
  const { refreshSession } = useAuth();
  const [ready, setReady] = useState(false);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let active = true;
    const hash = typeof window !== "undefined" ? window.location.hash : "";
    const params = parseAuthCallbackParams(search, hash);

    if (params.errorMessage) {
      setErrorMessage(params.errorMessage);
      setChecking(false);
      return;
    }

    const init = async () => {
      try {
        const supabase = await getSupabaseClient();
        if (params.code) {
          let promise = inFlightExchanges.get(params.code);
          if (!promise) {
            promise = supabase.auth.exchangeCodeForSession(params.code).then(({ error }) => {
              if (error) {
                throw new Error(error.message);
              }
            });
            inFlightExchanges.set(params.code, promise);
          }
          await promise;
        }

        const { data, error } = await supabase.auth.getSession();
        if (error) {
          throw new Error(error.message);
        }
        if (!active) {
          return;
        }
        if (data.session) {
          setReady(true);
        } else {
          setErrorMessage("Recovery session is missing or expired. Request a new reset email.");
        }
      } catch (err: unknown) {
        if (active) {
          setErrorMessage(
            err instanceof Error
              ? err.message
              : "Could not verify password recovery link."
          );
        }
      } finally {
        if (active) {
          setChecking(false);
        }
      }
    };

    void init();
    return () => {
      active = false;
    };
  }, [search]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    if (password.length < 8) {
      setErrorMessage("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const supabase = await getSupabaseClient();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        throw new Error(error.message);
      }
      setSuccess(true);
      await refreshSession();
      navigate("/app", { replace: true });
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not update password. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <PublicHeader />
      <main className="auth-page">
        <div className="card auth-card stack-md">
          <div className="stack-sm">
            <h1 style={{ margin: 0, fontSize: "1.75rem" }}>Set a new password</h1>
            <p className="muted" style={{ margin: 0 }}>
              Choose a strong password for your Virality account.
            </p>
          </div>

          {checking ? (
            <p className="muted" style={{ margin: 0 }}>
              Verifying recovery link...
            </p>
          ) : success ? (
            <div className="stack-md" data-testid="reset-password-success">
              <span className="badge badge-lime">Password updated</span>
              <p className="muted" style={{ margin: 0 }}>
                Your password has been updated. Redirecting to your workspace...
              </p>
              <Link to="/app" className="btn btn-primary">
                Continue to Virality
              </Link>
            </div>
          ) : (
            <>
              {errorMessage ? (
                <div className="error-banner" role="alert">
                  {errorMessage}
                </div>
              ) : null}

              {ready ? (
                <form
                  className="form-stack"
                  data-testid="reset-password-form"
                  onSubmit={(e) => void handleSubmit(e)}
                >
                  <div className="field">
                    <label htmlFor="reset-new-password">New password</label>
                    <input
                      id="reset-new-password"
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

                  <div className="field">
                    <label htmlFor="reset-confirm-password">Confirm password</label>
                    <input
                      id="reset-confirm-password"
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      className="input"
                      placeholder="Re-enter your new password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                    />
                  </div>

                  <button
                    type="submit"
                    className="btn btn-primary"
                    data-testid="reset-password-submit"
                    disabled={submitting}
                  >
                    {submitting ? "Updating password..." : "Update password"}
                  </button>
                </form>
              ) : (
                <Link to="/login" className="btn btn-primary">
                  Back to sign in
                </Link>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
