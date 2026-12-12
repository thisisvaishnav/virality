import type { CSSProperties, ElementType, ReactNode } from "react";

export type TypographyVariant =
  | "display-lg"
  | "headline-lg"
  | "headline-md"
  | "title-lg"
  | "title-md"
  | "body-lg"
  | "body-md"
  | "label-lg"
  | "label-md"
  | "label-sm";

export type TypographyTone = "default" | "muted" | "lime" | "inverse";

export interface TypographyProps {
  as?: ElementType;
  variant: TypographyVariant;
  tone?: TypographyTone;
  tabularNums?: boolean;
  tokenAttr?: string;
  id?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function Typography({
  as: Component = "span",
  variant,
  tone = "default",
  tabularNums = false,
  tokenAttr,
  id,
  className,
  style,
  children
}: TypographyProps) {
  const classes = [
    `sv-type-${variant}`,
    `sv-tone-${tone}`,
    tabularNums ? "sv-tabular" : "",
    className ?? ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Component
      id={id}
      className={classes}
      style={style}
      data-design-text-token={tokenAttr ?? variant}
    >
      {children}
    </Component>
  );
}
