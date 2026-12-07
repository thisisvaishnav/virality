import { useState, type FormEvent } from "react";
import { PublicHeader } from "../components/PublicHeader.js";
import {
  Banner,
  DitheredCanvas,
  Field,
  HardwareChassis,
  Input,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  heroPixelGradient
} from "../components/ui/index.js";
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
        <HardwareChassis
          showScrews
          screwSize="md"
          className="sv-auth-card sv-stack-md"
          style={{ position: "relative", zIndex: 10 }}
        >
          <div className="sv-stack-xs">
            <div className="sv-cluster" style={{ gap: 8 }}>
              <StatusLed size={8} tone="lime" />
              <Typography variant="label-md" tone="lime">
                IDENTITY SIGN IN
              </Typography>
            </div>
            <Typography as="h1" variant="headline-md" tone="default">
              Sign in to Virality
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              Continue into your active creator Workspace.
            </Typography>
          </div>

          {errorMessage ? (
            <Banner tone="danger" role="alert">
              {errorMessage}
            </Banner>
          ) : null}

          {showForgotPassword ? (
            <div className="sv-stack-md" data-testid="forgot-password-panel">
              {resetSentTo ? (
                <RecessedWell className="sv-well-pad sv-stack-sm" data-testid="reset-email-sent">
                  <div>
                    <SkeuoBadge variant="lime">Reset email sent</SkeuoBadge>
                  </div>
                  <Typography as="p" variant="body-md" tone="muted">
                    We sent a password reset link to{" "}
                    <strong className="sv-tone-default">{resetSentTo}</strong>.
                  </Typography>
                </RecessedWell>
              ) : (
                <form className="sv-stack-md" onSubmit={(e) => void handleForgotSubmit(e)}>
                  <Field htmlFor="reset-email" label="Account email" required>
                    <Input
                      id="reset-email"
                      type="email"
                      required
                      autoComplete="email"
                      placeholder="you@agency.com"
                      value={resetEmail}
                      onChange={(event) => setResetEmail(event.target.value)}
                    />
                  </Field>
                  <SkeuoButton
                    type="submit"
                    variant="lime"
                    size="lg"
                    fullWidth
                    data-testid="send-reset-link-button"
                    disabled={resetSubmitting}
                  >
                    {resetSubmitting ? "Sending link..." : "Send password reset link"}
                  </SkeuoButton>
                </form>
              )}

              <SkeuoButton
                type="button"
                variant="ghost"
                size="sm"
                style={{ alignSelf: "flex-start", paddingInline: 0 }}
                onClick={() => {
                  setShowForgotPassword(false);
                  setResetSentTo(null);
                  setErrorMessage(null);
                }}
              >
                Back to sign in
              </SkeuoButton>
            </div>
          ) : (
            <>
              <SkeuoButton
                type="button"
                variant="tab"
                size="md"
                fullWidth
                data-testid="google-oauth-button"
                disabled={submitting || oauthSubmitting}
                onClick={() => void handleGoogleLogin()}
              >
                {oauthSubmitting ? "Redirecting to Google..." : "Continue with Google"}
              </SkeuoButton>

              <div className="sv-divider" />

              <form className="sv-stack-md" onSubmit={(e) => void handleSubmit(e)}>
                <Field htmlFor="login-email" label="Email" required>
                  <Input
                    id="login-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </Field>

                <Field htmlFor="login-password" label="Password" required>
                  <Input
                    id="login-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>

                <SkeuoButton
                  type="submit"
                  variant="lime"
                  size="lg"
                  fullWidth
                  disabled={submitting || oauthSubmitting}
                >
                  {submitting ? "Signing in..." : "Sign in"}
                </SkeuoButton>
              </form>

              <div className="sv-row-between" style={{ flexWrap: "wrap", gap: 12 }}>
                <SkeuoButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  style={{ paddingInline: 0 }}
                  data-testid="forgot-password-toggle"
                  onClick={() => {
                    setResetEmail(email);
                    setShowForgotPassword(true);
                    setErrorMessage(null);
                  }}
                >
                  Forgot password?
                </SkeuoButton>

                <Typography variant="body-md" tone="muted" style={{ fontSize: "14px" }}>
                  Need an Account?{" "}
                  <Link
                    to="/signup"
                    className="sv-tone-lime"
                    style={{ fontWeight: 600, textDecoration: "none" }}
                  >
                    Create one
                  </Link>
                </Typography>
              </div>
            </>
          )}
        </HardwareChassis>
      </main>
    </div>
  );
}
