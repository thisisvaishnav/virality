import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

import { Badge, useStudioPrimitives } from "../shadcn/primitives.js";

export type SkeuoBadgeVariant =
  | "chassis"
  | "well"
  | "tab"
  | "tab-active"
  | "lime-highlight"
  | "neutral"
  | "lime"
  | "success"
  | "warning"
  | "danger"
  | "info";

export interface SkeuoBadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  variant?: SkeuoBadgeVariant;
  rounded?: "sm" | "full" | "none";
  size?: "sm" | "md";
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<SkeuoBadgeVariant, string> = {
  chassis: "skeuo-chassis",
  well: "skeuo-well",
  tab: "skeuo-pill-tab",
  "tab-active": "skeuo-pill-tab-active",
  "lime-highlight": "skeuo-btn-lime",
  neutral: "skeuo-pill-tab sv-badge sv-badge-neutral",
  lime: "skeuo-pill-tab-active sv-badge sv-badge-lime",
  success: "skeuo-pill-tab sv-badge sv-badge-success",
  warning: "skeuo-pill-tab sv-badge sv-badge-warning",
  danger: "skeuo-pill-tab sv-badge sv-badge-danger",
  info: "skeuo-pill-tab sv-badge sv-badge-info"
};

export function SkeuoBadge({
  variant = "tab",
  rounded = "full",
  size,
  className,
  style,
  children,
  ...rest
}: SkeuoBadgeProps) {
  const BadgeSurface = useStudioPrimitives() ? Badge : "span";
  const surfaceClass = VARIANT_CLASSES[variant];

  const radius =
    rounded === "none"
      ? "var(--sv-radius-none)"
      : rounded === "sm"
        ? "var(--sv-radius-sm)"
        : "var(--sv-radius-full)";

  return (
    <BadgeSurface
      className={[surfaceClass, size ? `sv-badge-${size}` : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      style={{ borderRadius: radius, ...style }}
      {...rest}
    >
      {children}
    </BadgeSurface>
  );
}
