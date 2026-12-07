import type { ReactNode } from "react";

export type ProgressTone = "lime" | "success" | "warning" | "danger" | "info";

export interface ProgressBarProps {
  value: number;
  max?: number;
  label?: ReactNode;
  valueText?: ReactNode;
  tone?: ProgressTone;
  size?: "sm" | "md";
  ariaLabel?: string;
  testId?: string;
  className?: string;
}

export function ProgressBar({
  value,
  max = 100,
  label,
  valueText,
  tone = "lime",
  size = "md",
  ariaLabel,
  testId,
  className
}: ProgressBarProps) {
  const safeMax = max > 0 ? max : 100;
  const clampedValue = Math.max(0, Math.min(safeMax, value));
  const pct = Math.round((clampedValue / safeMax) * 1000) / 10;

  return (
    <div
      className={["sv-progress-wrap", className ?? ""].filter(Boolean).join(" ")}
      data-testid={testId}
    >
      {label || valueText !== undefined ? (
        <div className="sv-progress-header">
          {label ? <span className="sv-type-label-lg sv-tone-default">{label}</span> : <span />}
          {valueText !== undefined ? (
            <span className="sv-type-label-md sv-tone-muted sv-tabular">{valueText}</span>
          ) : null}
        </div>
      ) : null}
      <div
        role="progressbar"
        aria-label={ariaLabel ?? (typeof label === "string" ? label : "Progress")}
        aria-valuenow={clampedValue}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        className={["skeuo-well", "sv-progress-track", `sv-progress-${size}`]
          .filter(Boolean)
          .join(" ")}
      >
        <div
          className={`sv-progress-fill sv-progress-fill-${tone}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
