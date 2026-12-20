import { useRef, type RefObject } from "react";
import { PodcastPreviewImage } from "./PodcastPreviewImage.js";
import {
  AnimatedRadialConnectors,
  GlassSheen,
  HardwareChassis,
  Icon,
  ProcessingHub,
  RecessedWell,
  Typography,
  ViralityPixelLogo,
  YouTubeBadgeIcon,
  type MaterialIconName
} from "../ui/index.js";

interface RadialClipCardProps {
  id: string;
  animationClass: string;
  platform: string;
  iconName: MaterialIconName;
  duration: string;
  caption: string;
  objectPosition: string;
  alt: string;
  cardRef: RefObject<HTMLElement | null>;
}

function RadialClipCard({
  id,
  animationClass,
  platform,
  iconName,
  duration,
  caption,
  objectPosition,
  alt,
  cardRef
}: RadialClipCardProps) {
  return (
    <article
      ref={cardRef}
      id={id}
      className={`${animationClass} skeuo-chassis sv-dist-clip-card`}
    >
      <div
        className="sv-row-between"
        style={{ gap: 8, paddingBottom: 10 }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Icon name={iconName} size={16} style={{ color: "var(--sv-acid-lime)" }} />
          <Typography
            variant="label-md"
            tone="default"
            style={{
              fontFamily: "var(--sv-font-body)",
              fontWeight: 700,
              letterSpacing: "0.02em",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap"
            }}
          >
            {platform}
          </Typography>
        </div>
        <Typography variant="label-sm" tone="lime" tabularNums className="sv-sm-inline">
          {duration}
        </Typography>
      </div>

      <RecessedWell className="sv-dist-clip-well">
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            borderRadius: "var(--sv-radius-sm)",
            overflow: "hidden"
          }}
        >
          <PodcastPreviewImage
            loading="lazy"
            alt={alt}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition
            }}
          />
          <GlassSheen />
          <div className="sv-dist-clip-overlay">
            <Typography
              variant="label-sm"
              tone="inverse"
              className="skeuo-btn-lime"
              style={{
                display: "inline-block",
                fontFamily: "var(--sv-font-headline)",
                padding: "2px 6px"
              }}
            >
              {caption}
            </Typography>
          </div>
        </div>
      </RecessedWell>
    </article>
  );
}

