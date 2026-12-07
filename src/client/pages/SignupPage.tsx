import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { PendingSource } from "../../shared/types.js";
import { PendingSourceSummary } from "../components/PendingSourceSummary.js";
import { PublicHeader } from "../components/PublicHeader.js";
import {
  Banner,
  DitheredCanvas,
  Field,
  HardwareChassis,
  Input,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  heroPixelGradient
} from "../components/ui/index.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { resolvePostAuthRedirect } from "../lib/auth-helpers.js";
import {
  clearPendingAuthIntent,
  readPendingSourceFromContext,
  savePendingAuthIntent,
  savePendingSource
} from "../lib/pending-source.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { getSupabaseClient } from "../lib/supabase.js";

export function SignupPage() {
  const { search } = useLocation();
  const { setSession } = useAuth();
  const initialPending = useMemo(() => readPendingSourceFromContext(search), [search]);
  const isManualUploadIntent = useMemo(
    () => new URLSearchParams(search).get("mode") === "upload",
    [search]
  );

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pendingSource] = useState<PendingSource | null>(initialPending);
  const [submitting, setSubmitting] = useState(false);
  const [oauthSubmitting, setOauthSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [verificationSentTo, setVerificationSentTo] = useState<string | null>(null);

  useEffect(() => {
    if (initialPending) {
      savePendingSource(initialPending);
    } else if (isManualUploadIntent) {
      savePendingAuthIntent("upload");
    } else {
      clearPendingAuthIntent();
    }
  }, [initialPending, isManualUploadIntent]);

  const preserveRedirectContext = () => {
    if (pendingSource) {
      savePendingSource(pendingSource);
    } else if (isManualUploadIntent) {
      savePendingAuthIntent("upload");
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      preserveRedirectContext();
      const supabase = await getSupabaseClient();
      const redirectTo = `${window.location.origin}/auth/callback`;
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          emailRedirectTo: redirectTo
        }
      });

      if (error) {
        setErrorMessage(error.message);
        return;
      }

      if (data.session) {
        const bootstrapped = await api.bootstrap({ pendingSource });
        setSession({
          ...bootstrapped,
          pendingSource: bootstrapped.pendingSource ?? pendingSource
        });
        const nextRoute = resolvePostAuthRedirect({
          bootstrapRedirectTo: bootstrapped.redirectTo,
          pendingSource,
          pendingIntent: isManualUploadIntent ? "upload" : null
        });
        navigate(nextRoute, { replace: true });
        return;
      }

      setVerificationSentTo(email.trim());
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Could not create account. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignUp = async () => {
    setErrorMessage(null);
    setOauthSubmitting(true);
    try {
      preserveRedirectContext();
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
          {verificationSentTo ? (
            <div className="sv-stack-md" data-testid="verification-pending">
              <div className="sv-cluster" style={{ gap: 8 }}>
                <StatusLed size={8} tone="lime" pulse />
                <SkeuoBadge variant="lime">Email verification required</SkeuoBadge>
              </div>
              <Typography as="h1" variant="headline-md" tone="default">
                Check your inbox
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                We sent a verification link to{" "}
                <strong className="sv-tone-default">{verificationSentTo}</strong>. Verify your
                Identity email before any processing begins.
              </Typography>
              {pendingSource ? (
                <PendingSourceSummary
                  pendingSource={pendingSource}
                  heading="Saved video will resume right after verification"
                  testId="pending-source-card"
                />
              ) : null}
              <Typography as="p" variant="body-md" tone="muted" style={{ fontSize: "13px" }}>
                Once verified, your default Workspace (Viral Clips · 9:16) will open
                automatically.
              </Typography>
            </div>
          ) : (
            <>
              <div className="sv-stack-xs">
                <div className="sv-cluster" style={{ gap: 8 }}>
                  <StatusLed size={8} tone="lime" />
                  <Typography variant="label-md" tone="lime">
                    NEW ACCOUNT
                  </Typography>
                </div>
                <Typography as="h1" variant="headline-md" tone="default">
                  Create your Account
                </Typography>
                <Typography as="p" variant="body-md" tone="muted">
                  One free trial attempt. No card required. Email verification required before
                  processing starts.
                </Typography>
              </div>

              {pendingSource ? (
                <PendingSourceSummary
                  pendingSource={pendingSource}
                  heading="Pending video saved"
                  testId="pending-source-card"
                />
              ) : isManualUploadIntent ? (
                <Banner
                  tone="lime"
                  testId="manual-upload-intent"
                  title="Manual video upload selected"
                >
                  Verify your email to upload client footage directly in Configure.
                </Banner>
              ) : null}

              {errorMessage ? (
                <Banner tone="danger" role="alert">
                  {errorMessage}
                </Banner>
              ) : null}

              <SkeuoButton
                type="button"
                variant="tab"
                size="md"
                fullWidth
                data-testid="google-oauth-button"
                disabled={submitting || oauthSubmitting}
                onClick={() => void handleGoogleSignUp()}
              >
                {oauthSubmitting ? "Redirecting to Google..." : "Continue with Google"}
              </SkeuoButton>

              <div className="sv-divider" />

              <form className="sv-stack-md" onSubmit={(e) => void handleSubmit(e)}>
                <Field htmlFor="signup-email" label="Work email" required>
                  <Input
                    id="signup-email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@agency.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </Field>

                <Field
                  htmlFor="signup-password"
                  label="Password"
                  required
                  hint="At least 8 characters"
                >
                  <Input
                    id="signup-password"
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
                  disabled={submitting || oauthSubmitting}
                >
                  {submitting ? "Creating account..." : "Create account & send verification"}
                </SkeuoButton>
              </form>

              <Typography as="p" variant="body-md" tone="muted" style={{ fontSize: "14px" }}>
                Already verified?{" "}
                <Link
                  to="/login"
                  className="sv-tone-lime"
                  style={{ fontWeight: 600, textDecoration: "none" }}
                >
                  Sign in
                </Link>
              </Typography>
            </>
          )}
        </HardwareChassis>
      </main>
    </div>
  );
}
