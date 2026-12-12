import type { ReactNode } from "react";
import { Banner } from "./Banner.js";
import { SkeuoBadge } from "./Badge.js";
import { HardwareChassis, RecessedWell, StatusLed } from "./Card.js";
import { Icon, type MaterialIconName } from "./Icon.js";
import { Typography } from "./Typography.js";

export interface EmptyStateProps {
  icon?: MaterialIconName;
  title: ReactNode;
  headingLevel?: "h2" | "h3";
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  testId?: string;
  className?: string;
}

export function EmptyState({
  icon = "movie",
  title,
  headingLevel = "h3",
  description,
  action,
  compact = false,
  testId,
  className
}: EmptyStateProps) {
  return (
    <HardwareChassis
      data-testid={testId}
      className={[
        "sv-state-panel",
        compact ? "sv-state-panel-compact" : "",
        className ?? ""
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <RecessedWell className="sv-state-icon-box">
        <Icon name={icon} size={22} className="sv-tone-lime" />
      </RecessedWell>
      <div className="sv-state-copy">
        <Typography as={headingLevel} variant="title-md" tone="default">
          {title}
        </Typography>
        {description ? (
          <Typography as="p" variant="body-md" tone="muted">
            {description}
          </Typography>
        ) : null}
      </div>
      {action ? <div className="sv-state-actions">{action}</div> : null}
    </HardwareChassis>
  );
}

export interface LoadingChassisProps {
  label?: ReactNode;
  detail?: ReactNode;
  compact?: boolean;
  testId?: string;
  className?: string;
}

export function LoadingChassis({
  label = "Loading studio...",
  detail,
  compact = false,
  testId,
  className
}: LoadingChassisProps) {
  return (
    <HardwareChassis
      role="status"
      aria-live="polite"
      data-testid={testId}
      className={[
        "sv-state-panel",
        compact ? "sv-state-panel-compact" : "",
        className ?? ""
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="sv-loading-badge">
        <StatusLed size={10} tone="lime" pulse />
        <Typography variant="label-md" tone="lime">
          SYNCING
        </Typography>
      </div>
      <div className="sv-state-copy">
        <Typography as="p" variant="title-md" tone="default">
          {label}
        </Typography>
        {detail ? (
          <Typography as="p" variant="body-md" tone="muted">
            {detail}
          </Typography>
        ) : null}
      </div>
    </HardwareChassis>
  );
}

export interface SuspendedStateProps {
  badge?: ReactNode;
  title: ReactNode;
  message: ReactNode;
  action?: ReactNode;
  testId?: string;
  className?: string;
}

export function SuspendedState({
  badge = "Seat suspended",
  title,
  message,
  action,
  testId,
  className
}: SuspendedStateProps) {
  return (
    <HardwareChassis
      showScrews
      screwSize="md"
      data-testid={testId}
      className={["sv-suspended-card", className ?? ""].filter(Boolean).join(" ")}
    >
      <div className="sv-stack-md">
        <div>
          <SkeuoBadge variant="warning">{badge}</SkeuoBadge>
        </div>
        <Typography as="h1" variant="headline-md" tone="default">
          {title}
        </Typography>
        <Banner tone="danger">{message}</Banner>
        {action ? <div className="sv-cluster">{action}</div> : null}
      </div>
    </HardwareChassis>
  );
}
