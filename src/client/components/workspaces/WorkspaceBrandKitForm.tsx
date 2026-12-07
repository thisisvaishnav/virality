import type { FormEvent } from "react";
import {
  ASPECT_RATIOS,
  CAPTION_STYLES,
  CLIP_TYPES,
  CLIP_TYPE_LABELS,
  DURATION_MODES,
  EDITOR_FONT_FAMILIES,
  QUALITY_MODES,
  QUALITY_MODE_LABELS,
  SPLIT_RATIOS,
  SPLIT_SCREEN_PRESETS,
  SUPPORTED_LANGUAGES,
  type AspectRatio,
  type ClipType,
  type DurationMode,
  type QualityMode,
  type WorkspaceDto
} from "../../../shared/types.js";
import { LookPreview } from "../LookPreview.js";
import {
  Checkbox,
  Field,
  HardwareChassis,
  Input,
  RecessedWell,
  Select,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "../ui/index.js";
import type { WorkspaceFormState } from "./workspaceForm.js";

export interface WorkspaceBrandKitFormProps {
  form: WorkspaceFormState;
  createMode: boolean;
  selectedWorkspace: WorkspaceDto | null;
  saving: boolean;
  onChange: (next: WorkspaceFormState) => void;
  onSubmit: (event: FormEvent) => void;
  onCancelCreate: (ws: WorkspaceDto) => void;
}

/**
 * Form for creating a new Workspace or editing an existing Workspace's brand kit,
 * Configure defaults, split-screen settings, and posting schedule preferences.
 */
export function WorkspaceBrandKitForm({
  form,
  createMode,
  selectedWorkspace,
  saving,
  onChange,
  onSubmit,
  onCancelCreate
}: WorkspaceBrandKitFormProps) {
  return (
    <HardwareChassis showScrews screwSize="sm" className="sv-card-pad">
      <form
        className="sv-stack-md"
        data-testid="workspace-editor-form"
        onSubmit={onSubmit}
      >
        <div className="sv-row-between-wrap">
          <Typography as="h2" variant="title-lg" tone="default">
            {createMode
              ? "Create new client workspace"
              : `Brand kit & defaults — ${selectedWorkspace?.name ?? ""}`}
          </Typography>
          {createMode ? (
            <SkeuoBadge variant="lime" size="sm">
              <StatusLed size={7} tone="lime" />
              <span>New client setup</span>
            </SkeuoBadge>
          ) : null}
        </div>

        <div className="sv-grid-2">
          <Field htmlFor="ws-name" label="Workspace name" required>
            <Input
              id="ws-name"
              type="text"
              placeholder="e.g. Alex Rivera Podcast"
              value={form.name}
              onChange={(event) => onChange({ ...form, name: event.target.value })}
              required
            />
          </Field>
          <Field htmlFor="ws-creator-name" label="Creator name">
            <Input
              id="ws-creator-name"
              type="text"
              placeholder="e.g. Alex Rivera"
              value={form.creatorName}
              onChange={(event) =>
                onChange({ ...form, creatorName: event.target.value })
              }
            />
          </Field>
        </div>

        <div className="sv-grid-2">
          <Field htmlFor="ws-caption-style" label="Caption style">
            <Select
              id="ws-caption-style"
              value={form.captionStyle}
              onChange={(event) =>
                onChange({ ...form, captionStyle: event.target.value })
              }
              options={CAPTION_STYLES.map((style) => ({
                value: style.id,
                label: style.label
              }))}
            />
          </Field>
          <Field htmlFor="ws-font-family" label="Font family">
            <Select
              id="ws-font-family"
              value={form.fontFamily}
              onChange={(event) =>
                onChange({ ...form, fontFamily: event.target.value })
              }
              options={EDITOR_FONT_FAMILIES.map((font) => ({
                value: font,
                label: font
              }))}
            />
          </Field>
        </div>

        <div className="sv-grid-2">
          <Field htmlFor="ws-primary-color" label="Primary color">
            <Input
              id="ws-primary-color"
              type="text"
              value={form.primaryColor}
              onChange={(event) =>
                onChange({ ...form, primaryColor: event.target.value })
              }
            />
          </Field>
          <Field htmlFor="ws-accent-color" label="Accent color">
            <Input
              id="ws-accent-color"
              type="text"
              value={form.accentColor}
              onChange={(event) =>
                onChange({ ...form, accentColor: event.target.value })
              }
            />
          </Field>
        </div>

        <div className="sv-grid-2">
          <Field htmlFor="ws-logo-url" label="Logo / watermark URL">
            <Input
              id="ws-logo-url"
              type="text"
              placeholder="https://cdn.example.com/client-logo.png"
              value={form.logoUrl}
              onChange={(event) => onChange({ ...form, logoUrl: event.target.value })}
            />
          </Field>
          <div className="sv-align-end">
            <Checkbox
              label={`Workspace watermark (${form.watermarkEnabled ? "On" : "Off"})`}
              checked={form.watermarkEnabled}
              onChange={(event) =>
                onChange({ ...form, watermarkEnabled: event.target.checked })
              }
            />
          </div>
        </div>

        <div className="sv-grid-2">
          <Field htmlFor="ws-clip-type" label="Default clip type">
            <Select
              id="ws-clip-type"
              value={form.defaultClipType}
              onChange={(event) =>
                onChange({
                  ...form,
                  defaultClipType: event.target.value as ClipType
                })
              }
              options={CLIP_TYPES.map((ct) => ({
                value: ct,
                label: CLIP_TYPE_LABELS[ct]
              }))}
            />
          </Field>
          <Field htmlFor="ws-quality-mode" label="Default quality mode">
            <Select
              id="ws-quality-mode"
              value={form.qualityMode}
              onChange={(event) =>
                onChange({
                  ...form,
                  qualityMode: event.target.value as QualityMode
                })
              }
              options={QUALITY_MODES.map((qm) => ({
                value: qm,
                label: QUALITY_MODE_LABELS[qm]
              }))}
            />
          </Field>
        </div>

        <div className="sv-grid-2">
          <Field htmlFor="ws-aspect-ratio" label="Framing / aspect ratio">
            <Select
              id="ws-aspect-ratio"
              value={form.aspectRatio}
              onChange={(event) =>
                onChange({
                  ...form,
                  aspectRatio: event.target.value as AspectRatio
                })
              }
              options={ASPECT_RATIOS.map((ar) => ({
                value: ar,
                label: ar
              }))}
            />
          </Field>
          <Field htmlFor="ws-language" label="Language">
            <Select
              id="ws-language"
              value={form.language}
              onChange={(event) => onChange({ ...form, language: event.target.value })}
              options={SUPPORTED_LANGUAGES.map((lang) => ({
                value: lang.code,
                label: lang.label
              }))}
            />
          </Field>
        </div>

        <div className="sv-grid-3">
          <Field htmlFor="ws-duration-mode" label="Duration mode">
            <Select
              id="ws-duration-mode"
              value={form.durationMode}
              onChange={(event) =>
                onChange({
                  ...form,
                  durationMode: event.target.value as DurationMode
                })
              }
              options={DURATION_MODES.map((dm) => ({
                value: dm,
                label: dm === "auto" ? "Auto" : "Custom"
              }))}
            />
          </Field>
          <Field htmlFor="ws-duration-min" label="Min duration (sec)">
            <Input
              id="ws-duration-min"
              type="number"
              min={5}
              max={180}
              value={form.durationMinSec}
              onChange={(event) =>
                onChange({
                  ...form,
                  durationMinSec: Number(event.target.value) || 5
                })
              }
            />
          </Field>
          <Field htmlFor="ws-duration-max" label="Max duration (sec)">
            <Input
              id="ws-duration-max"
              type="number"
              min={5}
              max={180}
              value={form.durationMaxSec}
              onChange={(event) =>
                onChange({
                  ...form,
                  durationMaxSec: Number(event.target.value) || 60
                })
              }
            />
          </Field>
        </div>

        <div className="sv-grid-2">
          <Checkbox
            label={`Auto Hook (${form.autoHook ? "On" : "Off"})`}
            checked={form.autoHook}
            onChange={(event) => onChange({ ...form, autoHook: event.target.checked })}
          />
          <Checkbox
            label={`Smart Reframing (${form.smartReframing ? "On" : "Off"})`}
            checked={form.smartReframing}
            onChange={(event) =>
              onChange({ ...form, smartReframing: event.target.checked })
            }
          />
          <Checkbox
            label={`AI Music (${form.aiMusic ? "On" : "Off"})`}
            checked={form.aiMusic}
            onChange={(event) => onChange({ ...form, aiMusic: event.target.checked })}
          />
          <Checkbox
            label={`Background / Split-screen (${form.splitScreenEnabled ? "On" : "Off"})`}
            checked={form.splitScreenEnabled}
            onChange={(event) =>
              onChange({ ...form, splitScreenEnabled: event.target.checked })
            }
          />
        </div>

        {form.splitScreenEnabled ? (
          <div className="sv-grid-2">
            <Field htmlFor="ws-split-preset" label="Split-screen preset">
              <Select
                id="ws-split-preset"
                value={form.splitScreenPreset}
                onChange={(event) =>
                  onChange({ ...form, splitScreenPreset: event.target.value })
                }
                options={SPLIT_SCREEN_PRESETS.map((p) => ({
                  value: p.id,
                  label: p.label
                }))}
              />
            </Field>
            <Field htmlFor="ws-split-ratio" label="Split ratio">
              <Select
                id="ws-split-ratio"
                value={form.splitRatio}
                onChange={(event) =>
                  onChange({ ...form, splitRatio: event.target.value })
                }
                options={SPLIT_RATIOS.map((r) => ({
                  value: r,
                  label: r
                }))}
              />
            </Field>
          </div>
        ) : null}

        <RecessedWell className="sv-well-pad sv-stack-sm">
          <Typography variant="label-lg" tone="default">
            Posting schedule preferences
          </Typography>
          <div className="sv-grid-2">
            <Field htmlFor="ws-sched-tz" label="Timezone">
              <Input
                id="ws-sched-tz"
                type="text"
                value={form.scheduleTimezone}
                onChange={(event) =>
                  onChange({ ...form, scheduleTimezone: event.target.value })
                }
              />
            </Field>
            <Field htmlFor="ws-sched-days" label="Preferred days">
              <Input
                id="ws-sched-days"
                type="text"
                placeholder="Mon, Wed, Fri"
                value={form.scheduleDays}
                onChange={(event) =>
                  onChange({ ...form, scheduleDays: event.target.value })
                }
              />
            </Field>
          </div>
          <div className="sv-grid-2">
            <Field htmlFor="ws-sched-times" label="Preferred times">
              <Input
                id="ws-sched-times"
                type="text"
                placeholder="11:30, 17:00"
                value={form.scheduleTimes}
                onChange={(event) =>
                  onChange({ ...form, scheduleTimes: event.target.value })
                }
              />
            </Field>
            <Field htmlFor="ws-sched-note" label="Cadence note">
              <Input
                id="ws-sched-note"
                type="text"
                placeholder="e.g. 3 Shorts + 2 Reels weekly"
                value={form.scheduleCadenceNote}
                onChange={(event) =>
                  onChange({ ...form, scheduleCadenceNote: event.target.value })
                }
              />
            </Field>
          </div>
        </RecessedWell>

        <LookPreview
          aspectRatio={form.aspectRatio}
          captionStyle={form.captionStyle}
          fontFamily={form.fontFamily}
          primaryColor={form.primaryColor}
          accentColor={form.accentColor}
          autoHook={form.autoHook}
          smartReframing={form.smartReframing}
          aiMusic={form.aiMusic}
          splitScreenEnabled={form.splitScreenEnabled}
          splitScreenPreset={form.splitScreenEnabled ? form.splitScreenPreset : null}
          splitRatio={form.splitRatio}
          workspaceName={form.name || "New Workspace"}
          sourceTitle={form.creatorName ? `Client: ${form.creatorName}` : null}
        />

        <div className="sv-row-between-wrap">
          {createMode && selectedWorkspace ? (
            <SkeuoButton
              variant="tab"
              size="md"
              onClick={() => onCancelCreate(selectedWorkspace)}
            >
              Cancel
            </SkeuoButton>
          ) : (
            <Typography variant="label-sm" tone="muted">
              Changes prefill Configure automatically for this workspace.
            </Typography>
          )}
          <SkeuoButton
            type="submit"
            variant="lime"
            size="md"
            data-testid={createMode ? "create-workspace-btn" : "save-workspace-btn"}
            disabled={saving}
          >
            {saving
              ? "Saving..."
              : createMode
                ? "Create workspace"
                : "Save workspace defaults"}
          </SkeuoButton>
        </div>
      </form>
    </HardwareChassis>
  );
}
