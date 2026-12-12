import type { ReactNode } from "react";
import { Typography } from "../ui/index.js";

export interface PageHeaderProps {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className
}: PageHeaderProps) {
  return (
    <div className={["sv-page-header", className ?? ""].filter(Boolean).join(" ")}>
      <div className="sv-stack-xs sv-min-0">
        {eyebrow ? (
          <Typography variant="label-md" tone="lime" className="sv-page-eyebrow">
            {eyebrow}
          </Typography>
        ) : null}
        <Typography as="h1" variant="headline-md" tone="default">
          {title}
        </Typography>
        {description ? (
          <Typography as="p" variant="body-md" tone="muted">
            {description}
          </Typography>
        ) : null}
      </div>
      {actions ? <div className="sv-cluster">{actions}</div> : null}
    </div>
  );
}
