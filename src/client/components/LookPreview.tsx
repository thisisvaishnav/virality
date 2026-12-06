import {
  CAPTION_STYLES,
  SPLIT_SCREEN_PRESETS,
  type AspectRatio
} from "../../shared/types.js";

export interface LookPreviewProps {
  aspectRatio: AspectRatio;
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  splitScreenEnabled: boolean;
  splitScreenPreset: string | null;
  splitRatio: string;
  workspaceName: string;
  sourceTitle: string | null;
}

function getSplitTopPercent(ratio: string): number {
  const [first] = ratio.split(":");
  const parsed = Number(first);
  if (Number.isFinite(parsed) && parsed >= 30 && parsed <= 70) {
    return parsed;
  }
  return 50;
}

export function LookPreview({
  aspectRatio,
  captionStyle,
  fontFamily,
  primaryColor,
  accentColor,
  autoHook,
  smartReframing,
  aiMusic,
  splitScreenEnabled,
  splitScreenPreset,
  splitRatio,
  workspaceName,
  sourceTitle
}: LookPreviewProps) {
  const captionLabel =
    CAPTION_STYLES.find((style) => style.id === captionStyle)?.label ?? captionStyle;
  const presetLabel =
    SPLIT_SCREEN_PRESETS.find((preset) => preset.id === splitScreenPreset)?.label ??
    "Default visual backdrop";

  const frameClass =
    aspectRatio === "16:9"
      ? "look-frame look-frame-landscape"
      : aspectRatio === "1:1"
        ? "look-frame look-frame-square"
        : "look-frame look-frame-vertical";

  const primaryPct = getSplitTopPercent(splitRatio);

  return (
    <div className="look-preview-panel" data-testid="configure-look-preview">
      <div className="row-between" style={{ marginBottom: "12px" }}>
        <span className="kv-label" style={{ margin: 0 }}>
          Live Visual Preview ({aspectRatio})
        </span>
        <span className="badge">{captionLabel}</span>
      </div>

      <div className="look-stage">
        <div
          className={frameClass}
          data-aspect-ratio={aspectRatio}
          data-caption-style={captionStyle}
          data-split-screen={splitScreenEnabled ? "on" : "off"}
          style={{ fontFamily }}
        >
          <div
            className="look-primary-pane"
            style={{
              flexBasis: splitScreenEnabled ? `${primaryPct}%` : "100%"
            }}
          >
            <div className="look-frame-meta">
              <span className="badge badge-lime">{workspaceName}</span>
              {smartReframing ? (
                <span className="look-reframe-pill">Subject tracked</span>
              ) : null}
            </div>

            {autoHook ? (
              <div
                className="look-hook-chip"
                style={{ borderColor: accentColor, color: accentColor }}
              >
                HOOK: &ldquo;Stop watching the whole video&hellip;&rdquo;
              </div>
            ) : null}

            <div className="look-subject-box" aria-hidden="true">
              <span>{sourceTitle ? sourceTitle.slice(0, 34) : "Speaker frame"}</span>
            </div>

            <div
              className={`look-caption look-caption-${captionStyle}`}
              style={{
                color: primaryColor,
                ["--preview-accent" as string]: accentColor
              }}
            >
              <span>Keep the </span>
              <strong style={{ color: accentColor }}>30s moment</strong>
              <span> that hits.</span>
            </div>
          </div>

          {splitScreenEnabled ? (
            <div
              className="look-secondary-pane"
              data-testid="look-split-pane"
              style={{ flexBasis: `${100 - primaryPct}%` }}
            >
              <span className="look-split-label">
                Split ({splitRatio}) · {presetLabel}
              </span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="look-preview-summary">
        <span>Auto Hook: {autoHook ? "On" : "Off"}</span>
        <span>Smart Reframing: {smartReframing ? "On" : "Off"}</span>
        <span>AI Music: {aiMusic ? "On" : "Off"}</span>
        <span>
          Split-Screen: {splitScreenEnabled ? `${presetLabel} (${splitRatio})` : "Off"}
        </span>
      </div>
    </div>
  );
}
