import { HardwareChassis, Input, SkeuoButton, Typography } from "../ui/index.js";

export interface MomentBulkToolbarProps {
  totalMoments: number;
  totalSelectedCount: number;
  canRejectSelected: boolean;
  maxTopN: number;
  topNInput: number;
  startingRender: boolean;
  onTopNChange: (nextTopN: number) => void;
  onSelectAll: () => void;
  onRejectSelected: () => void;
  onRenderSelected: () => void;
  onGenerateTopN: () => void;
}

/**
 * Bulk moment selection, render trigger, and Generate Top N toolbar.
 */
export function MomentBulkToolbar({
  totalMoments,
  totalSelectedCount,
  canRejectSelected,
  maxTopN,
  topNInput,
  startingRender,
  onTopNChange,
  onSelectAll,
  onRejectSelected,
  onRenderSelected,
  onGenerateTopN
}: MomentBulkToolbarProps) {
  return (
    <HardwareChassis
      as="section"
      className="sv-card-pad sv-review-bulk-toolbar"
      data-testid="moment-bulk-toolbar"
    >
      <div className="sv-cluster sv-gap-10">
        <strong data-testid="selected-moments-count">
          <Typography variant="title-md" tone="default">
            {totalSelectedCount} of {totalMoments} selected
          </Typography>
        </strong>
        <SkeuoButton variant="tab" size="sm" onClick={onSelectAll}>
          Select all
        </SkeuoButton>
        <SkeuoButton
          variant="tab"
          size="sm"
          onClick={onRejectSelected}
          disabled={!canRejectSelected}
        >
          Reject selected
        </SkeuoButton>
        <SkeuoButton
          variant="lime"
          size="sm"
          data-testid="render-selected-btn"
          onClick={onRenderSelected}
          disabled={totalSelectedCount === 0 || startingRender}
        >
          Render selected ({totalSelectedCount})
        </SkeuoButton>
      </div>

      <div className="sv-cluster sv-gap-10">
        <label htmlFor="generate-top-n-input" className="sv-field-label">
          Top N:
        </label>
        <Input
          id="generate-top-n-input"
          type="number"
          min={1}
          max={maxTopN}
          className="sv-review-topn-input"
          value={topNInput}
          onChange={(event) => onTopNChange(Number(event.target.value) || 1)}
        />
        <SkeuoButton
          variant="lime"
          size="sm"
          data-testid="generate-top-n-btn"
          disabled={startingRender}
          onClick={onGenerateTopN}
        >
          Generate top {Math.min(topNInput, totalMoments)}
        </SkeuoButton>
      </div>
    </HardwareChassis>
  );
}
