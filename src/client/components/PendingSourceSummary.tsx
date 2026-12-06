import { formatDuration } from "../../shared/marketing.js";
import type { PendingSource } from "../../shared/types.js";

interface PendingSourceSummaryProps {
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
    <div className="pending-source-banner" data-testid={testId}>
      <div className="row-between">
        <strong>{heading}</strong>
        {onClear ? (
          <button type="button" className="btn btn-sm" onClick={onClear}>
            Clear
          </button>
        ) : null}
      </div>

      {meta?.thumbnailUrl || meta?.title ? (
        <div className="pending-source-meta-row">
          {meta.thumbnailUrl ? (
            <img
              src={meta.thumbnailUrl}
              alt={meta.title ?? "YouTube video thumbnail"}
              className="pending-source-thumb"
              width={112}
              height={63}
            />
          ) : null}
          <div className="stack-sm" style={{ gap: "4px", minWidth: 0 }}>
            {meta.title ? (
              <span style={{ fontWeight: 600, fontSize: "0.9375rem" }}>{meta.title}</span>
            ) : null}
            <div className="metadata-preview-badges">
              {typeof meta.durationSec === "number" ? (
                <span className="badge">{formatDuration(meta.durationSec)}</span>
              ) : null}
              {typeof meta.requiredMinutes === "number" ? (
                <span className="badge">{meta.requiredMinutes} processing min</span>
              ) : null}
            </div>
            <span className="pending-source-url">{pendingSource.url}</span>
          </div>
        </div>
      ) : (
        <span className="pending-source-url">{pendingSource.url}</span>
      )}
    </div>
  );
}
