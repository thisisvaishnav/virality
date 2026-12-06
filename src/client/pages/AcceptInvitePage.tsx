import type { Session } from "@supabase/supabase-js";
import { useEffect, useState, type FormEvent } from "react";
import { PublicHeader } from "../components/PublicHeader.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { parseAuthCallbackParams } from "../lib/auth-helpers.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { getSupabaseClient } from "../lib/supabase.js";

const inFlightExchanges = new Map<string, Promise<void>>();

async function ensureInviteSession(search: string, hash: string): Promise<{
  session: Session | null;
  isOAuthCallback: boolean;
  isInviteLink: boolean;
}> {
  const params = parseAuthCallbackParams(search, hash);
  if (params.errorMessage) {
    throw new Error(params.errorMessage);
  }

  const searchParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const hashParams = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const tokenHash = searchParams.get("token_hash")?.trim() || null;
  const isInviteLink =
    params.type === "invite" || Boolean(tokenHash) || hashParams.has("access_token");
  const isOAuthCallback = Boolean(params.code) && params.type !== "invite";

  const supabase = await getSupabaseClient();

  if (params.code) {
    const key = `code:${params.code}`;
    let promise = inFlightExchanges.get(key);
    if (!promise) {
      promise = supabase.auth.exchangeCodeForSession(params.code).then(({ error }) => {
        if (error) {
          throw new Error(error.message);
        }
      });
      inFlightExchanges.set(key, promise);
    }
    await promise;
  } else if (tokenHash) {
    const key = `otp:${tokenHash}`;
    let promise = inFlightExchanges.get(key);
    if (!promise) {
      promise = supabase.auth
        .verifyOtp({ token_hash: tokenHash, type: "invite" })
        .then(({ error }) => {
          if (error) {
            throw new Error(error.message);
          }
        });
      inFlightExchanges.set(key, promise);
    }
    await promise;
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) {
    throw new Error(error.message);
  }
  return {
    session: data.session,
    isOAuthCallback,
    isInviteLink
  };
}

