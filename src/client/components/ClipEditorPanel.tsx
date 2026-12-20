import { useEffect, useState, type FormEvent } from "react";
import {
  defaultFramingTemplate,
  MAX_BANNER_TEXT_LENGTH,
  switchFramingLayout,
  truncateBannerToTwoLines
} from "../../shared/framing.js";
import {
  CAPTION_STYLES,
  hasFixedCaptionPalette,
  EDITOR_FONT_FAMILIES,
  type AspectRatio,
  type ClipDto,
  type FramingTemplateV1,
  type PaywallFeature,
  type TranscriptCueDto
} from "../../shared/types.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { formatDuration } from "../lib/format.js";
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

export interface ClipEditorPanelProps {
  clip: ClipDto;
  aspectRatio: AspectRatio;
  sourceDurationSec: number;
  isFreeTrialPlan?: boolean;
  isExpired?: boolean;
  onRequestPaywall?: (feature: PaywallFeature) => void;
  onUpdated: (updated: ClipDto) => void;
  onClose: () => void;
}

const CROP_PAN_PRESETS: ReadonlyArray<{ offset: number; label: string }> = [
  { offset: -30, label: "Pan left (-30%)" },
  { offset: 0, label: "Center (0%)" },
  { offset: 30, label: "Pan right (+30%)" }
];

/**
 * Focused post-render lightweight editor: trim boundaries, edit caption text,
 * adjust horizontal crop/reframing, and tweak lightweight appearance controls.
 * Free trial Accounts can preview & save basic trim and caption edits while advanced
 * crop/appearance controls trigger a contextual paywall.
 */
