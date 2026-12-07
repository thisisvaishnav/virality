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
import "../pages/review-board.css";
import {
  Banner,
  Field,
  HardwareChassis,
  Icon,
  Input,
  RangeSlider,
  RecessedWell,
  Select,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Textarea,
  Typography
} from "./ui/index.js";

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
      ? "rgba(7, 7, 7, 0.9)"
      : "transparent";

  return (
    <HardwareChassis
      as="section"
      showScrews
      screwSize="sm"
      className="sv-card-pad sv-stack-md sv-editor-panel"
      data-testid="clip-editor-panel"
      aria-label={`Lightweight clip editor for ${clip.title}`}
    >
      <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "12px" }}>
        <div className="sv-stack-xs" style={{ minWidth: 0 }}>
          <div className="sv-cluster" style={{ gap: "8px" }}>
            <SkeuoBadge variant="lime" size="sm">
              <StatusLed size={7} tone="lime" />
              <span>Lightweight clip editor</span>
            </SkeuoBadge>
            <SkeuoBadge variant="well" size="sm">
              {clip.resolution} · {clip.watermarked ? "Watermarked" : "Clean export"}
            </SkeuoBadge>
            <SkeuoBadge variant="neutral" size="sm">
              {aspectRatio}
            </SkeuoBadge>
          </div>
          <Typography as="h2" variant="title-lg" tone="default">
            {clip.title}
          </Typography>
          <Typography
            as="p"
            variant="body-md"
            tone="muted"
            style={{ fontSize: "13px", lineHeight: "19px" }}
          >
            Focused controls only—trim timing, fix captions, adjust crop framing, and style text.
          </Typography>
        </div>

        <SkeuoButton variant="tab" size="sm" onClick={onClose}>
          <Icon name="close" size={15} />
          <span>Close editor</span>
        </SkeuoButton>
      </div>

      {saveError ? (
        <Banner tone="danger" role="alert">
          {saveError}
        </Banner>
      ) : null}

      {saveNotice ? (
        <Banner tone="lime" testId="clip-editor-saved-banner">
          {saveNotice}
        </Banner>
      ) : null}

      <div className="sv-editor-grid">
        {/* Live Preview Frame */}
        <div className="sv-stack-sm">
          <RecessedWell
            className="sv-editor-preview"
            data-testid="clip-editor-preview"
            style={{ fontFamily }}
          >
            <div className="sv-row-between" style={{ width: "100%" }}>
              <SkeuoBadge variant="tab" size="sm">
                {clip.watermarked ? "Virality Trial · 720p" : "1080p Clean"}
              </SkeuoBadge>
              <Typography variant="label-sm" tone="muted" tabularNums>
                Crop X: {cropOffsetX > 0 ? `+${cropOffsetX}%` : `${cropOffsetX}%`}
              </Typography>
            </div>

            <div
              className="sv-editor-subject-box"
              style={{
                transform: `translateX(${cropOffsetX * 0.45}%)`
              }}
            >
              <Typography variant="label-md" tone="lime">
                Subject frame ({aspectRatio})
              </Typography>
              <Typography variant="label-sm" tone="muted" tabularNums>
                {formatSec(startSec)} – {formatSec(endSec)} (
                {Math.max(0, Math.round(endSec - startSec))}s)
              </Typography>
            </div>

            <p
              className="sv-editor-caption-overlay"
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
          </RecessedWell>

          {clip.mediaUrl ? (
            isExpired ? (
              <SkeuoButton
                variant="tab"
                size="md"
                fullWidth
                data-testid="editor-download-locked-btn"
                onClick={() => onRequestPaywall?.("expired")}
              >
                <Icon name="lock" size={16} />
                <span>Download locked (24h trial expired)</span>
              </SkeuoButton>
            ) : (
              <SkeuoButton
                href={clip.mediaUrl}
                download={`virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`}
                variant="lime"
                size="md"
                fullWidth
                data-testid="editor-download-clip-btn"
                onClick={(event) => {
                  event.preventDefault();
                  void api.downloadClipMedia(
                    clip.mediaUrl!,
                    `virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`
                  );
                }}
              >
                <Icon name="download" size={16} />
                <span>
                  Download {clip.resolution} {clip.watermarked ? "(Watermarked)" : "(Clean)"}
                </span>
              </SkeuoButton>
            )
          ) : null}

          {isTrialUser ? (
            <div className="sv-cluster" style={{ gap: "8px" }}>
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid="editor-1080p-btn"
                onClick={() => onRequestPaywall?.(isExpired ? "expired" : "resolution_1080p")}
              >
                Export 1080p (Pro)
              </SkeuoButton>
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid="editor-clean-export-btn"
                onClick={() => onRequestPaywall?.(isExpired ? "expired" : "clean_export")}
              >
                Clean export (Pro)
              </SkeuoButton>
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid="editor-post-btn"
                onClick={() => onRequestPaywall?.(isExpired ? "expired" : "post")}
              >
                Post to Shorts / Reels (Pro)
              </SkeuoButton>
            </div>
          ) : null}
        </div>

        {/* Focused Controls Form */}
        <form className="sv-stack-md" onSubmit={handleSubmit}>
          {/* 1. Trim */}
          <fieldset className="skeuo-well sv-well-pad sv-stack-sm sv-editor-fieldset">
            <legend className="sv-type-label-md sv-tone-lime sv-editor-legend">
              1. Trim boundaries
            </legend>
            <div className="sv-review-timeframe-row">
              <Field htmlFor="clip-trim-start" label="Trim start (sec)">
                <Input
                  id="clip-trim-start"
                  type="number"
                  min={0}
                  max={Math.max(0, endSec - 1)}
                  value={startSec}
                  onChange={(e) =>
                    setStartSec(Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </Field>
              <Field htmlFor="clip-trim-end" label="Trim end (sec)">
                <Input
                  id="clip-trim-end"
                  type="number"
                  min={1}
                  max={maxDuration}
                  value={endSec}
                  onChange={(e) =>
                    setEndSec(Math.max(1, Number(e.target.value) || 1))
                  }
                />
              </Field>
            </div>
          </fieldset>

          {/* 2. Caption Text */}
          <fieldset className="skeuo-well sv-well-pad sv-stack-sm sv-editor-fieldset">
            <legend className="sv-type-label-md sv-tone-lime sv-editor-legend">
              2. Caption text
            </legend>
            {cues.map((cue, idx) => (
              <Field
                key={`${cue.startSec}-${idx}`}
                htmlFor={`clip-caption-cue-${idx}`}
                label={`Caption line ${idx + 1} (${formatSec(cue.startSec)} – ${formatSec(cue.endSec)})`}
              >
                <Textarea
                  id={`clip-caption-cue-${idx}`}
                  rows={2}
                  value={cue.text}
                  onChange={(e) => handleCueTextChange(idx, e.target.value)}
                />
              </Field>
            ))}
          </fieldset>

          {/* 3. Crop / Reframing */}
          <fieldset
            className={`skeuo-well sv-well-pad sv-stack-sm sv-editor-fieldset ${
              isTrialUser ? "sv-editor-section-locked" : ""
            }`}
            data-testid="editor-advanced-crop-section"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
              <legend className="sv-type-label-md sv-tone-lime sv-editor-legend">
                3. Crop / reframing
              </legend>
              {isTrialUser ? (
                <SkeuoButton
                  variant="tab"
                  size="sm"
                  data-testid="unlock-advanced-crop-btn"
                  onClick={() => onRequestPaywall?.(isExpired ? "expired" : "edit")}
                >
                  <Icon name="lock" size={14} />
                  <span>Pro · Unlock crop</span>
                </SkeuoButton>
              ) : null}
            </div>

            <RangeSlider
              id="clip-crop-offset"
              label={`Crop offset X (${cropOffsetX > 0 ? `+${cropOffsetX}%` : `${cropOffsetX}%`})`}
              valueLabel={cropOffsetX > 0 ? `+${cropOffsetX}%` : `${cropOffsetX}%`}
              min={-50}
              max={50}
              step={5}
              value={cropOffsetX}
              disabled={isTrialUser}
              onChange={(e) => setCropOffsetX(Number(e.target.value))}
            />

            <div className="sv-cluster" style={{ gap: "8px" }}>
              <SkeuoButton
                variant={cropOffsetX === -30 ? "tab-active" : "tab"}
                size="sm"
                onClick={() =>
                  isTrialUser
                    ? onRequestPaywall?.(isExpired ? "expired" : "edit")
                    : setCropOffsetX(-30)
                }
              >
                Pan left (-30%)
              </SkeuoButton>
              <SkeuoButton
                variant={cropOffsetX === 0 ? "tab-active" : "tab"}
                size="sm"
                onClick={() =>
                  isTrialUser
                    ? onRequestPaywall?.(isExpired ? "expired" : "edit")
                    : setCropOffsetX(0)
                }
              >
                Center (0%)
              </SkeuoButton>
              <SkeuoButton
                variant={cropOffsetX === 30 ? "tab-active" : "tab"}
                size="sm"
                onClick={() =>
                  isTrialUser
                    ? onRequestPaywall?.(isExpired ? "expired" : "edit")
                    : setCropOffsetX(30)
                }
              >
                Pan right (+30%)
              </SkeuoButton>
            </div>
          </fieldset>

          {/* 4. Lightweight Appearance */}
          <fieldset
            className={`skeuo-well sv-well-pad sv-stack-sm sv-editor-fieldset ${
              isTrialUser ? "sv-editor-section-locked" : ""
            }`}
            data-testid="editor-advanced-appearance-section"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
              <legend className="sv-type-label-md sv-tone-lime sv-editor-legend">
                4. Lightweight appearance
              </legend>
              {isTrialUser ? (
                <SkeuoButton
                  variant="tab"
                  size="sm"
                  data-testid="unlock-advanced-appearance-btn"
                  onClick={() => onRequestPaywall?.(isExpired ? "expired" : "edit")}
                >
                  <Icon name="lock" size={14} />
                  <span>Pro · Unlock styling</span>
                </SkeuoButton>
              ) : null}
            </div>

            <div className="sv-review-timeframe-row">
              <Field htmlFor="clip-appearance-style" label="Caption style">
                <Select
                  id="clip-appearance-style"
                  value={captionStyle}
                  disabled={isTrialUser}
                  onChange={(e) => setCaptionStyle(e.target.value)}
                  options={CAPTION_STYLES.map((style) => ({
                    value: style.id,
                    label: style.label
                  }))}
                />
              </Field>
              <Field htmlFor="clip-appearance-font" label="Font">
                <Select
                  id="clip-appearance-font"
                  value={fontFamily}
                  disabled={isTrialUser}
                  onChange={(e) => setFontFamily(e.target.value)}
                  options={EDITOR_FONT_FAMILIES.map((font) => ({
                    value: font,
                    label: font
                  }))}
                />
              </Field>
            </div>

            <div className="sv-review-timeframe-row">
              <Field htmlFor="clip-appearance-accent" label="Accent color">
                <Input
                  id="clip-appearance-accent"
                  type="text"
                  value={accentColor}
                  disabled={isTrialUser}
                  onChange={(e) => setAccentColor(e.target.value)}
                />
              </Field>
              <Field htmlFor="clip-appearance-primary" label="Text color">
                <Input
                  id="clip-appearance-primary"
                  type="text"
                  value={primaryColor}
                  disabled={isTrialUser}
                  onChange={(e) => setPrimaryColor(e.target.value)}
                />
              </Field>
            </div>
          </fieldset>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
            <SkeuoButton
              type="submit"
              variant="lime"
              size="md"
              data-testid="save-clip-edits-btn"
              disabled={saving}
            >
              <Icon name="check" size={16} />
              <span>
                {isExpired
                  ? "Unlock to save edits"
                  : saving
                  ? "Saving & re-rendering..."
                  : isTrialUser
                  ? "Save trim & caption preview"
                  : "Save & re-render clip"}
              </span>
            </SkeuoButton>
          </div>
        </form>
      </div>
    </HardwareChassis>
  );
}
