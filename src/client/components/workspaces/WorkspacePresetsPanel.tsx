import { useState, type FormEvent } from "react";
import {
  CLIP_TYPE_LABELS,
  QUALITY_MODE_LABELS,
  type WorkspaceOverviewItemDto
} from "../../../shared/types.js";
import {
  Field,
  HardwareChassis,
  Input,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  Typography
} from "../ui/index.js";

export interface WorkspacePresetsPanelProps {
  overview: WorkspaceOverviewItemDto;
  busyKey: string | null;
  onCreatePreset: (name: string) => Promise<boolean>;
  onApplyPreset: (workspaceId: string, presetId: string) => void;
  onDeletePreset: (workspaceId: string, presetId: string) => void;
}

/**
 * Manages named Configure presets for the selected Workspace: saving current
 * form settings as a preset, applying presets back to Workspace defaults, and deleting presets.
 */
export function WorkspacePresetsPanel({
  overview,
  busyKey,
  onCreatePreset,
  onApplyPreset,
  onDeletePreset
}: WorkspacePresetsPanelProps) {
  const [presetName, setPresetName] = useState("");

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = presetName.trim();
    if (!trimmed) {
      return;
    }
    const created = await onCreatePreset(trimmed);
    if (created) {
      setPresetName("");
    }
  };

  return (
    <HardwareChassis
      as="section"
      showScrews
      screwSize="sm"
      className="sv-card-pad sv-stack-md"
      data-testid="workspace-presets-panel"
    >
      <div className="sv-row-between-wrap">
        <Typography as="h2" variant="title-lg" tone="default">
          Named Configure presets — {overview.workspace.name}
        </Typography>
        <SkeuoBadge variant="neutral" size="sm" className="sv-tabular">
          {overview.presets.length} preset
          {overview.presets.length === 1 ? "" : "s"}
        </SkeuoBadge>
      </div>

      <form className="sv-wb-inline-form" onSubmit={handleSubmit}>
        <Field
          htmlFor="new-preset-name"
          label="Save current form settings as preset"
          className="sv-wb-preset-field"
        >
          <Input
            id="new-preset-name"
            type="text"
            placeholder="e.g. Punchy Shorts Hook"
            value={presetName}
            onChange={(event) => setPresetName(event.target.value)}
            required
          />
        </Field>
        <SkeuoButton
          type="submit"
          variant="lime"
          size="md"
          data-testid="create-preset-btn"
          disabled={busyKey === "create_preset"}
        >
          Save preset
        </SkeuoButton>
      </form>

      {overview.presets.length > 0 ? (
        <div className="sv-stack-sm">
          {overview.presets.map((preset) => (
            <RecessedWell
              key={preset.id}
              className="sv-wb-list-item"
              data-testid={`preset-item-${preset.id}`}
            >
              <div className="sv-stack-xs sv-min-0">
                <Typography variant="title-md" tone="default">
                  {preset.name}
                </Typography>
                <Typography variant="label-sm" tone="muted">
                  {CLIP_TYPE_LABELS[preset.config.clipType]} ·{" "}
                  {preset.config.aspectRatio} ·{" "}
                  {QUALITY_MODE_LABELS[preset.config.qualityMode]} ·{" "}
                  {preset.config.captionStyle}
                </Typography>
              </div>
              <div className="sv-cluster sv-gap-sm">
                <SkeuoButton
                  variant="lime"
                  size="sm"
                  data-testid={`apply-preset-${preset.id}`}
                  disabled={busyKey === `apply_preset_${preset.id}`}
                  onClick={() => onApplyPreset(overview.workspace.id, preset.id)}
                >
                  Apply to workspace
                </SkeuoButton>
                <SkeuoButton
                  variant="danger"
                  size="sm"
                  data-testid={`delete-preset-${preset.id}`}
                  disabled={busyKey === `del_preset_${preset.id}`}
                  onClick={() => onDeletePreset(overview.workspace.id, preset.id)}
                >
                  Delete
                </SkeuoButton>
              </div>
            </RecessedWell>
          ))}
        </div>
      ) : (
        <Typography as="p" variant="body-md" tone="muted">
          No named presets yet. Save multiple presets per client to switch formats
          in one click on Configure.
        </Typography>
      )}
    </HardwareChassis>
  );
}
