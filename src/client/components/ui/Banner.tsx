import type { ReactNode } from "react";
import { Icon, type MaterialIconName } from "./Icon.js";

export type BannerTone = "info" | "success" | "warning" | "danger" | "lime";

export interface BannerProps {
  tone?: BannerTone;
  title?: ReactNode;
  icon?: MaterialIconName | null;
  role?: "alert" | "status";
  actions?: ReactNode;
  testId?: string;
  className?: string;
  children?: ReactNode;
}

const DEFAULT_ICONS: Record<BannerTone, MaterialIconName> = {
  info: "info",
  success: "check_circle",
  warning: "warning",
  danger: "error",
  lime: "auto_awesome"
};

export function Banner({
  tone = "info",
  title,
  icon,
  role,
  actions,
  testId,
  className,
  children
}: BannerProps) {
  const resolvedRole =
    role ?? (tone === "danger" || tone === "warning" ? "alert" : "status");
  const resolvedIcon = icon === undefined ? DEFAULT_ICONS[tone] : icon;

  return (
    <div
      role={resolvedRole}
      data-testid={testId}
      className={["skeuo-well", "sv-banner", `sv-banner-${tone}`, className ?? ""]
        .filter(Boolean)
        .join(" ")}
    >
      {resolvedIcon ? (
        <span className="sv-banner-icon" aria-hidden="true">
          <Icon name={resolvedIcon} size={18} />
        </span>
      ) : null}
      <div className="sv-banner-content">
        {title ? <div className="sv-banner-title">{title}</div> : null}
        {children ? <div className="sv-banner-body">{children}</div> : null}
      </div>
      {actions ? <div className="sv-banner-actions">{actions}</div> : null}
    </div>
  );
}
