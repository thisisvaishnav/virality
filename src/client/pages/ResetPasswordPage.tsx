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
  Typography,
  heroPixelGradient
} from "../components/ui/index.js";
import { useAuth } from "../lib/auth-context.js";
import { parseAuthCallbackParams } from "../lib/auth-helpers.js";
import { navigate, useLocation } from "../lib/router.js";
import { getSupabaseClient, resolveCallbackSession } from "../lib/supabase.js";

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
        const session = await resolveCallbackSession(supabase, params.code);
        if (!active) {
          return;
        }
        if (session) {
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

        {checking ? (
          <div style={{ position: "relative", zIndex: 10, width: "100%", maxWidth: 480 }}>
            <LoadingChassis
              label="Verifying recovery link..."
              detail="Checking your Identity recovery session."
            />
          </div>
        ) : (
          <HardwareChassis
            showScrews
            screwSize="md"
            className="sv-auth-card sv-stack-md"
            style={{ position: "relative", zIndex: 10 }}
          >
            <div className="sv-stack-xs">
              <div className="sv-cluster" style={{ gap: 8 }}>
                <StatusLed size={8} tone={success ? "success" : "lime"} />
                <Typography variant="label-md" tone="lime">
                  IDENTITY RECOVERY
                </Typography>
              </div>
              <Typography as="h1" variant="headline-md" tone="default">
                Set a new password
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Choose a strong password for your Virality Account.
              </Typography>
            </div>

            {success ? (
              <div className="sv-stack-md" data-testid="reset-password-success">
                <div>
                  <SkeuoBadge variant="lime">Password updated</SkeuoBadge>
                </div>
                <Typography as="p" variant="body-md" tone="muted">
                  Your password has been updated. Redirecting to your Workspace...
                </Typography>
                <SkeuoButton variant="lime" size="lg" to="/app">
                  Continue to Virality
                </SkeuoButton>
              </div>
            ) : (
              <>
                {errorMessage ? (
                  <Banner tone="danger" role="alert">
                    {errorMessage}
                  </Banner>
                ) : null}

                {ready ? (
                  <form
                    className="sv-stack-md"
                    data-testid="reset-password-form"
                    onSubmit={(e) => void handleSubmit(e)}
                  >
                    <Field htmlFor="reset-new-password" label="New password" required>
                      <Input
                        id="reset-new-password"
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        placeholder="At least 8 characters"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                      />
                    </Field>

                    <Field htmlFor="reset-confirm-password" label="Confirm password" required>
                      <Input
                        id="reset-confirm-password"
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        placeholder="Re-enter your new password"
                        value={confirmPassword}
                        onChange={(event) => setConfirmPassword(event.target.value)}
                      />
                    </Field>

                    <SkeuoButton
                      type="submit"
                      variant="lime"
                      size="lg"
                      fullWidth
                      data-testid="reset-password-submit"
                      disabled={submitting}
                    >
                      {submitting ? "Updating password..." : "Update password"}
                    </SkeuoButton>
                  </form>
                ) : (
                  <SkeuoButton variant="lime" size="lg" to="/login">
                    Back to sign in
                  </SkeuoButton>
                )}
              </>
            )}
          </HardwareChassis>
        )}
      </main>
    </div>
  );
}
