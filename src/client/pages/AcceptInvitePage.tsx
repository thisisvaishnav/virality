import type { Session } from "@supabase/supabase-js";
import { useEffect, useState, type FormEvent } from "react";
import { PublicHeader } from "../components/PublicHeader.js";
import {
  Banner,
  DitheredCanvas,
  Field,
  HardwareChassis,
  Input,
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
import { parseAuthCallbackParams } from "../lib/auth-helpers.js";
import { navigate, useLocation } from "../lib/router.js";
import { getSupabaseClient, resolveCallbackSession } from "../lib/supabase.js";

const inFlightOtpExchanges = new Map<string, Promise<void>>();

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
  if (tokenHash) {
    let promise = inFlightOtpExchanges.get(tokenHash);
    if (!promise) {
      promise = supabase.auth
        .verifyOtp({ token_hash: tokenHash, type: "invite" })
        .then(({ error }) => {
          if (error) {
            throw new Error(error.message);
          }
        });
      inFlightOtpExchanges.set(tokenHash, promise);
    }
    await promise;
  }

  const session = await resolveCallbackSession(supabase, tokenHash ? null : params.code);
  return {
    session,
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

        {status === "loading" ? (
          <div style={{ position: "relative", zIndex: 10, width: "100%", maxWidth: 480 }}>
            <LoadingChassis
              label="Checking your invite..."
              detail="Validating your team Seat invitation."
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
                pageError ??
                "Your team Seat is currently suspended. Ask the Account Owner to reactivate Agency seats."
              }
              action={
                <SkeuoButton variant="lime" onClick={() => void handleSignOutRetry()}>
                  Sign out
                </SkeuoButton>
              }
            />
          </div>
        ) : null}

        {status === "needs_auth" ? (
          <HardwareChassis
            showScrews
            screwSize="md"
            className="sv-auth-card sv-stack-md"
            style={{ position: "relative", zIndex: 10 }}
          >
            <div className="sv-stack-xs">
              <div className="sv-cluster" style={{ gap: 8 }}>
                <StatusLed size={8} tone="lime" />
                <SkeuoBadge variant="lime">Agency team invite</SkeuoBadge>
              </div>
              <Typography as="h1" variant="headline-md" tone="default">
                Join Virality Workspace
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Open the invitation link from your email to create a password, or sign in
                with the Google Identity that received the invite.
              </Typography>
            </div>
            {submitError ? (
              <Banner tone="danger" role="alert">
                {submitError}
              </Banner>
            ) : null}
            <SkeuoButton
              type="button"
              variant="lime"
              size="lg"
              fullWidth
              data-testid="accept-invite-google-btn"
              disabled={oauthBusy}
              onClick={() => void handleGoogleAccept()}
            >
              {oauthBusy ? "Redirecting to Google..." : "Continue with Google"}
            </SkeuoButton>
            <SkeuoButton variant="tab" size="md" fullWidth to="/login">
              Back to sign in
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
            <Typography as="h1" variant="headline-md" tone="default">
              Invite unavailable
            </Typography>
            <Banner tone="danger" role="alert">
              {pageError ?? "Invite link is invalid or has expired."}
            </Banner>
            <div className="sv-cluster">
              {supabaseSession ? (
                <SkeuoButton variant="lime" onClick={() => void handleSignOutRetry()}>
                  Try a different account
                </SkeuoButton>
              ) : null}
              <SkeuoButton variant="tab" to="/login">
                Go to sign in
              </SkeuoButton>
            </div>
          </HardwareChassis>
        ) : null}

        {status === "ready" && supabaseSession ? (
          <HardwareChassis
            showScrews
            screwSize="md"
            className="sv-auth-card sv-stack-md"
            style={{ position: "relative", zIndex: 10 }}
          >
            <div className="sv-stack-xs">
              <div className="sv-cluster" style={{ gap: 8 }}>
                <StatusLed size={8} tone="lime" />
                <SkeuoBadge variant="lime">Agency team invite</SkeuoBadge>
              </div>
              <Typography as="h1" variant="headline-md" tone="default">
                Join Virality Workspace
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Signed in as{" "}
                <strong className="sv-tone-default">{supabaseSession.user.email}</strong>.
                Create a password to activate your Seat.
              </Typography>
            </div>

            {submitError ? (
              <Banner tone="danger" role="alert">
                {submitError}
              </Banner>
            ) : null}

            <form
              className="sv-stack-md"
              data-testid="accept-invite-form"
              onSubmit={(e) => void handlePasswordAccept(e)}
            >
              <Field htmlFor="invite-email" label="Invited email">
                <Input
                  id="invite-email"
                  type="email"
                  readOnly
                  value={supabaseSession.user.email ?? ""}
                />
              </Field>

              <Field
                htmlFor="invite-password"
                label="Create password"
                required
                hint="At least 8 characters"
              >
                <Input
                  id="invite-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </Field>

              <SkeuoButton
                type="submit"
                variant="lime"
                size="lg"
                fullWidth
                data-testid="accept-invite-submit"
                disabled={submitting || oauthBusy}
              >
                {submitting ? "Activating Seat..." : "Accept invite & continue"}
              </SkeuoButton>
            </form>

            <SkeuoButton
              type="button"
              variant="tab"
              size="md"
              fullWidth
              data-testid="accept-invite-google-btn"
              disabled={submitting || oauthBusy}
              onClick={() => void handleGoogleAccept()}
            >
              {oauthBusy ? "Redirecting to Google..." : "Or continue with Google"}
            </SkeuoButton>
          </HardwareChassis>
        ) : null}
      </main>
    </div>
  );
}
