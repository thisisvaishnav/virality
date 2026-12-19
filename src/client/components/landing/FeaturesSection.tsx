import { SurferPreviewImage } from "./SurferPreviewImage.js";
import { Typography } from "../ui/index.js";
import "./features-workflow.css";

export function FeaturesSection() {
  return (
    <section
      id="features"
      className="sv-section sv-section-low sv-feature-flow"
      aria-labelledby="features-heading"
    >
      <div className="sv-container">
        <header className="sv-feature-flow-heading">
          <Typography as="p" variant="label-md" tone="lime">
            STUDIO CAPABILITIES
          </Typography>
          <h2 id="features-heading" className="sv-type-headline-lg sv-tone-default" data-design-text-token="headline-lg">
            Turn a long stream into ready clips.
          </h2>
          <Typography as="p" variant="body-lg" tone="muted">
            Paste a stream VOD, let Virality find the best moments, and go straight to your clips.
          </Typography>
        </header>

        <ol className="sv-feature-flow-steps" role="list">
          <li className="sv-feature-flow-step">
            <div className="sv-feature-flow-visual sv-feature-flow-source" aria-hidden="true">
              <SurferPreviewImage alt="" loading="lazy" />
              <div className="sv-feature-flow-timeline">
                <span>03:14</span>
                <strong>28 sec selected</strong>
                <span>03:42</span>
              </div>
            </div>
            <div className="sv-feature-flow-copy">
              <span className="sv-feature-flow-number" aria-hidden="true">01</span>
              <Typography as="h3" variant="title-lg" tone="default">Add your stream</Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Paste a YouTube stream or VOD link, or upload a recording.
              </Typography>
            </div>
          </li>

          <li className="sv-feature-flow-step">
            <div className="sv-feature-flow-visual sv-feature-flow-edit" aria-hidden="true">
              <SurferPreviewImage alt="" loading="lazy" />
              <div className="sv-feature-flow-crop">
                <span>9:16</span>
                <strong>Wait for the wave.</strong>
              </div>
            </div>
            <div className="sv-feature-flow-copy">
              <span className="sv-feature-flow-number" aria-hidden="true">02</span>
              <Typography as="h3" variant="title-lg" tone="default">Auto-clip highlights</Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Virality frames the shot for phones and burns in clean captions.
              </Typography>
            </div>
          </li>

          <li className="sv-feature-flow-step">
            <div className="sv-feature-flow-visual sv-feature-flow-export" aria-hidden="true">
              <div className="sv-feature-flow-output">
                <SurferPreviewImage alt="" loading="lazy" />
                <div>
                  <svg viewBox="0 0 24 24" fill="none">
                    <path d="m5 12 4 4L19 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <strong>Clip ready</strong>
                  <span>MP4 · 9:16 · 00:28</span>
                </div>
              </div>
            </div>
            <div className="sv-feature-flow-copy">
              <span className="sv-feature-flow-number" aria-hidden="true">03</span>
              <Typography as="h3" variant="title-lg" tone="default">Play and export</Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Land directly on your finished MP4 clips for Shorts or Reels.
              </Typography>
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}
