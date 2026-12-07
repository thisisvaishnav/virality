import type { SVGProps } from "react";

export type MaterialIconName =
  | "arrow_forward"
  | "movie"
  | "chevron_right"
  | "play_arrow"
  | "link"
  | "content_cut"
  | "download"
  | "expand_more";

interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  name: MaterialIconName;
  size?: number;
}

/**
 * Deterministic inline SVG glyphs matching Google Material Symbols Outlined
 * so icons render consistently offline and in headless test environments.
 */
export function Icon({ name, size = 18, className, style, ...rest }: IconProps) {
  const mergedClassName = className ? `sv-icon ${className}` : "sv-icon";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 -960 960 960"
      fill="currentColor"
      aria-hidden="true"
      className={mergedClassName}
      style={{ width: size, height: size, ...style }}
      {...rest}
    >
      {name === "arrow_forward" && (
        <path d="M647-440H160v-80h487L423-744l57-56 320 320-320 320-57-56 224-224Z" />
      )}
      {name === "movie" && (
        <path d="m160-800 80 160h120l-80-160h80l80 160h120l-80-160h80l80 160h120l-80-160h120q33 0 56.5 23.5T880-720v480q0 33-23.5 56.5T800-160H160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800Zm0 240v320h640v-320H160Zm0 0v320-320Z" />
      )}
      {name === "chevron_right" && (
        <path d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z" />
      )}
      {name === "play_arrow" && <path d="M320-200v-560l440 280-440 280Zm80-146 210-134-210-134v268Z" />}
      {name === "link" && (
        <path d="M440-280H280q-83 0-141.5-58.5T80-480q0-83 58.5-141.5T280-680h160v80H280q-50 0-85 35t-35 85q0 50 35 85t85 35h160v80ZM320-440v-80h320v80H320Zm200 160v-80h160q50 0 85-35t35-85q0-50-35-85t-85-35H520v-80h160q83 0 141.5 58.5T880-480q0 83-58.5 141.5T680-280H520Z" />
      )}
      {name === "content_cut" && (
        <path d="M240-120q-50 0-85-35t-35-85q0-50 35-85t85-35q24 0 44.5 8.5T320-324l104-104-104-104q-15 19-35.5 27.5T240-496q-50 0-85-35t-35-85q0-50 35-85t85-35q50 0 85 35t35 85q0 14-3 26.5T348-568l132 132 276-276 84 84-516 516q-19 15-39.5 23.5T240-120Zm440 0L520-280l84-84 196 196-84 84-.5-.5L680-120ZM240-576q17 0 28.5-11.5T280-616q0-17-11.5-28.5T240-656q-17 0-28.5 11.5T200-616q0 17 11.5 28.5T240-576Zm0 376q17 0 28.5-11.5T280-240q0-17-11.5-28.5T240-280q-17 0-28.5 11.5T200-240q0 17 11.5 28.5T240-200Z" />
      )}
      {name === "download" && (
        <path d="M480-320 280-520l56-58 104 104v-326h80v326l104-104 56 58-200 200ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z" />
      )}
      {name === "expand_more" && (
        <path d="M480-344 240-584l56-56 184 184 184-184 56 56-240 240Z" />
      )}
    </svg>
  );
}

export function YouTubeBadgeIcon({
  width = 26,
  height = 18,
  className
}: {
  width?: number;
  height?: number;
  className?: string;
}) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 26 18"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ flexShrink: 0 }}
    >
      <rect width="26" height="18" rx="4" fill="#FF0000" />
      <path d="M10.5 5.2L17 9L10.5 12.8V5.2Z" fill="#FFFFFF" />
    </svg>
  );
}

export function ViralityPixelLogo({
  size = 26,
  ariaLabel
}: {
  size?: number;
  ariaLabel?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden={ariaLabel ? undefined : true}
      aria-label={ariaLabel}
    >
      <rect x="2" y="3" width="4" height="4" fill="#F0F2E4" />
      <rect x="4" y="7" width="4" height="4" fill="#F0F2E4" />
      <rect x="6" y="11" width="4" height="4" fill="#F0F2E4" />
      <rect x="8" y="15" width="4" height="4" fill="#F0F2E4" />
      <rect x="10" y="19" width="4" height="2" fill="#F0F2E4" />
      <rect x="14" y="11" width="4" height="4" fill="#B8F842" />
      <rect x="16" y="7" width="4" height="4" fill="#F0F2E4" />
      <rect x="18" y="3" width="4" height="4" fill="#F0F2E4" />
    </svg>
  );
}
