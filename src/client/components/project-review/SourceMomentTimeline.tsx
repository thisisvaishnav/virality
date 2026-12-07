import type { CandidateMomentDto } from "../../../shared/types.js";
import { formatDuration } from "../../lib/format.js";
import { HardwareChassis, RecessedWell, StatusLed, Typography } from "../ui/index.js";

export interface SourceMomentTimelineProps {
  moments: readonly CandidateMomentDto[];
  totalDuration: number;
  activeMomentId: string | null;
  onSelectMoment: (momentId: string) => void;
}

/**
 * Interactive visual timeline plotting discovered candidate moments across source duration.
 */
export function SourceMomentTimeline({
  moments,
  totalDuration,
  activeMomentId,
  onSelectMoment
}: SourceMomentTimelineProps) {
  return (
    <HardwareChassis
      as="section"
      className="sv-card-pad sv-stack-sm"
      data-testid="moment-visual-timeline"
    >
      <div className="sv-row-between sv-row-wrap sv-gap-sm">
        <div className="sv-cluster sv-gap-sm">
          <StatusLed size={8} tone="lime" />
          <Typography as="h2" variant="title-md" tone="default">
            Source timeline
          </Typography>
        </div>
        <Typography variant="label-sm" tone="muted" tabularNums>
          {formatDuration(0)} — {formatDuration(totalDuration)}
        </Typography>
      </div>
      <RecessedWell className="sv-review-timeline-track">
        {moments.map((moment) => {
          const leftPct = (moment.startSec / totalDuration) * 100;
          const widthPct = Math.max(
            2,
            ((moment.endSec - moment.startSec) / totalDuration) * 100
          );
          const isActive = activeMomentId === moment.id;
          return (
            <button
              key={moment.id}
              type="button"
              className={`sv-review-timeline-marker ${
                isActive ? "is-active" : moment.selected ? "is-selected" : "is-muted"
              }`}
              style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
              title={`#${moment.rankOrder} ${moment.summary} (${formatDuration(
                moment.startSec
              )}–${formatDuration(moment.endSec)})`}
              aria-label={`Jump to moment #${moment.rankOrder}: ${moment.summary}`}
              onClick={() => onSelectMoment(moment.id)}
            />
          );
        })}
      </RecessedWell>
      <div className="sv-row-between">
        <Typography variant="label-sm" tone="muted" tabularNums>
          0:00
        </Typography>
        <Typography variant="label-sm" tone="muted" tabularNums>
          {formatDuration(Math.floor(totalDuration / 2))}
        </Typography>
        <Typography variant="label-sm" tone="muted" tabularNums>
          {formatDuration(totalDuration)}
        </Typography>
      </div>
    </HardwareChassis>
  );
}
