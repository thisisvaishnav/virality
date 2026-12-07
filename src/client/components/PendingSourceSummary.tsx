import { formatDuration } from "../../shared/marketing.js";
import type { PendingSource } from "../../shared/types.js";
import {
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "./ui/index.js";

export interface PendingSourceSummaryProps {
  pendingSource: PendingSource;
  heading: string;
  testId: string;
  onClear?: () => void;
}

export function PendingSourceSummary({
  pendingSource,
  heading,
  testId,
  onClear
}: PendingSourceSummaryProps) {
  const meta = pendingSource.meta;

  return (
    <RecessedWell
      data-testid={testId}
      className="sv-well-pad sv-stack-sm sv-border-lime"
    >
      <div className="sv-row-between sv-row-wrap sv-gap-sm">
        <div className="sv-cluster sv-gap-sm">
          <StatusLed size={8} tone="lime" />
          <Typography variant="label-md" tone="lime">
            {heading}
          </Typography>
        </div>
        {onClear ? (
          <SkeuoButton type="button" variant="tab" size="sm" onClick={onClear}>
            Clear
          </SkeuoButton>
        ) : null}
      </div>

      {meta?.thumbnailUrl || meta?.title ? (
        <div className="sv-pending-source-row">
          {meta.thumbnailUrl ? (
            <img
              src={meta.thumbnailUrl}
              alt={meta.title ?? "YouTube video thumbnail"}
              width={112}
              height={63}
              className="sv-pending-thumb"
            />
          ) : null}
          <div className="sv-stack-xs sv-pending-meta">
            {meta.title ? (
              <Typography variant="title-md" tone="default" className="sv-wrap-anywhere">
                {meta.title}
              </Typography>
            ) : null}
            <div className="sv-cluster sv-gap-xs">
              {typeof meta.durationSec === "number" ? (
                <SkeuoBadge variant="neutral" size="sm">
                  {formatDuration(meta.durationSec)}
                </SkeuoBadge>
              ) : null}
              {typeof meta.requiredMinutes === "number" ? (
                <SkeuoBadge variant="lime" size="sm">
                  {meta.requiredMinutes} processing min
                </SkeuoBadge>
              ) : null}
            </div>
            <Typography
              variant="label-sm"
              tone="muted"
              className="sv-break-all"
            >
              {pendingSource.url}
            </Typography>
          </div>
        </div>
      ) : (
        <Typography variant="label-sm" tone="muted" className="sv-break-all">
          {pendingSource.url}
        </Typography>
      )}
    </RecessedWell>
  );
}
