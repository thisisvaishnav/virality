import { Typography } from "../ui/index.js";
import "./clip-deliverables.css";

const DELIVERABLES = [
  {
    title: "Stream highlights",
    description: "Virality surfaces the sharpest moments from your livestream or VOD automatically.",
    label: "HIGHLIGHTS",
    icon: "M3 6h18M3 12h18M3 18h18M8 4v4m8 2v4M6 16v4"
  },
  {
    title: "Burned-in captions",
    description: "Clean, readable captions ready for muted autoplay—edit only when you want to.",
    label: "CAPTIONS",
    icon: "M2.5 5h19v14h-19zM10 10a2 2 0 1 0 0 4m7-4a2 2 0 1 0 0 4"
  },
  {
    title: "Vertical MP4",
    description: "Land straight on your 9:16 clips, ready to play, download, or publish.",
    label: "9:16 MP4",
    icon: "M6.5 2.5h11v19h-11zM12 7.5v8m-3-3 3 3 3-3"
  }
] as const;

export function ClipDeliverablesSection() {
  return (
    <section
      className="sv-section sv-clip-deliverables"
      aria-labelledby="clip-deliverables-heading"
    >
      <div className="sv-container sv-clip-deliverables-layout">
        <header className="sv-clip-deliverables-heading">
          <h2
            id="clip-deliverables-heading"
            className="sv-type-headline-lg sv-tone-default"
            data-design-text-token="headline-lg"
          >
            What you get
          </h2>
          <Typography as="p" variant="body-lg" tone="muted">
            Virality finds the highlights. You choose what makes the final cut.
          </Typography>
        </header>

        <ul className="sv-clip-deliverables-list" role="list">
          {DELIVERABLES.map(({ title, description, label, icon }) => (
            <li className="sv-clip-deliverable" key={title}>
              <div className="sv-clip-deliverable-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" focusable="false">
                  <path
                    d={icon}
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
              <div className="sv-clip-deliverable-copy">
                <Typography as="h3" variant="title-md">{title}</Typography>
                <Typography as="p" variant="body-md" tone="muted">{description}</Typography>
              </div>
              <span className="sv-clip-deliverable-label" aria-hidden="true">{label}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
