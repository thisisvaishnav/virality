import { useState, type FormEvent } from "react";
import { PublicHeader } from "../components/PublicHeader.js";
import { api, ApiClientError } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate } from "../lib/router.js";

export function LoginPage() {
  const { setSession } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const session = await api.login({ email, password });
      setSession(session);
      navigate("/app");
    } catch (error) {
      if (error instanceof ApiClientError) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage("Could not sign in. Please try again.");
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

            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? "Signing in..." : "Sign in"}
            </button>
          </form>

          <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
            Need an account?{" "}
            <Link to="/signup" style={{ color: "var(--lime)", fontWeight: 600 }}>
              Create one
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
