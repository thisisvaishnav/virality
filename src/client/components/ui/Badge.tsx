import type { CSSProperties, ReactNode } from "react";

export type SkeuoBadgeVariant =
  | "chassis"
  | "well"
  | "tab"
  | "tab-active"
  | "lime-highlight";

export interface SkeuoBadgeProps {
  variant?: SkeuoBadgeVariant;
  rounded?: "sm" | "full" | "none";
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function SkeuoBadge({
  variant = "tab",
  rounded = "full",
  className,
  style,
  children
}: SkeuoBadgeProps) {
  const surfaceClass =
    variant === "chassis"
      ? "skeuo-chassis"
      : variant === "well"
        ? "skeuo-well"
        : variant === "tab-active"
          ? "skeuo-pill-tab-active"
          : variant === "lime-highlight"
            ? "skeuo-btn-lime"
            : "skeuo-pill-tab";

  const radius =
    rounded === "none"
      ? "var(--sv-radius-none)"
      : rounded === "sm"
        ? "var(--sv-radius-sm)"
        : "var(--sv-radius-full)";

  return (
    <span
      className={[surfaceClass, className ?? ""].filter(Boolean).join(" ")}
      style={{ borderRadius: radius, ...style }}
    >
      {children}
    </span>
  );
}
