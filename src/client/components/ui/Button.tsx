import type { ButtonHTMLAttributes, AnchorHTMLAttributes, ReactNode } from "react";
import { Link } from "../../lib/router.js";

export type SkeuoButtonVariant = "lime" | "tab" | "tab-active" | "ghost";
export type SkeuoButtonSize = "md" | "lg";

interface BaseProps {
  variant?: SkeuoButtonVariant;
  size?: SkeuoButtonSize;
  tightGap?: boolean;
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

function buildButtonClass(
  variant: SkeuoButtonVariant,
  size: SkeuoButtonSize,
  tightGap: boolean,
  className?: string
): string {
  const variantClass =
    variant === "lime"
      ? "skeuo-btn-lime"
      : variant === "tab"
        ? "skeuo-pill-tab sv-tone-muted"
        : variant === "tab-active"
          ? "skeuo-pill-tab-active"
          : "sv-btn-ghost";

  return [
    "sv-btn",
    variant === "ghost" ? "" : `sv-btn-${size}`,
    tightGap ? "sv-btn-tight" : "",
    variantClass,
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
    className,
    children,
    ...rest
  } = props;

  const classes = buildButtonClass(variant, size, tightGap, className);

  if ("to" in props && props.to !== undefined) {
    const { to, ...linkRest } = rest as Omit<
      AnchorHTMLAttributes<HTMLAnchorElement>,
      "href"
    > & { to: string };
    return (
      <Link to={to} className={classes} {...linkRest}>
        {children}
      </Link>
    );
  }

  if ("href" in props && props.href !== undefined) {
    const { href, ...anchorRest } = rest as AnchorHTMLAttributes<HTMLAnchorElement> & {
      href: string;
    };
    return (
      <a href={href} className={classes} {...anchorRest}>
        {children}
      </a>
    );
  }

  const buttonRest = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  return (
    <button type={buttonRest.type ?? "button"} className={classes} {...buttonRest}>
      {children}
    </button>
  );
}