export function DistributionSection() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const srcRef = useRef<HTMLDivElement | null>(null);
  const hubRef = useRef<HTMLDivElement | null>(null);
  const tlRef = useRef<HTMLElement | null>(null);
  const trRef = useRef<HTMLElement | null>(null);
  const blRef = useRef<HTMLElement | null>(null);
  const brRef = useRef<HTMLElement | null>(null);

  return (
    <section
      id="multiply-clips"
      className="sv-section sv-section-surface sv-section-divider"
    >
      <div className="sv-container">
        <div className="sv-dist-header">
          <Typography as="h2" variant="headline-lg" tone="default">
            One long video. Four ready-to-post clips.
          </Typography>
          <Typography as="p" variant="body-lg" tone="muted">
            Drop in a YouTube link or upload an MP4. Virality detects the best moments, adds
            captions, and prepares vertical clips for Shorts and Reels.
          </Typography>
        </div>

        {/* Radial Diagonal Stage */}
        <div id="dist-stage" ref={stageRef} className="sv-dist-stage">
          <AnimatedRadialConnectors
            refs={{
              stage: stageRef,
              src: srcRef,
              hub: hubRef,
              tl: tlRef,
              tr: trRef,
              bl: blRef,
              br: brRef
            }}
          />

          <div className="sv-dist-grid">
            {/* Left Diagonal Column */}
            <div className="sv-dist-side-col">
              <RadialClipCard
                cardRef={tlRef}
                id="dist-clip-tl"
                animationClass="dist-card-tl"
                platform="YouTube Shorts"
                iconName="play_arrow"
                duration="00:28"
                caption="Chat caught it first."
                objectPosition="68% 48%"
                alt="YouTube Shorts 9:16 clip preview from a group podcast recording"
              />
              <RadialClipCard
                cardRef={blRef}
                id="dist-clip-bl"
                animationClass="dist-card-bl"
                platform="Instagram Reels"
                iconName="movie"
                duration="00:19"
                caption="The room went quiet."
                objectPosition="66% 52%"
                alt="Instagram Reels 9:16 clip preview from a group podcast recording"
              />
            </div>

            {/* Center Hub Column */}
            <div className="sv-dist-center-col">
              <div
                ref={srcRef}
                id="dist-source-card"
                className="skeuo-chassis sv-dist-source-card"
              >
                <RecessedWell
                  style={{
                    position: "relative",
                    aspectRatio: "16 / 9",
                    borderRadius: "var(--sv-radius-md)",
                    overflow: "hidden",
                    padding: 2,
                    marginBottom: 12
                  }}
                >
                  <div
                    style={{
                      position: "relative",
                      width: "100%",
                      height: "100%",
                      borderRadius: "var(--sv-radius-sm)",
                      overflow: "hidden"
                    }}
                  >
                    <PodcastPreviewImage
                      loading="lazy"
                      alt="Full 16:9 podcast recording source video"
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        objectPosition: "60% 50%"
                      }}
                    />
                    <GlassSheen />
                    <div
                      style={{
                        position: "absolute",
                        top: 8,
                        left: 8,
                        borderRadius: "var(--sv-radius-sm)",
                        backgroundColor: "rgba(0, 0, 0, 0.9)",
                        padding: "4px 6px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center"
                      }}
                    >
                      <YouTubeBadgeIcon width={20} height={14} />
                    </div>
                    <HardwareChassis
                      style={{
                        position: "absolute",
                        bottom: 8,
                        right: 8,
                        borderRadius: "var(--sv-radius-sm)",
                        padding: "2px 6px"
                      }}
                    >
                      <Typography variant="label-sm" tone="default" tabularNums>
                        18:47
                      </Typography>
                    </HardwareChassis>
                  </div>
                </RecessedWell>

                <div style={{ paddingInline: 2 }}>
                  <Typography as="p" variant="title-md" tone="default">
                    Creator Roundtable — Full Episode
                  </Typography>
                  <Typography
                    as="p"
                    variant="label-sm"
                    tone="muted"
                    style={{ marginTop: 2 }}
                  >
                    Source · 16:9 YouTube
                  </Typography>
                </div>
              </div>

              <div className="sv-mobile-connector" aria-hidden="true" />
              <div className="sv-desktop-hub-spacer" aria-hidden="true" />

              <div ref={hubRef}>
                <ProcessingHub
                  id="dist-hub-node"
                  className="dist-hub-glow sv-dist-hub"
                >
                  <ViralityPixelLogo size={28} ariaLabel="Virality" />
                </ProcessingHub>
              </div>
              <Typography
                variant="label-sm"
                tone="lime"
                style={{ marginTop: 12, letterSpacing: "0.05em" }}
              >
                4 CLIPS GENERATED
              </Typography>
            </div>

            {/* Right Diagonal Column */}
            <div className="sv-dist-side-col">
              <RadialClipCard
                cardRef={trRef}
                id="dist-clip-tr"
                animationClass="dist-card-tr"
                platform="YouTube Shorts"
                iconName="play_arrow"
                duration="00:34"
                caption="That answer changed everything."
                objectPosition="70% 50%"
                alt="YouTube Shorts 9:16 clip preview from a creator podcast recording"
              />
              <RadialClipCard
                cardRef={brRef}
                id="dist-clip-br"
                animationClass="dist-card-br"
                platform="Instagram Reels"
                iconName="movie"
                duration="00:41"
                caption="Clip the best part."
                objectPosition="72% 46%"
                alt="Instagram Reels 9:16 clip preview from a creator podcast recording"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
