import type { CandidateMomentDto } from "../../../shared/types.js";
import { formatDuration } from "../../lib/format.js";
import {
  HardwareChassis,
  ProgressBar,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  Typography
} from "../ui/index.js";

const STRENGTH_META: Record<
  CandidateMomentDto["strengthLabel"],
  { label: string; variant: "lime" | "warning" | "danger" }
> = {
  strong: { label: "Strong", variant: "lime" },
  medium: { label: "Medium", variant: "warning" },
  weak: { label: "Weak", variant: "danger" }
};

function ScoreBreakdownDrawer({
  moment,
  scoringNote
}: {
  moment: CandidateMomentDto;
  scoringNote: string;
}) {
  const factors: Array<{ label: string; value: number }> = [
    { label: "Hook", value: moment.subScores.hook },
    { label: "Retention", value: moment.subScores.retention },
    { label: "Emotion", value: moment.subScores.emotion },
    { label: "Clarity", value: moment.subScores.clarity },
    { label: "Trend Relevance", value: moment.subScores.trendRelevance }
  ];

  return (
    <RecessedWell
      className="sv-well-pad sv-stack-sm sv-review-score-drawer"
      data-testid={`score-breakdown-${moment.id}`}
    >
      <Typography as="p" variant="body-md" tone="muted" className="sv-text-sm">
        {scoringNote}
      </Typography>
      <div className="sv-review-score-bars">
        {factors.map((factor) => (
          <div key={factor.label} className="sv-review-score-row">
            <Typography variant="body-md" tone="muted" className="sv-text-sm">
              {factor.label}
            </Typography>
            <ProgressBar
              value={factor.value}
              max={100}
              size="sm"
              tone="lime"
              ariaLabel={`${factor.label} score`}
            />
            <Typography
              variant="label-md"
              tone="default"
              tabularNums
              className="sv-align-right"
            >
              {factor.value}
            </Typography>
          </div>
        ))}
      </div>
    </RecessedWell>
  );
}

export interface MomentReviewCardProps {
  moment: CandidateMomentDto;
  isActive: boolean;
  isBreakdownOpen: boolean;
  scoringNote: string;
  onToggleSelect: (moment: CandidateMomentDto) => void;
  onSelectActive: (momentId: string) => void;
  onToggleBreakdown: (momentId: string) => void;
  onAcceptSuggestedFix: (moment: CandidateMomentDto) => void;
}

/**
 * Candidate moment card displaying rank, viral potential score, trim status, and
 * expandable sub-score breakdown drawer.
 */
export function MomentReviewCard({
  moment,
  isActive,
  isBreakdownOpen,
  scoringNote,
  onToggleSelect,
  onSelectActive,
  onToggleBreakdown,
  onAcceptSuggestedFix
}: MomentReviewCardProps) {
  const strength = STRENGTH_META[moment.strengthLabel];
  const hasSuggestedTrim =
    moment.fixConfidence === "low" &&
    moment.suggestedStartSec !== null &&
    moment.suggestedEndSec !== null;

  return (
    <HardwareChassis
      as="article"
      className={`sv-review-moment-card ${isActive ? "sv-review-moment-card-active" : ""}`}
      data-testid={`moment-card-${moment.rankOrder}`}
    >
      <div className="sv-review-moment-top">
        <div className="sv-review-moment-left">
          <label className="sv-review-checkbox-label">
            <input
              type="checkbox"
              className="sv-checkbox-input"
              checked={moment.selected}
              aria-label={`Select moment #${moment.rankOrder}: ${moment.summary}`}
              onChange={() => onToggleSelect(moment)}
            />
            <SkeuoBadge variant="well" size="sm">
              #{moment.rankOrder}
            </SkeuoBadge>
          </label>
          <button
            type="button"
            className="sv-review-title-btn"
            onClick={() => onSelectActive(moment.id)}
          >
            <strong>{moment.summary}</strong>
          </button>
        </div>

        <div className="sv-cluster sv-gap-sm">
          <SkeuoBadge
            variant={strength.variant}
            size="sm"
            data-testid={`strength-badge-${moment.rankOrder}`}
          >
            {strength.label}
          </SkeuoBadge>
          <SkeuoBadge
            variant="well"
            size="sm"
            data-testid={`viral-potential-${moment.rankOrder}`}
            title="Viral Potential score"
          >
            Viral Potential {moment.overallScore}
          </SkeuoBadge>
        </div>
      </div>

      <div className="sv-cluster sv-gap-sm">
        <Typography variant="label-sm" tone="muted" tabularNums>
          {formatDuration(moment.startSec)} – {formatDuration(moment.endSec)} ·{" "}
          {moment.predictedLengthSec}s predicted
        </Typography>
        {moment.autoFixed && moment.fixConfidence === "high" ? (
          <SkeuoBadge
            variant="lime"
            size="sm"
            data-testid={`auto-fixed-badge-${moment.rankOrder}`}
          >
            Auto-trimmed
          </SkeuoBadge>
        ) : null}
        {hasSuggestedTrim ? (
          <SkeuoBadge
            variant="warning"
            size="sm"
            data-testid={`suggested-trim-badge-${moment.rankOrder}`}
          >
            Suggested trim
          </SkeuoBadge>
        ) : null}
        {moment.weakTraitWarning ? (
          <SkeuoBadge
            variant="danger"
            size="sm"
            data-testid={`weak-trait-warning-${moment.rankOrder}`}
          >
            {moment.weakTraitWarning}
          </SkeuoBadge>
        ) : null}
      </div>

      <Typography as="p" variant="body-md" tone="default">
        {moment.oneLineReason}
      </Typography>

      {moment.fixNote ? (
        <Typography as="p" variant="body-md" tone="muted" className="sv-text-sm">
          {moment.fixNote}
        </Typography>
      ) : null}

      <div className="sv-cluster sv-gap-sm">
        <SkeuoButton
          variant={isBreakdownOpen ? "tab-active" : "tab"}
          size="sm"
          aria-expanded={isBreakdownOpen}
          onClick={() => onToggleBreakdown(moment.id)}
        >
          Why this clip works
        </SkeuoButton>

        <SkeuoButton
          variant={isActive ? "tab-active" : "tab"}
          size="sm"
          onClick={() => onSelectActive(moment.id)}
        >
          Preview &amp; trim
        </SkeuoButton>

        {hasSuggestedTrim ? (
          <SkeuoButton
            variant="lime"
            size="sm"
            data-testid={`accept-suggested-trim-${moment.rankOrder}`}
            onClick={() => onAcceptSuggestedFix(moment)}
          >
            Accept suggested trim ({formatDuration(moment.suggestedStartSec!)}–
            {formatDuration(moment.suggestedEndSec!)})
          </SkeuoButton>
        ) : null}
      </div>

      {isBreakdownOpen ? (
        <ScoreBreakdownDrawer moment={moment} scoringNote={scoringNote} />
      ) : null}
    </HardwareChassis>
  );
}
