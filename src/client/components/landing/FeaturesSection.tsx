import {
  HardwareChassis,
  RecessedWell,
  SkeuoBadge,
  StatusLed,
  Typography
} from "../ui/index.js";

const WAVEFORM_BARS: ReadonlyArray<{ height: number; tone: "dim" | "mid" | "bright" | "lime" }> = [
  { height: 12, tone: "dim" },
  { height: 20, tone: "mid" },
  { height: 16, tone: "dim" },
  { height: 28, tone: "mid" },
  { height: 20, tone: "dim" },
  { height: 36, tone: "bright" },
  { height: 40, tone: "lime" },
  { height: 32, tone: "lime" },
  { height: 40, tone: "lime" },
  { height: 28, tone: "lime" },
  { height: 36, tone: "lime" },
  { height: 32, tone: "bright" },
  { height: 24, tone: "mid" },
  { height: 28, tone: "mid" },
  { height: 16, tone: "dim" },
  { height: 20, tone: "mid" },
  { height: 16, tone: "dim" },
  { height: 12, tone: "dim" }
];

const CAPTION_PRESETS = [
  { label: "Lime Block", active: true },
  { label: "Karaoke", active: false },
  { label: "Minimal", active: false }
] as const;

const EXPORT_TARGETS = [
  { label: "YouTube Shorts", active: true },
  { label: "Instagram Reels", active: false },
  { label: "1080×1920 MP4", active: false },
  { label: "Watermark-Free (Pro+)", active: false }
] as const;

const ALSO_INCLUDED_ITEMS = [
  "YouTube links & MP4 upload",
  "Client workspace presets",
  "Team seat approvals",
  "Direct MP4 export"
] as const;

