import { useEffect, useState, type FormEvent } from "react";
import {
  CAPTION_STYLES,
  EDITOR_FONT_FAMILIES,
  type AspectRatio,
  type ClipDto,
  type PaywallFeature,
  type TranscriptCueDto
} from "../../shared/types.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";

function formatSec(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export interface ClipEditorPanelProps {
  clip: ClipDto;
  aspectRatio: AspectRatio;
  sourceDurationSec: number;
  isTrialUser?: boolean;
  isExpired?: boolean;
  onRequestPaywall?: (feature: PaywallFeature) => void;
  onUpdated: (updated: ClipDto) => void;
  onClose: () => void;
}

/**
 * Focused post-render lightweight editor: trim boundaries, edit caption text,
 * adjust horizontal crop/reframing, and tweak lightweight appearance controls.
 * Trial users can preview & save basic trim and caption edits while advanced
 * crop/appearance controls trigger a contextual paywall.
 */
export function ClipEditorPanel({
  clip,
  aspectRatio,
  sourceDurationSec,
  isTrialUser: isTrialProp,
  isExpired: isExpiredProp,
  onRequestPaywall,
  onUpdated,
  onClose
}: ClipEditorPanelProps) {
  const { session } = useAuth();
  const isTrialUser = isTrialProp ?? session?.user.plan === "free_trial";
  const isExpired = isExpiredProp ?? Boolean(session?.trial.isExpired);
  const [startSec, setStartSec] = useState<number>(clip.startSec);
  const [endSec, setEndSec] = useState<number>(clip.endSec);
  const [cropOffsetX, setCropOffsetX] = useState<number>(clip.cropOffsetX);
  const [cues, setCues] = useState<TranscriptCueDto[]>(clip.captionCues);
  const [captionStyle, setCaptionStyle] = useState<string>(clip.appearance.captionStyle);
  const [fontFamily, setFontFamily] = useState<string>(clip.appearance.fontFamily);
  const [primaryColor, setPrimaryColor] = useState<string>(clip.appearance.primaryColor);
  const [accentColor, setAccentColor] = useState<string>(clip.appearance.accentColor);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    setStartSec(clip.startSec);
    setEndSec(clip.endSec);
    setCropOffsetX(clip.cropOffsetX);
    setCues(clip.captionCues);
    setCaptionStyle(clip.appearance.captionStyle);
    setFontFamily(clip.appearance.fontFamily);
    setPrimaryColor(clip.appearance.primaryColor);
    setAccentColor(clip.appearance.accentColor);
    setSaveError(null);
    setSaveNotice(null);
  }, [clip.id]);

  const handleCueTextChange = (idx: number, nextText: string) => {
    setCues((prev) =>
      prev.map((cue, i) => (i === idx ? { ...cue, text: nextText } : cue))
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isExpired) {
      onRequestPaywall?.("expired");
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    try {
      const payload = isTrialUser
        ? {
            startSec,
            endSec,
            captionCues: cues
          }
        : {
            startSec,
            endSec,
            cropOffsetX,
            captionCues: cues,
            appearance: {
              captionStyle,
              fontFamily,
              primaryColor,
              accentColor
            }
          };
      const res = await api.updateClip(clip.id, payload);
      onUpdated(res.clip);
      setSaveNotice(
        isTrialUser
          ? "Basic trim & caption edits saved (720p watermarked)."
          : "Clip edits saved and re-rendered."
      );
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_UPGRADE_REQUIRED") {
        onRequestPaywall?.("edit");
      } else if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        onRequestPaywall?.("expired");
      } else {
        setSaveError(
          err instanceof ApiClientError ? err.message : "Unable to save clip edits."
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const maxDuration = Math.max(sourceDurationSec || 1, endSec, 1);
  const previewCaptionText = cues[0]?.text ?? clip.title;
  const captionBg =
    captionStyle === "boxed_word" || captionStyle === "high_contrast"
      ? "rgba(11, 13, 10, 0.85)"
      : "transparent";

  return (
    <section
      className="card stack-md clip-editor-panel"
      data-testid="clip-editor-panel"
      aria-label={`Lightweight clip editor for ${clip.title}`}
    >
      <div className="row-between">
        <div className="stack-sm">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span className="badge badge-lime">Lightweight clip editor</span>
            <span className="badge">
              {clip.resolution} · {clip.watermarked ? "Watermarked" : "Clean export"}
            </span>
            <span className="badge">{aspectRatio}</span>
          </div>
          <h2 style={{ margin: 0, fontSize: "1.2rem" }}>{clip.title}</h2>
          <p className="muted" style={{ margin: 0, fontSize: "0.8125rem" }}>
            Focused controls only—trim timing, fix captions, adjust crop framing, and style text.
          </p>
        </div>

        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close editor
        </button>
      </div>

      {saveError ? (
        <div className="error-banner" role="alert">
          {saveError}
        </div>
      ) : null}

      {saveNotice ? (
        <div className="pending-source-banner" data-testid="clip-editor-saved-banner">
          <strong>{saveNotice}</strong>
        </div>
      ) : null}

      <div className="clip-editor-grid">
        {/* Live Preview Frame */}
        <div className="stack-sm">
          <div
            className="clip-editor-preview"
            data-testid="clip-editor-preview"
            style={{ fontFamily }}
          >
            <div className="row-between" style={{ width: "100%" }}>
              <span className="badge">
                {clip.watermarked ? "Virality Trial · 720p" : "1080p Clean"}
              </span>
              <span className="ranked-meta">
                Crop X: {cropOffsetX > 0 ? `+${cropOffsetX}%` : `${cropOffsetX}%`}
              </span>
            </div>

            <div
              className="clip-editor-subject-box"
              style={{
                transform: `translateX(${cropOffsetX * 0.45}%)`
              }}
            >
              <span className="ranked-meta">Subject frame ({aspectRatio})</span>
              <span className="muted" style={{ fontSize: "0.75rem" }}>
                {formatSec(startSec)} – {formatSec(endSec)} (
                {Math.max(0, Math.round(endSec - startSec))}s)
              </span>
            </div>

            <p
              className="clip-editor-caption-overlay"
              data-testid="clip-editor-caption-preview"
              style={{
                color: primaryColor,
                backgroundColor: captionBg,
                borderColor: accentColor
              }}
            >
              <span style={{ color: accentColor, fontWeight: 700 }}>● </span>
              {previewCaptionText}
            </p>
          </div>

          {clip.mediaUrl ? (
            isExpired ? (
              <button
                type="button"
                className="btn"
                data-testid="editor-download-locked-btn"
                onClick={() => onRequestPaywall?.("expired")}
              >
                Download locked (24h trial expired)
              </button>
            ) : (
              <a
                href={clip.mediaUrl}
                download={`virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`}
                className="btn btn-primary"
                data-testid="editor-download-clip-btn"
                onClick={(event) => {
                  event.preventDefault();
                  void api.downloadClipMedia(
                    clip.mediaUrl!,
                    `virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`
                  );
                }}
              >
                Download {clip.resolution} {clip.watermarked ? "(Watermarked)" : "(Clean)"}
              </a>
            )
          ) : null}

          {isTrialUser ? (
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="editor-1080p-btn"
                onClick={() => onRequestPaywall?.(isExpired ? "expired" : "resolution_1080p")}
              >
                Export 1080p (Pro)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="editor-clean-export-btn"
                onClick={() => onRequestPaywall?.(isExpired ? "expired" : "clean_export")}
              >
                Clean export (Pro)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="editor-post-btn"
                onClick={() => onRequestPaywall?.(isExpired ? "expired" : "post")}
              >
                Post to Shorts / Reels (Pro)
              </button>
            </div>
          ) : null}
        </div>

        {/* Focused Controls Form */}
        <form className="form-stack" onSubmit={handleSubmit}>
          {/* 1. Trim */}
          <fieldset className="card-subtle stack-sm">
            <legend className="editor-legend">1. Trim boundaries</legend>
            <div className="timeframe-row">
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="clip-trim-start">Trim start (sec)</label>
                <input
                  id="clip-trim-start"
                  type="number"
                  min={0}
                  max={Math.max(0, endSec - 1)}
                  className="input"
                  value={startSec}
                  onChange={(e) =>
                    setStartSec(Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="clip-trim-end">Trim end (sec)</label>
                <input
                  id="clip-trim-end"
                  type="number"
                  min={1}
                  max={maxDuration}
                  className="input"
                  value={endSec}
                  onChange={(e) =>
                    setEndSec(Math.max(1, Number(e.target.value) || 1))
                  }
                />
              </div>
            </div>
          </fieldset>

          {/* 2. Caption Text */}
          <fieldset className="card-subtle stack-sm">
            <legend className="editor-legend">2. Caption text</legend>
            {cues.map((cue, idx) => (
              <div key={`${cue.startSec}-${idx}`} className="field">
                <label htmlFor={`clip-caption-cue-${idx}`}>
                  Caption line {idx + 1} ({formatSec(cue.startSec)} –{" "}
                  {formatSec(cue.endSec)})
                </label>
                <textarea
                  id={`clip-caption-cue-${idx}`}
                  rows={2}
                  className="input"
                  value={cue.text}
                  onChange={(e) => handleCueTextChange(idx, e.target.value)}
                />
              </div>
            ))}
          </fieldset>

          {/* 3. Crop / Reframing */}
          <fieldset
            className={`card-subtle stack-sm ${isTrialUser ? "editor-section-locked" : ""}`}
            data-testid="editor-advanced-crop-section"
          >
            <div className="row-between">
              <legend className="editor-legend">3. Crop / reframing</legend>
              {isTrialUser ? (
                <button
                  type="button"
                  className="badge badge-amber"
                  data-testid="unlock-advanced-crop-btn"
                  onClick={() => onRequestPaywall?.(isExpired ? "expired" : "edit")}
                >
                  Pro · Unlock crop
                </button>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="clip-crop-offset">
                Crop offset X ({cropOffsetX > 0 ? `+${cropOffsetX}%` : `${cropOffsetX}%`})
              </label>
              <input
                id="clip-crop-offset"
                type="range"
                min={-50}
                max={50}
                step={5}
                value={cropOffsetX}
                disabled={isTrialUser}
                onChange={(e) => setCropOffsetX(Number(e.target.value))}
              />
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  isTrialUser
                    ? onRequestPaywall?.(isExpired ? "expired" : "edit")
                    : setCropOffsetX(-30)
                }
              >
                Pan left (-30%)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  isTrialUser
                    ? onRequestPaywall?.(isExpired ? "expired" : "edit")
                    : setCropOffsetX(0)
                }
              >
                Center (0%)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  isTrialUser
                    ? onRequestPaywall?.(isExpired ? "expired" : "edit")
                    : setCropOffsetX(30)
                }
              >
                Pan right (+30%)
              </button>
            </div>
          </fieldset>

          {/* 4. Lightweight Appearance */}
          <fieldset
            className={`card-subtle stack-sm ${isTrialUser ? "editor-section-locked" : ""}`}
            data-testid="editor-advanced-appearance-section"
          >
            <div className="row-between">
              <legend className="editor-legend">4. Lightweight appearance</legend>
              {isTrialUser ? (
                <button
                  type="button"
                  className="badge badge-amber"
                  data-testid="unlock-advanced-appearance-btn"
                  onClick={() => onRequestPaywall?.(isExpired ? "expired" : "edit")}
                >
                  Pro · Unlock styling
                </button>
              ) : null}
            </div>
            <div className="timeframe-row">
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="clip-appearance-style">Caption style</label>
                <select
                  id="clip-appearance-style"
                  className="input"
                  value={captionStyle}
                  disabled={isTrialUser}
                  onChange={(e) => setCaptionStyle(e.target.value)}
                >
                  {CAPTION_STYLES.map((style) => (
                    <option key={style.id} value={style.id}>
                      {style.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="clip-appearance-font">Font</label>
                <select
                  id="clip-appearance-font"
                  className="input"
                  value={fontFamily}
                  disabled={isTrialUser}
                  onChange={(e) => setFontFamily(e.target.value)}
                >
                  {EDITOR_FONT_FAMILIES.map((font) => (
                    <option key={font} value={font}>
                      {font}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="timeframe-row">
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="clip-appearance-accent">Accent color</label>
                <input
                  id="clip-appearance-accent"
                  type="text"
                  className="input"
                  value={accentColor}
                  disabled={isTrialUser}
                  onChange={(e) => setAccentColor(e.target.value)}
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="clip-appearance-primary">Text color</label>
                <input
                  id="clip-appearance-primary"
                  type="text"
                  className="input"
                  value={primaryColor}
                  disabled={isTrialUser}
                  onChange={(e) => setPrimaryColor(e.target.value)}
                />
              </div>
            </div>
          </fieldset>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
            <button
              type="submit"
              className="btn btn-primary"
              data-testid="save-clip-edits-btn"
              disabled={saving}
            >
              {isExpired
                ? "Unlock to save edits"
                : saving
                ? "Saving & re-rendering..."
                : isTrialUser
                ? "Save trim & caption preview"
                : "Save & re-render clip"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