export function AcceptInvitePage() {
  const { search } = useLocation();
  const hash = typeof window !== "undefined" ? window.location.hash : "";
  const { setSession } = useAuth();

  const [status, setStatus] = useState<
    "loading" | "needs_auth" | "ready" | "suspended" | "error"
  >("loading");
  const [supabaseSession, setSupabaseSession] = useState<Session | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setStatus("loading");
    setPageError(null);
    setSubmitError(null);

    ensureInviteSession(search, hash)
      .then(async ({ session, isOAuthCallback, isInviteLink }) => {
        if (!active) {
          return;
        }
        if (!session) {
          setSupabaseSession(null);
          setStatus("needs_auth");
          return;
        }

        setSupabaseSession(session);
        const provider =
          typeof session.user.app_metadata?.provider === "string"
            ? session.user.app_metadata.provider
            : null;
        const metadataSeatId =
          typeof session.user.user_metadata?.seatId === "string"
            ? session.user.user_metadata.seatId
            : undefined;

        if (!isInviteLink && (isOAuthCallback || provider === "google")) {
          try {
            const accepted = await api.acceptSeatInvite({
              expectedEmail: session.user.email ?? undefined,
              seatId: metadataSeatId
            });
            if (!active) {
              return;
            }
            setSession(accepted);
            navigate("/app", { replace: true });
            return;
          } catch (err: unknown) {
            if (!active) {
              return;
            }
            if (err instanceof ApiClientError && err.code === "SEAT_SUSPENDED") {
              setPageError(err.message);
              setStatus("suspended");
              return;
            }
            setPageError(
              err instanceof ApiClientError
                ? err.message
                : "Could not accept team seat invitation with this Google account."
            );
            setStatus("error");
            return;
          }
        }

        setStatus("ready");
      })
      .catch((err: unknown) => {
        if (!active) {
          return;
        }
        setPageError(
          err instanceof Error
            ? err.message
            : "Invite link is invalid or has expired."
        );
        setStatus("error");
      });

    return () => {
      active = false;
    };
  }, [search, hash, setSession]);

  const handlePasswordAccept = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError(null);

    if (password.length < 8) {
      setSubmitError("Password must be at least 8 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const supabase = await getSupabaseClient();
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        throw new Error(updateError.message);
      }

      const metadataSeatId =
        typeof supabaseSession?.user.user_metadata?.seatId === "string"
          ? supabaseSession.user.user_metadata.seatId
          : undefined;
      const accepted = await api.acceptSeatInvite({
        expectedEmail: supabaseSession?.user.email ?? undefined,
        seatId: metadataSeatId
      });
      setSession(accepted);
      navigate("/app", { replace: true });
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "SEAT_SUSPENDED") {
        setPageError(err.message);
        setStatus("suspended");
      } else {
        setSubmitError(
          err instanceof Error ? err.message : "Could not activate your team seat."
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleAccept = async () => {
    setPageError(null);
    setSubmitError(null);
    setOauthBusy(true);
    try {
      const supabase = await getSupabaseClient();
      if (supabaseSession) {
        await supabase.auth.signOut();
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/accept-invite`
        }
      });
      if (error) {
        throw new Error(error.message);
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Could not start Google sign-in.";
      setSubmitError(msg);
      setPageError(msg);
      setOauthBusy(false);
    }
  };

  const handleSignOutRetry = async () => {
    try {
      const supabase = await getSupabaseClient();
      await supabase.auth.signOut();
    } catch {
      // Ignore signOut errors
    }
    setSupabaseSession(null);
    setPageError(null);
    setSubmitError(null);
    setStatus("needs_auth");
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

          {status === "needs_auth" ? (
            <div className="stack-md">
              <div className="stack-sm">
                <span className="badge badge-lime">Agency team invite</span>
                <h1 style={{ margin: 0, fontSize: "1.75rem" }}>Join Virality workspace</h1>
                <p className="muted" style={{ margin: 0 }}>
                  Open the invitation link from your email to create a password, or sign in
                  with the Google account that received the invite.
                </p>
              </div>
              {submitError ? (
                <div className="error-banner" role="alert">
                  {submitError}
                </div>
              ) : null}
              <button
                type="button"
                className="btn btn-primary"
                data-testid="accept-invite-google-btn"
                disabled={oauthBusy}
                onClick={() => void handleGoogleAccept()}
              >
                {oauthBusy ? "Redirecting to Google..." : "Continue with Google"}
              </button>
              <Link to="/login" className="btn">
                Back to sign in
              </Link>
            </div>
          ) : null}

          {status === "suspended" ? (
            <div className="stack-md" data-testid="seat-suspended-screen">
              <span className="badge badge-warn">Seat suspended</span>
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Team seat suspended</h1>
              <div className="error-banner" role="alert">
                {pageError ??
                  "Your team seat is currently suspended. Ask the account owner to reactivate Agency seats."}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleSignOutRetry()}
              >
                Sign out
              </button>
            </div>
          ) : null}

          {status === "error" ? (
            <div className="stack-md">
              <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Invite unavailable</h1>
              <div className="error-banner" role="alert">
                {pageError ?? "Invite link is invalid or has expired."}
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                {supabaseSession ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleSignOutRetry()}
                  >
                    Try a different account
                  </button>
                ) : null}
                <Link to="/login" className="btn">
                  Go to sign in
                </Link>
              </div>
            </div>
          ) : null}

          {status === "ready" && supabaseSession ? (
            <div className="stack-md">
              <div className="stack-sm">
                <span className="badge badge-lime">Agency team invite</span>
                <h1 style={{ margin: 0, fontSize: "1.75rem" }}>Join Virality workspace</h1>
                <p className="muted" style={{ margin: 0 }}>
                  Signed in as <strong>{supabaseSession.user.email}</strong>. Create a
                  password to activate your seat.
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
                onSubmit={(e) => void handlePasswordAccept(e)}
              >
                <div className="field">
                  <label htmlFor="invite-email">Invited email</label>
                  <input
                    id="invite-email"
                    type="email"
                    readOnly
                    className="input"
                    value={supabaseSession.user.email ?? ""}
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
                  disabled={submitting || oauthBusy}
                >
                  {submitting ? "Activating seat..." : "Accept invite & continue"}
                </button>
              </form>

              <button
                type="button"
                className="btn"
                data-testid="accept-invite-google-btn"
                disabled={submitting || oauthBusy}
                onClick={() => void handleGoogleAccept()}
              >
                {oauthBusy ? "Redirecting to Google..." : "Or continue with Google"}
              </button>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
