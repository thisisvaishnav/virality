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
    title: "Add your video",
    description:
      "Paste a YouTube link in the dashboard and let Virality index the transcript.",
    icon: "link",
    active: true
  },
  {
    kicker: "SELECT",
    title: "Pick your clip",
    description:
      "Review the available moments and choose the exact part you want to share.",
    icon: "content_cut"
  },
  {
    kicker: "EXPORT",
    title: "Make the final cut",
    description:
      "Edit captions, set the 9:16 frame, and download your finished MP4 clip.",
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
              From YouTube link to ready clip.
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              Three focused steps from raw upload to a vertical clip ready for the feed.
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