export function ClipEditorPanel({
  clip,
  aspectRatio,
  sourceDurationSec,
  isFreeTrialPlan: isFreeTrialProp,
  isExpired: isExpiredProp,
  onRequestPaywall,
  onUpdated,
  onClose
}: ClipEditorPanelProps) {
  const { session } = useAuth();
  const isFreeTrialPlan = isFreeTrialProp ?? session?.user.plan === "free_trial";
  const isExpired = isExpiredProp ?? Boolean(session?.trial.isExpired);
  const [startSec, setStartSec] = useState<number>(clip.startSec);
  const [endSec, setEndSec] = useState<number>(clip.endSec);
  const [cropOffsetX, setCropOffsetX] = useState<number>(clip.cropOffsetX);
  const [cues, setCues] = useState<TranscriptCueDto[]>(clip.captionCues);
  const [captionStyle, setCaptionStyle] = useState<string>(clip.appearance.captionStyle);
  const [fontFamily, setFontFamily] = useState<string>(clip.appearance.fontFamily);
  const [primaryColor, setPrimaryColor] = useState<string>(clip.appearance.primaryColor);
  const [accentColor, setAccentColor] = useState<string>(clip.appearance.accentColor);
  const [framingOverride, setFramingOverride] = useState<FramingTemplateV1 | null>(
    clip.framingOverride ?? null
  );
  const [bannerText, setBannerText] = useState<string>(clip.bannerText ?? clip.title);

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
    setFramingOverride(clip.framingOverride ?? null);
    setBannerText(clip.bannerText ?? clip.title);
    setSaveError(null);
    setSaveNotice(null);
  }, [clip.id]);

  const effectiveFraming =
    framingOverride ??
    clip.effectiveFraming ??
    defaultFramingTemplate("single", aspectRatio, "off");
  const bannerLines =
    effectiveFraming.layout === "stacked" && clip.bannerEnabled
      ? truncateBannerToTwoLines(bannerText)
      : [];

  const handleCueTextChange = (idx: number, nextText: string) => {
    setCues((prev) =>
      prev.map((cue, i) => (i === idx ? { ...cue, text: nextText } : cue))
    );
  };

  const handleSelectCropOffset = (nextOffset: number) => {
    if (isFreeTrialPlan) {
      onRequestPaywall?.(isExpired ? "expired" : "edit");
      return;
    }
    setCropOffsetX(nextOffset);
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
      const payload = isFreeTrialPlan
        ? {
            startSec,
            endSec,
            captionCues: cues,
            ...(clip.bannerEnabled ? { bannerText } : {})
          }
        : {
            startSec,
            endSec,
            cropOffsetX,
            captionCues: cues,
            framingOverride,
            bannerText: effectiveFraming.layout === "stacked" ? bannerText : null,
            appearance: {
              captionStyle,
              fontFamily,
              primaryColor,
              accentColor
            }
          };
      const res = await api.updateClip(clip.id, payload);
      onUpdated(res.clip);
      if (res.clip.renderStatus === "failed") {
        setSaveError(res.clip.renderError ?? "The updated clip could not be rendered.");
        return;
      }
      setSaveNotice(
        isFreeTrialPlan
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
  const previewCaptionText = cues[0]?.text ?? "";
  const usesFixedPalette = hasFixedCaptionPalette(captionStyle);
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
      <div className="sv-row-between sv-row-wrap sv-gap-md">
        <div className="sv-stack-xs sv-min-0">
          <div className="sv-cluster sv-gap-sm">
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
          <Typography as="p" variant="body-md" tone="muted" className="sv-text-sm-relaxed">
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
            <div className="sv-row-between sv-w-full">
              <SkeuoBadge variant="tab" size="sm">
                {clip.watermarked ? "Virality Trial · 720p" : `${clip.resolution} Clean`}
              </SkeuoBadge>
              <Typography variant="label-sm" tone="muted" tabularNums>
                Crop X: {cropOffsetX > 0 ? `+${cropOffsetX}%` : `${cropOffsetX}%`}
              </Typography>
            </div>

          <div className="sv-editor-subject-box" style={{ transform: `translateX(${cropOffsetX * 0.45}%)` }}>
              <Typography variant="label-md" tone="lime">
                Preview · {effectiveFraming.layout === "stacked" ? "Cam 2 top / Cam 1 bottom" : "One cam"} ({aspectRatio})
              </Typography>
              {bannerLines.length > 0 ? (
                <div data-testid="clip-editor-banner-preview" style={{ fontSize: "0.75rem", fontWeight: 700, padding: "2px 8px", borderRadius: 4, background: "rgba(18,18,22,0.92)", color: "#fff", textAlign: "center" }}>
                  {bannerLines.map((line, i) => <div key={i}>{line}</div>)}
                </div>
              ) : null}
              <Typography variant="label-sm" tone="muted" tabularNums>
                {formatDuration(startSec)} – {formatDuration(endSec)} (
                {Math.max(0, Math.round(endSec - startSec))}s)
              </Typography>
            </div>

            <p
              className="sv-editor-caption-overlay sv-caption-preset"
              data-testid="clip-editor-caption-preview"
              data-caption-preset={captionStyle}
              style={usesFixedPalette ? undefined : {
                color: primaryColor,
                backgroundColor: captionBg,
                borderColor: accentColor
              }}
            >
              {!usesFixedPalette ? <span className="sv-weight-bold" style={{ color: accentColor }}>● </span> : null}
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

          {isFreeTrialPlan ? (
            <div className="sv-cluster sv-gap-sm">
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
            <div className="sv-timeframe-row">
              <Field htmlFor="clip-trim-start" label="Trim start (sec)">
                <Input
                  id="clip-trim-start"
                  type="number"
                  min={0}
                  step="any"
                  max={endSec}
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
                  min={0}
                  step="any"
                  max={maxDuration}
                  value={endSec}
                  onChange={(e) =>
                    setEndSec(Math.max(0, Number(e.target.value) || 0))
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
                label={`Caption line ${idx + 1} (${formatDuration(cue.startSec)} – ${formatDuration(cue.endSec)})`}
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

          {clip.framingWarnings && clip.framingWarnings.length > 0 ? (
            <Banner tone="warning" role="status" testId="clip-editor-framing-warnings">
              Tracking flagged {clip.framingWarnings.length} interval
              {clip.framingWarnings.length === 1 ? "" : "s"}:{" "}
              {clip.framingWarnings
                .slice(0, 3)
                .map((w) => `${w.cameraId} ${formatDuration(w.startSec)}–${formatDuration(w.endSec)} (${w.reason.replaceAll("_", " ")})`)
                .join(", ")}
              . You can disable face tracking below or switch this clip to a custom override.
            </Banner>
          ) : null}

          {!isFreeTrialPlan ? (
            <fieldset className="skeuo-well sv-well-pad sv-stack-sm sv-editor-fieldset" data-testid="editor-framing-override-section">
              <legend className="sv-type-label-md sv-tone-lime sv-editor-legend">
                Per-clip framing override
              </legend>
              <div className="sv-cluster sv-gap-sm">
                <SkeuoButton
                  type="button"
                  variant={effectiveFraming.layout === "single" ? "tab-active" : "tab"}
                  size="sm"
                  data-testid="clip-override-single-btn"
                  onClick={() =>
                    setFramingOverride(switchFramingLayout(effectiveFraming, "single", aspectRatio))
                  }
                >
                  One cam
                </SkeuoButton>
                <SkeuoButton
                  type="button"
                  variant={effectiveFraming.layout === "stacked" ? "tab-active" : "tab"}
                  size="sm"
                  data-testid="clip-override-stacked-btn"
                  onClick={() =>
                    setFramingOverride(switchFramingLayout(effectiveFraming, "stacked", aspectRatio))
                  }
                >
                  Two cams (Cam 2 top / Cam 1 bottom)
                </SkeuoButton>
                <SkeuoButton
                  type="button"
                  variant={effectiveFraming.tracking === "off" ? "tab-active" : "tab"}
                  size="sm"
                  data-testid="clip-override-tracking-off-btn"
                  onClick={() =>
                    setFramingOverride({ ...effectiveFraming, tracking: "off" })
                  }
                >
                  Tracking off
                </SkeuoButton>
                {framingOverride ? (
                  <SkeuoButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setFramingOverride(null)}
                  >
                    Use project template
                  </SkeuoButton>
                ) : null}
              </div>
              {effectiveFraming.layout === "stacked" ? (
                <Field
                  htmlFor="clip-banner-text"
                  label="Seam banner headline (max 2 lines)"
                >
                  <Input
                    id="clip-banner-text"
                    type="text"
                    maxLength={MAX_BANNER_TEXT_LENGTH}
                    value={bannerText}
                    onChange={(e) => setBannerText(e.target.value)}
                    placeholder="Short headline shown between Cam 2 and Cam 1"
                  />
                </Field>
              ) : null}
            </fieldset>
          ) : null}

          {/* 3. Crop / Reframing */}
          <fieldset
            className={`skeuo-well sv-well-pad sv-stack-sm sv-editor-fieldset ${
              isFreeTrialPlan ? "sv-editor-section-locked" : ""
            }`}
            data-testid="editor-advanced-crop-section"
          >
            <div className="sv-row-between sv-row-wrap sv-gap-sm">
              <legend className="sv-type-label-md sv-tone-lime sv-editor-legend">
                3. Crop / reframing
              </legend>
              {isFreeTrialPlan ? (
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
              disabled={isFreeTrialPlan}
              onChange={(e) => setCropOffsetX(Number(e.target.value))}
            />

            <div className="sv-cluster sv-gap-sm">
              {CROP_PAN_PRESETS.map((preset) => (
                <SkeuoButton
                  key={preset.offset}
                  variant={cropOffsetX === preset.offset ? "tab-active" : "tab"}
                  size="sm"
                  onClick={() => handleSelectCropOffset(preset.offset)}
                >
                  {preset.label}
                </SkeuoButton>
              ))}
            </div>
          </fieldset>

          {/* 4. Lightweight Appearance */}
          <fieldset
            className={`skeuo-well sv-well-pad sv-stack-sm sv-editor-fieldset ${
              isFreeTrialPlan ? "sv-editor-section-locked" : ""
            }`}
            data-testid="editor-advanced-appearance-section"
          >
            <div className="sv-row-between sv-row-wrap sv-gap-sm">
              <legend className="sv-type-label-md sv-tone-lime sv-editor-legend">
                4. Lightweight appearance
              </legend>
              {isFreeTrialPlan ? (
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

            <div className="sv-timeframe-row">
              <Field htmlFor="clip-appearance-style" label="Caption style">
                <Select
                  id="clip-appearance-style"
                  value={captionStyle}
                  disabled={isFreeTrialPlan}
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
                  disabled={isFreeTrialPlan}
                  onChange={(e) => setFontFamily(e.target.value)}
                  options={EDITOR_FONT_FAMILIES.map((font) => ({
                    value: font,
                    label: font
                  }))}
                />
              </Field>
            </div>

            <div className="sv-timeframe-row">
              <Field htmlFor="clip-appearance-accent" label="Accent color">
                <Input
                  id="clip-appearance-accent"
                  type="text"
                  value={accentColor}
                  disabled={isFreeTrialPlan}
                  onChange={(e) => setAccentColor(e.target.value)}
                />
              </Field>
              <Field htmlFor="clip-appearance-primary" label="Text color">
                <Input
                  id="clip-appearance-primary"
                  type="text"
                  value={primaryColor}
                  disabled={isFreeTrialPlan}
                  onChange={(e) => setPrimaryColor(e.target.value)}
                />
              </Field>
            </div>
          </fieldset>

          <div className="sv-justify-end">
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
                  : isFreeTrialPlan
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
