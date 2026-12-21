import { YouTubeLinkForm } from "../YouTubeLinkForm.js";
import { Typography } from "../ui/index.js";
import { HeroClipPreview } from "./HeroClipPreview.js";
import { CreatorGallery } from "./CreatorGallery.js";

export function HeroSection() {
  return (
    <section className="sv-hero" data-testid="hero-section">
      <div className="sv-container sv-hero-inner">
        <div className="sv-hero-grid">
          {/* Hero Copy Column */}
          <div className="sv-hero-copy">
            <Typography
              as="h1"
              variant="display-lg"
              tone="default"
              data-component-id="typography-display"
            >
              One long video. Endless short-form content.
            </Typography>

            <Typography
              as="p"
              variant="body-lg"
              tone="muted"
              style={{ maxWidth: "65ch" }}
              data-component-id="typography-body"
            >
              Find the best moments, add captions, and create scroll-stopping shorts without
              hours of editing.
            </Typography>

            <YouTubeLinkForm
              inputId="hero-youtube-url"
              placeholder="Paste a YouTube link..."
              submitLabel="Create my clips"
              folderTab={{
                label: "Explore sample clips",
                href: "#multiply-clips"
              }}
            />
          </div>

          {/* Interactive Hero Studio Preview Frame (Hardware Monitor Chassis) */}
          <HeroClipPreview />
        </div>
        <CreatorGallery />
      </div>
    </section>
  );
}
