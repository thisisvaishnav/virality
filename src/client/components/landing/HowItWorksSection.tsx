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
    title: "Add your stream",
    description:
      "Paste a YouTube stream or VOD link, or upload your recording.",
    icon: "link",
    active: true
  },
  {
    kicker: "PROCESS",
    title: "Find the best moments",
    description:
      "Virality detects the strongest highlights and renders your top vertical clips automatically.",
    icon: "content_cut"
  },
  {
    kicker: "CLIPS",
    title: "Go straight to your clips",
    description:
      "Land directly on playable 9:16 MP4 clips—download or publish right away.",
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
              From stream link to ready clips.
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              Three focused steps from raw stream VOD to vertical clips ready for the feed.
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
