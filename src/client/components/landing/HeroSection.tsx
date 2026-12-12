import heroSurferImg from "../../assets/hero-surfer.jpg";
import { MobilePodcastCoverWall } from "../PodcastCovers.js";
import { YouTubeLinkForm } from "../YouTubeLinkForm.js";
import {
  DitheredCanvas,
  GlassSheen,
  HardwareChassis,
  Icon,
  RecessedWell,
  SkeuoBadge,
  StatusLed,
  Typography,
  studioAccentGradient
} from "../ui/index.js";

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
              <span className="sv-hero-desktop-copy">One long video. Endless short-form content.</span>
              <span className="sv-hero-mobile-copy">Shorts worth stopping for.</span>
            </Typography>

            <Typography
              as="p"
              variant="body-lg"
              tone="muted"
              style={{ maxWidth: "65ch" }}
              data-component-id="typography-body"
            >
              <span className="sv-hero-desktop-copy">
                Find the best moments, add captions, and create scroll-stopping shorts without
                hours of editing.
              </span>
              <span className="sv-hero-mobile-copy">
                See how long-form podcasts can look as vertical clips.
              </span>
            </Typography>

            <MobilePodcastCoverWall />

            <YouTubeLinkForm
              inputId="hero-youtube-url"
              placeholder="Paste a YouTube link..."
              submitLabel="Create my clips"
              folderTab={{
                label: "Explore sample clips",
                href: "#multiply-clips"
              }}
            />
            <a href="#multiply-clips" className="sv-hero-mobile-samples">
              <Icon name="movie" size={16} />
              Explore sample clips
            </a>
          </div>

          {/* Hero Studio Preview Frame (Hardware Monitor Chassis) */}
          <div className="sv-hero-preview" data-testid="hero-studio-preview">
            <HardwareChassis showScrews screwSize="sm" className="sv-hero-monitor">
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
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <StatusLed size={10} />
                  <Typography
                    variant="label-md"
                    tone="default"
                    style={{ letterSpacing: "0.05em" }}
                  >
                    CLIP PREVIEW
                  </Typography>
                </div>
                <SkeuoBadge
                  variant="well"
                  rounded="sm"
                  style={{
                    padding: "2px 10px",
                    borderColor: "rgba(48, 48, 48, 0.8)"
                  }}
                >
                  <Typography variant="label-sm" tone="muted">
                    Example edit · 1080×1920
                  </Typography>
                </SkeuoBadge>
              </div>

              {/* Video Viewport with 9:16 Crop Frame */}
              <RecessedWell className="sv-monitor-viewport-well">
                <div className="sv-monitor-viewport-inner">
                  <img
                    src={heroSurferImg}
                    alt="Surfer riding a deep teal wave inside the Virality 9:16 portrait crop editor"
                    style={{ width: "100%", height: "100%", objectFit: "cover" }}
                  />
                  <GlassSheen />
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      inset: 0,
                      backgroundColor: "rgba(0, 0, 0, 0.25)",
                      pointerEvents: "none"
                    }}
                  />

                  <HardwareChassis className="sv-monitor-badge-tl">
                    <Typography variant="label-sm" tone="default" tabularNums>
                      Source · 16:9
                    </Typography>
                  </HardwareChassis>

                  <HardwareChassis className="sv-monitor-badge-bl">
                    <Typography variant="label-sm" tone="lime" tabularNums>
                      9:16 crop
                    </Typography>
                  </HardwareChassis>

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
                        Wait for
                      </Typography>
                      <Typography
                        variant="label-lg"
                        tone="inverse"
                        className="skeuo-btn-lime sv-monitor-caption-bottom"
                        style={{ fontFamily: "var(--sv-font-headline)" }}
                      >
                        the wave.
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
                    style={{ letterSpacing: "0.05em" }}
                  >
                    SELECTED MOMENT
                  </Typography>
                  <SkeuoBadge
                    variant="well"
                    rounded="sm"
                    style={{
                      padding: "2px 8px",
                      borderColor: "rgba(48, 48, 48, 0.8)"
                    }}
                  >
                    <Typography variant="label-md" tone="lime" tabularNums>
                      00:28
                    </Typography>
                  </SkeuoBadge>
                </div>

                <RecessedWell className="sv-timeline-strip">
                  {TIMELINE_FRAMES_BEFORE.map((opacity, index) => (
                    <img
                      key={`before-${index}`}
                      src={heroSurferImg}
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
                      <img
                        key={`active-${idx}`}
                        src={heroSurferImg}
                        alt=""
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    ))}
                  </div>
                  {TIMELINE_FRAMES_AFTER.map((opacity, index) => (
                    <img
                      key={`after-${index}`}
                      src={heroSurferImg}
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
                  Reading the break
                </Typography>
                <Typography variant="label-sm" tone="muted">
                  Portrait clip · MP4
                </Typography>
              </div>
            </HardwareChassis>
          </div>
        </div>
      </div>
    </section>
  );
}
