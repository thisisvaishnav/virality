import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { AtmosphericSection, PageHeader } from "../components/layout/index.js";
import {
  HardwareChassis,
  Icon,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  heroPixelGradient
} from "../components/ui/index.js";
import { usePublicTrustClaims } from "../lib/public-config.js";
import "./public-pages.css";

export function PrivacyPage() {
  const trustClaims = usePublicTrustClaims();

  return (
    <div className="sv-root">
      <AtmosphericSection
        canvasId="privacy-header-pixel-gradient"
        pixelSize={6}
        gap={1}
        canvasOpacity={0.85}
        gradient={heroPixelGradient}
      >
        <PublicHeader />
        <section className="sv-container sv-public-hero" aria-label="Privacy policy introduction">
          <PageHeader
            className="sv-public-hero-header"
            eyebrow="PRIVACY & OPERATIONAL POLICY"
            title="Client footage handling, retention, and deletion"
            description="Operational rules for how Virality stores, isolates, retains, and deletes creator sources, transcripts, and rendered clips."
            actions={
              <SkeuoButton variant="lime" size="md" to="/signup">
                <Typography variant="label-lg" tone="inverse">
                  Start free attempt
                </Typography>
                <Icon name="arrow_forward" size={18} />
              </SkeuoButton>
            }
          />
        </section>
      </AtmosphericSection>

      <main className="sv-main sv-container sv-public-main">
        <div className="sv-grid-2">
          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="privacy-retention-section"
          >
            <div className="sv-public-row">
              <Typography as="h2" variant="title-lg" tone="default">
                Retention windows
              </Typography>
              <SkeuoBadge variant="neutral">
                <StatusLed size={8} tone="lime" />
                Auto-expiry
              </SkeuoBadge>
            </div>

            <div className="sv-retention-stat-grid">
              <RecessedWell className="sv-retention-stat">
                <Typography variant="label-md" tone="lime">
                  FREE TRIAL
                </Typography>
                <Typography variant="title-lg" tone="default" tabularNums>
                  24 hours
                </Typography>
                <Typography variant="body-md" tone="muted">
                  Trial sources and generated clips expire automatically.
                </Typography>
              </RecessedWell>

              <RecessedWell className="sv-retention-stat">
                <Typography variant="label-md" tone="lime">
                  PRO &amp; AGENCY
                </Typography>
                <Typography variant="title-lg" tone="default" tabularNums>
                  30 days · 90 days
                </Typography>
                <Typography variant="body-md" tone="muted">
                  30d source retention for reruns; 90d clip retention with visible countdowns.
                </Typography>
              </RecessedWell>
            </div>

            <ul className="sv-spec-list">
              <li className="sv-spec-item">
                <Icon name="schedule" size={16} className="sv-spec-icon" />
                <Typography variant="body-md" tone="muted">
                  <strong className="sv-tone-default">Free trial:</strong> Sources and
                  generated clips expire after{" "}
                  <strong className="sv-tone-default">24 hours</strong>.
                </Typography>
              </li>
              <li className="sv-spec-item">
                <Icon name="schedule" size={16} className="sv-spec-icon" />
                <Typography variant="body-md" tone="muted">
                  <strong className="sv-tone-default">Paid plans (Pro &amp; Agency):</strong>{" "}
                  Source videos are retained for{" "}
                  <strong className="sv-tone-default">30 days</strong> for non-destructive
                  reruns; rendered clips are retained for{" "}
                  <strong className="sv-tone-default">90 days</strong> with visible countdowns
                  in your dashboard, project review, and approval board.
                </Typography>
              </li>
            </ul>
          </HardwareChassis>

          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="privacy-deletion-section"
          >
            <div className="sv-public-row">
              <Typography as="h2" variant="title-lg" tone="default">
                Deletion guarantees
              </Typography>
              <SkeuoBadge variant="neutral">
                <StatusLed size={8} tone="success" />
                Instant wipe
              </SkeuoBadge>
            </div>

            <RecessedWell className="sv-well-pad">
              <ul className="sv-spec-list">
                <li className="sv-spec-item">
                  <Icon name="delete" size={16} className="sv-spec-icon" />
                  <Typography variant="body-md" tone="muted">
                    Delete an individual clip, source video, or entire project at any time
                    with explicit impact confirmation.
                  </Typography>
                </li>
                <li className="sv-spec-item">
                  <Icon name="delete" size={16} className="sv-spec-icon" />
                  <Typography variant="body-md" tone="muted">
                    Project deletion wipes source assets, cached transcripts, candidate
                    moments, rendered clips and captions, and unpublished draft or scheduled
                    publishing copy inside Virality.
                  </Typography>
                </li>
                <li className="sv-spec-item">
                  <Icon name="check_circle" size={16} className="sv-spec-icon" />
                  <Typography variant="body-md" tone="muted">
                    Deleting a Virality clip, source, or project never modifies or removes
                    posts already published on YouTube Shorts or Instagram Reels.
                  </Typography>
                </li>
              </ul>
            </RecessedWell>
          </HardwareChassis>

          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="privacy-workspace-section"
          >
            <div className="sv-public-row">
              <Typography as="h2" variant="title-lg" tone="default">
                Workspace isolation &amp; credentials
              </Typography>
              <SkeuoBadge variant="neutral">
                <StatusLed size={8} tone="info" />
                Isolated tenants
              </SkeuoBadge>
            </div>

            <RecessedWell className="sv-well-pad sv-stack-sm">
              <Typography as="p" variant="body-md" tone="muted">
                Each client workspace keeps source footage, styles, presets, and social
                destination connections separate. Duplicating a workspace copies style and
                Configure defaults only—never OAuth tokens, credentials, or project history.
              </Typography>
            </RecessedWell>
          </HardwareChassis>

          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="privacy-training-section"
          >
            <div className="sv-public-row">
              <Typography as="h2" variant="title-lg" tone="default">
                Model training &amp; failed-job refunds
              </Typography>
              <SkeuoBadge
                variant={trustClaims.noModelTraining ? "lime" : "warning"}
                data-testid="privacy-training-status"
              >
                <StatusLed
                  size={8}
                  tone={trustClaims.noModelTraining ? "lime" : "warning"}
                />
                {trustClaims.noModelTraining
                  ? "Vendor-verified: No training"
                  : "Verification pending"}
              </SkeuoBadge>
            </div>

            <RecessedWell className="sv-well-pad sv-stack-sm">
              <p
                className="sv-type-body-md sv-tone-default"
                data-design-text-token="body-md"
                data-testid="privacy-training-claim"
              >
                {trustClaims.noModelTraining
                  ? "Never used for model training: uploaded client footage and transcripts are processed strictly to deliver your clips across verified vendors."
                  : "No-training guarantees are published only when every vendor in the active processing chain is confirmed."}
              </p>
              <Typography as="p" variant="body-md" tone="muted">
                Processing failures caused by Virality automatically refund reserved
                minutes, and partial clip render failures preserve completed clips.
              </Typography>
            </RecessedWell>
          </HardwareChassis>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
