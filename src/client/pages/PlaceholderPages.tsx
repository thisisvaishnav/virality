import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { AtmosphericSection } from "../components/layout/index.js";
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
import "./public-pages.css";

export function PublicStubPage({
  title,
  description
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="sv-root">
      <AtmosphericSection
        canvasId="notfound-header-pixel-gradient"
        pixelSize={6}
        gap={1}
        canvasOpacity={0.85}
        gradient={heroPixelGradient}
      >
        <PublicHeader />
      </AtmosphericSection>

      <main className="sv-main sv-auth-wrap">
        <HardwareChassis
          as="section"
          showScrews
          screwSize="md"
          className="sv-suspended-card sv-stack-md"
          data-testid="not-found-card"
        >
          <div>
            <SkeuoBadge variant="warning">
              <StatusLed size={8} tone="warning" />
              404 · Route not found
            </SkeuoBadge>
          </div>
          <Typography as="h1" variant="headline-md" tone="default">
            {title}
          </Typography>
          <RecessedWell className="sv-well-pad">
            <Typography as="p" variant="body-md" tone="muted">
              {description}
            </Typography>
          </RecessedWell>
          <div className="sv-cluster">
            <SkeuoButton variant="lime" size="md" to="/">
              <Typography variant="label-lg" tone="inverse">
                Back to home
              </Typography>
              <Icon name="arrow_forward" size={18} />
            </SkeuoButton>
            <SkeuoButton variant="tab" size="md" to="/pricing">
              View pricing
            </SkeuoButton>
          </div>
        </HardwareChassis>
      </main>

      <PublicFooter />
    </div>
  );
}
