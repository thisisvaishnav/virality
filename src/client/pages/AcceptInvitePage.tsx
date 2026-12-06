import { useEffect, useState, type FormEvent } from "react";
import type { InvitePreviewDto } from "../../shared/types.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { api, ApiClientError } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate, useLocation } from "../lib/router.js";

function formatExpiryUtc(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short"
  });
}

export function AcceptInvitePage() {
  const { search } = useLocation();
  const { setSession } = useAuth();
  const token = new URLSearchParams(search).get("token")?.trim() ?? "";

  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    token ? "loading" : "error"
  );
  const [preview, setPreview] = useState<InvitePreviewDto | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(
    token ? null : "Missing invite token."
  );

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setStatus("error");
      setInspectError("Missing invite token.");
      return;
    }

    let active = true;
    setStatus("loading");
    setInspectError(null);

    api
      .inspectSeatInvite(token)
      .then((res) => {
        if (!active) {
          return;
        }
        setPreview(res);
        setEmail(res.email);
        setStatus("ready");
      })
      .catch((err: unknown) => {
        if (!active) {
          return;
        }
        setStatus("error");
        setInspectError(
          err instanceof ApiClientError
            ? err.message
            : "Invite link is invalid or has expired."
        );
      });

    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError(null);

    if (password.length < 8) {
      setSubmitError("Password must be at least 8 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const session = await api.acceptSeatInvite({
        token,
        email: email.trim(),
        password
      });
      setSession(session);
      navigate("/app", { replace: true });
    } catch (err: unknown) {
      setSubmitError(
        err instanceof ApiClientError
          ? err.message
          : "Could not accept team invite."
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
          {status === "loading" ? (
            <div className="stack-sm">
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Checking your invite...</h1>
              <p className="muted" style={{ margin: 0 }}>
                Validating your team seat invitation.
              </p>
            </div>
          ) : null}

          {status === "error" ? (
            <div className="stack-md">
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Invite unavailable</h1>
              <div className="error-banner" role="alert">
                {inspectError ?? "Invite link is invalid or has expired."}
              </div>
              <Link to="/login" className="btn btn-primary">
                Go to sign in
              </Link>
            </div>
          ) : null}

          {status === "ready" && preview ? (
            <div className="stack-md">
              <div className="stack-sm">
                <span className="badge badge-lime">Agency team invite</span>
                <h1 style={{ margin: 0, fontSize: "1.75rem" }}>Join Virality workspace</h1>
                <p className="muted" style={{ margin: 0 }}>
                  Invited as <strong>{preview.name}</strong> ({preview.email}). Expires{" "}
                  {formatExpiryUtc(preview.expiresAt)}.
                </p>
              </div>

              {submitError ? (
                <div className="error-banner" role="alert">
                  {submitError}
                </div>
              ) : null}

              <form
                className="form-stack"
                data-testid="accept-invite-form"
                onSubmit={(e) => void handleSubmit(e)}
              >
                <div className="field">
                  <label htmlFor="invite-email">Invited email</label>
                  <input
                    id="invite-email"
                    type="email"
                    required
                    autoComplete="email"
                    className="input"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </div>

                <div className="field">
                  <label htmlFor="invite-password">Create password</label>
                  <input
                    id="invite-password"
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
                  data-testid="accept-invite-submit"
                  disabled={submitting}
                >
                  {submitting ? "Activating seat..." : "Accept invite & continue"}
                </button>
              </form>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
