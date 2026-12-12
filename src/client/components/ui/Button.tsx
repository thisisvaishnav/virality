import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { Button, useStudioPrimitives } from "../shadcn/primitives.js";
import { Link } from "../../lib/router.js";

export type SkeuoButtonVariant = "lime" | "tab" | "tab-active" | "ghost" | "danger";
export type SkeuoButtonSize = "sm" | "md" | "lg";

interface BaseProps {
  variant?: SkeuoButtonVariant;
  size?: SkeuoButtonSize;
  tightGap?: boolean;
  fullWidth?: boolean;
  className?: string;
  children: ReactNode;
}

export type SkeuoButtonProps =
  | (BaseProps &
      ButtonHTMLAttributes<HTMLButtonElement> & {
        to?: undefined;
        href?: undefined;
      })
  | (BaseProps &
      Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
        to: string;
        href?: undefined;
      })
  | (BaseProps &
      AnchorHTMLAttributes<HTMLAnchorElement> & {
        href: string;
        to?: undefined;
      });

const VARIANT_CLASSES: Record<SkeuoButtonVariant, string> = {
  lime: "skeuo-btn-lime",
  tab: "skeuo-pill-tab sv-tone-muted",
  "tab-active": "skeuo-pill-tab-active",
  ghost: "sv-btn-ghost",
  danger: "sv-btn-danger"
};

function buildButtonClass(
  variant: SkeuoButtonVariant,
  size: SkeuoButtonSize,
  tightGap: boolean,
  fullWidth: boolean,
  className?: string
): string {
  const sizeClass = variant === "ghost" && size === "md" ? "" : `sv-btn-${size}`;

  return [
    "sv-btn",
    sizeClass,
    tightGap ? "sv-btn-tight" : "",
    fullWidth ? "sv-btn-full" : "",
    VARIANT_CLASSES[variant],
    className ?? ""
  ]
    .filter(Boolean)
    .join(" ");
}

export function SkeuoButton(props: SkeuoButtonProps) {
  const {
    variant = "lime",
    size = "md",
    tightGap = false,
    fullWidth = false,
    className,
    children,
    ...rest
  } = props;

  const isStudio = useStudioPrimitives();
  const classes = buildButtonClass(variant, size, tightGap, fullWidth, className);

  if ("to" in props && props.to !== undefined) {
    const { to, ...linkRest } = rest as Omit<
      AnchorHTMLAttributes<HTMLAnchorElement>,
      "href"
    > & { to: string };
    return (
      <Link to={to} data-slot={isStudio ? "button" : undefined} className={classes} {...linkRest}>
        {children}
      </Link>
    );
  }

  if ("href" in props && props.href !== undefined) {
    const { href, ...anchorRest } = rest as AnchorHTMLAttributes<HTMLAnchorElement> & {
      href: string;
    };
    return (
      <a href={href} data-slot={isStudio ? "button" : undefined} className={classes} {...anchorRest}>
        {children}
      </a>
    );
  }

  const buttonRest = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  const ButtonSurface = isStudio ? Button : "button";
  return (
    <ButtonSurface type={buttonRest.type ?? "button"} className={classes} {...buttonRest}>
      {children}
    </ButtonSurface>
  );
}
