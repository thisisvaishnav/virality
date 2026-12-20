import { HardwareChassis, Icon, Typography, type MaterialIconName } from "../ui/index.js";

const HOW_IT_WORKS_STEPS: ReadonlyArray<{
  kicker: string;
  title: string;
  description: string;
  icon: MaterialIconName;
  active?: boolean;
}> = [
  {
    kicker: "SOURCE",
    title: "Add your recording",
    description:
      "Upload an authorized podcast episode or stream recording, or use a supported link when available.",
    icon: "link",
    active: true
  },
  {
    kicker: "SETUP",
    title: "Set frame, format & captions",
    description:
      "Position One cam or Two cams (Cam 2 top, Cam 1 bottom), toggle face following, banner, and captions in one screen.",
    icon: "tune"
  },
  {
    kicker: "GENERATE & EXPORT",
    title: "Review ranked shorts",
    description:
      "Pick how many shorts to generate, edit captions or per-clip framing, and export vertical MP4s.",
    icon: "download"
  }
];

export function HowItWorksSection() {
  return (
    <section id="how-it-works" className="sv-section sv-section-surface">
      <div className="sv-container">
        <div className="sv-split-grid">
          <div className="sv-col-4" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Typography as="h2" variant="headline-lg" tone="default">
              From recording to captioned shorts.
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              A repeatable studio workflow for podcast episodes and stream archives.
            </Typography>
          </div>

          <div className="sv-col-8" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            {HOW_IT_WORKS_STEPS.map((step) => (
              <HardwareChassis key={step.kicker} className="sv-step-card">
                <span
                  className={`sv-step-icon-box ${
                    step.active ? "skeuo-btn-lime" : "skeuo-pill-tab"
                  }`}
                  style={{
                    color: step.active
                      ? "var(--sv-charcoal-frame)"
                      : "var(--sv-acid-lime)"
                  }}
                >
                  <Icon name={step.icon} size={22} />
                </span>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <Typography
                    variant="label-md"
                    tone="muted"
                    style={{ letterSpacing: "0.05em" }}
                  >
                    {step.kicker}
                  </Typography>
                  <Typography as="h3" variant="title-lg" tone="default">
                    {step.title}
                  </Typography>
                  <Typography as="p" variant="body-md" tone="muted">
                    {step.description}
                  </Typography>
                </div>
              </HardwareChassis>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