export function FeaturesSection() {
  return (
    <section id="features" className="sv-section sv-section-low">
      <div className="sv-container">
        {/* Editorial Header */}
        <div className="sv-editorial-header">
          <div className="sv-col-6" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Typography
              variant="label-md"
              tone="lime"
              style={{ letterSpacing: "0.05em" }}
            >
              STUDIO CAPABILITIES
            </Typography>
            <Typography as="h2" variant="headline-lg" tone="default">
              Everything you need to clip faster.
            </Typography>
          </div>
          <div className="sv-col-6 sv-editorial-lead-wrap">
            <Typography
              as="p"
              variant="body-lg"
              tone="muted"
              style={{ maxWidth: "448px" }}
            >
              Keep the part worth watching and give it a cut that works on a smaller screen.
            </Typography>
          </div>
        </div>

        {/* 4-Card Bento Grid */}
        <div className="sv-bento-grid">
          {/* Bento 1 (7 cols): Find the moment */}
          <HardwareChassis as="article" className="sv-bento-card sv-col-7">
            <RecessedWell className="sv-bento-well">
              <div className="sv-bento-well-header">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <StatusLed size={8} />
                  <Typography
                    variant="label-sm"
                    tone="muted"
                    style={{ letterSpacing: "0.05em" }}
                  >
                    TRANSCRIPT HOOK
                  </Typography>
                </div>
                <Typography variant="label-sm" tone="lime" tabularNums>
                  03:14 — 03:42
                </Typography>
              </div>

              <div className="sv-waveform" aria-hidden="true">
                {WAVEFORM_BARS.map((bar, index) => (
                  <span
                    key={index}
                    className={`sv-wave-bar ${bar.tone === "lime" ? "sv-wave-bar-glow" : ""}`}
                    style={{
                      height: bar.height,
                      backgroundColor:
                        bar.tone === "lime"
                          ? undefined
                          : bar.tone === "bright"
                            ? "var(--sv-dark-on-surface)"
                            : bar.tone === "mid"
                              ? "var(--sv-dark-outline)"
                              : "var(--sv-dark-outline-variant)"
                    }}
                  />
                ))}
              </div>

              <Typography
                as="p"
                variant="body-md"
                tone="muted"
                style={{ lineHeight: 1.625 }}
              >
                &ldquo;The best clip isn&apos;t always the loudest moment —{" "}
                <span
                  className="skeuo-btn-lime"
                  style={{
                    color: "var(--sv-charcoal-frame)",
                    fontWeight: 600,
                    padding: "2px 6px"
                  }}
                >
                  find the line that changes the room
                </span>{" "}
                and let the conversation carry it.&rdquo;
              </Typography>
            </RecessedWell>

            <div>
              <Typography
                as="h3"
                variant="title-lg"
                tone="default"
                style={{ marginBottom: 6 }}
              >
                Find the moment
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Virality scans your transcript for strong hooks and pacing shifts so you can
                pick the exact clip in seconds.
              </Typography>
            </div>
          </HardwareChassis>

          {/* Bento 2 (5 cols): Make captions yours */}
          <HardwareChassis as="article" className="sv-bento-card sv-col-5">
            <RecessedWell
              className="sv-bento-well"
              style={{
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                minHeight: 176
              }}
            >
              <div
                className="sv-row-between"
                style={{
                  paddingBottom: 12,
                  borderBottom: "1px solid rgba(48, 48, 48, 0.6)"
                }}
              >
                <Typography
                  variant="label-sm"
                  tone="muted"
                  style={{ letterSpacing: "0.05em" }}
                >
                  CAPTION STUDIO
                </Typography>
                <Typography variant="label-sm" tone="muted">
                  WORD SYNC
                </Typography>
              </div>

              <div
                style={{
                  paddingBlock: 16,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  fontFamily: "var(--sv-font-headline)"
                }}
              >
                <Typography variant="headline-md" tone="default">
                  Catch
                </Typography>
                <Typography
                  variant="headline-md"
                  tone="inverse"
                  className="skeuo-btn-lime"
                  style={{ padding: "2px 10px" }}
                >
                  every word.
                </Typography>
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8
                }}
              >
                {CAPTION_PRESETS.map((preset) => (
                  <SkeuoBadge
                    key={preset.label}
                    variant={preset.active ? "tab-active" : "tab"}
                    rounded="full"
                    style={{ padding: "4px 12px" }}
                  >
                    <Typography
                      variant="label-sm"
                      tone={preset.active ? "lime" : "muted"}
                    >
                      {preset.label}
                    </Typography>
                  </SkeuoBadge>
                ))}
              </div>
            </RecessedWell>

            <div>
              <Typography
                as="h3"
                variant="title-lg"
                tone="default"
                style={{ marginBottom: 6 }}
              >
                Make captions yours
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Rewrite any word, switch subtitle presets, and preview exact word-by-word
                timing before exporting.
              </Typography>
            </div>
          </HardwareChassis>

          {/* Bento 3 (5 cols): Frame it for the feed */}
          <HardwareChassis as="article" className="sv-bento-card sv-col-5">
            <RecessedWell className="sv-crop-diagram-well">
              <HardwareChassis className="sv-crop-diagram-frame">
                <Typography
                  variant="label-sm"
                  tone="muted"
                  style={{ position: "absolute", top: 8, left: 10 }}
                >
                  16:9
                </Typography>
                <RecessedWell className="sv-crop-diagram-inner">
                  <Typography variant="label-sm" tone="lime">
                    9:16
                  </Typography>
                </RecessedWell>
              </HardwareChassis>
            </RecessedWell>

            <div>
              <Typography
                as="h3"
                variant="title-lg"
                tone="default"
                style={{ marginBottom: 6 }}
              >
                Frame it for the feed
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Keep the subject centered inside a vertical 9:16 crop without awkward edge
                cuts or stretched footage.
              </Typography>
            </div>
          </HardwareChassis>

          {/* Bento 4 (7 cols): Trim & export everywhere */}
          <HardwareChassis as="article" className="sv-bento-card sv-col-7">
            <RecessedWell
              className="sv-bento-well"
              style={{
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                gap: 16,
                minHeight: 144
              }}
            >
              <div className="sv-row-between">
                <Typography variant="label-sm" tone="muted" tabularNums>
                  03:14
                </Typography>
                <Typography variant="label-sm" tone="lime" tabularNums>
                  00:28 CLIP · 1080×1920
                </Typography>
                <Typography variant="label-sm" tone="muted" tabularNums>
                  03:42
                </Typography>
              </div>

              <RecessedWell className="sv-trim-bar">
                <div className="sv-trim-segment-muted" />
                <div className="sv-trim-segment-active" />
                <div className="sv-trim-segment-muted" />
              </RecessedWell>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingTop: 4
                }}
              >
                {EXPORT_TARGETS.map((target) => (
                  <SkeuoBadge
                    key={target.label}
                    variant={target.active ? "tab-active" : "tab"}
                    rounded="sm"
                    style={{
                      padding: "4px 10px",
                      borderColor: target.active ? "rgba(184, 248, 66, 0.7)" : undefined
                    }}
                  >
                    <Typography
                      variant="label-sm"
                      tone={target.active ? "lime" : "muted"}
                    >
                      {target.label}
                    </Typography>
                  </SkeuoBadge>
                ))}
              </div>
            </RecessedWell>

            <div>
              <Typography
                as="h3"
                variant="title-lg"
                tone="default"
                style={{ marginBottom: 6 }}
              >
                Trim &amp; export everywhere
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Fine-tune in and out points on the timeline and export 1080p MP4 clips
                (watermark-free on Pro &amp; Agency) for Shorts and Reels.
              </Typography>
            </div>
          </HardwareChassis>
        </div>

        {/* Secondary Capabilities Strip */}
        <div className="sv-also-strip">
          <Typography
            variant="label-sm"
            tone="muted"
            style={{ letterSpacing: "0.05em" }}
          >
            ALSO INCLUDED
          </Typography>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              columnGap: 24,
              rowGap: 8
            }}
          >
            {ALSO_INCLUDED_ITEMS.map((item) => (
              <Typography key={item} variant="body-md" tone="muted">
                {item}
              </Typography>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
