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
      className="sv-well-pad sv-stack-sm"
      style={{ borderColor: "rgba(184, 248, 66, 0.38)" }}
    >
      <div className="sv-row-between" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="sv-cluster" style={{ gap: 8 }}>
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
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 12,
            alignItems: "flex-start"
          }}
        >
          {meta.thumbnailUrl ? (
            <img
              src={meta.thumbnailUrl}
              alt={meta.title ?? "YouTube video thumbnail"}
              width={112}
              height={63}
              style={{
                borderRadius: "var(--sv-radius-sm)",
                objectFit: "cover",
                flexShrink: 0,
                border: "1px solid var(--sv-dark-outline-variant)"
              }}
            />
          ) : null}
          <div className="sv-stack-xs" style={{ minWidth: 0, flex: "1 1 180px" }}>
            {meta.title ? (
              <Typography variant="title-md" tone="default" style={{ overflowWrap: "anywhere" }}>
                {meta.title}
              </Typography>
            ) : null}
            <div className="sv-cluster" style={{ gap: 6 }}>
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
              style={{ wordBreak: "break-all" }}
            >
              {pendingSource.url}
            </Typography>
          </div>
        </div>
      ) : (
        <Typography variant="label-sm" tone="muted" style={{ wordBreak: "break-all" }}>
          {pendingSource.url}
        </Typography>
      )}
    </RecessedWell>
  );
}
