import { PodcastPreviewImage } from "./PodcastPreviewImage.js";
import { MobilePodcastCoverWall } from "../PodcastCovers.js";
import { CreatorGallery } from "./CreatorGallery.js";
import { YouTubeLinkForm } from "../YouTubeLinkForm.js";
import {
  DitheredCanvas,
  HardwareChassis,
  Icon,
  RecessedWell,
  Typography,
  studioAccentGradient
} from "../ui/index.js";

import "./home-video-intake.css";
import "./desktop-hero.css";

const TIMELINE_FRAMES_BEFORE = [0.4, 0.4, 0.45] as const;
const TIMELINE_FRAMES_ACTIVE = [0, 1, 2] as const;
const TIMELINE_FRAMES_AFTER = [0.4, 0.4] as const;

export function HeroSection() {
  return (
    <section className="sv-hero" data-testid="hero-section" aria-labelledby="landing-hero-heading">
      <div className="sv-container sv-hero-inner">
        <div className="sv-hero-grid">
          {/* Hero Copy Column */}
          <div className="sv-hero-copy">
            <Typography
              as="h1"
              id="landing-hero-heading"
              variant="display-lg"
              tone="default"
              data-component-id="typography-display"
            >
              <span className="sv-hero-desktop-copy">Turn podcasts and streams into short clips</span>
              <span className="sv-hero-mobile-copy">Shorts worth stopping for.</span>
            </Typography>

            <Typography
              as="p"
              variant="body-lg"
              tone="muted"
              data-component-id="typography-body"
            >
              <span className="sv-hero-desktop-copy">
                Frame one or two cameras once, set your captions, generate ranked shorts, and export vertical MP4s for Shorts or Reels.
              </span>
              <span className="sv-hero-mobile-copy">
                Turn long-form podcasts and streams into captioned vertical shorts.
              </span>
            </Typography>

            <MobilePodcastCoverWall />

            <YouTubeLinkForm
              inputId="hero-youtube-url"
              placeholder="Paste a YouTube link..."
            />
            <a href="#multiply-clips" className="sv-hero-mobile-samples">
              <Icon name="movie" size={16} />
              Explore sample clips
            </a>
          </div>

          {/* Hero Studio Preview Frame (Hardware Monitor Chassis) */}
          <div className="sv-hero-preview" data-testid="hero-studio-preview">
            <HardwareChassis className="sv-hero-monitor">
              <DitheredCanvas
                id="studio-pixel-accent"
                pixelSize={5}
                gap={1}
                gradient={studioAccentGradient}
                revealTrigger="immediate"
                className="sv-studio-pixel-accent"
              />

              {/* Studio Top Bar */}
              <div className="sv-monitor-topbar">
                <Typography variant="label-md" tone="default">Clip preview</Typography>
                <span className="sv-monitor-example">Sample edit</span>
              </div>

              {/* Video Viewport with 9:16 Crop Frame */}
              <RecessedWell className="sv-monitor-viewport-well">
                <div className="sv-monitor-viewport-inner">
                  <PodcastPreviewImage
                    desktopOnly
                    alt="Five creators in a podcast recording inside the Virality 9:16 portrait crop editor"
                    style={{ width: "100%", height: "100%", objectFit: "cover" }}
                  />
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      inset: 0,
                      backgroundColor: "rgba(0, 0, 0, 0.25)",
                      pointerEvents: "none"
                    }}
                  />

                  <div className="sv-crop-frame">
                    <span
                      aria-hidden="true"
                      className="sv-crop-handle"
                      style={{ top: -6, left: -6 }}
                    />
                    <span
                      aria-hidden="true"
                      className="sv-crop-handle"
                      style={{ top: -6, right: -6 }}
                    />
                    <span
                      aria-hidden="true"
                      className="sv-crop-handle"
                      style={{ bottom: -6, left: -6 }}
                    />
                    <span
                      aria-hidden="true"
                      className="sv-crop-handle"
                      style={{ bottom: -6, right: -6 }}
                    />

                    <div className="sv-monitor-caption-stack">
                      <Typography
                        variant="label-lg"
                        tone="default"
                        className="sv-monitor-caption-top"
                        style={{ fontFamily: "var(--sv-font-headline)" }}
                      >
                        That's when
                      </Typography>
                      <Typography
                        variant="label-lg"
                        tone="inverse"
                        className="sv-monitor-caption-bottom"
                        style={{ fontFamily: "var(--sv-font-headline)" }}
                      >
                        chat lit up.
                      </Typography>
                    </div>
                  </div>
                </div>
              </RecessedWell>

              {/* Selected Moment Timeline Strip */}
              <div className="sv-monitor-timeline-wrap">
                <div className="sv-row-between">
                  <Typography
                    variant="label-sm"
                    tone="muted"
                  >
                    Selected moment
                  </Typography>
                  <span className="sv-monitor-example sv-tabular">28 sec</span>
                </div>

                <RecessedWell className="sv-timeline-strip">
                  {TIMELINE_FRAMES_BEFORE.map((opacity, index) => (
                    <PodcastPreviewImage
                      key={`before-${index}`}
                      desktopOnly
                      alt=""
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        opacity
                      }}
                    />
                  ))}
                  <div className="sv-timeline-selection">
                    {TIMELINE_FRAMES_ACTIVE.map((idx) => (
                      <PodcastPreviewImage
                        key={`active-${idx}`}
                        desktopOnly
                        alt=""
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    ))}
                  </div>
                  {TIMELINE_FRAMES_AFTER.map((opacity, index) => (
                    <PodcastPreviewImage
                      key={`after-${index}`}
                      desktopOnly
                      alt=""
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        opacity
                      }}
                    />
                  ))}
                </RecessedWell>

                <div className="sv-row-between">
                  <Typography variant="label-sm" tone="muted" tabularNums>
                    03:14
                  </Typography>
                  <Typography variant="label-sm" tone="muted" tabularNums>
                    03:42
                  </Typography>
                </div>
              </div>

              {/* Studio Footer Metadata */}
              <div className="sv-monitor-footer">
                <Typography variant="label-lg" tone="default">
                  The moment chat lit up
                </Typography>
                <Typography variant="label-sm" tone="muted">
                  Portrait clip · MP4
                </Typography>
              </div>
            </HardwareChassis>
          </div>
        </div>
        <CreatorGallery />
      </div>
    </section>
  );
}
