import {
  DitheredCanvas,
  HardwareChassis,
  Icon,
  SkeuoButton,
  Typography,
  ctaPixelGradient
} from "../ui/index.js";

export function CtaSection() {
  return (
    <section
      id="cta"
      className="sv-cta-section"
      data-testid="final-cta-section"
      aria-labelledby="landing-cta-heading"
    >
      <div className="sv-container">
        <HardwareChassis showScrews screwSize="md" className="sv-cta-card">
          <DitheredCanvas
            id="cta-pixel-gradient"
            pixelSize={6}
            gap={1}
            gradient={ctaPixelGradient}
            revealTrigger="in-view"
            className="sv-atmospheric-canvas"
            style={{ opacity: 0.9 }}
          />
          <div className="sv-cta-gradient" aria-hidden="true" />

          <div
            style={{
              position: "relative",
              zIndex: 10,
              maxWidth: 576,
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 24
            }}
          >
            <Typography as="h2" id="landing-cta-heading" variant="headline-lg" tone="default">
              Turn your next upload into ready-to-post shorts.
            </Typography>
            <Typography as="p" variant="body-lg" tone="muted">
              Paste a YouTube link, pick the moment, and export a 9:16 MP4 for Shorts or
              Reels.
            </Typography>
            <SkeuoButton
              variant="lime"
              size="lg"
              to="/signup"
              data-component-id="button-with-icon"
              data-component-type="button"
              data-component-variant="with-icon"
            >
              <Typography variant="label-lg" tone="inverse">
                Generate video
              </Typography>
              <Icon name="arrow_forward" size={18} />
            </SkeuoButton>
          </div>
        </HardwareChassis>
      </div>
    </section>
  );
}
